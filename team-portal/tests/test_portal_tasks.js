const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "portal.js"), "utf8");
const template = ["portal.py", "page_template.py"].map(name =>
  fs.readFileSync(path.join(__dirname, "..", name), "utf8")).join("\n");
const dateHelpersStart = source.indexOf("function validPortalDate");
const dateHelpersEnd = source.indexOf("let TASKS", dateHelpersStart);
assert.notEqual(dateHelpersStart, -1);
assert.notEqual(dateHelpersEnd, -1);
const pulseSource = fs.readFileSync(path.join(__dirname, "..", "assets", "pulse.js"), "utf8");
const Pulse = require(path.join(__dirname, "..", "assets", "pulse.js"));
function installDateHelpers(context){
  vm.runInContext(pulseSource,context);
  vm.runInContext(source.slice(dateHelpersStart,dateHelpersEnd),context);
}
const sharedHelpers = () => block("function dialogShell(", "\nconst ACTION_UI=");
const plain = value => JSON.parse(JSON.stringify(value));
function block(start, end) {
  const offset = source.indexOf(start);
  assert.notEqual(offset, -1);
  const limit = source.indexOf(end, offset);
  assert.notEqual(limit, -1);
  return source.slice(offset, limit);
}

function installPowerHelpers(context){
  context.vmSkewSec = 0;
  vm.runInContext(block("function vmSkew(", "function vmLiveCard("), context);
  vm.runInContext(block("function localDmyHm(", "function briefHtml("), context);
}

function harness() {
  const filters = {};
  const elements = {
    q: {value: ""},
    stats: {innerHTML: ""},
    "o-hidedone": {checked: true, closest: () => ({classList: {remove() {}}})},
    "o-jira": {checked: false},
    "o-ws": {checked: false},
  };
  const tasks = [
    {id: "T-001", category: "development", status: "todo", priority: "high", cost_hours: 2},
    {id: "T-002", category: "planning", status: "todo", priority: "low", jira: "TEST-1"},
    {id: "T-003", category: "code-review", status: "blocked", priority: "high",
      reviews: [{author: "alice", review_status: "changes-requested"}]},
    {id: "T-004", category: "code-review", status: "done", priority: "low",
      reviews: [{author: "bob", review_status: "merged", merged: true}]},
    {id: "T-005", category: "misc", status: "cancelled", priority: "low"},
    {id: "T-006", category: "track", status: "todo", priority: "medium"},
    {id: "T-007", category: "testing", status: "in-progress", priority: "medium"},
  ];
  const context = vm.createContext({
    TASKS: tasks,
    window: {},
    checkedVals: group => filters[group] || [],
    document: {getElementById: id => elements[id]},
  });
  installDateHelpers(context);
  vm.runInContext(
    block("function prs(", "// ---- workspace alignment") +
    block("function applyFilters()", "function sortTasks(") +
    block("function renderStats()", "// ---- events ----"), context);
  const ids = () => Array.from(context.applyFilters(), task => task.id);
  return {context, filters, elements, tasks, ids};
}

function draftHarness(served=true) {
  const context=vm.createContext({
    SERVED: served, encodeURIComponent, window:{},
    JIRA_BASE: "https://jira.example/browse/",
    esc: value=>String(value).replaceAll("&","&amp;").replaceAll("<","&lt;")
      .replaceAll('"',"&quot;"),
    editorHtml: ()=>"",
    AI_USAGE: {}, ACTION_UI: {jobs:[]},
    wsRoster: ()=>[{slot:"review_01",label:"review_01",purpose:"review",target:"",status:{}}],
    wsTaskAllows: (workspace,task)=>workspace.purpose==="review"&&task.category==="code-review",
    wsHolder: ()=>null, wsUnknown: ()=>false,
  });
  installDateHelpers(context);
  vm.runInContext(block("function daysSince(", "// ---- workspace alignment")+
    block("function feature(", "// ---- build filter dropdowns")+
    block("function reviewDraftsHtml(", "function wireEditor(")+
    block("function taskHasOpenReview(", "function selectedVisibleTasks("), context);
  return context;
}

test("date display is fixed dd/mm/yyyy and date entry round-trips strictly to ISO", () => {
  const context=vm.createContext({window:{}});
  installDateHelpers(context);
  assert.equal(context.formatPortalDate("2026-10-28"),"28/10/2026");
  assert.equal(context.formatPortalDate("2026-10-28T13:45:00Z"),"28/10/2026 13:45:00Z");
  assert.equal(context.formatPortalDateInput("2026-10-28"),"28/10/2026");
  assert.equal(context.parsePortalDateInput("28/10/2026"),"2026-10-28");
  assert.equal(context.parsePortalDateInput("29/02/2024"),"2024-02-29");
  assert.equal(context.parsePortalDateInput("29/02/2026"),null);
  assert.equal(context.parsePortalDateInput("1/2/2026"),null);
  assert.equal(context.parsePortalDateInput(""),"");
});

test("review task renders one task-level report button with every reviewed head and earlier passes", () => {
  const context=draftHarness();
  const task={id:"T-001",created:"2026-10-01",updated:"2026-10-02T09:10:00Z",
    due:"2026-10-31",completed:"2026-10-03",
    review_drafts:[
      {id:"old",kind:"report",updated_at:"2026-10-27",heads:[{repo:"one",pr_number:1,head_sha:"a".repeat(40)}]},
      {id:"new",kind:"report",updated_at:"2026-10-28",heads:[
        {repo:"one",pr_number:1,head_sha:"b".repeat(40)},{repo:"two",pr_number:1,head_sha:"c".repeat(40)}]},
    ],
    reviews:[
      {repo:"one",pr_number:1,pr_url:"https://github.com/example/one/pull/1",drafts:[
        {id:"legacy",updated_at:"2026-10-20",head_sha:"d".repeat(40)}]},
      {repo:"two",pr_number:1,pr_url:"https://github.com/example/two/pull/1"},
  ]};
  const html=context.detailRow(task,8);
  assert.match(html,/class="btn review-draft-link" href="\/review-drafts\/T-001\/new"/);
  assert.equal((html.match(/Open review draft/g)||[]).length,1);
  assert.match(html,/one#1 <code>b{40}<\/code>, two#1 <code>c{40}<\/code>/);
  assert.match(html,/Earlier drafts \(2\)/);
  assert.match(html,/\/review-drafts\/T-001\/old/);
  assert.match(html,/Per-PR draft · Saved 20\/10\/2026 · one#1 <code>d{40}<\/code>/);
  assert.match(html,/Saved 28\/10\/2026/);
  assert.match(html,/Created:<\/b> 01\/10\/2026/);
  assert.match(html,/Updated:<\/b> 02\/10\/2026 09:10:00Z/);
  assert.match(html,/Due:<\/b> 31\/10\/2026/);
  assert.match(html,/Completed:<\/b> 03\/10\/2026/);
  assert.ok(html.indexOf("review-drafts")>html.lastIndexOf('class="pr"'));
  assert.equal(task.review_drafts[0].id,"old");
});

test("the expanded review lists its passes, newest first, with why each ran and what it found", () => {
  const context=draftHarness();
  const url="https://github.com/example/one/pull/1";
  const draft=(id,day,sha,pass,extra={})=>({id,kind:"report",updated_at:day,pass,
    heads:[{repo:"one",pr_number:1,pr_url:url,head_sha:sha.repeat(40)}],...extra});
  const task={id:"T-001",review_drafts:[
    draft("p1","2026-12-01","a",{n:1,of:3,kind:"review",why:"first review"},
      {findings:{counts:{blocker:1},verdicts:{[url]:"request-changes"}},
        posts:[{pr_url:url,event:"REQUEST_CHANGES",at:"2026-12-01T10:00:00Z"}]}),
    draft("p2","2026-12-05","b",{n:2,of:3,kind:"re-review",why:"new commits in one#1; author comments since the review"},
      {findings:{counts:{nit:2},verdicts:{[url]:"comment"}},instructions:"Focus on <locking>\nIgnore tests"}),
    draft("p3","2026-12-06","b",{n:3,of:3,kind:"revision",why:"your <feedback>"},
      {findings:{counts:{},verdicts:{[url]:"approve"}}}),
  ],reviews:[{repo:"one",pr_number:1,pr_url:url,drafts:[{id:"legacy",updated_at:"2026-10-20",head_sha:"d".repeat(40)}]}]};
  const html=context.reviewDraftsHtml(task);
  assert.match(html,/href="\/review-drafts\/T-001\/p3"[^>]*>Open review draft<\/a> <small>Pass 3 of 3 · revision: your &lt;feedback&gt; · Saved 06\/12\/2026/);
  assert.match(html,/<b>Review passes<\/b> <small>3, newest first<\/small>/);
  const items=html.split('<ul class="rv-pass-list">')[1].split("</ul>")[0].split("</li>").filter(Boolean);
  assert.equal(items.length,3);
  assert.match(items[0],/href="\/review-drafts\/T-001\/p3"[^>]*>Pass 3<\/a> <span class="badge rv-kind rv-kind-revision">revision<\/span> <small>06\/12\/2026 · your &lt;feedback&gt; · one#1 <code>b{40}<\/code><\/small>/);
  assert.match(items[0],/no findings<\/span> <span class="muted">· recommends<\/span> <b class="rv-verdict rv-verdict-approve">approve</);
  assert.match(items[1],/>Pass 2<\/a> <span class="badge rv-kind rv-kind-re-review">re-review<\/span> <small>05\/12\/2026 · new commits in one#1; author comments since the review · /);
  assert.match(items[1],/2 nit<\/span> <span class="muted">· recommends<\/span> <b class="rv-verdict rv-verdict-comment">comment</);
  assert.match(items[2],/>Pass 1<\/a> <span class="badge rv-kind rv-kind-review">review<\/span> <small>01\/12\/2026 · first review · one#1 <code>a{40}/);
  assert.match(items[2],/1 blocker<\/span>[^]*✓ posted request-changes</);
  // The instructions a pass was given are shown on that pass only.
  assert.match(items[1],/<div class="rv-pass-told"><b>Your instructions:<\/b> <span>Focus on &lt;locking&gt;\nIgnore tests<\/span><\/div>$/);
  assert.equal((html.match(/rv-pass-told/g)||[]).length,1);
  // Drafts from before passes existed stay under "Earlier drafts".
  assert.match(html,/Earlier drafts \(1\)[^]*Per-PR draft · Saved 20\/10\/2026/);

  // One pass needs no list; the static export names the passes without links.
  const single=context.reviewDraftsHtml({id:"T-002",review_drafts:[draft("only","2026-12-01","a",{n:1,of:1,kind:"review",why:"first review"})]});
  assert.doesNotMatch(single,/Review passes|Pass 1|rv-pass-told/);
  const told=context.reviewDraftsHtml({id:"T-002",review_drafts:[draft("only","2026-12-01","a",
    {n:1,of:1,kind:"review",why:"first review; your instructions"},{instructions:"Skip the docs"})]});
  assert.match(told,/<\/small><div class="rv-pass-told"><b>Your instructions:<\/b> <span>Skip the docs<\/span><\/div>/);
  const exported=draftHarness(false).reviewDraftsHtml(task);
  assert.match(exported,/<b class="rv-pass-n">Pass 2<\/b>/);
  assert.doesNotMatch(exported,/href=/);
});

test("combined reports are labelled and legacy-only tasks still get a button", () => {
  const html=draftHarness().reviewDraftsHtml({id:"T-002",
    review_drafts:[{id:"comb",kind:"combined",updated_at:"2026-11-15",heads:[]}],
    reviews:[{repo:"one",pr_number:2,drafts:[{id:"x",updated_at:"2026-10-01",head_sha:"e".repeat(40)}]}]});
  assert.match(html,/href="\/review-drafts\/T-002\/comb"[^]*Combined from per-PR drafts/);
  const legacyOnly=draftHarness().reviewDraftsHtml({id:"T-003",
    reviews:[{repo:"one",pr_number:2,drafts:[{id:"x",updated_at:"2026-10-01",head_sha:"e".repeat(40)}]}]});
  assert.match(legacyOnly,/Open review draft/);
});

test("static draft metadata avoids broken relative links and never embeds contents", () => {
  const context=draftHarness(false);
  const html=context.reviewDraftsHtml({id:"T-001",review_drafts:[
    {id:"one",updated_at:"2026-10-28",heads:[{repo:"r",pr_number:1,head_sha:"a".repeat(40)}],content:"PRIVATE BODY"},
  ]});
  assert.match(html,/open the served portal to read/);
  assert.doesNotMatch(html,/href=|PRIVATE BODY/);
  assert.equal(context.reviewDraftsHtml({id:"T-001"}),"");
});

test("draft metadata is escaped and URL segments are encoded", () => {
  const html=draftHarness().reviewDraftsHtml({id:'T-001" onmouseover="evil',review_drafts:[
    {id:"../bad",updated_at:"<script>",heads:[{repo:"<b>",pr_number:"<i>",head_sha:'"><img src=x>'}]},
  ]});
  assert.doesNotMatch(html,/<script>|<img|<b>|<i>|href="[^"]*" onmouseover/);
  assert.match(html,/%22/);
  assert.match(html,/\.\.%2Fbad/);
});

test("expanded task detail folds notes and the editor and carries the hidden-column metadata", () => {
  const context=draftHarness();
  const task={id:"T-009",title:"Do thing",jira:"TEST-9",cost_hours:3,workspace:"ws1",
    created:"2026-10-01",updated:"2026-10-02",
    notes:["2026-10-02: first pass","2026-10-03: second pass"]};
  const html=context.detailRow(task,7);
  assert.match(html,/<details class="task-notes"><summary>Notes <span class="muted">\(2\)<\/span><\/summary>/);
  assert.match(html,/<details class="task-edit-wrap"><summary>Edit task<\/summary>/);
  assert.match(html,/Jira:<\/b> <a href="https:\/\/jira\.example\/browse\/TEST-9"/);
  assert.match(html,/Est:<\/b> 3h/);
  assert.match(html,/WS:<\/b> ws1/);
  assert.match(html,/Worked:<\/b>/);
  // no description — the derived feature line stands in so context is never lost
  assert.match(html,/class="feature"/);
  // a task with a description shows it instead of the derived feature line
  const described=context.detailRow({...task,description:"Full description here.",notes:[]},7);
  assert.match(described,/<h4>Description<\/h4>Full description here\./);
  assert.doesNotMatch(described,/class="feature"|task-notes/);
  // static exports never render an edit disclosure
  assert.doesNotMatch(draftHarness(false).detailRow(task,7),/task-edit-wrap/);
});

test("task rows are single-line with an expand caret and lean default columns", () => {
  assert.match(source,/class="task-toggle" aria-expanded="false"/);
  assert.doesNotMatch(source,/class="feature">\$\{esc\(feature\(t\)\)\}<\/div><\/td>/);
  assert.match(source,/\{key:"cost",\s+label:"Est",\s+on:false\}/);
  assert.match(source,/\{key:"jira",\s+label:"Jira",\s+on:false\}/);
  assert.match(source,/\{key:"worked",\s+label:"Worked",\s+on:false\}/);
  assert.match(source,/\{key:"category",label:"Category",\s+on:true\}/);
  assert.match(source,/\{key:"age",\s+label:"Age",\s+on:true\}/);
  // the row click flips the caret glyph and its accessible expanded state
  assert.match(source,/toggle\.setAttribute\("aria-expanded",String\(show\)\)/);
  assert.match(source,/toggle\.textContent=show\?"\\u25be":"\\u25b8"/);
});

test("Tasks lists every category except reviews and preserves hide-finished default", () => {
  const {ids, elements} = harness();
  assert.deepEqual(ids(), ["T-001", "T-002", "T-006", "T-007"]);
  assert.match(source, /taskLabel\.lastChild\.textContent=" Open only"/);
  elements["o-hidedone"].checked = false;
  assert.deepEqual(ids(), ["T-001", "T-002", "T-005", "T-006", "T-007"]);
});

test("VM open-only shows running jobs without changing the saved job list", () => {
  const jobs = [
    {id: "running-1", target: "vm1", status: "running"},
    {id: "passed-1", target: "vm1", status: "passed"},
    {id: "failed-1", target: "vm2", status: "failed"},
  ];
  const elements = {
    "vm-openonly": {checked: true},
    "vm-livefirst": {checked: true},
  };
  const context = vm.createContext({
    VMLOG: {jobs}, vmTargets: [], vmSources: [],
    document: {getElementById: id => elements[id]},
  });
  vm.runInContext(block("function vmJobs()", "// The elapsed figure"), context);
  assert.deepEqual(Array.from(context.vmJobs(), job => job.id), ["running-1"]);
  elements["vm-openonly"].checked = false;
  assert.deepEqual(Array.from(context.vmJobs(), job => job.id), ["running-1", "passed-1", "failed-1"]);
  jobs[2].source = "pilot-local";
  context.vmSources = ["pilot-local"];
  assert.deepEqual(Array.from(context.vmJobs(), job => job.id), ["failed-1"]);
  context.vmSources = ["delegated"];
  assert.deepEqual(Array.from(context.vmJobs(), job => job.id), ["running-1", "passed-1"]);
  delete jobs[2].source;
  assert.equal(jobs.length, 3);
  assert.match(source, /makeOpenOnly\("vm-openonly"\)/);
  assert.match(source, /id="vm-count"/);
});

test("machine rows offer stop only for a running job that still owns its slot", () => {
  const context = vm.createContext({esc: s => String(s)});
  vm.runInContext(block("function vmIsPilot(", "async function vmCancel("), context);
  const row = {id: "j1", status: "running", pid: 7, kind: "build", tag: "ws", ws_label: "one/fw", target: "lab1"};
  assert.match(context.vmCancelButton(row), /class="vm-cancel" data-id="j1" data-label="build one\/fw on lab1"/);
  for (const off of [{status: "passed"}, {owns_slot: false}, {pid: null}, {kind: "mirror"}])
    assert.equal(context.vmCancelButton({...row, ...off}), "", JSON.stringify(off));
  assert.match(source, /cancelled:"stopped from the portal/);
  const pj = {id: "pj:L:t", source: "pilot-local", status: "running", kind: "job", tag: "t",
              target: "srv12", cancellable: true, stop_refusal: "", stale: false};
  assert.match(context.vmCancelButton(pj), /data-pilot="1" data-id="pj:L:t"/);
  assert.equal(context.vmCancelButton({...pj, status: "passed"}), "");
  assert.match(context.vmCancelButton({...pj, cancellable: false, stop_refusal: "flashing"}),
               /disabled title="flashing"/);
  assert.match(context.vmCancelButton({...pj, cancellable: false, stale: true}), /disabled title="The BMC reading is unverified/);
});

function machineMenuHarness() {
  const context = vm.createContext({
    SERVED: true, URL,
    prefs: {vmHidden: [], vmPanelsHidden: [], machineTarget: ""},
    esc: s => String(s ?? "").replace(/[&<>"]/g, c =>
      ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c])),
    VMLOG: {target_state: [], machines: [], terminal_targets: ["vm", "other", "desk"], live: {}},
    setTimeout: () => 0, clearTimeout: () => {},
    vmTimersSync: () => {},
    fetch: async () => ({ok: true, json: async () => ({logins: {}})}),
  });
  installPowerHelpers(context);
  vm.runInContext(block("function vmStale(", "function vmTargetStrip("), context);
  vm.runInContext(block("function vmTargetStrip(", "// State of the persistent"), context);
  vm.runInContext(block("function vmLiveBadge(", "async function vmPower("), context);
  vm.runInContext(block("const VMSSO=", "async function vmSetMain("), context);
  return context;
}

test("SAT card shows mapped ownership, cards and firmware telemetry with escaped values", () => {
  const context = machineMenuHarness();
  context.snapshot = {
    target: "desk", setup: "<setup>", requested_at: "2026-01-02T03:04:05Z",
    device: {ok: true, data: {state: "alloc-in-use", cards_count: 2,
      current: {assignee: ['<img src=x onerror="bad">'], end: Math.floor(Date.now()/1000)+3600}}},
    cards: {ok: true, data: [{name: "<card>", serial: '"serial"', type: "Modular"}]},
    firmware: {ok: true, data: {oam_a1: {versions: [{version: "<v1>", build: "build-1",
      parts: [{board: "board-a", label: "OAM0"}, {board: "board-a", label: "OAM1"}]}],
      not_available: ["OAM2"]}}},
  };
  vm.runInContext('VM_SAT.set("desk",{status:"ready",data:snapshot})', context);
  const html = context.vmSatContent("desk");
  assert.match(html, /Owner<\/dt>.*&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.match(html, /&lt;card&gt;.*&quot;serial&quot;.*Modular/);
  assert.match(html, /host inventory reports 2; details may be incomplete/);
  assert.match(html, /<h4>OAM A1<\/h4>.*Version<\/dt><dd>&lt;v1&gt;/s);
  assert.match(html, /Build<\/dt><dd>build-1/);
  assert.match(html, /Parts<\/dt><dd>OAM0, OAM1/);
  assert.match(html, /Board<\/dt><dd>board-a/);
  assert.match(html, /OAM A1 \u00b7 not available.*OAM2/);
  assert.doesNotMatch(html, /\[object Object\]/);
  assert.match(html, /snapshot only; refresh before use/);
  assert.match(html, /telemetry, not a hardware read/);
  assert.doesNotMatch(html, /<img|<card>|<v1>/);
});

test("SAT ownership and partial failures never imply a machine is free", () => {
  const context = machineMenuHarness();
  const owner = current => context.vmSatOwner({ok: true, data: {current, state: "alloc-available"}});
  assert.match(owner(null), /No current allocation reported.*availability unverified/);
  assert.match(context.vmSatOwner({ok: true, data: {}}), /Unknown.*did not report/);
  assert.match(owner({assignee: []}), /Unknown.*no valid assignees/);
  assert.match(owner({assignee: ["someone"], end: 1}), /allocation ended; ownership unverified/);
  assert.match(context.vmSatOwner({ok: false, error: "HTTP 403"}), /Unknown: HTTP 403/);
  assert.match(context.vmSatCards({ok: false, error: "cards denied"}, {ok: false}), /Unavailable: cards denied/);
  assert.match(context.vmSatFirmware({ok: false, error: "TLS failed"}), /Unavailable: TLS failed/);
  assert.match(context.vmSatFirmware({ok: true, data: {new_schema: "<unknown>"}}),
    /format is unrecognized.*&lt;unknown&gt;/s);
});

test("SAT card loads asynchronously once per selected machine and supports explicit refresh", async () => {
  const context = machineMenuHarness(), requests = [];
  const slot = {dataset: {target: "desk"}, innerHTML: "", querySelector: () => null};
  context.document = {getElementById: id => id === "vm-sat" ? slot : null};
  context.activeSection = "vm";
  let release;
  context.fetch = (url, options) => {
    requests.push({url, options});
    return new Promise(resolve => { release = resolve; });
  };
  const box = {querySelector: selector => selector === "#vm-sat" ? slot : null};
  context.vmSatBind(box);
  context.vmSatBind(box);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/vm-sat?target=desk");
  assert.equal(requests[0].options.cache, "no-store");
  assert.match(slot.innerHTML, /Loading SAT details/);
  release({ok: false, status: 503, json: async () => ({error: "no SAT setup mapped"})});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(slot.innerHTML, /no SAT setup mapped.*ownership unverified/);
  context.vmSatBind(box);
  assert.equal(requests.length, 1);
  const refresh = context.vmSatLoad("desk");
  assert.equal(requests.length, 2);
  release({ok: false, status: 503, json: async () => ({error: "token not found"})});
  await refresh;
  assert.match(slot.innerHTML, /token not found.*ownership unverified/);
});

test("SAT refresh does not paint a different selected machine or survive a target edit", async () => {
  const context = machineMenuHarness();
  const slot = {dataset: {target: "desk"}, innerHTML: "", querySelector: () => null};
  const note = {textContent: ""};
  context.document = {getElementById: id => id === "vm-sat" ? slot : note};
  context.vmAdoptPayload = () => {};
  context.renderVmlog = () => {};
  context.buildSections = () => {};
  vm.runInContext(block("async function vmTargetPost(", "async function vmRemoveTarget("), context);
  let release;
  context.fetch = url => url === "/api/vm-target"
    ? Promise.resolve({ok: true, json: async () => ({targets: [], message: "Saved"})})
    : new Promise(resolve => { release = resolve; });
  const pending = context.vmSatLoad("desk");
  slot.dataset.target = "other";
  slot.innerHTML = "Other machine";
  await context.vmTargetPost({action: "edit", name: "desk"});
  release({ok: true, json: async () => ({target: "desk", device: {}, cards: {}, firmware: {}})});
  await pending;
  assert.equal(slot.innerHTML, "Other machine");
  assert.equal(vm.runInContext('VM_SAT.has("desk")', context), false);
});

test("SAT details stay read-only in static exports and do not appear on VM targets", async () => {
  const context = machineMenuHarness();
  let requested = false;
  context.fetch = async () => { requested = true; };
  context.SERVED = false;
  assert.match(context.vmSatMarkup("desk"), /Live SAT details require the served portal/);
  assert.doesNotMatch(context.vmSatMarkup("desk"), /vm-sat-refresh/);
  await context.vmSatLoad("desk");
  assert.equal(requested, false);
  context.SERVED = true;
  context.VMLOG.target_state = [{name: "vm-gone", instance: "i-gone", kind: "vm"}];
  assert.doesNotMatch(context.vmTargetStrip(), /id="vm-sat"/);
  context.VMLOG.target_state = [{name: "desk", kind: "remote"}];
  assert.match(context.vmTargetStrip(), /id="vm-sat"/);
});

test("SAT column folds to its header and keeps the fold across repaints", () => {
  const context = machineMenuHarness();
  context.VMLOG.target_state = [{name: "desk", kind: "remote"}];
  vm.runInContext('VM_SAT.set("desk",{status:"error",error:"down"})', context);
  assert.match(context.vmTargetStrip(), /class="vm-mc-split"><div class="vm-mc-main">.*id="vm-sat"/s);
  assert.match(context.vmSatContent("desk"), /vm-sat-fold" aria-expanded="true".*SAT unavailable: down/s);
  const handlers = {}, classes = new Set();
  const button = cls => ({addEventListener: (_, fn) => { handlers[cls] = fn; }, focus() {}});
  const split = {classList: {toggle: (c, on) => on ? classes.add(c) : classes.delete(c)}};
  const slot = {dataset: {target: "desk"}, innerHTML: "", parentElement: split,
    querySelector: sel => button(sel)};
  context.document = {getElementById: id => id === "vm-sat" ? slot : null};
  context.savePrefs = patch => Object.assign(context.prefs, patch);
  context.vmSatBindSlot(slot);
  handlers[".vm-sat-fold"]();
  assert.ok(classes.has("sat-folded"));
  assert.match(slot.innerHTML, /aria-expanded="false"/);
  assert.doesNotMatch(slot.innerHTML, /SAT unavailable/);
  assert.match(context.vmTargetStrip(), /vm-mc-split sat-folded/);
  handlers[".vm-sat-fold"]();
  assert.ok(!classes.has("sat-folded"));
  assert.match(slot.innerHTML, /SAT unavailable: down/);
});

test("SSO login is offered on tracked targets and disabled on a stopped VM", () => {
  const context = machineMenuHarness();
  const running = context.vmMachine({name: "Main", id: "i-main", type: "m7i", state: "running", target: "vm", main: true});
  assert.match(running, /<option value="sso">SSO login<\/option>/);
  const stopped = context.vmMachine({name: "Other", id: "i-other", type: "m7i", state: "stopped", target: "other"});
  assert.match(stopped, /<option value="sso" disabled>SSO login \(VM stopped\)<\/option>/);
  const untracked = context.vmMachine({name: "Loose", id: "i-loose", type: "m7i", state: "running", target: ""});
  assert.doesNotMatch(untracked, /value="sso"/);
  context.VMLOG.target_state = [{name: "desk", instance: ""}];
  assert.match(context.vmTargetStrip(), /<option value="sso">SSO login<\/option>/);
  context.SERVED = false;
  assert.match(context.vmActions("desk"), /<option value="sso" disabled>/);
});

test("SSO card status shows code and only opens AWS SSO links", () => {
  const context = machineMenuHarness();
  assert.equal(context.vmSsoOk("https://elmnt.awsapps.com/start/#/device?user_code=ABCD-EFGH"), true);
  assert.equal(context.vmSsoOk("https://device.sso.eu-central-1.amazonaws.com/?user_code=ABCD-EFGH"), true);
  assert.equal(context.vmSsoOk("https://eu-west-1.signin.aws/platform/authorize?request_uri=synthetic"), true);
  for(const bad of ["http://elmnt.awsapps.com/start", "https://evil.com/?x=.awsapps.com",
                    "https://elmnt.awsapps.com.evil.com/", "javascript:alert(1)", "https://u@elmnt.awsapps.com/",
                    "http://eu-west-1.signin.aws/platform/authorize",
                    "https://eu-west-1.signin.aws.evil.com/platform/authorize",
                    "https://evil.signin.aws/platform/authorize", "https://eu-west-1.signin.aws/other",
                    "https://eu-west-1.signin.aws/platform/authorize/extra",
                    "https://u@eu-west-1.signin.aws/platform/authorize",
                    "https://eu-west-1.signin.aws:8443/platform/authorize",
                    "https://eu-west-1.signin.aws:bad/platform/authorize"])
    assert.equal(context.vmSsoOk(bad), false, bad);
  vm.runInContext("VMSSO", context).logins.vm = {target: "vm", state: "waiting", message: "Waiting", code: "ABCD-EFGH",
                             url: "https://elmnt.awsapps.com/start/#/device?user_code=ABCD-EFGH"};
  const html = context.vmSsoHtml("vm");
  assert.match(html, /ABCD-EFGH/);
  assert.match(html, /href="https:\/\/elmnt\.awsapps\.com\/start/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /class="vm-sso-cancel btn" data-target="vm"/);
  vm.runInContext("VMSSO", context).logins.vm.url = "https://evil.example/";
  assert.doesNotMatch(context.vmSsoHtml("vm"), /evil|href=/);
  vm.runInContext("VMSSO", context).logins.desk = {target: "desk", state: "done", message: "Logged in"};
  context.VMLOG.target_state = [{name: "desk", instance: ""}];
  assert.match(context.vmSsoHtml("desk"), /share one home/);
  assert.doesNotMatch(context.vmSsoHtml("desk"), /Cancel/);
  assert.equal(context.vmSsoHtml("nobody"), "");
});

test("SSO pop-up is pointed at the safe link or closed on failure", () => {
  const context = machineMenuHarness();
  context.document = {querySelectorAll: () => []};
  context.setTimeout = () => 1; context.clearTimeout = () => {};
  const win = () => ({closed: false, opener: {}, replaced: null, shut: false,
    location: {replace(u) { win.last.replaced = u; }}, close() { this.shut = true; }});
  let w = win.last = win();
  vm.runInContext("VMSSO", context).wins.vm = w;
  context.vmSsoAdopt({vm: {state: "starting"}});
  assert.equal(w.replaced, null);
  assert.ok(vm.runInContext("VMSSO", context).wins.vm);
  context.vmSsoAdopt({vm: {state: "waiting", url: "https://evil.example/"}});
  assert.equal(w.replaced, null);
  context.vmSsoAdopt({vm: {state: "waiting", url: "https://elmnt.awsapps.com/start/#/device"}});
  assert.equal(w.replaced, "https://elmnt.awsapps.com/start/#/device");
  assert.equal(w.opener, null);
  assert.equal(vm.runInContext("VMSSO", context).wins.vm, undefined);
  w = win.last = win();
  vm.runInContext("VMSSO", context).wins.vm = w;
  const signin = "https://eu-west-1.signin.aws/platform/authorize?request_uri=synthetic";
  context.vmSsoAdopt({vm: {state: "waiting", url: signin}});
  assert.equal(w.replaced, signin);
  assert.equal(w.opener, null);
  assert.equal(vm.runInContext("VMSSO", context).wins.vm, undefined);
  w = win.last = win();
  vm.runInContext("VMSSO", context).wins.desk = w;
  context.vmSsoAdopt({desk: {state: "failed", message: "VM is stopped"}});
  assert.equal(w.shut, true);
  assert.equal(vm.runInContext("VMSSO", context).wins.desk, undefined);
});

test("native machine action menus retain quick controls and protect the main target", () => {
  const context = machineMenuHarness();
  const main = {name: "Main", id: "i-main", type: "m7i", state: "running", target: "vm", main: true};
  const other = {name: "Other", id: "i-other", type: "m7i", state: "stopped", target: "other"};
  const mainHtml = context.vmMachine(main);
  const mainMenu = mainHtml.match(/<select class="vm-actions"[^]*?<\/select>/)[0];
  assert.match(mainMenu, /aria-label="Actions for vm"/);
  assert.match(mainMenu, /<option value="provision">Provision<\/option>/);
  assert.doesNotMatch(mainMenu, /value="main"|value="remove"|value="bmc"|<button/);
  assert.match(mainMenu, /<option value="edit">Edit details(\u2026|…)<\/option>/);
  const mainQuick = mainHtml.replace(mainMenu, "");
  assert.match(mainQuick, /class="vm-term" data-target="vm"/);
  assert.match(mainQuick, /class="vm-trf" data-target="vm"/);
  assert.match(mainQuick, /class="vm-pw stop"/);

  const otherHtml = context.vmMachine(other);
  const otherMenu = otherHtml.match(/<select class="vm-actions"[^]*?<\/select>/)[0];
  assert.match(otherMenu, /value="provision"/);
  assert.match(otherMenu, /value="main"/);
  assert.match(otherMenu, /value="edit"/);
  assert.doesNotMatch(otherMenu, /value="remove"/);
  const otherQuick = otherHtml.replace(otherMenu, "");
  assert.match(otherQuick, /class="vm-term" data-target="other" disabled/);
  assert.match(otherQuick, /class="vm-pw start"/);
  assert.match(context.vmMachine({...other, state: "pending"}), /class="vm-pw start"[^>]* disabled/);

  const unbound = context.vmMachine({...other, target: ""});
  assert.match(unbound, /value="main"/);
  assert.match(unbound, /value="add"/);
  assert.doesNotMatch(unbound, /value="provision"|value="remove"|value="edit"/);
  assert.match(mainHtml, /<option value="">\u22ef<\/option>|<option value="">⋯<\/option>/);
  assert.match(mainHtml, /class="vm-fold" data-vm-fold="i-main" aria-expanded="true" aria-label="Collapse Main"/);
  assert.match(mainHtml, /<dt>Instance<\/dt><dd>i-main · m7i<\/dd>/);
  context.SERVED = false;
  assert.match(context.vmMachine(main), /<select class="vm-actions"[^>]* disabled>/);
  assert.match(context.vmMachine(main), /<option value="provision" disabled>/);
  assert.doesNotMatch(context.vmMachine(main), /value="hide"/);
  context.prefs.vmHidden = ["i-main"];
  const folded = context.vmMachine(main);
  assert.match(folded, /class="vm-card main folded"/);
  assert.match(folded, /aria-expanded="false" aria-label="Expand Main"/);
  assert.doesNotMatch(folded, /vm-actions|vm-kv|vm-pw/);
});

test("lab targets offer native menus and escape labels", () => {
  const context = machineMenuHarness();
  context.VMLOG.machines = [{id: "i-main"}];
  context.VMLOG.target_state = [
    {name: "vm", instance: "i-main"},
    {name: "desk", instance: ""},
    {name: "retired", instance: "i-gone"},
  ];
  const html = context.vmTargetStrip();
  const menus = Array.from(html.matchAll(/<select class="vm-actions"[^]*?<\/select>/g), m => m[0]);
  assert.equal(menus.length, 1);
  assert.match(menus[0], /data-target="desk"/);
  assert.match(menus[0], /value="provision"/);
  assert.match(menus[0], /value="edit"/);
  assert.doesNotMatch(menus[0], /value="remove"|value="bmc"/);
  assert.match(html, /<option value="retired">retired \(VM target\)<\/option>/);
  assert.doesNotMatch(menus.join(""), /<button/);
  assert.match(html, /class="vm-trf" data-target="desk"/);
  assert.doesNotMatch(html, /<b>vm<\/b>/);
  const escaped = context.vmActions('a"<&');
  assert.match(escaped, /data-target="a&quot;&lt;&amp;"/);
  assert.match(escaped, /aria-label="Actions for a&quot;&lt;&amp;"/);
  context.prefs.machineTarget = "retired";
  const selected = context.vmTargetStrip();
  assert.match(selected, /<option value="retired" selected>/);
  assert.match(selected, /class="vm-actions"[^>]*data-target="retired"/);
  assert.doesNotMatch(selected, /class="vm-actions"[^>]*data-target="desk"/);
  context.prefs.machineTarget = "no-longer-registered";
  assert.match(context.vmTargetStrip(), /<option value="desk" selected>/);
});

test("terminal buttons carry a launcher menu with the exact pane spec", () => {
  const context = machineMenuHarness();
  context.VMLOG.target_state = [{name: "desk", instance: "", bmc: "bmc-desk"}];
  const html = context.vmTargetStrip();
  const specs = [...html.matchAll(/class="term-more"[^>]*data-term="([^"]*)"/g)]
    .map(m => JSON.parse(m[1].replace(/&quot;/g, '"')));
  assert.deepEqual(specs, [{kind: "shell", target: "desk"}, {kind: "bmc", target: "desk"}]);
  assert.doesNotMatch(context.vmMachine({name: "Other", id: "i-o", type: "m7i", state: "stopped", target: "other"}),
                      /term-more/);
  context.SERVED = false;
  assert.doesNotMatch(context.vmTargetStrip(), /term-more/);
});

test("lab machine cards offer a BMC terminal and Edit details; VMs have no BMC", () => {
  const context = machineMenuHarness();
  context.VMLOG.target_state = [{name: "desk", instance: "", bmc: "bmc-sa-els23-csr"}];
  const html = context.vmTargetStrip();
  assert.match(html, /<button class="vm-bmc" data-target="desk" title="[^"]*bmc-sa-els23-csr[^"]*">&gt;_ BMC<\/button>/);
  assert.match(html, /<dt>BMC<\/dt><dd>bmc-sa-els23-csr<\/dd>/);
  assert.match(html, /<option value="edit">Edit details(\u2026|…)<\/option>/);
  context.VMLOG.target_state = [{name: "desk", instance: ""}];
  const none = context.vmTargetStrip();
  assert.match(none, /class="vm-bmc" data-target="desk" disabled title="No BMC set[^"]*Edit details/);
  assert.doesNotMatch(none, /<dt>BMC/);
  context.VMLOG.target_state = [{name: "vm-old", instance: "i-gone"}];
  const vmTarget = context.vmTargetStrip();
  assert.doesNotMatch(vmTarget, /vm-bmc|value="bmc"/);
  assert.doesNotMatch(context.vmMachine({name: "Main", id: "i-main", type: "m7i", state: "running", target: "vm", main: true}),
                      /vm-bmc|value="bmc"/);
  const opened = [];
  context.termOpen = (spec, name) => opened.push([spec, name]);
  const btn = {dataset: {target: "desk"}, addEventListener(e, cb) { this.click = cb; }};
  context.vmBindTerms({querySelectorAll: sel => sel === ".vm-bmc" ? [btn] : []});
  btn.click();
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [[{kind: "bmc", target: "desk"}, "bmc-desk"]]);
});

function editDialogHarness(target){
  const context = machineMenuHarness();
  vm.runInContext(block("async function vmRemoveTarget(", "function vmAddDialog("), context);
  context.VMLOG.target_state = [target];
  const handlers = {}, fields = {}, posts = [];
  const node = sel => (handlers[sel] ??= {disabled: false, textContent: "",
    addEventListener(ev, cb) { this["on" + ev] = cb; }});
  const dialog = {
    className: "", innerHTML: "", open: false, setAttribute() {},
    addEventListener(ev, cb) { this["on" + ev] = cb; },
    querySelector: sel => node(sel),
    showModal() { this.open = true; }, close() { this.open = false; this.onclose?.(); }, remove() {},
  };
  context.document = {activeElement: null, body: {appendChild() {}}, createElement: () => dialog,
                      getElementById: () => ({textContent: ""})};
  context.vmTargetPost = async body => { posts.push(body); return {}; };
  const form = {querySelector: sel => node(sel), elements: {namedItem: n => ({value: fields[n] ?? ""})}};
  context.vmEditDialog(target.name);
  const submit = () => dialog.querySelector("form").onsubmit({preventDefault() {}, target: form});
  return {context, dialog, fields, posts, submit, node};
}

test("Edit details shows every registry field, locks name/kind and sends only real edits", async () => {
  const h = editDialogHarness({name: "desk", kind: "remote", instance: "", login: "me", host: "desk.lab", bmc: "bmc-old"});
  const html = h.dialog.innerHTML;
  assert.match(html, /name="name" value="desk" readonly/);
  assert.match(html, /name="kind" value="SSH machine" readonly/);
  assert.match(html, /name="address" required value="desk.lab"/);
  assert.match(html, /name="login" required[^>]*value="me"/);
  assert.match(html, /name="bmc" value="bmc-old"/);
  assert.match(html, /class="btn danger vm-edit-delete" title=/);
  Object.assign(h.fields, {login: "me", address: "desk.lab", bmc: "bmc-old"});
  await h.submit();
  assert.equal(h.posts.length, 0);
  assert.equal(h.dialog.open, false);
  const h2 = editDialogHarness({name: "desk", kind: "remote", instance: "", login: "me", host: "desk.lab", bmc: "bmc-old"});
  Object.assign(h2.fields, {login: " you ", address: "desk2.lab", bmc: ""});
  await h2.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(h2.posts)),
    [{action: "edit", name: "desk", login: "you", address: "desk2.lab", bmc: ""}]);
  assert.equal(h2.dialog.open, false);
  const h3 = editDialogHarness({name: "desk", kind: "remote", instance: "", login: "me", host: "desk.lab", bmc: ""});
  h3.context.vmTargetPost = async () => { throw new Error("bad host"); };
  Object.assign(h3.fields, {login: "me", address: "x", bmc: ""});
  await h3.submit();
  assert.equal(h3.node(".ws-modal-msg").textContent, "bad host");
  assert.equal(h3.dialog.open, true);
});

test("Edit details on VMs edits the instance, has no BMC and protects the Main VM", async () => {
  const h = editDialogHarness({name: "vm", kind: "vm", instance: "i-0123456789", login: "me", host: "i-0123456789", bmc: ""});
  assert.match(h.dialog.innerHTML, /EC2 instance ID<input name="address" required value="i-0123456789"/);
  assert.doesNotMatch(h.dialog.innerHTML, /name="bmc"/);
  assert.match(h.dialog.innerHTML, /vm-edit-delete" disabled title="Switch the Main VM/);
  Object.assign(h.fields, {login: "", address: "i-0123456789"});
  await h.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(h.posts)), [{action: "edit", name: "vm", login: "", address: "i-0123456789"}]);
  const d = editDialogHarness({name: "desk", kind: "remote", instance: "", login: "me", host: "h", bmc: ""});
  d.context.confirm = () => true;
  await d.node(".vm-edit-delete").onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(d.posts)), [{action: "remove", name: "desk"}]);
  assert.equal(d.dialog.open, false);
});

test("native menu dispatch resets selection and does nothing in static mode", () => {
  const context = machineMenuHarness();
  const calls = [];
  const select = {
    value: "", dataset: {target: "desk", id: "i-other"},
    addEventListener(event, callback) { assert.equal(event, "change"); this.change = callback; },
  };
  context.vmProvision = target => calls.push(["provision", target]);
  context.vmSetMain = id => calls.push(["main", id]);
  context.vmAddDialog = id => calls.push(["add", id]);
  context.vmSsoStart = target => calls.push(["sso", target]);
  context.vmEditDialog = target => calls.push(["edit", target]);
  context.vmBindActions({querySelectorAll: sel => sel === ".vm-actions" ? [select] : []});
  for(const action of ["provision", "main", "add", "sso", "edit", ""]){
    select.value = action;
    select.change();
    assert.equal(select.value, "");
  }
  assert.deepEqual(calls, [["provision", "desk"], ["main", "i-other"], ["add", "i-other"], ["sso", "desk"], ["edit", "desk"]]);
  context.SERVED = false;
  select.value = "provision";
  select.change();
  assert.equal(calls.length, 5);
  assert.equal(select.value, "");
});

test("machine rendering binds action menus with or without EC2 cards", () => {
  const context = machineMenuHarness(), calls = [];
  const menu = {
    dataset: {target: "other", id: "i-other"}, value: "", events: {},
    addEventListener(event, callback) { this.events[event] = callback; },
  };
  const box = {
    innerHTML: "",
    querySelector: () => ({addEventListener() {}, focus() {}}),
    querySelectorAll(selector) {
      return selector === ".vm-actions" ? [menu] : [];
    },
  };
  context.document = {getElementById: () => box};
  context.SERVED = true;
  context.confirm = () => true;
  context.vmProvision = target => calls.push({target});
  context.vmSetMain = id => calls.push({main: id});
  context.gfDash = () => "";
  context.VMLOG.machines = [
    {name: "Other", id: "i-other", type: "test", state: "running", target: "other"},
  ];
  context.VMLOG.target_state = [{name: "other", instance: "i-other"}];
  context.renderVmMachines();
  assert.match(box.innerHTML, /data-target="other" data-id="i-other"/);
  menu.value = "provision";
  menu.events.change();
  menu.value = "main";
  menu.events.change();
  assert.equal(calls[0].target, "other");
  assert.equal(calls[1].main, "i-other");
  context.renderVmMachines();
  assert.match(box.innerHTML, /<select class="vm-actions" title="More actions"/);

  context.VMLOG.machines = [];
  context.VMLOG.target_state = [{name: "desk", instance: ""}];
  menu.dataset.target = "desk";
  context.renderVmMachines();
  assert.match(box.innerHTML, /data-target="desk"/);
  menu.value = "provision";
  menu.events.change();
  assert.equal(calls[2].target, "desk");
});

test("provision still requires confirmation and is unavailable in static mode", () => {
  const context = machineMenuHarness();
  const note = {textContent: ""}, calls = [], prompts = [];
  let approved = false;
  context.SERVED = true;
  context.document = {getElementById: () => note};
  context.confirm = message => { prompts.push(message); return approved; };
  context.termOpen = (spec, name) => calls.push({spec, name});
  context.vmProvision("desk");
  assert.equal(calls.length, 0);
  assert.match(prompts[0], /stopped VM is started first/);
  approved = true;
  context.vmProvision("desk");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].spec.kind, "provision");
  assert.equal(calls[0].spec.target, "desk");
  assert.equal(calls[0].name, "prov-desk");
  context.SERVED = false;
  context.vmProvision("desk");
  assert.equal(calls.length, 1);
  assert.equal(prompts.length, 2);
  assert.equal(note.textContent, "Serve the portal to provision");
});

test("card fold arrows and the machine selector retain preferences across renders", () => {
  const context = machineMenuHarness();
  const control = dataset => ({dataset, events: {}, focus() { this.focused = true; },
    addEventListener(event, callback) { this.events[event] = callback; }});
  const folds = {}, picker = control({});
  const fold = key => (folds[key] ||= control({vmFold: key}));
  const box = {
    innerHTML: "",
    querySelector: selector => {
      const m = selector.match(/data-vm-fold="([^"]+)"/);
      if(m) return fold(m[1]);
      return selector === "#vm-machine-pick" && /id="vm-machine-pick"/.test(box.innerHTML) ? picker : null;
    },
    querySelectorAll: selector => selector === "[data-vm-fold]"
      ? Array.from(box.innerHTML.matchAll(/data-vm-fold="([^"]+)"/g), m => fold(m[1])) : [],
  };
  context.document = {getElementById: () => box};
  context.gfDash = () => "";
  context.savePrefs = changes => Object.assign(context.prefs, changes);
  context.VMLOG.machines = [
    {id:"i-11111111",name:"One",state:"running"},
    {id:"i-22222222",name:"Two",state:"stopped"},
  ];
  context.VMLOG.target_state = [{name:"desk-a"},{name:"desk-b",error:"SSH refused"}];
  context.VMLOG.terminal_targets = ["desk-a", "desk-b"];
  context.prefs.vmHidden = ["i-11111111"];
  context.renderVmMachines();
  assert.equal((box.innerHTML.match(/<article class="vm-card/g)||[]).length, 3);
  assert.equal((box.innerHTML.match(/<article class="vm-card folded"/g)||[]).length, 1);
  assert.doesNotMatch(box.innerHTML, /Hidden VMs|vm-restore|data-vm-panel/);
  assert.match(box.innerHTML, /<select id="vm-machine-pick" class="vm-pick"/);
  assert.match(box.innerHTML, /<option value="desk-a" selected>/);
  picker.events.change({target:{value:"desk-b"}});
  assert.equal(context.prefs.machineTarget, "desk-b");
  assert.match(box.innerHTML, /SSH refused/);
  assert.match(box.innerHTML, /class="vm-term" data-target="desk-b"/);
  fold("i-11111111").events.click();
  assert.deepEqual([...context.prefs.vmHidden], []);
  assert.equal(fold("i-11111111").focused, true);
  fold("i-22222222").events.click();
  assert.deepEqual([...context.prefs.vmHidden], ["i-22222222"]);
  fold("machine-card").events.click();
  assert.deepEqual([...context.prefs.vmPanelsHidden], ["machine-card"]);
  assert.doesNotMatch(box.innerHTML, /SSH refused/);
  fold("vms").events.click();
  fold("machines").events.click();
  assert.deepEqual([...context.prefs.vmPanelsHidden], ["machine-card", "vms", "machines"]);
  assert.doesNotMatch(box.innerHTML, /<article class="vm-card/);
  assert.match(box.innerHTML, /data-vm-fold="vms" aria-expanded="false"/);
  context.VMLOG.target_state = [{name:"desk-a"}];
  context.prefs.vmPanelsHidden = [];
  context.renderVmMachines();
  assert.doesNotMatch(box.innerHTML, /vm-machine-pick/);
  assert.match(box.innerHTML, /<h4>desk-a<\/h4>/);
});

test("set as main still requires confirmation and sends the selected instance", async () => {
  const context = machineMenuHarness();
  const note = {textContent: ""}, button = {disabled: false, textContent: ""}, requests = [];
  let approved = false;
  context.SERVED = true;
  context.document = {getElementById: () => note, querySelectorAll: () => [button]};
  context.confirm = () => approved;
  context.fetch = async (url, options) => {
    requests.push({url, options});
    return {ok: true, json: async () => ({machines: [], jobs: []})};
  };
  context.vmAdoptPayload = () => {};
  context.renderVmlog = () => {};
  context.buildSections = () => {};
  vm.runInContext(block("async function vmSetMain(", "function vmRow("), context);
  await context.vmSetMain("i-other", button);
  assert.equal(requests.length, 0);
  approved = true;
  await context.vmSetMain("i-other", button);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/vm-main");
  assert.equal(requests[0].options.method, "POST");
  assert.deepEqual(JSON.parse(requests[0].options.body), {id: "i-other"});
  context.SERVED = false;
  await context.vmSetMain("i-other", button);
  assert.equal(requests.length, 1);
  assert.equal(note.textContent, "Serve the portal to change the Main VM");
});

test("target mutations adopt the full payload, preserve errors, and confirm removal", async () => {
  const context = machineMenuHarness(), requests = [], adopted = [];
  const note = {textContent: ""};
  context.document = {getElementById: () => note};
  context.vmAdoptPayload = data => adopted.push(data);
  context.renderVmlog = () => {};
  context.buildSections = () => {};
  let approved = false, ok = true;
  context.confirm = () => approved;
  context.fetch = async (url, opts) => {
    requests.push({url, body: JSON.parse(opts.body)});
    return {ok, json: async () => ok ? {targets: ["vm"], jobs: [], message: "Removed"} : {error: "running jobs"}};
  };
  vm.runInContext(block("async function vmTargetPost(", "function vmRow("), context);
  assert.equal(await context.vmRemoveTarget("desk"), false);
  assert.equal(requests.length, 0);
  approved = true;
  assert.equal(await context.vmRemoveTarget("desk"), true);
  assert.deepEqual(requests[0], {url: "/api/vm-target", body: {action: "remove", name: "desk"}});
  assert.equal(adopted.length, 1);
  assert.equal(note.textContent, "Removed");
  ok = false;
  await assert.rejects(context.vmRemoveTarget("desk"), /running jobs/);
  assert.equal(adopted.length, 1);
  context.SERVED = false;
  assert.equal(await context.vmRemoveTarget("desk"), false);
  assert.equal(requests.length, 2);
});

test("machine cards mark the Main VM and offer Set as main on the others", () => {
  const context = vm.createContext({
    SERVED: true,
    esc: s => String(s), VMLOG: {target_state: [], machines: [], terminal_targets: [], live: {}},
  });
  vm.runInContext(block("function vmStale(", "function vmTargetStrip("), context);
  vm.runInContext(block("function vmTermBtn(", "function vmBindTerms("), context);
  vm.runInContext(block("function vmTargetBtn(", "function vmBindTargetRefresh("), context);
  vm.runInContext(block("function vmProvBadge(", "// A shell on the machine"), context);
  vm.runInContext(block("function vmMachine(", "async function vmPower("), context);
  vm.runInContext(block("const VMSSO=", "async function vmSetMain("), context);
  context.prefs = {vmHidden: [], vmPanelsHidden: []};
  const m = {name: "me-personal", id: "i-012e7b37b8bfe283b", type: "m7i", state: "running", target: "vm"};
  const main = context.vmMachine({...m, main: true});
  assert.match(main, /class="vm-card main"/);
  assert.match(main, /class="vm-main"/);
  assert.doesNotMatch(main, /value="main"/);
  const other = context.vmMachine({...m, id: "i-0ebef8d9fb0fc8d84", target: "vm-0ebef8", main: false});
  assert.match(other, /value="main">Set as main/);
  assert.match(other, /i-0ebef8d9fb0fc8d84 \u00b7 m7i|i-0ebef8d9fb0fc8d84 · m7i/);
  assert.match(source, /fetch\("\/api\/vm-main"/);
});

test("machine cards show power memory, a predicted stop and provisioning", () => {
  const context = vm.createContext({
    SERVED: true,
    esc: s => String(s),
    VMLOG: {terminal_targets: [], live: {}, machines: [],
            target_state: [{name: "vm", provision: {recipes: [{recipe: "rtl", status: "fail", note: "x"}],
                                                    ok: false, failed: ["rtl"], todo: [], last_age_h: "1h"}}]},
  });
  installPowerHelpers(context);
  vm.runInContext(block("function vmStale(", "function vmTargetStrip("), context);
  vm.runInContext(block("function vmTermBtn(", "function vmBindTerms("), context);
  vm.runInContext(block("function vmTargetBtn(", "function vmBindTargetRefresh("), context);
  vm.runInContext(block("function vmProvBadge(", "// A shell on the machine"), context);
  vm.runInContext(block("function vmMachine(", "async function vmPower("), context);
  vm.runInContext(block("const VMSSO=", "async function vmSetMain("), context);
  context.prefs = {vmHidden: [], vmPanelsHidden: []};
  const m = {name: "me", id: "i-012e7b37b8bfe283b", type: "m7i", state: "running", target: "vm",
             started_ago_h: "12m", started_by: "auto", stop_in_h: "18m",
             stop_ts: Math.floor(Date.now()/1000)+1080};
  const card = context.vmMachine(m);
  assert.match(card, /started 12m ago \(auto\)/);
  assert.match(card, /expected stop in 18m 00s/);
  assert.match(card, /class="vm-prov bad"[^>]*>provision \u26a0 rtl|class="vm-prov bad"[^>]*>provision ⚠ rtl/);
  assert.match(card, /value="provision">Provision/);
  const gone = context.vmMachine({...m, stop_ts: Math.floor(Date.now()/1000)-300,
    predicted_stopped: true, stopped_ago_h: "5m"});
  assert.match(gone, /expected stop time passed.*status unconfirmed/);
  assert.match(gone, /class="vm-m-st">running/);
  context.VMLOG.target_state = [{name: "vm", provision: {recipes: []}}];
  assert.match(context.vmMachine(m), /unprovisioned/);
  assert.match(source, /termOpen\(\{kind:"provision"/);
});

function powerTickHarness(){
  let now=1795350000000;
  const timers=new Map();
  let nextTimer=0;
  const stops=[], jobs=[];
  const document={hidden:false,addEventListener(){},
    querySelectorAll:selector=>selector.startsWith(".vm-stop")?stops:jobs};
  const context=vm.createContext({
    Date:class extends Date { static now(){ return now; } },
    document,SERVED:true,activeSection:"vm",VMLOG:{running:[]},prefs:{vmPollMs:5000,clock:"24"},
    esc:s=>String(s),setInterval:(fn,ms)=>{ const id=++nextTimer; timers.set(id,{fn,ms}); return id; },
    clearInterval:id=>timers.delete(id),fetch:()=>{ throw new Error("Countdown must not fetch"); },
  });
  installPowerHelpers(context);
  vm.runInContext(block("function vmStopText(", "// A shell on the machine"),context);
  vm.runInContext(block("let vmTickTimer=", "// Every \"open / tail\""),context);
  const addStop=seconds=>{
    const classes=new Set();
    const element={dataset:{stop:String(seconds)},textContent:"",
      classList:{toggle:(key,on)=>on?classes.add(key):classes.delete(key)}};
    stops.push(element);
    return {element,classes};
  };
  return {context,timers,stops,jobs,document,addStop,setNow:value=>now=value,now:()=>now};
}

test("Power countdown advances from the absolute deadline with skew and crosses zero honestly",()=>{
  const h=powerTickHarness();
  h.context.vmSkewSec=120;
  const deadline=h.now()/1000-120+90;
  const {element,classes}=h.addStop(deadline);
  const machine={state:"running",stop_ts:deadline};
  assert.match(h.context.vmPowerLine(machine),/expected stop in 1m 30s/);
  h.context.vmTimersSync();
  assert.equal(h.timers.size,1);
  assert.equal([...h.timers.values()][0].ms,1000);
  h.setNow(h.now()+31000);
  h.context.vmTick();
  assert.equal(element.textContent,"expected stop in 59s");
  assert.ok(classes.has("warn"));
  h.setNow(h.now()+59000);
  h.context.vmTick();
  assert.match(element.textContent,/expected stop time passed.*status unconfirmed/);
  assert.ok(classes.has("bad"));
  assert.equal(h.timers.size,0);
});

test("Idle VM countdowns pause for hidden tabs, collapsed cards and other sections without job polling",()=>{
  const h=powerTickHarness();
  const stop=h.addStop(h.now()/1000+120).element;
  h.context.vmTimersSync();
  assert.equal(h.timers.size,1);
  h.document.hidden=true;
  h.context.vmTick();
  assert.equal(h.timers.size,0);
  h.setNow(h.now()+30000);
  h.document.hidden=false;
  h.context.vmTick();
  assert.equal(stop.textContent,"expected stop in 1m 30s");
  assert.equal(h.timers.size,1);
  h.stops.length=0;
  h.context.vmTimersSync();
  assert.equal(h.timers.size,0);
  h.addStop(h.now()/1000+30);
  h.context.activeSection="tasks";
  h.context.vmTimersSync();
  assert.equal(h.timers.size,0);
});

test("VM countdown ticking preserves job-status polling and survives the last job settling",()=>{
  const h=powerTickHarness();
  h.addStop(h.now()/1000+120);
  h.jobs.push({dataset:{start:String(h.now()/1000-10)},textContent:""});
  h.context.VMLOG.running=[{id:"job"}];
  h.context.vmTimersSync();
  assert.deepEqual([...h.timers.values()].map(t=>t.ms),[1000,5000]);
  h.context.vmTick();
  assert.equal(h.jobs[0].textContent,"10s");
  h.context.VMLOG.running=[];
  h.jobs.length=0;
  h.context.vmTimersSync();
  assert.deepEqual([...h.timers.values()].map(t=>t.ms),[1000]);
});

test("Power display handles renewals, invalid deadlines, stopped VMs and static export",()=>{
  const h=powerTickHarness();
  const machine={state:"running",stop_ts:h.now()/1000+60};
  assert.match(h.context.vmPowerLine(machine),/expected stop in 1m 00s/);
  assert.match(h.context.vmPowerLine({...machine,stop_ts:machine.stop_ts+120}),/expected stop in 3m 00s/);
  for(const stop_ts of [null,undefined,NaN,Infinity,-1,"1795350060",1e30]){
    const text=h.context.vmPowerLine({...machine,stop_ts});
    assert.match(text,/expected stop unavailable/);
    assert.doesNotMatch(text,/data-stop/);
  }
  assert.doesNotMatch(h.context.vmPowerLine({...machine,state:"stopped"}),/expected stop|data-stop/);
  h.context.SERVED=false;
  const text=h.context.vmPowerLine(machine);
  assert.match(text,/expected stop \d{2}\/\d{2}\/\d{4}.*snapshot/);
  assert.doesNotMatch(text,/data-stop/);
  h.addStop(machine.stop_ts);
  h.context.vmTimersSync();
  assert.equal(h.timers.size,0);
});

test("Power-only changes and scheduler errors invalidate the cached Machines rendering",()=>{
  const h=powerTickHarness();
  const base={machines:[{id:"i-one",state:"running",stop_ts:1000}]};
  for(const changed of [
    {machines:[{id:"i-one",state:"running",stop_ts:2000}]},
    {machines:[{id:"i-one",state:"stopped",stop_ts:null}]},
    {power_schedule:{error:"disk full"}},
    {error:"EC2 unavailable"},
    {machines_checked:"2026-11-22T12:00:00"}]){
    assert.notEqual(h.context.vmSignature({...base,...changed}),h.context.vmSignature(base));
  }
  const context=machineMenuHarness();
  context.VMLOG.power_schedule={instances:{"i-one":{error:"SSO unavailable; automatic checks exhausted"}}};
  const card=context.vmMachine({id:"i-one",name:"VM",state:"running"});
  assert.match(card,/<dt>Power check<\/dt>.*SSO unavailable; automatic checks exhausted/);
});

test("provisioning failures invalidate the Machines card without a machine status change",()=>{
  const {context}=powerTickHarness();
  const state=status=>({target_state:[{name:"vm",provision:{
    recipes:[{recipe:"tmux",status,note:status==="fail"?"install exited 1":""}]}}]});
  assert.notEqual(context.vmSignature(state("ok")),context.vmSignature(state("fail")));
  const badge=machineMenuHarness().vmProvBadge({provision:{ok:false,failed:["tmux"],
    recipes:[{recipe:"tmux",status:"fail",note:"install exited 1"}]}});
  assert.match(badge,/provision ⚠ tmux/);
  assert.match(badge,/tmux: fail — install exited 1/);
});

test("target strip keeps a bound target whose instance octl no longer lists", () => {
  const context = vm.createContext({
    SERVED: true,
    prefs: {machineTarget: "", vmHidden: [], vmPanelsHidden: []},
    esc: s => String(s),
    VMLOG: {machines: [{id: "i-1"}], terminal_targets: [], live: {},
            target_state: [{name: "vm", instance: "i-1"}, {name: "vm-gone", instance: "i-2"},
                           {name: "dsk61", instance: ""}]},
  });
  vm.runInContext(block("function vmStale(", "function renderVmMachines("), context);
  vm.runInContext(block("function vmTargetStrip(", "// State of the persistent"), context);
  vm.runInContext("function vmLiveBadge(){return ''} function vmTermBtn(){return ''} function vmTargetBtn(){return ''} function vmSsoSlot(){return ''} function vmActions(){return ''} function vmBmcBtn(){return ''} function vmFlashBtn(){return ''} function vmFlashLine(){return ''}", context);
  const html = context.vmTargetStrip();
  assert.match(html, /<option value="vm-gone"( selected)?>vm-gone \(VM target\)/);
  assert.match(html, /dsk61/);
  assert.doesNotMatch(html, /<option value="vm"[ >]/);
});

test("Flash FW: lab-only button, running badge, last run line, guarded stop", () => {
  const context = vm.createContext({SERVED: true, esc: s => String(s),
    VMLOG: {jobs: [
      {id: "f1", kind: "flash", target: "srv22", status: "failed", rc: 2, started: "2026-01-01T00:00:00",
       method: "bmc", image: "iridium/t", oams: [1, 3]},
      {id: "f2", kind: "flash", target: "dsk61", status: "running", started: "2026-01-02T00:00:00"}]}});
  vm.runInContext(block("function vmFlashRunning(", "function flashWindow("), context);
  vm.runInContext(block("function vmIsPilot(", "function vmFlashProgressBtn("), context);
  vm.runInContext(block("function vmFlashProgressBtn(", "async function vmCancel("), context);
  assert.equal(context.vmFlashBtn({name: "vm", instance: "i-1"}), "");
  assert.match(context.vmFlashBtn({name: "srv22", instance: ""}), /class="vm-flash" data-target="srv22"/);
  assert.match(context.vmFlashBtn({name: "dsk61", instance: ""}), /vm-flash-open live" data-id="f2"/);
  const line = context.vmFlashLine({name: "srv22"});
  assert.match(line, /bmc iridium\/t \u2192 OAM 1,3/);
  assert.match(line, /not verified/);
  assert.equal(context.vmFlashLine({name: "none"}), "");
  const w = {id: "f2", kind: "flash", target: "dsk61", status: "running", pid: 5, phase: "write", cancellable: false};
  assert.match(context.vmCancelButton(w), /disabled/);
  assert.match(context.vmCancelButton({...w, phase: "upload", cancellable: true}), /class="vm-cancel" data-id="f2"/);
  assert.match(context.vmFlashProgressBtn(w), /vm-flash-open/);
  assert.equal(context.vmFlashProgressBtn({kind: "build"}), "");
});

test("RAID Open only hides closed rows and retains them when cleared", () => {
  const elements = {"raid-openonly": {checked: true}};
  const context = vm.createContext({
    RAID: {rows: [{id: "R-1", closed: false}, {id: "R-2", closed: true}]},
    document: {getElementById: id => elements[id]},
  });
  vm.runInContext(block("function raidRows()", "function renderRaid()"), context);
  assert.deepEqual(Array.from(context.raidRows(), row => row.id), ["R-1"]);
  elements["raid-openonly"].checked = false;
  assert.deepEqual(Array.from(context.raidRows(), row => row.id), ["R-1", "R-2"]);
  assert.match(source, /raidInput\.id="raid-openonly"/);
});

test("phenomena Open only is the inverse of the former Show closed toggle", () => {
  const context = vm.createContext({
    PH_CLOSED: ["closed", "not-a-bug", "not-ours", "merged"],
    phFilter: {openOnly: true, status: [], signal: [], platform: [], flag: [], origin: [], q: ""},
    phIsOpen: row => !["closed", "not-a-bug", "not-ours", "merged"].includes(row.status),
    msHas: () => true, msAny: () => true,
  });
  vm.runInContext(block("function phMatches(", "function phSortKey("), context);
  const open = {status: "active"}, closed = {status: "closed"};
  assert.equal(context.phMatches(open), true);
  assert.equal(context.phMatches(closed), false);
  context.phFilter.openOnly = false;
  assert.equal(context.phMatches(closed), true);
  assert.match(source, /class="ph-openonly".*?> Open only/);
});

test("categories OR together and intersect with other filters", () => {
  const {filters, ids} = harness();
  filters.category = ["development", "planning"];
  assert.deepEqual(ids(), ["T-001", "T-002"]);
  filters.priority = ["high"];
  assert.deepEqual(ids(), ["T-001"]);
  filters.category = [];
  assert.deepEqual(ids(), ["T-001"]);
});

function reviewHarness(served=true) {
  const filters = {};
  const elements = {
    "rv-q": {value: ""}, "rv-stats": {innerHTML: ""},
    "rv-hidedone": {checked: true}, "rv-hasdraft": {checked: false},
    "rv-updated": {checked: false}, "rv-hidehandled": {checked: true},
  };
  const tasks = [
    {id: "T-001", category: "development", status: "todo", title: "Not a review"},
    {id: "T-003", category: "code-review", status: "blocked", title: "Waiting", created: "2026-12-01",
      jira: "TEST-3", reviews: [{repo: "ip.se.sw.fw", pr_number: 7, author: "alice",
        pr_url: "https://github.com/example/ip.se.sw.fw/pull/7", review_status: "changes-requested"}]},
    {id: "T-004", category: "code-review", status: "done", title: "Merged", created: "2026-11-01",
      reviews: [{repo: "ip.d2d.sw.fw", pr_number: 2, author: "bob", review_status: "merged", merged: true}]},
    {id: "T-008", category: "code-review", status: "todo", title: "Fresh", created: "2026-12-10",
      review_drafts: [{id: "d".repeat(32), file: "x.md", heads: [], updated_at: "2026-12-11T08:00:00Z"}],
      reviews: [{repo: "ip.pcie.sw.fw.ep", pr_number: 9, author: "bob", review_status: "pending"},
                {repo: "ip.se.sw.fw", pr_number: 11, author: "bob", review_status: "pending"}]},
  ];
  const context = vm.createContext({
    TASKS: tasks, window: {}, SERVED: served, encodeURIComponent, BOOT: {},
    JIRA_BASE: "https://jira.example/browse/", AI_USAGE: {}, ACTION_UI: {jobs: []},
    uniq: values => [...new Set(values)],
    idx: (order, value) => { const i = order.indexOf(value); return i < 0 ? 99 : i; },
    msVals: id => filters[id] || [],
    msHas: (vals, v) => !vals.length || vals.includes(v),
    msAny: (vals, arr) => !vals.length || vals.some(v => (arr || []).includes(v)),
    document: {getElementById: id => elements[id]},
  });
  installDateHelpers(context);
  vm.runInContext(sharedHelpers(), context);
  vm.runInContext(
    block("function daysSince(", "// ---- workspace alignment") +
    block("function reviewDraftList(", "function detailRow(") +
    block("function taskHasOpenReview(", "function selectedVisibleTasks(") +
    block("const RV_ATTENTION", "function renderReviewScanButton("), context);
  const ids = () => Array.from(context.reviewRows(), task => task.id);
  return {context, filters, elements, tasks, ids};
}

test("A review is taken on by hand in a free review workspace, whatever the automatic review did", () => {
  const {context, tasks} = reviewHarness();
  const roster = [
    {slot: "one", label: "one", purpose: "development", target: "", status: {}},
    {slot: "review_01", label: "review_01", purpose: "review", target: "", status: {}},
    {slot: "review_02", label: "review_02", purpose: "review", target: "", status: {}},
    {slot: "far", label: "far", purpose: "review", target: "lab", status: {}},
  ];
  const holders = {};
  Object.assign(context, {
    wsRoster: () => roster,
    wsTaskAllows: (ws, task) => ws.purpose === (task.category === "code-review" ? "review" : "development"),
    wsHolder: slot => holders[slot] || null,
    wsUnknown: ws => !!ws.target && !ws.status.checked,
  });
  const fresh = tasks.find(task => task.id === "T-008");
  const html = fn => vm.runInContext(fn, context)(fresh);
  const line = () => html("reviewWorkspaceLine"), marker = () => html("reviewHoldMarker");
  const now = () => html("reviewNowButton");

  // Free: every free, known review workspace is offered; the report on file changes nothing.
  assert.match(line(), /<b>Manual review<\/b>/);
  assert.deepEqual([...line().matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), ["review_01", "review_02"]);
  assert.match(line(), /class="rv-ws-sync-box" checked/);
  assert.match(line(), /data-review-take="T-008" title=/);
  assert.equal(marker(), "");
  assert.doesNotMatch(now(), /disabled/);
  fresh.auto_review = {state: "reviewed", at: "2026-12-11T08:00:00Z"};
  assert.match(line(), /data-review-take="T-008" title=/);
  fresh.auto_review = {state: "skipped", detail: "no free workspace"};
  assert.match(line(), /data-review-take="T-008" title=/);

  // No free workspace: the control stays, disabled.
  holders.review_01 = {id: "T-900"}; holders.review_02 = {id: "T-901"};
  assert.match(line(), /no free review workspace/);
  assert.match(line(), /data-review-take="T-008" disabled/);
  delete holders.review_01; delete holders.review_02;

  // An automatic review in flight: not while it runs.
  context.ACTION_UI.jobs = [{kind: "auto-review", task_id: "T-008", status: "running"}];
  assert.match(line(), /data-review-take="T-008" disabled/);
  context.ACTION_UI.jobs = [];

  // Held by hand: marker on the row, Free in the line, Review now off.
  fresh.workspace = "review_02"; holders.review_02 = {id: "T-008"};
  assert.match(marker(), /class="rv-ws"[^>]*>⌂ review_02</);
  assert.match(line(), /<b>Manual review<\/b> in <span class="badge">review_02<\/span>/);
  assert.match(line(), /data-review-free="review_02"/);
  assert.doesNotMatch(line(), /data-review-take/);
  assert.match(now(), /disabled title="Taken on by hand in review_02/);

  // Held by its own automatic review: no marker, no Free.
  fresh.auto_review = {state: "running", slot: "review_02"};
  assert.equal(marker(), "");
  assert.match(line(), /held by the automatic review/);
  assert.doesNotMatch(line(), /data-review-free|data-review-take/);
  // An automatic review recorded in another workspace does not claim this one.
  fresh.auto_review = {state: "running", slot: "review_01"};
  assert.match(line(), /data-review-free="review_02"/);

  // A closed review offers nothing; a static page offers nothing.
  const merged = tasks.find(task => task.id === "T-004");
  assert.equal(vm.runInContext("reviewWorkspaceLine", context)(merged), "");
  const fixed = reviewHarness(false);
  assert.equal(vm.runInContext("reviewWorkspaceLine", fixed.context)(fixed.tasks[3]), "");
});

test("instructions waiting for the next pass are shown in the expanded review and marked on the row", () => {
  const {context, tasks} = reviewHarness();
  const fresh = tasks.find(task => task.id === "T-008");
  const line = (task = fresh) => vm.runInContext("reviewInstructionsLine", context)(task);
  const marker = (task = fresh) => vm.runInContext("reviewInstructionsMarker", context)(task);
  assert.equal(line() + marker(), "");

  fresh.review_instructions = {text: "Focus on <locking>\nIgnore tests", at: "2026-12-12T08:00:00Z"};
  assert.match(line(), /^<div class="rv-told" data-review-told="T-008"><b>Instructions for the next pass<\/b> <small class="muted">12\/12\/2026[^<]* · waiting: the next review of this feature follows them<\/small>/);
  assert.match(line(), /data-told-drop title="Withdraw these instructions"/);
  assert.match(line(), /<div class="rv-told-text">Focus on &lt;locking&gt;\nIgnore tests<\/div><\/div>$/);
  assert.match(marker(), /class="rv-fb-mark" title="Instructions wait for the next review[^"]*">✎ instructions</);

  // The review under way was given them: no withdrawing behind its back, no marker.
  context.ACTION_UI.jobs = [{kind: "auto-review", task_id: "T-008", status: "running"}];
  assert.match(line(), /<b>Instructions for this pass<\/b> <small class="muted">[^<]*given to the review that is queued or running</);
  assert.doesNotMatch(line(), /data-told-drop/);
  assert.equal(marker(), "");
  context.ACTION_UI.jobs = [];

  // A closed review shows no marker; the static export cannot withdraw.
  assert.equal(marker({...fresh, status: "done"}), "");
  const fixed = reviewHarness(false);
  fixed.tasks[3].review_instructions = fresh.review_instructions;
  const exported = vm.runInContext("reviewInstructionsLine", fixed.context)(fixed.tasks[3]);
  assert.match(exported, /rv-told-text/);
  assert.doesNotMatch(exported, /data-told-drop/);
});

function nowDialogHarness({fail = ""} = {}) {
  const {context, tasks} = reviewHarness();
  const element = () => {
    const handlers = {};
    return {handlers, className: "", innerHTML: "", textContent: "", value: "", disabled: false,
      isConnected: true, focused: 0, parts: {},
      addEventListener(type, handler) { handlers[type] = handler; },
      querySelector(selector) { return this.parts[selector] ||= element(); },
      querySelectorAll: () => [], focus() { this.focused++; }, remove() { this.isConnected = false; },
      submitted: 0, requestSubmit() { this.submitted++; }};
  };
  const overlays = [], calls = [], cards = [], polled = [];
  let rendered = 0;
  Object.assign(context.document, {activeElement: null, body: {appendChild() {}},
    createElement: () => { overlays.push(element()); return overlays.at(-1); }});
  Object.assign(context, {
    notifyCard: card => cards.push(card), refreshActionQueue() {}, render() { rendered++; }, WORKSPACES: {},
    pollAlign: job => polled.push(job),
    fetch: async (path, options) => {
      if (!options || !options.method) return {ok: true, json: async () => ({tasks: [{id: "T-reloaded"}]})};
      calls.push([path, JSON.parse(options.body)]);
      return fail ? {ok: false, status: 400, json: async () => ({error: fail})}
        : {ok: true, json: async () => ({ok: true, job: "action-7", workspace: "review_01", manifest: "iridium @ main"})};
    },
  });
  vm.runInContext(block("function reviewNow(", "document.addEventListener("), context);
  const overlay = () => overlays.at(-1);
  return {context, tasks, overlay, calls, cards, polled, rendered: () => rendered,
    area: () => overlay().parts[".rv-now-text"], error: () => overlay().parts[".task-bulk-error"],
    type(text) { this.area().value = text; this.area().handlers.input(); },
    submit: () => overlay().parts.form.handlers.submit({preventDefault() {}})};
}

test("Review now opens a dialog that takes instructions for the pass; nothing starts before Start", async () => {
  let h = nowDialogHarness();
  const button = {disabled: false};
  h.context.reviewNow("T-008", button);
  const html = h.overlay().innerHTML;
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="rv-now-title"/);
  assert.match(html, /<h3 id="rv-now-title">Re-review T-008 now<\/h3>/);
  assert.match(html, /\(only what changed since the reviewed heads\)[^<]*Nothing is posted unless automatic posting is on/);
  assert.match(html, /<label for="rv-now-text"><b>Instructions for this pass<\/b> <small class="muted">optional<\/small><\/label>/);
  assert.match(html, /<textarea id="rv-now-text" class="rv-now-text" rows="6" maxlength="4000"[^>]*placeholder="What to focus on, guidelines to follow, what to ignore\./);
  assert.match(html, /For this pass only[^<]*They do not teach the reviewer/);
  assert.doesNotMatch(html, /left by a pass/);
  assert.match(html, /data-rv-submit>Start re-review</);
  assert.equal(h.area().focused, 1);
  assert.equal(h.area().value, "");
  assert.deepEqual(h.calls, []);

  // Cancel, Escape and a click on the backdrop start nothing and keep what was typed.
  h.type("Focus on the locking");
  h.overlay().parts["[data-rv-cancel]"].handlers.click();
  assert.equal(h.overlay().isConnected, false);
  h.context.reviewNow("T-008", button);
  assert.equal(h.area().value, "Focus on the locking");
  h.overlay().handlers.keydown({key: "Escape", preventDefault() {}});
  assert.equal(h.overlay().isConnected, false);
  h.context.reviewNow("T-008", button);
  // A selection dragged out of the box ends on the backdrop: that does not close.
  h.overlay().handlers.mousedown({target: h.area()});
  h.overlay().handlers.click({target: h.overlay()});
  assert.equal(h.overlay().isConnected, true);
  h.overlay().handlers.mousedown({target: h.overlay()});
  h.overlay().handlers.click({target: h.overlay()});
  assert.equal(h.overlay().isConnected, false);
  assert.deepEqual(h.calls, []);

  // Start sends the instructions with the request and reloads the review.
  h.context.reviewNow("T-008", button);
  await h.submit();
  assert.deepEqual(h.calls, [["/api/reviews/auto-review", {task_id: "T-008", instructions: "Focus on the locking"}]]);
  assert.equal(h.overlay().isConnected, false);
  assert.equal(button.disabled, true);
  assert.deepEqual(h.cards.map(card => [card.title, card.tone]), [["Review of T-008 queued", "ok"]]);
  assert.match(h.cards[0].body, /Workspace review_01 \(iridium @ main\), with your instructions\./);
  assert.deepEqual(h.polled, ["action-7"]);
  assert.equal(h.context.TASKS[0].id, "T-reloaded");
  assert.equal(h.rendered(), 1);
  // What was sent is not offered again.
  h.context.TASKS = h.tasks;
  h.context.reviewNow("T-008", button);
  assert.equal(h.area().value, "");

  // A first review, started from the menu (no button), with nothing typed.
  h = nowDialogHarness();
  h.tasks.find(task => task.id === "T-008").review_drafts = [];
  h.context.reviewNow("T-008", {});
  assert.match(h.overlay().innerHTML, /<h3 id="rv-now-title">Review T-008 now<\/h3>/);
  assert.doesNotMatch(h.overlay().innerHTML, /only what changed/);
  assert.match(h.overlay().innerHTML, /data-rv-submit>Start review</);
  h.overlay().handlers.keydown({key: "Enter", ctrlKey: true, preventDefault() {}});
  assert.equal(h.overlay().parts.form.submitted, 1);
  await h.submit();
  assert.deepEqual(h.calls, [["/api/reviews/auto-review", {task_id: "T-008", instructions: ""}]]);
  assert.doesNotMatch(h.cards[0].body, /instructions/);

  // The static export has no dialog.
  const fixed = reviewHarness(false);
  vm.runInContext(block("function reviewNow(", "document.addEventListener("), fixed.context);
  assert.equal(fixed.context.reviewNow("T-008", {}), undefined);
});

test("the Review now dialog offers instructions left by an unfinished pass and stays open on an error", async () => {
  const h = nowDialogHarness({fail: "no free review workspace"});
  h.tasks.find(task => task.id === "T-008").review_instructions = {text: "Ignore the tests", at: "2026-12-12T08:00:00Z"};
  h.context.reviewNow("T-008", {});
  assert.match(h.overlay().innerHTML, /These instructions were left by a pass that did not register a report; edit or clear them\./);
  assert.equal(h.area().value, "Ignore the tests");
  await h.submit();
  assert.deepEqual(h.calls, [["/api/reviews/auto-review", {task_id: "T-008", instructions: "Ignore the tests"}]]);
  assert.equal(h.overlay().isConnected, true);
  assert.equal(h.error().textContent, "no free review workspace");
  assert.equal(h.overlay().parts["[data-rv-submit]"].disabled, false);
  assert.deepEqual(h.cards, []);
  // Clearing the box is remembered over the waiting text.
  h.type("");
  h.overlay().parts["[data-rv-cancel]"].handlers.click();
  h.context.reviewNow("T-008", {});
  assert.equal(h.area().value, "");
});

test("the ✕ of waiting instructions withdraws them through the task owner; other clicks on the line do nothing", async () => {
  for (const fail of ["", "a review of T-008 is already queued"]) {
    const h = nowDialogHarness({fail});
    let click;
    h.context.document.addEventListener = (type, handler) => { click = handler; };
    vm.runInContext(block("// Withdraw the instructions that wait", "// ---- manual review"), h.context);
    vm.runInContext('RV_NOW_TEXT.set("T-008", "typed earlier")', h.context);
    const message = {textContent: ""}, drop = {disabled: false};
    const line = {dataset: {reviewTold: "T-008"}, querySelector: () => message};
    const event = hit => ({stopped: 0, prevented: 0, stopPropagation() { this.stopped++; },
      preventDefault() { this.prevented++; },
      target: {closest: selector => selector === ".rv-told" ? line : hit && drop}});
    // Outside the line the row keeps its click; on the text the row does not toggle.
    const outside = {target: {closest: () => null}, stopPropagation() { throw new Error("stopped"); }};
    await click(outside);
    const text = event(false);
    await click(text);
    assert.deepEqual([text.stopped, text.prevented, h.calls.length], [1, 0, 0]);
    await click(event(true));
    assert.deepEqual(h.calls, [["/api/reviews/instructions", {task_id: "T-008", text: ""}]]);
    const kept = vm.runInContext('RV_NOW_TEXT.has("T-008")', h.context);
    if (fail) assert.deepEqual([message.textContent, drop.disabled, kept, h.rendered()], [fail, false, true, 0]);
    else assert.deepEqual([message.textContent, drop.disabled, kept, h.rendered()], ["", true, false, 1]);
  }
});

test("Feedback on a report is typed in the expanded review, revises the report and shows what it taught", () => {
  const {context, tasks} = reviewHarness();
  Object.assign(context, {wsRoster: () => [{slot: "review_02", label: "review_02"}]});
  const fresh = tasks.find(task => task.id === "T-008");
  const box = (task = fresh) => vm.runInContext("reviewFeedbackHtml", context)(task);
  const marker = (task = fresh) => vm.runInContext("reviewFeedbackMarker", context)(task);

  // An open review with a report: the box, nothing waiting, no marker on the row.
  assert.match(box(), /class="rv-fb" data-review-fb="T-008"/);
  assert.match(box(), /revises the report and teaches the reviewer/);
  assert.match(box(), /<textarea class="rv-fb-text"[^>]*maxlength="4000"/);
  assert.match(box(), /data-fb-send title="[^"]*run pr-review again[^"]*keeps the reusable lesson[^"]*">↻ Revise with feedback</);
  assert.doesNotMatch(box(), /rv-fb-list|rv-fb-done/);
  assert.equal(marker(), "");

  // Learning switched off in Settings: the box says so by not promising it.
  context.BOOT.settings = {settings: {reviews: {auto_feedback_teach: false}}};
  assert.match(box(), /<small class="muted">revises the report<\/small>/);
  assert.doesNotMatch(box(), /reusable lesson/);
  context.BOOT.settings = undefined;

  // Waiting feedback: listed escaped with a withdraw button, and marked on the collapsed row.
  fresh.review_feedback = [
    {id: "c".repeat(32), state: "applied", at: "2026-12-10T09:00:00Z", applied_at: "2026-12-10T10:00:00Z",
      text: "Missed the error path", lessons: []},
    {id: "b".repeat(32), state: "applied", at: "2026-12-11T09:00:00Z", applied_at: "2026-12-11T10:00:00Z",
      text: "Too many nits", lessons: ["new: Skip style nits (GEN-007)"]},
    {id: "a".repeat(32), state: "pending", at: "2026-12-12T08:00:00Z", text: "Finding <2> is wrong"},
  ];
  assert.match(box(), /<ul class="rv-fb-list"><li><span class="rv-fb-text-shown">Finding &lt;2&gt; is wrong<\/span>/);
  assert.match(box(), new RegExp(`data-fb-drop="${"a".repeat(32)}"`));
  assert.equal((box().match(/data-fb-drop=/g) || []).length, 1);
  assert.match(marker(), /class="rv-fb-mark" title="1 feedback note\(s\) wait[^"]*">✎ feedback</);

  // Applied feedback: a collapsed history, newest first, with what the reviewer learnt.
  assert.match(box(), /<summary>Applied feedback \(2\)<\/summary>/);
  const done = box().split("rv-fb-done")[1];
  assert.ok(done.indexOf("Too many nits") < done.indexOf("Missed the error path"));
  assert.match(done, /taught the reviewer: new: Skip style nits \(GEN-007\)/);
  assert.match(done, /no reusable lesson recorded/);

  // A review in flight, or the feature held by hand: the feedback is saved for the next review.
  context.ACTION_UI.jobs = [{kind: "auto-review", task_id: "T-008", status: "queued"}];
  assert.match(box(), /data-fb-send title="A review of this feature is queued or running[^"]*">Save feedback</);
  context.ACTION_UI.jobs = [];
  fresh.workspace = "review_02";
  assert.match(box(), /">Save feedback<\/button> <small class="muted">Taken on by hand in review_02/);
  fresh.workspace = "";

  // No report yet: nothing to give feedback on.
  assert.equal(box(tasks.find(task => task.id === "T-003")), "");
  // A closed review keeps its history but takes no more feedback; a static page likewise.
  const closed = {...fresh, status: "done"};
  assert.match(box(closed), /the review is closed/);
  assert.doesNotMatch(box(closed), /<textarea|data-fb-send/);
  assert.match(box(closed), /Applied feedback \(2\)/);
  assert.equal(marker(closed), "");
  assert.equal(box({...closed, review_feedback: []}), "");
  const fixed = reviewHarness(false);
  const still = {...fixed.tasks[3], review_feedback: fresh.review_feedback};
  const html = vm.runInContext("reviewFeedbackHtml", fixed.context)(still);
  assert.doesNotMatch(html, /<textarea|data-fb-send|data-fb-drop/);
  assert.match(html, /Finding &lt;2&gt; is wrong/);
  assert.equal(vm.runInContext("reviewFeedbackHtml", fixed.context)(fixed.tasks[3]), "");
});

test("Reviews lists only review records, attention first, with state, author, repo and draft filters", () => {
  const {filters, elements, ids} = reviewHarness();
  assert.deepEqual(ids(), ["T-008", "T-003"]);
  elements["rv-hidedone"].checked = false;
  assert.deepEqual(ids(), ["T-008", "T-003", "T-004"]);
  filters["rv-state"] = ["waiting-for-author"];
  assert.deepEqual(ids(), ["T-003"]);
  filters["rv-state"] = [];
  filters["rv-author"] = ["bob"];
  assert.deepEqual(ids(), ["T-008", "T-004"]);
  filters["rv-repo"] = ["ip.se.sw.fw"];
  assert.deepEqual(ids(), ["T-008"]);
  filters["rv-author"] = []; filters["rv-repo"] = [];
  elements["rv-hasdraft"].checked = true;
  assert.deepEqual(ids(), ["T-008"]);
  elements["rv-hasdraft"].checked = false;
  elements["rv-q"].value = "pcie";
  assert.deepEqual(ids(), ["T-008"]);
});

test("a review marks what changed since it was reviewed, and the chip filters on it", () => {
  const {context, elements, tasks, ids} = reviewHarness();
  const url = "https://github.com/example/ip.pcie.sw.fw.ep/pull/9";
  const fresh = tasks[3];
  fresh.reviews[0].pr_url = url;
  fresh.review_drafts[0].heads = [{pr_url: url, repo: "ip.pcie.sw.fw.ep", pr_number: 9, head_sha: "a".repeat(40)}];
  assert.doesNotMatch(context.reviewRowHtml(fresh), /rv-updated/);
  fresh.reviews[0].updates = {since: "2026-12-11T08:00:00Z", checked_at: "2026-12-12T09:00:00Z",
    code: true, reviews: [{by: "carol", state: "CHANGES_REQUESTED", at: "2026-12-12T08:00:00Z"}],
    comments: 2, author: 1, latest: "2026-12-12T08:30:00Z"};
  const row = context.reviewRowHtml(fresh);
  assert.match(row, /class="rv-updated" title="Since your review:\nip\.pcie\.sw\.fw\.ep#9: new commits · carol requested changes · 2 comment\(s\) by others · 1 author comment\(s\)"/);
  assert.match(context.reviewUpdatesHtml(fresh), /<b>Since your review<\/b>.*<li>ip\.pcie\.sw\.fw\.ep#9: new commits/s);
  elements["rv-updated"].checked = true;
  assert.deepEqual(ids(), ["T-008"]);
  // A record taken against an earlier review, an empty one and a merged PR do not count.
  fresh.reviews[0].updates.since = "2026-12-01T08:00:00Z";
  assert.deepEqual(ids(), []);
  fresh.reviews[0].updates = {since: "2026-12-11T08:00:00Z", code: false, reviews: [], comments: 0, author: 0};
  assert.deepEqual(ids(), []);
  fresh.reviews[0].updates = {since: "2026-12-11T08:00:00Z", author: 1};
  assert.deepEqual(ids(), ["T-008"]);
  fresh.reviews[0].merged = true;
  assert.deepEqual(ids(), []);
  assert.equal(context.reviewUpdatesHtml(fresh), "");
});

test("a review row links its PRs and newest draft; the nav badge counts reviews waiting on me", () => {
  const {context, tasks} = reviewHarness();
  const fresh = context.reviewRowHtml(tasks[3]);
  assert.match(fresh, /class="rv-report" href="\/review-drafts\/T-008\/d{32}"[^>]*>11\/12\/2026<\/a>/);
  assert.match(fresh, /ip\.pcie\.sw\.fw\.ep#9/);
  assert.match(fresh, /class="badge rv-pending">pending</);
  const waiting = context.reviewRowHtml(tasks[1]);
  assert.match(waiting, /class="badge rv-waiting-for-author"/);
  assert.match(waiting, /href="https:\/\/jira\.example\/browse\/TEST-3"/);
  assert.doesNotMatch(waiting, /rv-report|review-drafts/);
  assert.match(context.reviewRowHtml(tasks[2]), /class="badge s-done">done</);
  assert.deepEqual(Array.from(tasks.filter(context.reviewWaitsOnMe), t => t.id), ["T-008"]);
  const exported = reviewHarness(false).context.reviewRowHtml(tasks[3]);
  assert.doesNotMatch(exported, /href="\/review-drafts/);
  assert.match(exported, /<span title="Review written 11\/12\/2026 08:00:00Z">11\/12\/2026<\/span>/);
});

test("review summary counts open reviews by state", () => {
  const {context, elements} = reviewHarness();
  context.renderReviewStats();
  const html = elements["rv-stats"].innerHTML;
  assert.match(html, />2<\/div><div class="l">Open</);
  assert.match(html, />1<\/div><div class="l">Waiting&nbsp;on&nbsp;me/);
  assert.match(html, />1<\/div><div class="l">Waiting&nbsp;author/);
  assert.match(html, />1<\/div><div class="l">With&nbsp;draft/);
  assert.match(html, />3<\/div><div class="l">Open&nbsp;PRs/);
});

test("a handled review is hidden, marked and no longer waits on me until it is back", () => {
  const {context, elements, tasks, ids} = reviewHarness();
  const fresh = tasks[3], at = "2026-12-12T09:00:00Z";
  assert.equal(context.reviewHandledMarker(fresh), "");
  assert.equal(context.reviewHandledLine(fresh), "");
  fresh.handled = {handled: true, how: "marked", at, back: []};
  assert.deepEqual(ids(), ["T-003"]);                              // Hide handled is on
  assert.deepEqual(Array.from(context.reviewMatches(), t => t.id), ["T-008", "T-003"]);
  assert.deepEqual(Array.from(tasks.filter(context.reviewWaitsOnMe), t => t.id), []);
  elements["rv-hidehandled"].checked = false;
  assert.deepEqual(ids(), ["T-008", "T-003"]);
  const row = context.reviewRowHtml(fresh);
  assert.match(row, /class="badge rv-pending">pending<\/span> <span class="rv-handled" title="Handled: marked handled by hand 12\/12\/2026 09:00:00Z\. It comes back[^"]+">✓ handled</);
  assert.match(context.reviewHandledLine(fresh), /<b>Handled<\/b> <span class="rv-handled">✓ handled<\/span> <small>marked handled by hand 12\/12\/2026/);
  context.renderReviewStats();
  assert.match(elements["rv-stats"].innerHTML, />0<\/div><div class="l">Waiting&nbsp;on&nbsp;me/);
  assert.match(elements["rv-stats"].innerHTML, />1<\/div><div class="l">Handled</);

  fresh.handled = {handled: true, how: "posted", at, back: []};
  assert.match(context.reviewRowHtml(fresh), /title="Handled: your review was posted 12\/12\/2026/);

  fresh.handled = {handled: false, how: "posted", at, back: ["ip.se.sw.fw#11: new commits", "x#1: the <author> commented"]};
  elements["rv-hidehandled"].checked = true;
  assert.deepEqual(ids(), ["T-008", "T-003"]);                     // back: listed again
  assert.deepEqual(Array.from(tasks.filter(context.reviewWaitsOnMe), t => t.id), ["T-008"]);
  const back = context.reviewRowHtml(fresh);
  assert.match(back, /<span class="rv-back" title="Was handled \(your review was posted 12\/12\/2026 09:00:00Z\); needs you again:\nip\.se\.sw\.fw#11: new commits\nx#1: the &lt;author&gt; commented">↺ back</);
  assert.doesNotMatch(back, /rv-handled/);
  assert.match(context.reviewHandledLine(fresh), /<span class="rv-back">↺ back<\/span> <small>your review was posted [^<]+; since then:<\/small><ul><li>ip\.se\.sw\.fw#11: new commits<\/li><li>x#1: the &lt;author&gt; commented<\/li><\/ul>/);

  // A closed review is never "handled": Hide done/cancelled is the filter for it.
  assert.equal(context.reviewIsHandled(tasks[2]), false);
});

test("the review menu marks a review handled and brings a handled one back", () => {
  const {context} = reviewHarness();
  const menu = task => context.reviewMenuHtml(context.reviewActions(task));
  assert.match(menu(postableReview()), /data-act="handled" title="Nothing for you to do here now[^"]+">✓ Mark handled</);
  const handled = {...postableReview(), handled: {handled: true, how: "marked", at: "2026-12-17T08:00:00Z", back: []}};
  assert.match(menu(handled), /data-act="unhandled" title="List this review as needing you again[^"]+">↺ Needs my attention</);
  assert.doesNotMatch(menu(handled), /Mark handled/);
  const back = {...postableReview(), handled: {handled: false, how: "marked", at: "2026-12-17T08:00:00Z", back: ["x#1: new commits"]}};
  assert.match(menu(back), /data-act="handled" title="[^"]+">✓ Mark handled</);
  assert.match(menu({...postableReview(), status: "done"}), /data-act="handled" disabled title="This review is closed\.">✓ Mark handled</);
});

test("marking a review handled posts to the task owner's route and re-reads the reviews", async () => {
  const {context} = reviewHarness();
  const calls = [], drawn = [];
  context.fetch = async (url, options = {}) => {
    calls.push([url, options.body ? JSON.parse(options.body) : null]);
    return {ok: true, json: async () => url === "/api/tasks" ? {tasks: [{id: "T-900"}]} : {ok: true}};
  };
  Object.assign(context, {buildFilters: () => drawn.push("filters"), render: () => drawn.push("render"),
    buildSections: () => drawn.push("sections")});
  vm.runInContext(sharedHelpers()+block("async function reviewPostCall(", "// Post comments / Post verdict"), context);
  await context.reviewAct("T-008", {dataset: {act: "handled"}});
  await context.reviewAct("T-900", {dataset: {act: "unhandled"}});
  assert.deepEqual(calls, [["/api/reviews/handled", {task_id: "T-008", handled: true}], ["/api/tasks", null],
    ["/api/reviews/handled", {task_id: "T-900", handled: false}], ["/api/tasks", null]]);
  assert.deepEqual(drawn, ["filters", "render", "sections", "filters", "render", "sections"]);
  assert.equal(vm.runInContext("TASKS[0].id", context), "T-900");
});

const RV_URL = "https://github.com/example/ip.se.sw.fw/pull/11";
function postableReview(extra = {}) {
  return {id: "T-009", category: "code-review", status: "in-progress", title: "Feature <x>",
    reviews: [{repo: "ip.se.sw.fw", pr_number: 11, author: "bob", pr_url: RV_URL, review_status: "in-progress"}],
    review_drafts: [{id: "e".repeat(32), file: "T-009.md", updated_at: "2026-12-16T08:00:00Z",
      heads: [{pr_url: RV_URL, repo: "ip.se.sw.fw", pr_number: 11, head_sha: "a".repeat(40)}],
      findings: {file: "T-009.findings.json", counts: {blocker: 2, suggestion: 0, nit: 1, question: 0, praise: 0},
        verdicts: {[RV_URL]: "request-changes"},
        impact: {[RV_URL]: {score: 4, reason: "Reworks the <shared> init path."}}}, ...extra}]};
}
function reviewPlan(pr = {}) {
  return {mode: "verdict", postable: 1, needs_confirmation: false, prs: [{pr_url: RV_URL, label: "ip.se.sw.fw#11",
    action: "post", reason: "", head_reviewed: "a".repeat(40), head_live: "a".repeat(40), stale: false,
    recommended: "request-changes", event: "REQUEST_CHANGES", already_posted: 0, filtered_out: 0, warnings: [],
    inline: [{id: "F1", severity: "blocker", where: "drivers/x.c:12"}],
    in_body: [{id: "F2", severity: "nit", where: "drivers/<y>.c:3", reason: "line is not part of the diff"}],
    replies: [], ...pr}]};
}

test("a review row shows what was found, with the verdict and what was posted in their own column", () => {
  const {context, tasks} = reviewHarness();
  const cells = row => row.split(/(?=<td)/);
  const row = cells(context.reviewRowHtml(postableReview()));
  assert.equal(row.length, 12);
  const [verdict, review] = [row[6], row[7]];
  assert.match(verdict, /^<td data-sort-value="3"><b class="rv-verdict rv-verdict-request-changes">request-changes<\/b><br><small><span class="muted">not posted</);
  assert.match(review, /class="rv-sev rv-sev-blocker">2 blocker</);
  assert.match(review, /class="rv-sev rv-sev-nit">1 nit</);
  assert.doesNotMatch(review, /0 suggestion|praise|rv-verdict|recommends|rv-posted|<button/);

  const old = cells(context.reviewRowHtml(tasks[3]));  // draft written before findings files existed
  assert.match(old[6], /^<td data-sort-value="0"><span class="muted" title="This review has no findings file[^"]*">—</);
  assert.doesNotMatch(old[7], /rv-findings/);
  assert.match(cells(context.reviewRowHtml(tasks[1]))[6], /^<td data-sort-value="0"><span class="muted">—</);

  const posted = cells(context.reviewRowHtml(postableReview({posts: [
    {pr_url: RV_URL, event: "COMMENT", at: "2026-12-16T09:00:00Z", stale: false},
    {pr_url: RV_URL, event: "REQUEST_CHANGES", at: "2026-12-16T10:00:00Z", stale: true}]})));
  assert.match(posted[6], /class="rv-posted" title="ip\.se\.sw\.fw#11: request-changes, [^"]*\(head had moved\)">✓ posted request-changes</);

  const approve = postableReview();
  approve.review_drafts[0].findings.verdicts[RV_URL] = "approve";
  assert.match(context.reviewRowHtml(approve), /<td data-sort-value="1"><b class="rv-verdict rv-verdict-approve">approve</);
  assert.match(reviewHarness(false).context.reviewRowHtml(postableReview()), /2 blocker/);
});

test("a review of several PRs shows each PR's own verdict, never one for all", () => {
  const {context} = reviewHarness();
  const url = n => `https://github.com/example/r${n}/pull/${n}`;
  const review = {...postableReview(), reviews: [1, 2, 3, 4, 5].map(n => ({repo: `r${n}`, pr_number: n, pr_url: url(n), merged: n === 5}))};
  const newest = review.review_drafts[0];
  newest.heads = [1, 2].map(n => ({repo: `r${n}`, pr_number: n, pr_url: url(n)}));
  newest.pass = {n: 2, of: 2, kind: "re-review", why: "x"};
  newest.findings.verdicts = {[url(1)]: "approve", [url(2)]: "request-changes"};
  newest.posts = [{pr_url: url(1), event: "APPROVE", at: "2026-12-16T09:00:00Z"}];
  review.review_drafts.push({...newest, id: "f".repeat(32), updated_at: "2026-12-15T08:00:00Z",
    pass: {n: 1, of: 2, kind: "review", why: "first"},
    findings: {...newest.findings, verdicts: {[url(2)]: "comment", [url(3)]: "comment"}},
    posts: [{pr_url: url(2), event: "COMMENT", at: "2026-12-15T09:00:00Z"}]});
  const cell = context.reviewRowHtml(review).split(/(?=<td)/)[6];
  const lines = cell.split("<li").slice(1);
  assert.match(cell, /^<td data-sort-value="3">/);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /#1<\/span> <b class="rv-verdict rv-verdict-approve">approve<[^]*✓ posted</);
  assert.match(lines[1], /#2<[^]*>request-changes<[^]*Posted from pass 1[^]*>on GitHub: comment</);
  assert.match(lines[2], /#3<[^]*>comment<\/b> <small[^>]*>pass 1<[^]*not posted</);
  assert.match(lines[3], /#4<[^]*>not reviewed</);
  assert.doesNotMatch(lines[3], /approve|posted/);
  assert.match(lines[4], /#5<[^]*>—</);
  assert.match(context.reviewFindingsHtml(newest), /recommends<\/span> <span class="rv-pr-verdict">r1#1 <b[^>]*>approve<\/b><\/span> <span class="rv-pr-verdict">r2#2 <b[^>]*>request-changes</);
});

test("a review row shows the day it was added and which pass its newest review is", () => {
  const {context} = reviewHarness();
  const cells = row => row.split(/(?=<td)/);
  const review = {...postableReview(), created: "2026-12-10"};
  const first = review.review_drafts[0];
  const one = cells(context.reviewRowHtml(review));
  assert.match(one[9], /^<td data-sort-value="2026-12-10">10\/12\/2026<\/td>/);
  assert.match(one[10], /^<td data-sort-value="\d+">\d+d<\/td>/);
  assert.doesNotMatch(one[7], /rv-pass/);
  assert.match(cells(context.reviewRowHtml({...review, created: ""}))[9], /^<td data-sort-value="">—</);

  // A second pass that was not posted: the row says so, and what GitHub still shows.
  first.pass = {n: 1, of: 2, kind: "review", why: "first review"};
  first.posts = [{pr_url: RV_URL, event: "COMMENT", at: "2026-12-16T09:00:00Z", stale: false}];
  review.review_drafts.push({...first, id: "f".repeat(32), updated_at: "2026-12-17T08:00:00Z", posts: [],
    pass: {n: 2, of: 2, kind: "re-review", why: "new commits in <fw>#11"}});
  const two = cells(context.reviewRowHtml(review));
  assert.match(two[7], /href="\/review-drafts\/T-009\/f{32}"[^>]*>17\/12\/2026<\/a> <span class="badge rv-pass" title="Pass 2 of 2 · re-review: new commits in &lt;fw&gt;#11">pass 2</);
  assert.match(two[6], /class="rv-posted-old" title="Posted from pass 1; the newest pass is not posted\.\nip\.se\.sw\.fw#11: comment, [^"]*">on GitHub: comment · pass 1</);
});

test("a review row keeps its actions in one menu; what cannot run is listed disabled with the reason", () => {
  const {context, tasks} = reviewHarness();
  context.wsRoster = () => [{slot: "review_01", label: "review_01"}];
  const row = context.reviewRowHtml(postableReview());
  assert.match(row, /<td class="rv-actions-cell"><button type="button" class="btn rv-actions" aria-haspopup="menu" aria-expanded="false" title="Actions" aria-label="Actions for T-009">⋯<\/button><\/td>$/);
  assert.doesNotMatch(row, /data-rv-post|data-review-now|View review/);
  const menu = task => context.reviewMenuHtml(context.reviewActions(task));
  const labels = html => Array.from(html.matchAll(/role="menuitem"[^>]*>([^<]+)</g), m => m[1]);

  const open = menu(postableReview());
  assert.deepEqual(labels(open), ["View review", "Post comments…", "Post verdict…", "↻ Re-review now…",
    "✎ Give feedback…", "⌂ Take on by hand…", "✓ Mark handled"]);
  assert.match(open, /<a role="menuitem" href="\/review-drafts\/T-009\/e{32}" target="_blank" rel="noopener"/);
  assert.match(open, /data-act="post-comments" data-draft="e{32}" title="Post the findings[^"]+">Post comments…</);
  assert.match(open, /data-act="post-verdict" data-draft="e{32}" title="[^"]+">Post verdict…</);
  assert.match(open, /data-act="review-now" title="Review again now[^"]+">/);
  assert.match(open, /data-act="show" data-focus="\.rv-fb-text" title="[^"]+">✎ Give feedback…</);
  assert.match(open, /data-act="show" data-focus="\.rv-ws-pick, \[data-review-take\]" title="[^"]+">⌂ Take on by hand…</);
  assert.match(open, /class="menu-sep" role="separator"/);
  assert.doesNotMatch(open, /disabled/);

  const old = menu(tasks[3]);  // draft written before findings files existed
  assert.match(old, /<a role="menuitem" href="\/review-drafts\/T-008\/d{32}"/);
  assert.match(old, /data-act="post-comments"[^>]* disabled title="This draft has no findings file[^"]*">/);
  assert.match(old, /data-act="post-verdict"[^>]* disabled /);

  const none = menu(tasks[1]);  // no review written yet
  assert.match(none, /<button type="button" role="menuitem" data-act="" disabled title="No review was written yet\.">View review</);
  assert.match(none, /data-act="post-verdict" disabled title="No review was written yet\."/);
  assert.match(none, /data-act="review-now" title="Review now[^"]+">✦ Review now…</);
  assert.match(none, /data-focus="\.rv-fb-text" disabled title="Feedback is given on a written review; there is none yet\."/);

  const closed = menu({...postableReview(), status: "done"});
  assert.match(closed, /<a role="menuitem" href=/);
  assert.match(closed, /data-act="post-verdict"[^>]* disabled title="This review is closed\."/);
  assert.match(closed, /data-act="review-now" disabled title="This review is closed\.">↻ Re-review now…</);
  assert.match(closed, /data-focus="\.rv-fb-text" disabled title="This review is closed\."/);
  assert.match(closed, /disabled title="This review is closed\.">⌂ Take on by hand…</);

  context.ACTION_UI.jobs = [{kind: "auto-review", task_id: "T-009", status: "running"}];
  assert.match(menu(postableReview()), /data-act="review-now" disabled title="An automatic review of this feature is already queued or running[^"]*">/);
  context.ACTION_UI.jobs = [];
  const held = menu({...postableReview(), workspace: "review_01"});
  assert.match(held, /data-act="review-now" disabled title="Taken on by hand in review_01[^"]*">/);
  assert.match(held, /data-act="show" data-focus="\[data-review-free\]" title="[^"]+">⌂ Manual review in review_01…</);
  const auto = menu({...postableReview(), workspace: "review_01", auto_review: {state: "running", slot: "review_01"}});
  assert.match(auto, /disabled title="The automatic review holds review_01 while it runs\.">⌂ Take on by hand…</);

  assert.deepEqual(Array.from(reviewHarness(false).context.reviewActions(postableReview())), []);
  assert.match(reviewHarness(false).context.reviewRowHtml(postableReview()), /<td class="rv-actions-cell"><\/td>$/);
});

test("a review shows its impact score and the attention it suggests; Settings move the thresholds", () => {
  const {context, tasks, filters, ids} = reviewHarness();
  const review = postableReview();
  const row = context.reviewRowHtml(review);
  assert.match(row, /<td data-sort-value="4" title="ip\.se\.sw\.fw#11: 4\/5 High\. Reworks the &lt;shared&gt; init path\.">/);
  assert.match(row, /class="badge rv-impact rv-impact-4">4\/5 High<\/span><br><small class="rv-attn rv-attn-full">Review every line</);
  assert.match(context.reviewRowHtml(tasks[3]), /<td data-sort-value="0"><span class="muted">—</);
  assert.equal(context.reviewImpact(tasks[3]).level, "none");

  // A feature takes the highest score of its PRs.
  const other = "https://github.com/example/ip.d2d.sw.fw/pull/5";
  const two = postableReview();
  two.review_drafts[0].heads.push({pr_url: other, repo: "ip.d2d.sw.fw", pr_number: 5, head_sha: "c".repeat(40)});
  two.review_drafts[0].findings.impact = {[RV_URL]: {score: 2, reason: "Debug print."}, [other]: {score: 3, reason: "One driver."}};
  const impact = context.reviewImpact(two);
  assert.deepEqual([impact.score, impact.level, impact.prs.map(p => p.label).join()], [3, "skim", "ip.se.sw.fw#11,ip.d2d.sw.fw#5"]);
  two.review_drafts[0].findings.impact[other].score = 1;
  assert.equal(context.reviewImpact(two).level, "trust");
  assert.match(context.reviewRowHtml(two), /rv-impact-2">2\/5 Low<\/span><br><small class="rv-attn rv-attn-trust">Post as is</);

  context.BOOT.settings = {settings: {reviews: {impact_full_from: 5, impact_skim_from: 2}}};
  assert.equal(context.reviewImpact(review).level, "skim");
  assert.equal(context.reviewImpact(two).level, "skim");
  context.BOOT.settings = null;

  tasks.push(review, {...two, id: "T-010"});
  filters["rv-impact"] = ["full"];
  assert.deepEqual(ids(), ["T-009"]);
  filters["rv-impact"] = ["trust", "none"];
  assert.deepEqual(ids(), ["T-008", "T-010", "T-003"]);
  filters["rv-impact"] = [];

  assert.match(context.reviewImpactNote(review), /class="rv-impact-note rv-attn-full">Impact 4\/5 \(High\): read the review and the change line by line before posting\./);
  assert.match(context.reviewImpactNote(two), /rv-attn-trust">Impact 2\/5 \(Low\): fine to post as is\./);
  assert.equal(context.reviewImpactNote(tasks[3]), "");
  const why = context.reviewImpactWhy(review);
  assert.match(why, /<b>Impact<\/b> <span class="badge rv-impact rv-impact-4">4\/5 High<\/span> <span class="rv-attn rv-attn-full">Review every line</);
  assert.match(why, /<li>ip\.se\.sw\.fw#11: 4\/5 High\. Reworks the &lt;shared&gt; init path\.<\/li>/);
});

test("the post dialog lists per PR what goes inline, into the body, and what stops a post", () => {
  const {context} = reviewHarness();
  const html = context.reviewPlanHtml(reviewPlan({already_posted: 1, filtered_out: 2}), "verdict");
  assert.match(html, /<a href="https:\/\/github\.com\/example\/ip\.se\.sw\.fw\/pull\/11"[^>]*>ip\.se\.sw\.fw#11<\/a><select data-rv-event=/);
  assert.match(html, /<option value="request-changes" selected>request-changes \(recommended\)</);
  assert.match(html, /<option value="approve">approve</);
  assert.match(html, /<option value="skip">skip this PR</);
  assert.match(html, /1 inline comment · 1 finding in the review body/);
  assert.match(html, /1 already posted · 2 left out by Settings › Reviews/);
  assert.match(html, /<summary>2 findings to post<\/summary>/);
  assert.match(html, /<code>drivers\/&lt;y&gt;\.c:3<\/code> <small class="muted">in the review body: line is not part of the diff</);
  assert.doesNotMatch(html, /rv-plan-warn|rv-plan-bad/);

  assert.doesNotMatch(context.reviewPlanHtml(reviewPlan({event: "COMMENT"}), "comments"), /<select/);
  const approve = context.reviewPlanHtml(reviewPlan({event: "APPROVE"}), "verdict");
  assert.match(approve, /<option value="approve" selected>approve</);
  assert.match(approve, /<option value="request-changes">request-changes \(recommended\)</);

  const stale = context.reviewPlanHtml(reviewPlan({action: "confirm-stale", stale: true, head_live: "b".repeat(40),
    warnings: ["the PR head moved since the review", "the PR is a draft"]}), "comments");
  assert.match(stale, /changed since the review: reviewed <code>a{12}<\/code>, now <code>b{12}<\/code>/);
  assert.match(stale, /⚠ the PR is a draft/);
  assert.equal(stale.match(/rv-plan-warn/g).length, 2);
  const rewritten = context.reviewPlanHtml(reviewPlan({action: "confirm-stale", stale: true, head_live: "b".repeat(40),
    warnings: ["the PR head moved since the review and the reviewed commit is no longer in the PR"]}), "comments");
  assert.match(rewritten, /branch rewritten\): every finding goes into the review body/);

  const blocked = context.reviewPlanHtml(reviewPlan({action: "blocked", inline: [], in_body: [],
    reason: "you have a pending <review> on this PR"}), "verdict");
  assert.match(blocked, /class="rv-plan-pr rv-plan-off"/);
  assert.match(blocked, /class="rv-plan-bad">Not posted: you have a pending &lt;review&gt; on this PR</);
  assert.doesNotMatch(blocked, /<details>/);
  const skipped = context.reviewPlanHtml(reviewPlan({action: "skip", event: null, reason: "skipped by choice"}), "verdict");
  assert.match(skipped, /<option value="skip" selected>skip this PR</);
  assert.match(skipped, /class="muted">skipped by choice</);
});

function postDialogHarness(plan, {confirmed = true} = {}) {
  const {context} = reviewHarness();
  const element = () => {
    const handlers = {};
    return {handlers, className: "", innerHTML: "", textContent: "", disabled: false, isConnected: true,
      classList: {add() {}, remove() {}}, parts: {},
      addEventListener(type, handler) { handlers[type] = handler; },
      querySelector(selector) { return this.parts[selector] ||= element(); },
      querySelectorAll: () => [], remove() { this.isConnected = false; }};
  };
  const overlay = element();
  const calls = [], asked = [], polled = [];
  Object.assign(context.document, {createElement: () => overlay, body: {appendChild() {}}});
  Object.assign(context, {
    confirm: text => { asked.push(text); return confirmed; }, alert: text => { throw new Error(text); },
    pollAlign: async (job, label) => { polled.push([job, label]); },
    buildFilters() {}, render() {}, buildSections() {}, WORKSPACES: {},
    fetch: async (path, options) => {
      if (!options || !options.method) return {ok: true, json: async () => ({tasks: [{id: "T-reloaded"}]})};
      calls.push([path, JSON.parse(options.body)]);
      return {ok: true, json: async () => path.endsWith("post-plan") ? {ok: true, plan} : {ok: true, align_job: "action-9"}};
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {context, overlay, calls, asked, polled, settle,
    submit: () => overlay.parts.form.handlers.submit({preventDefault() {}})};
}

test("posting from the dialog sends the confirmed heads; a changed PR is posted only after a second yes", async () => {
  const draft = "e".repeat(32);
  let h = postDialogHarness(reviewPlan());
  h.context.reviewPostDialog(postableReview(), draft, "verdict");
  await h.settle();
  const button = h.overlay.parts["[data-rv-submit]"];
  assert.deepEqual(h.calls, [["/api/reviews/post-plan", {task_id: "T-009", draft_id: draft, mode: "verdict", events: {}}]]);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Post to 1 PR");
  await h.submit();
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.calls[1], ["/api/reviews/post", {task_id: "T-009", draft_id: draft, mode: "verdict", events: {},
    allow_stale: false, expect: {[RV_URL]: "a".repeat(40)}}]);
  assert.deepEqual(h.polled, [["action-9", "Posting review…"]]);
  assert.equal(h.overlay.isConnected, false);
  assert.equal(h.context.TASKS[0].id, "T-reloaded");

  const moved = reviewPlan({action: "confirm-stale", stale: true, head_live: "b".repeat(40)});
  h = postDialogHarness(moved, {confirmed: false});
  h.context.reviewPostDialog(postableReview(), draft, "comments");
  await h.settle();
  await h.submit();
  assert.match(h.asked[0], /ip\.se\.sw\.fw#11 changed since this review was written[\s\S]*Are you sure you want to post them\?/);
  assert.equal(h.calls.length, 1);  // declined: nothing sent
  assert.equal(h.overlay.isConnected, true);

  h = postDialogHarness(moved);
  h.context.reviewPostDialog(postableReview(), draft, "comments");
  await h.settle();
  await h.submit();
  assert.deepEqual(h.calls[1][1], {task_id: "T-009", draft_id: draft, mode: "comments", events: {},
    allow_stale: true, expect: {[RV_URL]: "b".repeat(40)}});

  h = postDialogHarness({...reviewPlan({action: "blocked", reason: "the PR is merged"}), postable: 0});
  h.context.reviewPostDialog(postableReview(), draft, "comments");
  await h.settle();
  assert.equal(h.overlay.parts["[data-rv-submit]"].disabled, true);
  assert.equal(h.overlay.parts["[data-rv-submit]"].textContent, "Nothing to post");
  await h.submit();
  assert.equal(h.calls.length, 1);
});

test("task selection prunes hidden rows, edits multiple fields, and scopes review scans", () => {
  const context=vm.createContext({
    selectedTaskIds:new Set(["T-001","T-002","T-003","T-hidden"]),
    prs:task=>task.reviews||[],
  });
  vm.runInContext(block("function taskHasOpenReview(", "function taskBulkDialog("),context);
  const tasks=[
    {id:"T-001",revision:"r1",category:"code-review",status:"in-progress",
      reviews:[{review_status:"pending"},{review_status:"approved"}]},
    {id:"T-002",revision:"r2",category:"code-review",status:"done",
      reviews:[{review_status:"merged",merged:true}]},
    {id:"T-003",revision:"r3",category:"development",status:"todo"},
  ];
  context.pruneTaskSelection(tasks);
  assert.deepEqual(Array.from(context.selectedTaskIds),["T-001","T-002","T-003"]);
  assert.deepEqual(Array.from(context.openReviewTaskIds(tasks)),["T-001"]);
  assert.deepEqual(JSON.parse(JSON.stringify(context.taskBulkEdits(tasks,{
    priority:"high",complexity:"small",
  }))),[
    {id:"T-001",expected_revision:"r1",priority:"high",complexity:"small"},
    {id:"T-002",expected_revision:"r2",priority:"high",complexity:"small"},
    {id:"T-003",expected_revision:"r3",priority:"high",complexity:"small"},
  ]);
});

test("category summaries exclude reviews and total multiple categories", () => {
  const {context, filters, elements} = harness();
  context.renderStats();
  assert.match(elements.stats.innerHTML, />5<\/div><div class="l">Total/);
  filters.category = ["planning", "development"];
  context.renderStats();
  assert.match(elements.stats.innerHTML, />2<\/div><div class="l">Total/);
  assert.doesNotMatch(elements.stats.innerHTML, /Merged/);
});

test("Tasks keeps the work route without category tabs; review controls live in Reviews", () => {
  assert.match(source, /id:"work",\s+label:"Tasks"/);
  assert.match(source, /id:"reviews",\s+label:"Reviews"/);
  assert.doesNotMatch(source, /\b(activeTab|TAB_DEFS|buildTabs|selectTab|applyTabPreset)\b/);
  assert.doesNotMatch(template, /<nav class="tabs" id="tabs">/);
  const work = template.slice(template.indexOf('<div id="sec-work"'), template.indexOf("<!-- /sec-work -->"));
  const reviews = template.slice(template.indexOf('<div id="sec-reviews"'), template.indexOf("<!-- /sec-reviews -->"));
  assert.doesNotMatch(work, /id="(row-review|o-review|review-scan|dd-reviewstatus|dd-author)"/);
  for (const id of ["rv-q","rv-state","rv-impact","rv-author","rv-repo","rv-hidedone","rv-hidehandled","rv-hasdraft","review-scan","rv-body"])
    assert.match(reviews, new RegExp('id="'+id+'"'));
  assert.doesNotMatch(source, /\{key:"(reviewstatus|prs|author)"/);
  assert.match(source, /btn\.style\.display=SERVED\?"":"none"/);
});

test("task deep links clear conflicting filters and reveal completed records", () => {
  const {context, elements, filters} = harness();
  const events = [];
  filters.category = ["development"];
  elements.reset = {click() {
    Object.keys(filters).forEach(key => delete filters[key]);
    elements["o-hidedone"].checked = true;
  }};
  Object.assign(context, {
    selectSection: id => events.push(id),
    render() {},
    taskOpenRows: new Set(),
    setHash: hash => events.push(hash),
    CSS: {escape: value => value},
  });
  context.document.querySelector = () => ({
    click: () => events.push("expanded"),
    scrollIntoView() {},
  });
  vm.runInContext(block("function goItem(", "function applyHash("), context);
  context.goItem("task", "T-005");
  assert.deepEqual(filters, {});
  assert.equal(elements["o-hidedone"].checked, false);
  assert.equal(elements.q.value, "T-005");
  assert.deepEqual(events, ["work", "expanded", "task/T-005"]);
  // a review record opens in Reviews, whichever link kind named it
  events.length = 0;
  context.goReview = task => events.push("review:"+task.id);
  context.goItem("task", "T-004");
  context.goItem("review", "T-003");
  assert.deepEqual(events, ["review:T-004", "review:T-003"]);
});

test("workspace top Refresh only reloads saved data and renders without a status job", async () => {
  const calls = [], rendered = [];
  const saved = {roster: [{slot: "one", status: {checked: "saved"}}]};
  const button = {disabled: false, classList: {add() {}, remove() {}}};
  const note = {textContent: ""};
  const context = vm.createContext({
    SERVED: true, activeSection: "ws", WORKSPACES: {},
    selectedTaskIds:new Set(["T-001"]), taskSelectionMessage:"old selection",
    document: {getElementById: id => id === "refresh" ? button : note},
    fetch: async (url, options) => {
      calls.push({url, options});
      return {ok: true, json: async () => ({tasks: [{id: "T-1", title: "Saved title"}],
        workspaces: saved})};
    },
    buildSections() {}, renderWorkspaces() { rendered.push("workspaces"); },
    clearDomainStaleForSection(section) { assert.equal(section,"ws"); },
    wsRefresh() { throw new Error("Live checks must not run"); },
  });
  vm.runInContext(block("async function refreshData()", 'document.getElementById("refresh").addEventListener'), context);
  await context.refreshData();
  assert.deepEqual(calls, [{url: "/api/tasks", options: calls[0].options}]);
  assert.equal(calls[0].options.method, undefined);
  assert.equal(context.WORKSPACES, saved);
  assert.equal(context.TASKS[0].title, "Saved title");
  assert.equal(context.selectedTaskIds.size, 0);
  assert.equal(context.taskSelectionMessage, "");
  assert.deepEqual(rendered, ["workspaces"]);
  assert.match(note.textContent, /live status not checked/);
  assert.equal(button.disabled, false);
});

test("workspace top Refresh reports saved-data failures and keeps previous readings", async () => {
  const saved = {roster: []}, note = {textContent: ""};
  const context = vm.createContext({
    SERVED: true, activeSection: "ws", WORKSPACES: saved,
    selectedTaskIds:new Set(["T-001"]), taskSelectionMessage:"old selection",
    document: {getElementById: id => id === "refresh" ? null : note},
    fetch: async () => ({ok: false, json: async () => ({error: "database unavailable"})}),
  });
  vm.runInContext(block("async function refreshData()", 'document.getElementById("refresh").addEventListener'), context);
  await context.refreshData();
  assert.equal(context.WORKSPACES, saved);
  assert.equal(note.textContent, "Refresh failed: database unavailable");
});

test("main VM, other-machine and per-card status checks use distinct scopes and reload after completion", async () => {
  for (const [slot, scope, expected] of [
    [null, "local", "/api/ws-refresh"],
    [null, "remote", "/api/ws-check-vm"],
    ["remote/one", "local", "/api/ws-refresh/remote%2Fone"],
  ]) {
    const events = [];
    const context = vm.createContext({
      fetch: async (url, options) => {
        events.push([url, options.method]);
        return {ok: true, json: async () => ({align_job: "job-1"})};
      },
      pollAlign: async (id, title) => { events.push([id, title]); return {status: "done"}; },
      wsReload: async () => { events.push("reloaded"); },
    });
    vm.runInContext(block("async function wsRefresh(", "async function wsShowLog("), context);
    await context.wsRefresh(slot, scope);
    assert.deepEqual(events[0], [expected, "POST"]);
    assert.equal(events[2], "reloaded");
    assert.match(events[1][1], slot ? /Checking workspace/ :
      scope === "remote" ? /Checking workspaces on other machines/ : /^Checking workspaces…$/);
  }
});

test("workspace check buttons retain explicit labels and top refresh never becomes a status check", () => {
  assert.match(source, /class="ws-refresh-local btn"[^>]*>↻ Check status<\/button>/);
  assert.match(source, /\$\{others\?`<button class="ws-check-vm btn"[^>]*>↻ Check other machines<\/button>`:""\}/);
  assert.match(source, /const others=wsRoster\(\)\.some\(s=>s\.target\);/);
  assert.doesNotMatch(source, /Refresh local|Check local status|↻ Check VM status/);
  assert.match(source, /refresh\.innerHTML=`<span class="ico">↻<\/span> Refresh`/);
  assert.match(source, /b\.classList\.contains\("ws-check-vm"\)\?"remote":"local"/);
});

test("workspaces name the portal host Main VM and never offer it as a remote target", () => {
  assert.match(source, /<option value="">Main VM \(this machine\)<\/option>/);
  assert.match(source, /\(WORKSPACES\.targets\|\|\[\]\)\.filter\(t=>!\(WORKSPACES\.home_targets\|\|\[\]\)\.includes\(t\)\)/);
  assert.match(source, /\$\{s\.target\?"Remote · "\+esc\(s\.target\):"Main VM"\}/);
  assert.doesNotMatch(source, /Local machine|:"Local"\)?\}/);
  assert.match(source, /workspaces:"Workspaces",team:"Team activity"/);
});

test("portal tables expose shared sort and resize standard", () => {
  assert.match(source, /const TABLE_STD_KEY = "portal-table-std-v1"/);
  assert.match(source, /window\.PortalTableUI = \{apply: applyTableStandards\}/);
  assert.match(source, /className = "col-resizer"/);
  assert.match(source, /table\.style\.tableLayout = "fixed"/);
  // Coverage does not depend on each renderer asking for it.
  assert.match(source, /new MutationObserver\(/);
  assert.match(source, /if\(tableStdCells\(table\)\.some\(th=>!tableStdWired\(th\)\)\) wireTableResize\(table\)/);
  assert.match(source, /data-reset-widths>Reset table column widths</);
  assert.match(source, /removeItem\(PORTAL_LAYOUT_KEY\); \}catch\(_\)\{\}\n    resetTableWidths\(\);/);
});

function tableStdContext(){
  const context = vm.createContext({});
  vm.runInContext(block("const TABLE_STD_KEY", "function tableStdSkips(")
    + "\nthis.api={tableStd,tableStdKey,tableStdPref,tableStdCol,tableStdSaved,tableStdForget,tableStdLayout,tableStdRename,TABLE_STD_MIN};", context);
  return context.api;
}

test("Reviews keeps the widths and sort saved before its columns moved and got names", () => {
  const stored = {"rv-tbl": {widths: {1: 520, 6: 300, 8: 60}, sort: {index: 6, dir: -1}},
    other: {widths: {6: 99}, sort: {index: 6, dir: 1}}};
  const context = vm.createContext({localStorage: {getItem: () => JSON.stringify(stored),
    setItem: (key, value) => { context.saved = JSON.parse(value); }}});
  vm.runInContext(block("const TABLE_STD_KEY", "function tableStdSkips(")
    + "\nthis.api={tableStd,tableStdSaved,tableStdRename};", context);
  const {tableStd, tableStdSaved, tableStdRename} = context.api;
  const plain = value => JSON.parse(JSON.stringify(value));
  // On load: the old Review width and sort follow Review to its new place.
  assert.deepEqual(plain(tableStd["rv-tbl"]),
    {widths: {feature: 520, review: 300, age: 60}, sort: {index: 7, dir: -1}, named: 1});
  assert.deepEqual(plain(context.saved), plain(tableStd));
  assert.deepEqual(plain(tableStd.other), stored.other);
  assert.equal(tableStdSaved(tableStd["rv-tbl"], "verdict", 6), 0);
  assert.equal(tableStdSaved(tableStd["rv-tbl"], "review", 7), 300);
  // Once only: what is saved in the new layout is left alone.
  tableStd["rv-tbl"].sort = {index: 6, dir: 1};
  assert.equal(tableStdRename(tableStd["rv-tbl"], ["id"], [3]), false);
  assert.equal(tableStd["rv-tbl"].sort.index, 6);
  // A sort on a column that is gone is dropped; named widths are kept.
  const gone = {widths: {0: 40, 1: 50, keep: 70}, sort: {index: 1, dir: 1}};
  assert.equal(tableStdRename(gone, ["id", ""], [0]), true);
  assert.deepEqual(plain(gone), {widths: {id: 40, keep: 70}, named: 1});

  // A browser with nothing saved is marked, so its later sort is not shifted.
  const fresh = vm.createContext({});
  vm.runInContext(block("const TABLE_STD_KEY", "function tableStdSkips(") + "\nthis.api={tableStd};", fresh);
  assert.deepEqual(plain(fresh.api.tableStd), {"rv-tbl": {named: 1}, "pr-feature-tbl": {named: 1}});
});

test("PRs feature table keeps the widths and sort saved before Added and Changed went in", () => {
  const stored = {"pr-feature-tbl": {widths: {0: 40, 1: 480, 5: 210}, sort: {index: 5, dir: -1}},
    "pr-list": {widths: {1: 300}, sort: {index: 5, dir: 1}}};
  const context = vm.createContext({localStorage: {getItem: () => JSON.stringify(stored),
    setItem: (key, value) => { context.saved = JSON.parse(value); }}});
  vm.runInContext(block("const TABLE_STD_KEY", "function tableStdSkips(")
    + "\nthis.api={tableStd,tableStdSaved};", context);
  const {tableStd, tableStdSaved} = context.api;
  const plain = value => JSON.parse(JSON.stringify(value));
  // The old Actions width and sort follow Actions past the two new columns.
  assert.deepEqual(plain(tableStd["pr-feature-tbl"]),
    {widths: {sel: 40, feature: 480, actions: 210}, sort: {index: 7, dir: -1}, named: 1});
  assert.equal(tableStdSaved(tableStd["pr-feature-tbl"], "added", 5), 0);
  assert.equal(tableStdSaved(tableStd["pr-feature-tbl"], "actions", 7), 210);
  assert.deepEqual(plain(context.saved["pr-feature-tbl"]), plain(tableStd["pr-feature-tbl"]));
  // The PR list only gained columns at its end: a width saved by position still applies.
  assert.deepEqual(plain(tableStd["pr-list"]), stored["pr-list"]);
  assert.equal(tableStdSaved(tableStd["pr-list"], "title", 1), 300);
  assert.equal(tableStdSaved(tableStd["pr-list"], "opened", 6), 0);
  const header = template
    .split('<table id="pr-feature-tbl">')[1].split("</thead>")[0];
  assert.deepEqual([...header.matchAll(/data-col-key="([a-z]+)"/g)].map(match => match[1]),
    ["sel", "feature", "priority", "state", "prs", "added", "changed", "actions"]);
});

test("resized tables keep every other column and grow sideways", () => {
  const {tableStdLayout, TABLE_STD_MIN} = tableStdContext();
  const plain = values => Array.from(values);
  // Only the dragged column changes; the table outgrows its 600px frame.
  assert.deepEqual(plain(tableStdLayout([100.6, 200.2, 300.9], [0, 350, 0], 600)), [100, 350, 300]);
  // Narrowing leaves the slack to the last column, so the table still fills the frame.
  assert.deepEqual(plain(tableStdLayout([100, 200, 300], [0, 120, 0], 600)), [100, 120, 380]);
  // Untouched columns are rounded down, never past the frame.
  assert.deepEqual(plain(tableStdLayout([199.6, 199.6, 199.6], [0, 0, 0], 599)), [199, 199, 201]);
  assert.deepEqual(plain(tableStdLayout([100, 200], [5, 0], 100)), [TABLE_STD_MIN, 200]);
  assert.deepEqual(plain(tableStdLayout([], [], 500)), []);
});

test("column widths are stored per table and per named column", () => {
  const {tableStd, tableStdKey, tableStdPref, tableStdCol, tableStdSaved, tableStdForget} = tableStdContext();
  assert.equal(tableStdKey({dataset: {tableKey: "pr-list"}, id: "x", classList: ["pr-tbl"]}), "pr-list");
  assert.equal(tableStdKey({dataset: {}, id: "bug-tbl", classList: []}), "bug-tbl");
  // A table without key or id still gets a slot of its own kind, not one shared by all.
  assert.equal(tableStdKey({dataset: {}, id: "", classList: ["some-tbl"]}), "some-tbl");
  const table = {dataset: {}, id: "bug-tbl", classList: []};
  assert.equal(tableStdPref(table), tableStdPref(table));
  assert.equal(tableStd["bug-tbl"], tableStdPref(table));

  assert.equal(tableStdCol({dataset: {}}, 3), "3");
  assert.equal(tableStdCol({dataset: {bkey: "summary"}}, 3), "summary");
  assert.equal(tableStdCol({dataset: {colKey: "owner", bkey: "x"}}, 3), "owner");
  // Tasks hides columns: the position in the full column list wins, -1 is not resizable.
  assert.equal(tableStdCol({dataset: {stdIndex: "5", key: "status"}}, 2), "5");
  assert.equal(tableStdCol({dataset: {stdIndex: "-1"}}, 0), null);
  assert.equal(tableStdCol({dataset: {noResize: ""}}, 1), null);

  const pref = {widths: {3: 140, summary: 320, 5: 90}};
  assert.equal(tableStdSaved(pref, "summary", 3), 320);
  // A width saved by position before the column had a name still applies.
  assert.equal(tableStdSaved(pref, "owner", 5), 90);
  assert.equal(tableStdSaved(pref, "3", 3), 140);
  assert.equal(tableStdSaved(pref, "4", 5), 0);
  assert.equal(tableStdSaved(pref, null, 3), 0);
  assert.equal(tableStdSaved({}, "summary", 3), 0);
  tableStdForget(pref, "owner", 5);
  assert.equal(tableStdSaved(pref, "owner", 5), 0);
  tableStdForget(pref, "3", 3);
  assert.deepEqual(Object.keys(pref.widths), ["summary"]);
});

test("every portal table has its own key for the table standard", () => {
  const files = {
    "portal.py": template,
    "assets/portal.js": source,
    "assets/team.js": fs.readFileSync(path.join(__dirname, "..", "assets", "team.js"), "utf8"),
    "assets/flash.js": fs.readFileSync(path.join(__dirname, "..", "assets", "flash.js"), "utf8"),
  };
  const keys = new Map();
  let unkeyed = 0;
  for(const [name, text] of Object.entries(files)){
    for(const [tag] of text.matchAll(/<table\b[^>]*>/g)){
      const key = (tag.match(/\b(?:data-table-key|id)="([^"]+)"/)||[])[1];
      if(!key){ unkeyed += 1; continue; }
      assert.ok(!keys.has(key), `table key ${key} is used by ${keys.get(key)} and ${name}`);
      keys.set(key, name);
    }
  }
  // The only table without a key is the Markdown renderer's, which the standard skips.
  assert.equal(unkeyed, 1);
  assert.match(source, /out\.push\('<div class="tbl-scroll"><table><thead><tr>'\+head\.map\(c=>"<th>"\+mdSpan/);
  assert.match(source, /!!table\.closest\("\.md, \.ai-answer"\)/);
});

test("PR feature editor is a collapsible disclosure, collapsed by default and remembered", () => {
  const row = block("function prFeatureRow", "function mdInline");
  assert.match(row, /<details class="pr-edit-wrap" data-fid="/);
  assert.match(row, /PR_EDIT_OPEN\.has\(String\(f\.id\)\)\?" open":""/);
  assert.match(row, /<summary>Edit feature<\/summary>/);
  assert.match(row, /<\/div><\/div><\/details>'/);
  assert.doesNotMatch(row, /<h4>Edit feature<\/h4>/);
  const render = block("function renderPrs", "function prFeatureRow");
  assert.match(render, /details\.pr-edit-wrap/);
  assert.match(render, /PR_EDIT_OPEN\.add\(d\.dataset\.fid\)/);
  assert.match(render, /PR_EDIT_OPEN\.delete\(d\.dataset\.fid\)/);
});

test("workspace error banner collapses repeated per-repo failures", () => {
  const context = vm.createContext({});
  vm.runInContext(block("function wsErrorSummary(", "function wsUnknown("), context);
  const denied = "git@github.com: Permission denied (publickey). fatal: Could not read";
  assert.equal(context.wsErrorSummary([denied, denied, denied].join("; ")), `${denied} (\u00d73 repos)`);
  assert.equal(context.wsErrorSummary("a; b; a"), "a (\u00d72 repos); b");
  assert.equal(context.wsErrorSummary("single failure"), "single failure");
  assert.equal(context.wsErrorSummary(""), "");
});

test("workspace action banner shows live steps, counts, detail and failures", () => {
  const els = {"align-banner": {style: {}}, "align-spin": {style: {}},
    "align-title": {textContent: ""}, "align-body": {innerHTML: "", insertAdjacentHTML(pos, html) { this.innerHTML += html; }}};
  const context = vm.createContext({document: {getElementById: id => els[id]},
    esc: s => String(s).replace(/</g, "&lt;"), ALIGN_ICONS: {}});
  vm.runInContext(block("function wsErrorSummary(", "function wsUnknown(")
    + block("function alignRepoRow(", "async function pollAlign("), context);
  context.renderAlign({kind: "workspace-action", action: "free", slot: "two", status: "running",
    steps: [
      {key: "return", label: "Returning repositories", state: "done", done: 33, total: 33,
        errors: ["a: denied", "b: denied"]},
      {key: "sync", label: "Running octl ws sync", state: "running", detail: "Fetching <x>"}]});
  assert.equal(els["align-title"].textContent, "free · two · Running octl ws sync");
  const html = els["align-body"].innerHTML;
  assert.match(html, /33\/33/);
  assert.match(html, /2 repo failure\(s\)/);
  assert.match(html, /denied \(\u00d72 repos\)/);
  assert.match(html, /Fetching &lt;x>/);
  assert.match(html, /ab-step-running/);
});

test("workspace action banner exposes pending approval and saved stash recovery", () => {
  const els = {"align-banner": {style: {}}, "align-spin": {style: {}},
    "align-title": {textContent: ""}, "align-body": {innerHTML: "", insertAdjacentHTML(pos, html) { this.innerHTML += html; }}};
  const context = vm.createContext({document: {getElementById: id => els[id]},
    esc: s => String(s).replace(/</g, "&lt;"), ALIGN_ICONS: {}});
  vm.runInContext(block("function wsErrorSummary(", "function wsUnknown(")
    + block("function alignRepoRow(", "async function pollAlign("), context);
  context.renderAlign({id:"approval-1",kind:"workspace-action",action:"free",
    slot:"two",status:"approval_required",steps:[],repos:[],message:"No changes made"});
  assert.match(els["align-title"].textContent,/approval required/);
  assert.match(els["align-body"].innerHTML,/data-workspace-approval="approval-1"/);
  context.renderAlign({id:"sync-approval",kind:"workspace-action",action:"sync",
    slot:"two",status:"approval_required",steps:[],repos:[]});
  assert.match(els["align-body"].innerHTML,/data-workspace-approval="sync-approval">Force sync/);
  context.renderAlign({kind:"workspace-action",action:"free",slot:"two",status:"done",
    steps:[],repos:[],stashes:[{path:"/repo/<one>",branch:"dev/test",oid:"abc123"}]});
  assert.match(els["align-body"].innerHTML,/git stash apply --index/);
  assert.match(els["align-body"].innerHTML,/\/repo\/&lt;one>/);
  assert.match(els["align-body"].innerHTML,/abc123/);
  context.renderAlign({kind:"workspace-action",action:"sync",slot:"two",status:"running",
    steps:[],repos:[],warnings:["automatic stash <warning>","octl may rebase"]});
  assert.match(els["align-body"].innerHTML,/automatic stash &lt;warning>/);
  assert.match(els["align-body"].innerHTML,/octl may rebase/);
});

function bannerHarness(jobs=[], storage={}) {
  const elements = {
    "align-banner": {style: {}}, "align-spin": {style: {}},
    "align-title": {textContent: ""}, "align-body": {innerHTML: "", hidden: false, insertAdjacentHTML(pos, html) { this.innerHTML += html; }},
    "action-queue": {innerHTML: "", hidden: false},
    "action-queue-open": {textContent: "", hidden: true, dataset: {}, title: "",
      attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }},
    "aq-summary": {textContent: ""}, "aq-spin": {style: {}},
    "align-toggle": {textContent: "Collapse", attributes: {"aria-expanded": "true"},
      setAttribute(name, value) { this.attributes[name] = value; }},
  };
  let click, requests=0;
  const context = vm.createContext({
    document: {getElementById: id => elements[id],
      addEventListener: (event, handler) => { if(event==="click") click=handler; }},
    esc: s => String(s), encodeURIComponent,
    fetch: async () => ({ok: true, json: async () => jobs[requests++]}),
    setTimeout: callback => callback(),
    localStorage: {getItem: k => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); }},
  });
  vm.runInContext(block("// ---- workspace alignment", "function feature("), context);
  const target = id => Object.assign(elements[id] || {}, {id,
    closest: sel => (sel === "#" + id ? elements[id] : null)});
  return {context, elements, click: id => click({target: target(id)}),
    toggle() { click({target: Object.assign(elements["align-toggle"], {id: "align-toggle"})}); },
    requests: () => requests, raw: event => click(event)};
}

test("operation banner toggles details with accessible state and keeps header visible", () => {
  const {elements, toggle}=bannerHarness();
  assert.match(template, /id="align-toggle"[^>]*type="button"[^>]*aria-expanded="true"[^>]*aria-controls="align-body action-queue"/);
  toggle();
  assert.equal(elements["align-body"].hidden, true);
  assert.equal(elements["action-queue"].hidden, true);
  assert.equal(elements["align-toggle"].textContent, "Expand");
  assert.equal(elements["align-toggle"].attributes["aria-expanded"], "false");
  assert.equal(elements["align-banner"].style.display, undefined);
  toggle();
  assert.equal(elements["align-body"].hidden, false);
  assert.equal(elements["action-queue"].hidden, false);
  assert.equal(elements["align-toggle"].textContent, "Collapse");
  assert.equal(elements["align-toggle"].attributes["aria-expanded"], "true");
});

test("collapsed operation banner keeps polling and retains completion and error details", async () => {
  const running={kind: "review-scan", status: "running", repos: [], scanned: 1, total: 2};
  const done={...running, status: "done", scanned: 2, message: "Finished scan"};
  const failed={...running, status: "error", message: "Synthetic failure"};
  const {context, elements, toggle, requests}=bannerHarness([running, done, failed]);
  toggle();
  const result=await context.pollAlign("synthetic");
  assert.equal(result, done);
  assert.equal(requests(), 2);
  assert.notEqual(elements["align-banner"].style.display, "block");
  assert.equal(elements["align-body"].hidden, true);
  assert.match(elements["align-title"].innerHTML, /Checked 2 review PR/);
  assert.match(elements["align-body"].innerHTML, /Finished scan/);
  await context.pollAlign("next-synthetic");
  assert.equal(elements["align-body"].hidden, true);
  assert.match(elements["align-title"].innerHTML, /Review scan failed/);
  toggle();
  assert.equal(elements["align-body"].hidden, false);
  assert.match(elements["align-body"].innerHTML, /Synthetic failure/);
});

test("operation drop-down dismiss remains separate from collapse and never auto-opens", () => {
  const {context, elements, toggle, click}=bannerHarness();
  toggle();
  click("action-queue-open");
  assert.equal(elements["align-banner"].style.display, "block");
  assert.equal(elements["action-queue-open"].attributes["aria-expanded"], "true");
  click("align-close");
  assert.equal(elements["align-banner"].style.display, "none");
  assert.equal(elements["action-queue-open"].attributes["aria-expanded"], "false");
  context.renderAlign({kind: "review-scan", status: "done", repos: []});
  assert.equal(elements["align-banner"].style.display, "none");
  assert.equal(elements["align-body"].hidden, true);
  click("action-queue-open");
  click("somewhere-else");
  assert.equal(elements["align-banner"].style.display, "none");
});

test("actions card summarises one running action, several, waiting and approvals", () => {
  const {context}=bannerHarness();
  const sum=a=>context.actionCardSummary(a);
  assert.deepEqual({...sum([])},{tone:"idle",busy:false,text:"Idle"});
  const one=sum([{kind:"pr-scan",slot:"PRs",status:"running",current:"repo-a"},
    {kind:"pr-scan",slot:"PRs",status:"queued"}]);
  assert.equal(one.text,"Scan PRs · PRs · repo-a · 1 waiting");
  assert.equal(one.busy,true);
  assert.equal(sum([{status:"running",kind:"pr-scan"},{status:"running",kind:"pr-scan"}]).text,"2 running");
  assert.equal(sum([{status:"queued",kind:"pr-scan"}]).text,"1 waiting");
  assert.equal(sum([{status:"approval_required",kind:"pr-scan"}]).tone,"warn");
});

test("cancel offers only where the server can stop the work and posts it", async () => {
  const {context,elements}=bannerHarness();
  const can=job=>context.actionCancellable(job);
  assert.equal(can({status:"queued",kind:"pr-scan"}),true);
  assert.equal(can({status:"approval_required",kind:"workspace-action"}),true);
  assert.equal(can({status:"running",kind:"ai"}),true);
  assert.equal(can({status:"running",kind:"auto-review"}),true);
  assert.equal(can({status:"running",kind:"review-post"}),false);
  assert.equal(can({status:"running",kind:"auto-review-scan"}),false);
  assert.equal(can({status:"running",kind:"pr-scan"}),false);
  assert.equal(can({status:"running",kind:"ai",cancel_requested:"t"}),false);
  assert.equal(can({status:"done",kind:"ai"}),false);
  const queued={id:"q",kind:"pr-scan",slot:"PRs",status:"queued",queue_position:1};
  context.renderAlign(queued);
  assert.match(elements["align-body"].innerHTML,/data-aq-cancel="q">Cancel</);
  context.renderAlign({id:"r",kind:"ai",slot:"AI",status:"running",repos:[]});
  assert.match(elements["align-body"].innerHTML,/data-aq-cancel="r">Stop</);
  context.renderAlign({id:"s",kind:"ai",slot:"AI",status:"running",repos:[],cancel_requested:"t"});
  assert.doesNotMatch(elements["align-body"].innerHTML,/data-aq-cancel/);
  assert.match(elements["align-title"].textContent,/^Cancelling/);
  context.renderAlign({id:"c",kind:"pr-scan",slot:"PRs",status:"cancelled",message:"Cancelled before it started"});
  assert.match(elements["align-title"].innerHTML,/Cancelled · Scan PRs/);
  assert.match(elements["align-body"].innerHTML,/before it started/);
  assert.equal(context.actionStateText({status:"running",cancel_requested:"t"}),"cancelling");
  context.renderActionQueue({actions:[{...queued,status:"cancelled"}]});
  assert.match(elements["action-queue"].innerHTML,/ab-muted">cancelled/);
  const posts=[];
  context.confirm=()=>true;
  context.fetch=async (url,opts)=>{ if(opts?.method==="POST") posts.push(url);
    return {ok:true,json:async()=>(opts?{status:"cancelled"}:{actions:[]})}; };
  vm.runInContext('ACTION_UI.jobs=[{id:"q",kind:"pr-scan",slot:"PRs",status:"queued"}]',context);
  await context.cancelAction("q");
  assert.deepEqual(posts,["/api/actions/q/cancel"]);
  context.confirm=()=>false;
  await context.cancelAction("q");
  assert.equal(posts.length,1);
});

test("queue popup keeps polling waiting jobs instead of treating queued as completion", async () => {
  const queued={id:"one",kind:"pr-scan",slot:"PRs",status:"queued",queue_position:2,repos:[]};
  const running={...queued,status:"running"};
  const done={...queued,status:"done",message:"All done"};
  const {context,elements,requests}=bannerHarness([queued,running,done]);
  context.renderAlign(queued);
  assert.match(elements["align-title"].textContent,/Waiting #2/);
  assert.match(elements["align-body"].textContent,/Queued/);
  const result=await context.pollAlign("one");
  assert.equal(result,done);
  assert.equal(requests(),3);
});

test("failures of one cause are one group that opens on request", () => {
  const {context,elements}=bannerHarness();
  const zstd=n=>({id:"r"+n,kind:"auto-review",task_id:"T-28"+n,title:"Review T-28"+n,status:"error",repos:[],
    message:`sync of review_0${n} failed: not declared: /home/x/review_0${n}/fw/zstd`});
  const other={id:"o",kind:"pr-scan",slot:"PRs",status:"error",message:"GitHub said 502",repos:[]};
  const ok={id:"k",kind:"pr-scan",slot:"PRs",status:"done",message:"sync of review_01 failed: x",repos:[]};
  const rows=context.actionGroups([zstd(1),other,zstd(2),ok,zstd(3)]);
  assert.deepEqual(plain(rows.map(r=>r.jobs.length)),[3,1,1]);
  const data={actions:[zstd(1),other,zstd(2),zstd(3)]};
  context.renderActionQueue(data);
  assert.match(elements["action-queue"].innerHTML,/1 cause, 3 failures · blocks automatic reviews/);
  assert.doesNotMatch(elements["action-queue"].innerHTML,/data-action-id="r2"/);
  vm.runInContext("ACTION_GROUPS_OPEN.add(actionCause(ACTION_UI.jobs[0]))",context);
  context.renderActionQueue(data);
  assert.match(elements["action-queue"].innerHTML,/data-action-id="r2"/);
});

test("an outage of automatic reviews is named until one runs again", () => {
  const context=vm.createContext({});
  vm.runInContext(block("function reviewOutage(","function renderReviewOutage("),context);
  const down=(at,n)=>({status:"todo",auto_review:{state:"failed",environment:n,at,detail:"sync failed "+at}});
  assert.equal(context.reviewOutage([down("2026-12-21",1)]),null);
  assert.deepEqual(plain(context.reviewOutage([down("2026-12-22",1),down("2026-12-21",1)])),
    {count:2,since:"2026-12-21",cause:"sync failed 2026-12-22"});
  assert.equal(context.reviewOutage([down("2026-12-22",1),down("2026-12-21",1),
    {status:"todo",auto_review:{state:"done",at:"2026-12-23"}}]),null);
});

test("bulk review actions report each refusal and keep it selected", async () => {
  const calls=[], notes=[];
  const context=vm.createContext({confirm:text=>{ notes.push(text); return true; },
    SERVED:true, taskHasOpenReview:()=>true, esc:x=>x, document:{getElementById:()=>null},
    renderReviews(){}, buildSections(){}, reviewTasksReload:async()=>{}, refreshActionQueue(){},
    reviewPostCall:async(url,body)=>{ calls.push([url,body]); if(body.task_id==="T-2") throw new Error("busy"); return {}; }});
  vm.runInContext(block("const reviewPicked=","// Automatic reviews that keep failing"),context);
  vm.runInContext('["T-1","T-2","T-3"].forEach(id=>reviewPicked.add(id))',context);
  await context.reviewBulk("again");
  assert.match(notes[0],/Queue 3 automatic reviews now \(T-1, T-2, T-3\)/);
  assert.deepEqual(plain(calls.map(c=>c[0])),Array(3).fill("/api/reviews/auto-review"));
  assert.equal(vm.runInContext("[...reviewPicked].join()+'|'+reviewBulkNote",context),"T-2|2 queued · 1 not: T-2: busy");
  await context.reviewBulk("handled");
  assert.deepEqual(plain(calls.at(-1)),["/api/reviews/handled",{task_id:"T-2",handled:true}]);
  assert.equal(notes.length,1);
});

test("rebuilding the task filter options keeps what was picked", () => {
  const boxes=[];
  const context=vm.createContext({STATUS_ORDER:["todo","done"],PRI_ORDER:[],CPX_ORDER:[],uniq:a=>[...new Set(a)],
    workTasks:()=>context.tasks, buildReviewFilters(){}, updateDdLabel(){}, DD_GROUPS:["status","category"],
    ddItem:(_,value,__,group)=>boxes.push({value,group,checked:false}),
    checkedVals:g=>boxes.filter(b=>b.group===g&&b.checked).map(b=>b.value),
    document:{getElementById:id=>({set innerHTML(_){ for(let i=boxes.length;i--;) if("f-"+boxes[i].group===id) boxes.splice(i,1); }}),
      querySelectorAll:q=>boxes.filter(b=>q.includes(`"${b.group}"`))}});
  context.tasks=[{status:"todo",category:"a"},{status:"done",category:"b"}];
  vm.runInContext(block("function buildFilters(","function checkedVals("),context);
  context.buildFilters();
  boxes.filter(b=>["todo","b"].includes(b.value)).forEach(b=>{ b.checked=true; });
  context.tasks=[{status:"todo",category:"a"}];
  context.buildFilters();
  assert.deepEqual(boxes.filter(b=>b.checked).map(b=>b.value),["todo"]);
});

test("queue popup lists positions and errors, selects jobs, and retains collapse/dismiss state", () => {
  const {context,elements,toggle,click}=bannerHarness();
  const running={id:"one",kind:"workspace-action",action:"sync",slot:"one",status:"running",steps:[]};
  const waiting={id:"two",kind:"pr-scan",slot:"PRs",status:"queued",queue_position:1};
  const failed={id:"old",kind:"pr-scan",slot:"PRs",status:"error",message:"Synthetic error",repos:[]};
  const data={actions:[running,waiting,failed]};
  context.renderActionQueue(data);
  assert.match(elements["action-queue"].innerHTML,/Waiting #1/);
  assert.match(elements["action-queue"].innerHTML,/ab-bad/);
  assert.match(elements["aq-summary"].textContent,/^sync · one · 1 waiting$/);
  assert.equal(elements["action-queue-open"].hidden,false);
  toggle();
  context.renderActionQueue(data);
  assert.equal(elements["action-queue"].hidden,true);
  assert.equal(elements["align-body"].hidden,true);
  vm.runInContext('ACTION_UI.selected="two"',context);
  context.renderActionQueue(data);
  assert.match(elements["align-title"].textContent,/Waiting #1/);
  click("align-close");
  context.renderActionQueue(data);
  assert.equal(elements["align-banner"].style.display,"none");
  assert.equal(vm.runInContext("ACTION_UI.open",context),false);
  assert.match(template,/id="action-queue-open"/);
});

test("clear finished hides done/failed rows in this browser only and can be restored", () => {
  const storage={};
  const {context,elements}=bannerHarness([], storage);
  const running={id:"run",kind:"pr-scan",slot:"PRs",status:"running",repos:[]};
  const approval={id:"ap",kind:"workspace-action",action:"sync",slot:"one",status:"approval_required",steps:[]};
  const done={id:"done",kind:"pr-scan",slot:"PRs",status:"done",repos:[]};
  const failed={id:"bad",kind:"review-scan",slot:"R",status:"error",repos:[]};
  const actions=[running,approval,done,failed];
  context.renderActionQueue({actions});
  assert.match(elements["action-queue"].innerHTML,/data-aq-clear/);
  assert.doesNotMatch(elements["action-queue"].innerHTML,/data-aq-restore/);
  vm.runInContext('ACTION_UI.selected="done"',context);
  context.clearFinishedActions();
  const html=elements["action-queue"].innerHTML;
  assert.match(html,/data-action-id="run"/);
  assert.match(html,/data-action-id="ap"/);
  assert.doesNotMatch(html,/data-action-id="done"/);
  assert.doesNotMatch(html,/data-action-id="bad"/);
  assert.match(html,/Show 2 cleared/);
  assert.doesNotMatch(html,/data-aq-clear/);
  assert.equal(vm.runInContext("ACTION_UI.selected",context),"run");
  assert.equal(vm.runInContext("ACTION_UI.jobs.length",context),4);
  assert.deepEqual(JSON.parse(storage["portal.actionQueue.cleared"]).sort(),["bad","done"]);
  // persisted across reloads; ids pruned by the store are forgotten
  const reload=bannerHarness([], storage);
  reload.context.renderActionQueue({actions:[running,done]});
  assert.doesNotMatch(reload.elements["action-queue"].innerHTML,/data-action-id="done"/);
  assert.deepEqual(JSON.parse(storage["portal.actionQueue.cleared"]),["done"]);
  reload.context.restoreClearedActions();
  assert.match(reload.elements["action-queue"].innerHTML,/data-action-id="done"/);
  assert.equal(storage["portal.actionQueue.cleared"],"[]");
});

test("clearing every action leaves an empty view and does not close the popup", () => {
  const {context,elements,click,raw}=bannerHarness();
  const done={id:"done",kind:"pr-scan",slot:"PRs",status:"done",repos:[]};
  click("action-queue-open");
  context.renderActionQueue({actions:[done]});
  // a detached button: closest() finds itself but no #aq-anchor ancestor
  const button={closest:sel=>sel==="[data-aq-clear]"?button:null};
  raw({target:button});
  assert.match(elements["action-queue"].innerHTML,/No actions in view/);
  assert.match(elements["action-queue"].innerHTML,/Show 1 cleared/);
  assert.equal(elements["align-title"].textContent,"Action queue");
  assert.equal(vm.runInContext("ACTION_UI.open",context),true);
});

test("queue popup shows concurrent jobs and explains resource or capacity waits", () => {
  const {context,elements}=bannerHarness();
  const actions=[
    {id:"one",kind:"pr-scan",status:"running",repos:[]},
    {id:"two",kind:"review-scan",status:"running",repos:[]},
    {id:"three",kind:"pr-scan",status:"queued",queue_position:1,
      waiting_reason:"Waiting for conflicting actions",blocked_by:["one"]},
  ];
  context.renderActionQueue({actions,max_workers:3});
  assert.match(elements["action-queue"].innerHTML,/2 running · 1 waiting/);
  context.renderAlign(actions[2]);
  assert.match(elements["align-body"].textContent,/conflicting actions/);
  assert.match(elements["align-body"].textContent,/Independent actions may run first/);
  context.renderAlign({...actions[2],waiting_reason:"Waiting for an execution slot"});
  assert.match(elements["align-body"].textContent,/execution slot/);
  context.renderAlign({...actions[2],waiting_reason:undefined});
  assert.match(elements["align-body"].textContent,/resources and an execution slot/);
  assert.doesNotMatch(elements["align-body"].textContent,/after earlier actions finish/);
});

test("finishing a non-selected polled action does not overwrite selected action details", async () => {
  let release;
  const {context,elements}=bannerHarness();
  context.fetch=()=>new Promise(resolve=>{ release=resolve; });
  const polling=context.pollAlign("background");
  vm.runInContext('ACTION_UI.selected="selected"',context);
  elements["align-title"].textContent="Selected action";
  release({ok:true,json:async()=>({status:"done",kind:"pr-scan",repos:[]})});
  await polling;
  assert.equal(elements["align-title"].textContent,"Selected action");
});

test("queue API failure is explicit and retains last known readings", async () => {
  const {context,elements}=bannerHarness();
  context.renderActionQueue({actions:[{id:"one",kind:"pr-scan",slot:"PRs",status:"queued",queue_position:1}]});
  context.fetch=async()=>({ok:false,json:async()=>({error:"Storage unavailable"})});
  await context.refreshActionQueue();
  assert.match(elements["action-queue"].textContent,/Storage unavailable/);
  assert.equal(elements["aq-summary"].textContent,"Unavailable");
  assert.equal(vm.runInContext("ACTION_UI.jobs.length",context),1);
});

test("queue observes completion after reload and refreshes saved section data without another action", async () => {
  const {context}=bannerHarness();
  const queued={id:"one",kind:"workspace-action",action:"sync",slot:"one",status:"queued"};
  const done={...queued,status:"done",message:"Sync complete",steps:[]};
  context.renderActionQueue({actions:[queued]});
  let reloads=0,sections=0;
  context.wsReload=async()=>{ reloads++; };
  context.buildSections=()=>{ sections++; };
  context.fetch=async url=>{
    assert.equal(url,"/api/actions");
    return {ok:true,json:async()=>({actions:[done]})};
  };
  await context.refreshActionQueue();
  assert.equal(reloads,1);
  assert.equal(sections,1);
  assert.equal(vm.runInContext("ACTION_UI.jobs[0].status",context),"done");
});

test("PLDM polling treats queued as pending", () => {
  const polling=block("async function pollPldm(", 'document.addEventListener("click",e=>{');
  assert.match(polling,/const pending=\["queued","running"\]\.includes\(j\.status\)/);
  assert.match(polling,/if\(!pending\)/);
  assert.match(polling,/Waiting in action queue/);
});

function workspaceEditHarness({holder=null, mirror=null, served=true, result={ok:true}, failure=null,
  untrack=false}={}){
  const workspace={slot:"slot / one",label:'A "workspace"',badge:"ONE",
    group:"dev",rev:"main",path:"/synthetic/one",status:{mirror}};
  workspace.purpose="general";
  const controls=Object.fromEntries(["label","badge","group","rev","purpose"].map(key=>[key,{
    value:workspace[key],disabled:key==="rev"&&!!(holder||mirror),focus(){},
  }]));
  controls.purpose.disabled=!!(holder||mirror);
  controls.force={checked:false,focus(){}};
  const handlers={}, requests=[];
  const save={disabled:false}, message={textContent:""}, cancel={addEventListener(){},focus(){}};
  const form={elements:{namedItem:key=>controls[key]},reportValidity:()=>true,
    addEventListener:(event,handler)=>{ handlers[event]=handler; }};
  const overlay={innerHTML:"",removed:false,
    querySelector:selector=>({"form":form,".ws-modal-ok":save,
      ".ws-modal-msg":message,".ws-modal-cancel":cancel}[selector]),
    addEventListener(){},remove(){ this.removed=true; }};
  let appended=false;
  const context=vm.createContext({
    WORKSPACES:{purposes:{general:"General",review:"Review",development:"Development",
      "build-root":"Build root",mirror:"Mirror"}},
    SERVED:served,wsRoster:()=>[workspace],wsHolder:()=>holder,
    wsGroups:()=>[{id:"dev",name:"Development"}],
    esc:value=>String(value).replaceAll('"',"&quot;"),encodeURIComponent,
    alert:()=>assert.fail("Unexpected alert"),
    document:{activeElement:{focus(){}},createElement:()=>overlay,
      body:{appendChild(){ appended=true; }}},
    wsRosterPost:async (url,payload)=>{
      requests.push({url,payload});
      if(failure) throw new Error(failure);
      return result;
    },
  });
  vm.runInContext(sharedHelpers()+block("function wsAllows(", "let wsPurposeFilter=")+
    block("function wsUntrackDialog(", '// Modal for "+ Track workspace"'),context);
  if(untrack) context.wsUntrackDialog(workspace.slot);
  else context.wsEditDialog(workspace.slot);
  return {overlay,controls,requests,message,save,appended,
    submit:()=>handlers.submit({preventDefault(){}})};
}

test("existing workspace editor prefills and escapes fields and sends only changed metadata", async () => {
  const {overlay,controls,requests,submit}=workspaceEditHarness();
  assert.match(overlay.innerHTML,/value="A &quot;workspace&quot;"/);
  assert.match(overlay.innerHTML,/value="dev" selected/);
  assert.match(overlay.innerHTML,/aria-modal="true"/);
  controls.label.value="New label";
  controls.badge.value="NEW";
  controls.group.value="";
  controls.rev.value="release";
  await submit();
  assert.equal(overlay.removed,true);
  assert.equal(requests[0].url,"/api/ws-meta/slot%20%2F%20one");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].payload)),
    {label:"New label",badge:"NEW",group:"",rev:"release"});
  assert.match(block("function wsCard(", "// Per-card group picker"),/class="ws-mini ws-edit"/);
  assert.match(source,/\.ws-edit"\)\.forEach.*wsEditDialog\(b\.dataset\.slot\)/);
});

test("workspace editor locks held or mirrored revisions but allows presentation edits", async () => {
  for(const options of [{holder:{type:"task"}},{mirror:{state:"active"}}]){
    const {overlay,controls,requests,submit}=workspaceEditHarness(options);
    assert.match(overlay.innerHTML,/name="rev"[^>]*disabled/);
    assert.match(overlay.innerHTML,/name="purpose"[^>]*disabled/);
    assert.match(overlay.innerHTML,/Free the workspace or release its mirror/);
    controls.rev.value="ignored";
    controls.label.value="Updated label";
    await submit();
    assert.deepEqual(JSON.parse(JSON.stringify(requests[0].payload)),{label:"Updated label"});
  }
});

test("dedicated purpose editor saves its changed value without checkout operations", async () => {
  const h=workspaceEditHarness();
  assert.match(h.overlay.innerHTML,/Dedicated purpose/);
  h.controls.purpose.value="review";
  await h.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0].payload)),{purpose:"review"});
});

test("workspace compatibility uses the owner policy and fails closed for unknown purposes", () => {
  const context=vm.createContext({WORKSPACES:{},esc:String});
  vm.runInContext(block("function wsAllows(", "let wsPurposeFilter="),context);
  const review={purpose:"review",allowed_uses:["review","adhoc:review","mirror-source"]};
  const build={purpose:"build-root",allowed_uses:["build","test","mirror","adhoc:build"]};
  assert.equal(context.wsTaskAllows(review,{category:"code-review"}),true);
  assert.equal(context.wsTaskAllows(review,{category:"development"}),false);
  assert.equal(context.wsTaskAllows(build,{category:"code-review"}),false);
  assert.equal(context.wsTaskAllows(build,{category:"development"}),false);
  assert.equal(context.wsAllows(build,"build"),true);
  assert.equal(context.wsAllows({purpose:"unknown"},"development"),false);
  assert.equal(context.wsAllows({},"development"),true);
  assert.match(block("function wsCard(", "// Per-card group picker"),/wsTaskAllows\(s,t\)/);
  assert.match(block("function renderWorkspaces()", "// ---- column toggles"),
    /class="ws-purpose-filter" data-filter multiple/);
});

test("dedicated cards expose only compatible tasks and hold tags", () => {
  const context=vm.createContext({
    WORKSPACES:{purposes:{review:"Review","build-root":"Build root"}},
    SERVED:true,esc:String,wsHolder:()=>null,wsUnknown:()=>false,wsGroupMenu:()=>"",
    activeTaskList:()=>[
      {id:"T-review",category:"code-review",title:"Review"},
      {id:"T-dev",category:"development",title:"Development"}],
  });
  vm.runInContext(block("function wsAllows(", "let wsPurposeFilter=")+
    source.match(/const WS_ADHOC_TAGS=.*;/)[0]+
    block("function wsCard(", "// Per-card group picker"),context);
  const review=context.wsCard({slot:"review",purpose:"review",status:{},
    allowed_uses:["review","adhoc:review","mirror-source"]});
  assert.match(review,/Review only/);
  assert.match(review,/option value="T-review"/);
  assert.doesNotMatch(review,/option value="T-dev"/);
  assert.match(review,/option value="review">review/);
  assert.doesNotMatch(review,/option value="debug"/);
  const build=context.wsCard({slot:"build",purpose:"build-root",status:{},
    allowed_uses:["build","test","mirror","adhoc:build","adhoc:test"]});
  assert.match(build,/Build root only/);
  assert.doesNotMatch(build,/option value="T-/);
  assert.match(build,/ws-occupy-task" disabled/);
  assert.match(build,/option value="build">build/);
  assert.match(build,/option value="test">test/);
});

test("read-only cards show deployed metadata and Sync without occupancy or Free controls", () => {
  const context=vm.createContext({
    WORKSPACES:{purposes:{"read-only":"Read-only"}},
    SERVED:true,esc:String,wsHolder:()=>null,wsUnknown:()=>false,wsGroupMenu:()=>"",
    activeTaskList:()=>[{id:"T-dev",category:"development",title:"Development"}],
  });
  vm.runInContext(block("function wsAllows(", "let wsPurposeFilter=")+
    source.match(/const WS_ADHOC_TAGS=.*;/)[0]+
    block("function wsCard(", "// Per-card group picker"),context);
  const html=context.wsCard({slot:"reference",purpose:"read-only",allowed_uses:[],rev:"main",
    status:{deployed_manifest:{project:"iridium",revision:"release-tag"}}});
  assert.match(html,/>Read-only<\/span>/);
  assert.match(html,/iridium @ release-tag/);
  assert.match(html,/repository baseline: main/);
  assert.match(html,/stashes local changes/);
  assert.match(html,/may rebase local commits/);
  assert.match(html,/class="link ws-sync"/);
  assert.doesNotMatch(html,/ws-occupy-task|ws-occupy-adhoc|class="link ws-free"/);
});

test("workspace cards offer both terminal launchers only when the backend supports them",()=>{
  const context=vm.createContext({
    WORKSPACES:{workspace_terminals:true,purposes:{"read-only":"Read-only"}},
    SERVED:true,esc:value=>String(value).replaceAll("&","&amp;").replaceAll('"',"&quot;"),
    wsHolder:()=>null,wsUnknown:()=>false,wsGroupMenu:()=>"",activeTaskList:()=>[],
  });
  vm.runInContext(block("function wsAllows(", "let wsPurposeFilter=")+
    source.match(/const WS_ADHOC_TAGS=.*;/)[0]+
    block("function termMoreBtn(", "function vmTermBtn(")+
    block("function wsCard(", "// Per-card group picker"),context);
  for(const [purpose,target] of [["general",""],["general","desk"],["read-only","desk"]]){
    const id=(target?"WS-R-":"WS-L-")+"a".repeat(32);
    const html=context.wsCard({id,slot:"example",purpose,target,status:{}});
    assert.match(html,new RegExp('class="ws-mini ws-term" data-wsid="'+id+'"'));
    assert.match(html,/class="term-more"/);
    if(target) assert.match(html,/does not start or renew a VM/);
  }
  context.WORKSPACES.workspace_terminals=false;
  assert.doesNotMatch(context.wsCard({id:"WS-L-"+"a".repeat(32),slot:"one",status:{}}),/ws-term/);
  context.WORKSPACES.workspace_terminals=true;
  context.SERVED=false;
  assert.doesNotMatch(context.wsCard({id:"WS-L-"+"a".repeat(32),slot:"one",status:{}}),/ws-term/);
});

test("read-only workspace warning gates both launchers and carries confirmation",()=>{
  const id="WS-L-"+"a".repeat(32), warnings=[], opened=[], alerts=[];
  const rows=[{id,purpose:"read-only"}];
  let approved=false;
  const context=vm.createContext({
    SERVED:true,wsRoster:()=>rows,termDefaultHow:()=>"popup",
    confirm:text=>{ warnings.push(text); return approved; },
    alert:text=>alerts.push(text),
    termPopup:(params,name)=>{ opened.push({how:"popup",params,name}); },
    termLaunchWt:panes=>{ opened.push({how:"wt",params:panes[0]}); return Promise.resolve(); },
    notifyCard:()=>assert.fail("Unexpected launcher failure"),
  });
  vm.runInContext(block("function termOpen(", "function termMenu("),context);
  const request={kind:"workspace",workspace:id};
  context.termOpen(request,"ws","popup");
  assert.equal(opened.length,0);
  approved=true;
  context.termOpen(request,"ws","popup");
  context.termOpen(request,"ws","wt");
  assert.deepEqual(opened.map(x=>x.how),["popup","wt"]);
  assert.ok(opened.every(x=>x.params.read_only_confirmed===true && x.params.workspace===id));
  assert.ok(warnings.every(text=>text.includes("not sandboxed")));
  rows.length=0;
  context.termOpen(request,"ws","popup");
  assert.match(alerts[0],/no longer tracked/);
});

test("workspace card terminal button opens the selected stable identity",()=>{
  const id="WS-L-"+"a".repeat(32), calls=[];
  const button={dataset:{wsid:id},addEventListener:(_event,handler)=>handler()};
  const context=vm.createContext({
    box:{querySelectorAll:selector=>selector===".ws-term[data-wsid]"?[button]:[]},
    termOpen:(params,name)=>calls.push({params,name}),
  });
  vm.runInContext(block('  box.querySelectorAll(".ws-term[data-wsid]")',
    '  box.querySelectorAll(".ws-edit")'),context);
  assert.equal(calls.length,1);
  assert.equal(calls[0].params.kind,"workspace");
  assert.equal(calls[0].params.workspace,id);
  assert.equal(calls[0].name,"ws-"+id);
});

test("browser workspace terminal forwards its identity and warning confirmation",async()=>{
  const calls=[], element={className:"",textContent:"",hidden:false,addEventListener(){}};
  class FakeTerminal {
    loadAddon(){} open(){} onData(){} focus(){} reset(){}
  }
  const id="WS-R-"+"b".repeat(32);
  const context=vm.createContext({
    URLSearchParams,location:{search:"?kind=workspace&workspace="+id+"&read_only_confirmed=true"},
    document:{getElementById:()=>element},window:{addEventListener(){}},
    Terminal:FakeTerminal,FitAddon:{FitAddon:class {fit(){}}},
    fetch:async(_url,options)=>{
      calls.push(JSON.parse(options.body));
      return {ok:false,status:400,json:async()=>({error:"test stop"})};
    },
  });
  const terminalSource=fs.readFileSync(path.join(__dirname,"..","assets","term.js"),"utf8");
  vm.runInContext(terminalSource,context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.equal(calls[0].workspace,id);
  assert.equal(calls[0].read_only_confirmed,true);
});

test("workspace purpose filter matches any selected purpose and empty means all", () => {
  const rows=[{slot:"legacy"},{slot:"r",purpose:"review"},{slot:"d",purpose:"development"},
    {slot:"b",purpose:"build-root"},{slot:"m",purpose:"mirror"}];
  const context=vm.createContext({
    wsRoster:()=>rows,wsPurposeFilter:[],document:{getElementById:()=>({})},
  });
  vm.runInContext(block("function drawWorkspaces(){","  const occupied=")+
    "\nreturn roster;\n}",context);
  assert.equal(context.drawWorkspaces().length,5);
  context.wsPurposeFilter=["review","development"];
  assert.deepEqual(Array.from(context.drawWorkspaces(),r=>r.slot),["r","d"]);
  context.wsPurposeFilter=["general"];
  assert.deepEqual(Array.from(context.drawWorkspaces(),r=>r.slot),["legacy"]);
  context.wsPurposeFilter=[];
  assert.equal(context.drawWorkspaces().length,5);
});

test("workspace metadata editor preserves edits after server or network failures", async () => {
  for(const options of [{result:null},{failure:"Network unavailable"}]){
    const {overlay,controls,requests,message,save,submit}=workspaceEditHarness(options);
    controls.badge.value="EDIT";
    await submit();
    assert.equal(requests.length,1);
    assert.equal(overlay.removed,false);
    assert.equal(controls.badge.value,"EDIT");
    assert.equal(save.disabled,false);
    assert.match(message.textContent,/Save failed/);
  }
});

test("unchanged workspace form makes no write and static exports cannot open editor", async () => {
  const harness=workspaceEditHarness();
  await harness.submit();
  assert.equal(harness.requests.length,0);
  assert.equal(harness.overlay.removed,true);
  assert.equal(workspaceEditHarness({served:false}).appended,false);
});

test("untrack dialog requires an explicit unchecked-by-default override", async () => {
  for(const force of [false,true]){
    const h=workspaceEditHarness({untrack:true,holder:{type:"task"},mirror:{state:"active"}});
    assert.match(h.overlay.innerHTML,/aria-modal="true"/);
    assert.match(h.overlay.innerHTML,/aria-describedby="ws-untrack-warning"/);
    assert.match(h.overlay.innerHTML,/Task holds, mirror state and history remain intact/);
    assert.doesNotMatch(h.overlay.innerHTML,/<input[^>]*checked/);
    assert.equal(h.controls.force.checked,false);
    h.controls.force.checked=force;
    await h.submit();
    assert.equal(h.overlay.removed,true);
    assert.equal(h.requests[0].url,"/api/ws-untrack/slot%20%2F%20one");
    assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0].payload)),{force});
  }
  assert.match(source,/\.ws-untrack"\)\.forEach.*wsUntrackDialog\(b\.dataset\.slot\)/);
  assert.equal(workspaceEditHarness({untrack:true,served:false}).appended,false);
});

test("the shared dialog shell asks before typed text is lost, traps Tab and gives focus back", () => {
  const handlers={}, asked=[]; let answer=false, busy=false, back=0, removed=0;
  const first={focus(){ context.document.activeElement=first; }}, last={focus(){ context.document.activeElement=last; }};
  const overlay={remove(){ removed++; }, querySelectorAll:()=>[first,{disabled:true},last],
    addEventListener(type,fn){ handlers[type]=fn; }};
  const context=vm.createContext({confirm:text=>{ asked.push(text); return answer; },
    document:{activeElement:{focus(){ back++; }},body:{appendChild(){}}}});
  vm.runInContext(sharedHelpers(),context);
  const close=context.dialogShell(overlay,{busy:()=>busy});
  const key=(k,shiftKey=false)=>handlers.keydown({key:k,shiftKey,preventDefault(){}});
  context.document.activeElement=last; key("Tab"); assert.equal(context.document.activeElement,first);
  key("Tab",true); assert.equal(context.document.activeElement,last);
  handlers.input(); key("Escape");
  assert.deepEqual([asked.length,removed],[1,0]);
  answer=true; busy=true; key("Escape"); close(); assert.equal(removed,0);
  busy=false; handlers.mousedown({target:first}); handlers.click({target:overlay}); assert.equal(removed,0);
  key("Escape"); assert.deepEqual([removed,back],[1,1]);
});

test("rarely used settings are folded and say how many differ from the default", () => {
  const context=vm.createContext({esc:value=>String(value),SETTINGS:{defaults:{maintenance:{lock_lease_min:45,lock_dead_grace_min:10}}}});
  vm.runInContext(block("const SETTING_GROUPS=", "let groupsMsg="),context);
  const html=vm.runInContext('settingGroupHtml(SETTING_GROUPS.find(([g])=>g==="maintenance"),{lock_lease_min:60,lock_dead_grace_min:10},"")',context);
  assert.match(html,/<details class="set-advanced"><summary>Advanced \(2, 1 changed from default\)/);
  const unknown=vm.runInContext('Object.entries(SETTING_ADVANCED).flatMap(([g,keys])=>{ const known=new Set(SETTING_GROUPS.find(([x])=>x===g)[2].map(([k])=>k)); return keys.filter(k=>!known.has(k)); })',context);
  assert.deepEqual(plain(unknown),[]);
});

test("untrack failures keep the dialog open without automatically forcing a retry", async () => {
  for(const options of [{result:null},{failure:"Network unavailable"}]){
    const h=workspaceEditHarness({...options,untrack:true});
    await h.submit();
    assert.equal(h.requests.length,1);
    assert.equal(h.requests[0].payload.force,false);
    assert.equal(h.overlay.removed,false);
    assert.equal(h.controls.force.checked,false);
    assert.equal(h.save.disabled,false);
    assert.match(h.message.textContent,/Untracking failed/);
  }
});

function workspaceReturnHarness({blocked=false,served=true,result={status:"done"},failure=false,action="free"}={}){
  const workspace={slot:"slot / one",label:"Test workspace",path:"/synthetic/slot",
    target:"remote",rev:"release"};
  const job={id:"approval-1",action,slot:workspace.slot,approval:{revision:"release",
    repos:[{path:"/repo/<one>",branch:"dev/feature",revision:"release",
      reasons:["uncommitted or untracked changes"]}],
    blockers:blocked?["target branch has local-only commits"]:[]}};
  const overlays=[], requests=[];
  let restoredFocus=false;
  const context=vm.createContext({
    SERVED:served,wsRoster:()=>[workspace],encodeURIComponent,
    esc:value=>String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;")
      .replaceAll('"',"&quot;"),
    alert:()=>assert.fail("Unexpected alert"),
    document:{
      activeElement:{focus(){ restoredFocus=true; }},
      createElement(){
        const handlers={}, cancel={focused:false,addEventListener(event,handler){handlers.cancel=handler;},
          focus(){this.focused=true;}};
        const save={disabled:false}, message={textContent:""};
        const form={addEventListener(event,handler){handlers[event]=handler;},
          querySelectorAll(){return [cancel,save];}};
        const overlay={innerHTML:"",removed:false,
          querySelector:selector=>({"form":form,".ws-modal-ok":save,
            ".ws-modal-msg":message,".ws-modal-cancel":cancel}[selector]),
          addEventListener(event,handler){handlers[event]=handler;},
          remove(){this.removed=true;}};
        overlays.push({overlay,handlers,cancel,save,message});
        return overlay;
      },
      body:{appendChild(){}},
    },
    wsSlotPost:async (slot,payload,msg,accepted)=>{
      requests.push({slot,payload});
      if(failure){ msg.textContent="Workspace action error"; return null; }
      accepted();
      return result;
    },
  });
  vm.runInContext(sharedHelpers()+block("function wsReturnApprovalDialog(", "async function wsReviewApproval("),context);
  context.wsReturnApprovalDialog(workspace.slot,job);
  return {context,workspace,job,overlays,requests,restoredFocus:()=>restoredFocus,
    submit:index=>overlays[index].handlers.submit({preventDefault(){}})};
}

test("return dialog requires a separate explicit confirmation and allows cancellation", () => {
  const h=workspaceReturnHarness();
  const {overlay,cancel,handlers}=h.overlays[0];
  assert.match(overlay.innerHTML,/aria-modal="true"/);
  assert.match(overlay.innerHTML,/\/repo\/&lt;one>/);
  assert.match(overlay.innerHTML,/Ignored files are not stashed/);
  assert.match(overlay.innerHTML,/no hard reset/);
  assert.equal(cancel.focused,true);
  assert.equal(h.requests.length,0);
  handlers.cancel();
  assert.equal(overlay.removed,true);
  assert.equal(h.restoredFocus(),true);
  assert.equal(h.requests.length,0);
  assert.equal(workspaceReturnHarness({served:false}).overlays.length,0);
});

test("return confirmation submits only the saved approval job and closes after acceptance", async () => {
  const h=workspaceReturnHarness();
  await h.submit(0);
  assert.equal(h.overlays[0].overlay.removed,true);
  assert.equal(h.requests.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0])),{
    slot:"slot / one",payload:{action:"free",force:true,approval_job:"approval-1"}});
});

test("return dialog disables confirmation for safety blockers", async () => {
  const h=workspaceReturnHarness({blocked:true});
  assert.match(h.overlays[0].overlay.innerHTML,/Cannot safely return/);
  assert.match(h.overlays[0].overlay.innerHTML,/ws-modal-ok" disabled/);
  await h.submit(0);
  assert.equal(h.requests.length,0);
  assert.equal(h.overlays[0].overlay.removed,false);
});

test("return dialog preserves errors and prompts again for a changed workspace", async () => {
  const failure=workspaceReturnHarness({failure:true});
  await failure.submit(0);
  assert.equal(failure.overlays[0].overlay.removed,false);
  assert.equal(failure.overlays[0].save.disabled,false);
  assert.match(failure.overlays[0].message.textContent,/error/);

  const next={id:"approval-2",status:"approval_required",approval:{
    revision:"release",repos:[],blockers:[]}};
  const stale=workspaceReturnHarness({result:next});
  await stale.submit(0);
  assert.equal(stale.overlays.length,2);
  assert.equal(stale.overlays[0].overlay.removed,true);
  assert.equal(stale.overlays[1].overlay.removed,false);
  assert.equal(stale.requests.length,1);
});

test("workspace free buttons and saved queue approvals open the confirmation flow", () => {
  const render=block("function renderWorkspaces()", "// ---- column toggles");
  assert.match(render,/job\?\.status==="approval_required"/);
  assert.match(render,/wsReturnApprovalDialog\(b\.dataset\.slot,job\)/);
  assert.match(source,/data-workspace-approval/);
  assert.match(source,/wsReviewApproval\(approvalId\)/);
});

test("Force sync dialog submits a sync approval instead of freeing the workspace", async () => {
  const h=workspaceReturnHarness({action:"sync"});
  assert.match(h.overlays[0].overlay.innerHTML,/Force sync Test workspace/);
  assert.match(h.overlays[0].overlay.innerHTML,/free and independent/);
  assert.match(h.overlays[0].overlay.innerHTML,/does not occupy or release/);
  assert.equal(h.requests.length,0);
  await h.submit(0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0].payload)),{
    action:"sync",force:true,approval_job:"approval-1"});
});

test("Sync opens Force sync confirmation only for workspace approval results", async () => {
  for(const status of ["approval_required","done","error"]){
    const prompts=[],alerts=[];
    const context=vm.createContext({
      SERVED:true,encodeURIComponent,
      fetch:async()=>({ok:true,json:async()=>({align_job:"sync-job"})}),
      pollAlign:async()=>({id:"sync-job",action:"sync",status}),
      wsReload:async()=>{},wsReturnApprovalDialog:(slot,job)=>prompts.push({slot,job}),
      alert:message=>alerts.push(message),
    });
    vm.runInContext(block("async function wsSyncSlot(", "async function wsReload("),context);
    await context.wsSyncSlot("one");
    assert.equal(prompts.length,status==="approval_required"?1:0);
    assert.deepEqual(alerts,[]);
  }
});

test("workspace action posts an approval job and returns its terminal result", async () => {
  const requests=[], messages=[], job={id:"new-job",status:"approval_required"};
  let accepted=0, reloads=0;
  const context=vm.createContext({
    SERVED:true,encodeURIComponent,
    fetch:async (url,options)=>{
      requests.push({url,payload:JSON.parse(options.body)});
      return {ok:true,json:async()=>({align_job:"new-job"})};
    },
    pollAlign:async id=>{assert.equal(id,"new-job");return job;},
    wsReload:async()=>{reloads++;},alert:message=>messages.push(message),
  });
  vm.runInContext(block("async function wsSlotPost(", "async function wsSyncSlot("),context);
  const msg={textContent:""};
  const result=await context.wsSlotPost("slot / one",
    {action:"free",force:true,approval_job:"prior"},msg,()=>accepted++);
  assert.equal(result,job);
  assert.equal(accepted,1);
  assert.equal(reloads,1);
  assert.deepEqual(requests,[{url:"/api/workspace/slot%20%2F%20one",
    payload:{action:"free",force:true,approval_job:"prior"}}]);
  assert.deepEqual(messages,[]);
});

test("workspace action keeps failed submissions visible without accepting them", async () => {
  let accepted=0, polled=0;
  const context=vm.createContext({
    SERVED:true,encodeURIComponent,
    fetch:async()=>({ok:false,status:409,json:async()=>({error:"approval expired"})}),
    pollAlign:async()=>{polled++;},wsReload:async()=>{},
  });
  vm.runInContext(block("async function wsSlotPost(", "async function wsSyncSlot("),context);
  const msg={textContent:""};
  assert.equal(await context.wsSlotPost("one",{action:"free"},msg,()=>accepted++),null);
  assert.equal(accepted,0);
  assert.equal(polled,0);
  assert.match(msg.textContent,/approval expired/);
});

test("morning brief renders steps, linked items, stale and error states safely", () => {
  const context = vm.createContext({Date});
  vm.runInContext(block("// --- morning brief (pure renderer", "// --- end morning brief ---"), context);
  const generated = "2026-11-12T08:00:00+00:00";
  const now = Date.parse(generated) + 3600 * 1000;
  const brief = {schema: 1, generated_at: generated, run: {status: "degraded", journal_id: 7},
    steps: [{id: "prs", label: "PRs", status: "warn", summary: "1 blocked", duration_s: 2}],
    sections: [{id: "prs", title: "My PRs", tone: "warn", summary: "<b>x</b>", items: [
      {text: "Feat", link: {k: "pr", id: 7}},
      {text: "Ext", link: {href: "https://github.com/o/r/pull/1"}},
      {text: "Bad", link: {href: "javascript:alert(1)"}}]}]};
  const fresh = context.briefHtml(brief, now);
  assert.match(fresh.cap, /degraded/);
  assert.match(fresh.cap, /journal #7/);
  assert.doesNotMatch(fresh.cap, /stale/);
  assert.match(fresh.body, /brief-step warn/);
  assert.match(fresh.body, /data-k="pr" data-id="7"/);
  assert.match(fresh.body, /href="https:\/\/github.com\/o\/r\/pull\/1"/);
  assert.doesNotMatch(fresh.body, /javascript:/);
  assert.match(fresh.body, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(context.briefHtml(brief, now + 30 * 3600 * 1000).cap, /stale/);
  assert.match(context.briefHtml(null, now).body, /No brief yet/);
  assert.match(context.briefHtml({error: "bad <file>"}, now).body, /brief-error">bad &lt;file&gt;/);
});

test("morning brief staleness follows the configured threshold", () => {
  const context = vm.createContext({Date});
  vm.runInContext(block("// --- morning brief (pure renderer", "// --- end morning brief ---"), context);
  const generated = "2026-11-12T08:00:00+00:00";
  const brief = {schema: 1, generated_at: generated, run: {status: "ok"}, steps: [], sections: []};
  const later = Date.parse(generated) + 5 * 3600 * 1000;
  assert.doesNotMatch(context.briefHtml(brief, later).cap, /stale/);
  assert.match(context.briefHtml(brief, later, 4).cap, /no run in the last 4 h/);
  assert.equal(context.localDmyHm(new Date(2026, 10, 5, 7, 4).getTime()), "05/11/2026 07:04");
  assert.match(context.briefHtml(brief, later).cap, /\d{2}\/\d{2}\/2026 \d{2}:\d{2}/);
});

test("routine run days are labelled by preset or listed in week order", () => {
  const context = vm.createContext({});
  vm.runInContext(block("// --- routine days (pure", "// --- end routine days ---"), context);
  const label = context.scheduleDaysLabel;
  assert.equal(label(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]), "daily");
  assert.equal(label(["Thu", "Wed", "Tue", "Mon", "Sun"]), "Sun–Thu");
  assert.equal(label(["Mon", "Tue", "Wed", "Thu", "Fri"]), "Mon–Fri");
  assert.equal(label(["Sat", "Fri"]), "Fri, Sat");
  assert.equal(label([]), "no days");
});

test("browser prefs are validated and drive nav order and visibility", () => {
  const context = vm.createContext({});
  vm.runInContext(block("// --- browser prefs (pure", "// --- end browser prefs ---"), context);
  const ids = ["overview", "work", "bugs", "settings"];
  const sections = ids.map(id => ({id}));
  const defaults = context.readPrefs(null, ids);
  assert.equal(defaults.landing, "last");
  assert.equal(defaults.actionPollMs, 1500);
  assert.equal(context.readPrefs("{broken", ids).clock, "auto");
  const p = context.readPrefs(JSON.stringify({landing: "bugs", hidden: ["work", "settings", "nope"],
    order: ["bugs", "bugs", "x", "overview"], clock: "24", compact: true,
    actionPollMs: 7, vmPollMs: 30000, vmHidden:["i-11111111","bad",null,"i-11111111"],
    vmPanelsHidden:["vms","machines","other","vms"], machineTarget:"desk-b"}), ids);
  assert.equal(p.landing, "bugs");
  assert.deepEqual([...p.hidden], ["work"]);
  assert.deepEqual([...p.order], ["bugs", "overview"]);
  assert.equal(p.clock, "24");
  assert.equal(p.compact, true);
  assert.equal(p.actionPollMs, 1500);
  assert.equal(p.vmPollMs, 30000);
  assert.deepEqual([...p.vmHidden], ["i-11111111"]);
  assert.deepEqual([...p.vmPanelsHidden], ["vms","machines"]);
  assert.equal(p.machineTarget, "desk-b");
  assert.equal(context.readPrefs(JSON.stringify({landing: "gone"}), ids).landing, "last");
  assert.deepEqual(context.navSections(sections, p).map(s => s.id), ["bugs", "overview", "settings"]);
});


// ---- Overview live pulse (assets/pulse.js) ----
const NOW = new Date("2026-11-15T12:00:00").getTime();
const DAY = 864e5;
const localIso = ms => { const d=new Date(ms); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); };
function pulseFixture(){
  return {
    tasks:[
      {id:"T-1",status:"in-progress",category:"development",due:localIso(NOW-2*DAY)},
      {id:"T-2",status:"blocked",category:"development",workspace:"one"},
      {id:"T-3",status:"done",category:"development",due:localIso(NOW-9*DAY)},
      {id:"T-4",status:"todo",category:"code-review",updated:localIso(NOW-5*DAY),reviews:[{review_status:"pending"}]},
      {id:"T-5",status:"todo",category:"code-review",updated:localIso(NOW),reviews:[{review_status:"commented"}]},
    ],
    workspaces:{slots:{one:{holder:{type:"task"}},two:{}},roster:[
      {slot:"one",status:{checked:new Date(NOW-3600e3).toISOString(),repos:[{dirty:true}]}},
      {slot:"two",status:{checked:null,repos:[{branch:"dev/x",revision:"main"}]}}]},
    bugs:{last_scan:"2026-11-15 10:00",bugs:[
      {key:"B-1",open:true,assignee:"a",signal:"active",triage:{state:"triaged"}},
      {key:"B-2",open:true,assignee:"",signal:"active",triage:{state:"untriaged"},is_new:true},
      {key:"B-3",open:false}]},
    triage:{phenomena:[{status:"active",flags:["regressed"]},{status:"closed",flags:["escaped"]}]},
    prs:{last_scan:"2026-11-15 11:00",features:[
      {complete:false,pldm:"not-tested",prs:[{status:"ci-fail",updated:localIso(NOW)},{status:"approved",updated:localIso(NOW-8*DAY)}]},
      {complete:true,prs:[{status:"merged"}]}]},
    raid:{rows:[{rag:"red",type:"Risk"},{rag:"green",due:localIso(NOW-DAY),type:"Issue"},{rag:"red",closed:true}]},
    vmlog:{running:[{}],stale_n:0,unreachable:[],jobs:[{status:"failed",started_ts:NOW/1000-3600},{status:"passed",started_ts:NOW/1000-90000}]},
    team:{members:[{member_key:"ann",display_name:"Ann"},{member_key:"bob",display_name:"Bob",leave:{current_leave:{end_date:"2026-11-20"}}}],
      assignments:[{member_key:"ann",status:"todo",target_date:localIso(NOW-DAY)}],
      items:[{member_key:"ann",status:"open"},{member_key:"ann",status:"done"}],
      onboarding:{ann:{done:1,total:4,overdue:2,complete:false}},
      activity:{members:{
        ann:{known:true,sources:{jira:{last_success_at:new Date(NOW-7200e3).toISOString()},github:{last_success_at:null}},
          observations:[{kind:"github-pr-authored",observed_at:new Date(NOW-DAY).toISOString()},
                        {kind:"github-pr-review",observed_at:new Date(NOW-2*DAY).toISOString()},
                        {kind:"jira-assigned",observed_at:new Date(NOW-10*DAY).toISOString()}]},
        bob:{known:true,sources:{jira:{last_success_at:new Date(NOW-7200e3).toISOString()}},observations:[]}}}},
    actions:[{status:"running"}],
    settings:{status:{timer:{active:"active",next:"Mon 08:00"},last_run:{status:"ok",generated_at:new Date(NOW-3600e3).toISOString()}}},
    brief:{generated_at:new Date(NOW-30*3600e3).toISOString()},
  };
}
const card = (cards,id) => cards.find(c=>c.id===id);
const statOf = (c,k) => c.stats.find(s=>s.k===k).v;

test("pulse cards count each section and pick the worst tone", () => {
  const cards = Pulse.cards(pulseFixture(), NOW);
  assert.deepEqual(cards.map(c=>c.id), Pulse.CARD_IDS);
  const tasks = card(cards,"tasks");
  assert.equal(tasks.value, 2);                        // reviews and done excluded
  assert.equal(statOf(tasks,"overdue"), 1);
  assert.equal(statOf(tasks,"wip"), 1);                // T-1 in progress with no workspace
  assert.equal(tasks.tone, "bad");
  const bugs = card(cards,"bugs");
  assert.equal(bugs.value, 2);
  assert.equal(statOf(bugs,"attention"), 1);
  assert.equal(statOf(bugs,"alarm"), 1);               // closed phenomena never alarm
  assert.equal(bugs.tone, "bad");
  const prs = card(cards,"prs");
  assert.equal(prs.value, 1);
  assert.equal(statOf(prs,"ci"), 1);
  assert.equal(statOf(prs,"landed"), 1);
  assert.equal(statOf(prs,"stale"), 1);
  assert.equal(statOf(prs,"pldm"), 1);
  assert.equal(prs.tone, "bad");
  assert.match(prs.note, /Pipeline clean \d+%/);
  const rv = card(cards,"reviews");
  assert.equal(rv.value, 1);                           // T-5 waits on the author
  assert.equal(rv.section, "reviews");                 // the card opens the Reviews section
  assert.equal(statOf(rv,"sla"), 1);
  assert.equal(statOf(rv,"author"), 1);
  // A handled review (my review is posted, or marked by hand) waits on nobody.
  const handled = pulseFixture();
  handled.tasks[3].handled = {handled: true, how: "marked", at: "2026-11-14T08:00:00Z", back: []};
  const quiet = card(Pulse.cards(handled, NOW),"reviews");
  assert.equal(quiet.value, 0);
  assert.equal(statOf(quiet,"sla"), 0);
  assert.equal(statOf(quiet,"queue"), 2);
  handled.tasks[3].handled = {handled: false, how: "marked", at: "2026-11-14T08:00:00Z", back: ["x#1: new commits"]};
  assert.equal(card(Pulse.cards(handled, NOW),"reviews").value, 1);
  const ws = card(cards,"workspaces");
  assert.equal(ws.value, 1); assert.equal(ws.total, 2);
  assert.equal(statOf(ws,"dirty"), 1);
  assert.equal(statOf(ws,"stray"), 1);
  assert.equal(statOf(ws,"unchecked"), 1);
  const vmC = card(cards,"vm");
  assert.equal(vmC.value, 1);
  assert.equal(statOf(vmC,"failed"), 1);
  assert.equal(statOf(vmC,"passed"), 0);               // older than 24 h
  const raid = card(cards,"raid");
  assert.equal(raid.value, 2); assert.equal(statOf(raid,"hot"), 1); assert.equal(raid.tone, "bad");
  const team = card(cards,"team");
  assert.equal(team.value, 1); assert.equal(team.total, 2);
  assert.equal(statOf(team,"overdue"), 1);
  assert.equal(statOf(team,"onboarding"), 2);
  assert.equal(statOf(team,"leave"), 1);
  assert.equal(card(cards,"portal").value, 1);
  assert.equal(card(cards,"portal").tone, "ok");
});

test("pulse hygiene rules keep the former Overview definitions", () => {
  const rules = Pulse.hygieneRules(pulseFixture(), NOW);
  assert.deepEqual(rules.map(r=>[r.id,r.bad,r.total]), [
    ["ci",1,2],["rebase",0,2],["landed",1,2],["moving",1,2],["pldm",1,1],["sla",1,1],["wip",1,1]]);
  assert.deepEqual(Pulse.hygieneScore(rules), {pct:45, bad:6, all:11});
  assert.equal(Pulse.hygieneScore([{bad:0,total:0}]), null);
});

test("pulse snapshot and delta compare against the morning brief", () => {
  const cards = Pulse.cards(pulseFixture(), NOW);
  const snap = Pulse.snapshot(cards, NOW);
  assert.equal(snap.values.tasks, 2);
  assert.equal(snap.values["bugs.attention"], 1);
  assert.equal("portal.last" in snap.values, false);   // text-only stats are not numbers
  assert.equal(Pulse.delta(snap, "tasks", 5), 3);
  assert.equal(Pulse.delta(snap, "missing", 5), null);
  assert.equal(Pulse.delta(null, "tasks", 5), null);
});

test("pulse member activity counts the last 7 days and flags gaps", () => {
  const d = pulseFixture();
  const ann = Pulse.memberActivity(d.team, "ann", NOW);
  assert.deepEqual([ann.prs, ann.reviews, ann.jira, ann.events], [1,1,0,2]);
  assert.deepEqual([ann.openTasks, ann.overdueTasks, ann.openItems], [1,1,1]);
  assert.deepEqual(ann.onboarding, {done:1,total:4,overdue:2});
  assert.deepEqual(ann.gaps, ["github"]);
  assert.equal(ann.capped, false);
  const bob = Pulse.memberActivity(d.team, "bob", NOW);
  assert.deepEqual(bob.onLeave, {until:"2026-11-20"});
  const html = Pulse.memberSummaryHtml(bob, NOW);
  assert.match(html, /On leave/);
  assert.doesNotMatch(html, /Quiet/);                  // on leave is not quiet
  assert.match(Pulse.memberSummaryHtml(ann, NOW), /No github link/);
  // A full 100-observation window that is all recent is shown as a floor.
  const many = Array.from({length:100}, () => ({kind:"github-pr-review", observed_at:new Date(NOW-DAY).toISOString()}));
  const capped = Pulse.memberActivity({members:[{member_key:"c"}], activity:{members:{c:{known:true,sources:{},observations:many}}}}, "c", NOW);
  assert.equal(capped.capped, true);
  assert.match(Pulse.memberSummaryHtml(capped, NOW), /Reviews <b>100\+<\/b>/);
  assert.match(Pulse.memberSummaryHtml({...ann, name:"<x>"}, NOW), /^<span class="ma">/);
});

test("pulse freshness reports each source and marks stale ones", () => {
  const f = Pulse.freshness(pulseFixture(), NOW);
  const by = Object.fromEntries(f.map(x=>[x.id,x]));
  assert.equal(by.bugs.ago, "2h ago"); assert.equal(by.bugs.stale, false);
  assert.equal(by.team.stale, false);
  assert.equal(by.vm.ago, "never"); assert.equal(by.vm.stale, true);
  assert.equal(by.ws.ago, "1h ago");
  assert.equal(by.routine.stale, true);                // 30 h old
});

test("pulse snapshot CLI prints values for the routine", () => {
  const out = require("node:child_process").execFileSync(process.execPath,
    [path.join(__dirname, "..", "assets", "pulse.js"), "--snapshot"],
    {input: JSON.stringify(pulseFixture())});
  const snap = JSON.parse(out);
  assert.equal(typeof snap.taken_at, "string");
  assert.equal(snap.values["raid.hot"], 1);
});

test("refresh intervals accept free-form durations from 1s to 24h or off", () => {
  const context = vm.createContext({});
  vm.runInContext(block("// --- browser prefs (pure", "// --- end browser prefs ---"), context);
  const parse = context.parseDuration, fmt = context.formatDuration;
  assert.equal(parse("1s"), 1000);
  assert.equal(parse("1.5 s"), 1500);
  assert.equal(parse("90"), 90000);
  assert.equal(parse("2m"), 120000);
  assert.equal(parse("1m30s"), 90000);
  assert.equal(parse("0.5min"), 30000);
  assert.equal(parse("1h"), 3600000);
  assert.equal(parse("1440m"), 86400000);
  assert.equal(parse("OFF"), 0);
  assert.equal(parse("0"), 0);
  for (const bad of ["", "0.5s", "1441m", "25h", "abc", "5x", "1m 30", "-5s", "1.s"])
    assert.equal(parse(bad), null, bad);
  assert.equal(fmt(0), "Off");
  assert.equal(fmt(1500), "1.5s");
  assert.equal(fmt(90000), "1m30s");
  assert.equal(fmt(300000), "5m");
  assert.equal(fmt(86400000), "24h");
  for (const ms of [1000, 1500, 61001, 3723000, 86400000]) assert.equal(parse(fmt(ms)), ms);
  const ids = ["overview", "settings"];
  const p = context.readPrefs(JSON.stringify({actionPollMs: 2500, vmPollMs: 0, pulsePollMs: 7200000}), ids);
  assert.equal(p.actionPollMs, 2500);
  assert.equal(p.vmPollMs, 0);
  assert.equal(p.pulsePollMs, 7200000);
  const q = context.readPrefs(JSON.stringify({actionPollMs: 999, vmPollMs: 86400001, pulsePollMs: "30000"}), ids);
  assert.equal(q.actionPollMs, 1500);
  assert.equal(q.vmPollMs, 15000);
  assert.equal(q.pulsePollMs, 60000);
});

test("browser prefs validate pulse cards and order visible cards", () => {
  const context = vm.createContext({});
  vm.runInContext(block("// --- browser prefs (pure", "// --- end browser prefs ---"), context);
  const ids = ["overview","settings"], cardIds = ["tasks","bugs","prs"];
  const p = context.readPrefs(JSON.stringify({pulseHidden:["bugs","nope"], pulseOrder:["prs","prs","x","tasks"], pulsePollMs:30000}), ids, cardIds);
  assert.deepEqual([...p.pulseHidden], ["bugs"]);
  assert.deepEqual([...p.pulseOrder], ["prs","tasks"]);
  assert.equal(p.pulsePollMs, 30000);
  assert.equal(context.readPrefs(JSON.stringify({pulsePollMs:7}), ids, cardIds).pulsePollMs, 60000);
  assert.equal(context.readPrefs(JSON.stringify({pulsePollMs:0}), ids, cardIds).pulsePollMs, 0);
  assert.deepEqual([...context.readPrefs("{}", ids).pulseHidden], []);
  const cards = cardIds.map(id=>({id}));
  assert.deepEqual(context.pulseVisible(cards, p).map(c=>c.id), ["prs","tasks"]);
  assert.deepEqual(context.pulseVisible(cards, p, true).map(c=>c.id), ["prs","tasks","bugs"]);
});

test("overview template keeps brief, pulse and changes and drops the old storefront", () => {
  for (const id of ["ov-brief","ov-pulse","ov-changes","ov-fresh","ov-asof"]) assert.match(template, new RegExp('id="'+id+'"'));
  for (const id of ["ov-kpis","ov-sprints","ov-feed","ov-hygiene","ov-raid","ov-slots","ov-scoreboard"]) assert.doesNotMatch(template, new RegExp('id="'+id+'"'));
  assert.match(source, /if\(id==="overview"\) return pulseShown\(\)\.filter\(c=>c\.tone==="bad"\)\.length;/);
});

test("an open review offers one Review now button, Re-review once it has a draft", () => {
  const task={id:"T-009",category:"code-review",status:"in-progress",reviews:[
    {repo:"one",pr_number:1,pr_url:"https://github.com/example/one/pull/1"}]};
  const served=draftHarness();
  const fresh=served.detailRow(task,8);
  assert.match(fresh,/<button[^>]*data-review-now="T-009"[^>]*takes instructions for the pass\.">✦ Review now…</);
  assert.doesNotMatch(fresh,/data-review-now="T-009" disabled/);
  const drafted=served.detailRow({...task,review_drafts:[{id:"d",file:"x.md",heads:[]}]},8);
  assert.match(drafted,/data-review-now="T-009"[^>]*>↻ Re-review now…</);
  assert.doesNotMatch(fresh+drafted,/data-ai-review|Online review|Interactive review/);
  // the Copilot switch does not gate automatic reviews
  served.AI_USAGE={enabled:false};
  assert.match(served.detailRow(task,8),/data-review-now="T-009"/);
  // a queued or running automatic review of the feature blocks a second one
  // next to it, the same review can be taken on by hand, with or without a report
  for(const html of [fresh,drafted]) assert.match(html,/data-review-take="T-009" title="/);
  for(const status of ["queued","running"]){
    served.ACTION_UI.jobs=[{kind:"auto-review",task_id:"T-009",status}];
    assert.match(served.detailRow(task,8),/data-review-now="T-009" disabled title="[^"]*already queued or running/);
    assert.match(served.detailRow(task,8),/data-review-take="T-009" disabled title="[^"]*stop it in Actions/);
  }
  served.ACTION_UI.jobs=[{kind:"auto-review",task_id:"T-009",status:"done"},
    {kind:"auto-review",task_id:"T-010",status:"running"},{kind:"review-post",task_id:"T-009",status:"running"}];
  assert.doesNotMatch(served.detailRow(task,8),/data-review-now="T-009" disabled/);
  assert.doesNotMatch(draftHarness(false).detailRow(task,8),/data-review-now/);
  assert.doesNotMatch(draftHarness().detailRow({...task,status:"done"},8),/data-review-now/);
  assert.doesNotMatch(draftHarness().detailRow({...task,reviews:[{...task.reviews[0],merged:true}]},8),/data-review-now/);
});

test("the review row shows the automatic review state; the button lives in the expanded view", () => {
  const task={id:"T-009",category:"code-review",status:"in-progress",reviews:[
    {repo:"one",pr_number:1,pr_url:"https://github.com/example/one/pull/1"}]};
  const served=draftHarness();
  Object.assign(served,{uniq:values=>[...new Set(values)],
    idx:(order,value)=>{ const i=order.indexOf(value); return i<0?99:i; }});
  vm.runInContext(block("const RV_ATTENTION", "function renderReviewStats("), served);
  const row=t=>served.reviewRowHtml(t);
  assert.doesNotMatch(row(task),/rv-auto|data-review-now/);
  const badge=(state,text)=>new RegExp(`class="rv-auto rv-auto-${state}" title="[^"]*">✦ ${text}<`);
  assert.match(row({...task,auto_review:{state:"queued",detail:"waiting for review_01"}}),badge("queued","queued"));
  assert.match(row({...task,auto_review:{state:"running"}}),badge("running","reviewing"));
  const failed=row({...task,auto_review:{state:"failed",detail:'sync of <review_01 "needs approval"'}});
  assert.match(failed,badge("failed","review failed"));
  assert.match(failed,/title="sync of &lt;review_01 &quot;needs approval&quot;"/);
  assert.match(row({...task,auto_review:{state:"skipped",detail:"no review workspace deploys atlantic @ rel"}}),
    /class="rv-auto rv-auto-skipped" title="no review workspace deploys atlantic @ rel">✦ skipped</);
  // a finished review and an unknown state leave the row clean
  assert.doesNotMatch(row({...task,auto_review:{state:"done",detail:"1 draft"}}),/rv-auto/);
  assert.doesNotMatch(row({...task,auto_review:{state:"bogus"}}),/rv-auto/);
  // the live action wins over the recorded state, and is per feature
  served.ACTION_UI.jobs=[{kind:"auto-review",task_id:"T-009",status:"running",current:"AI review in review_01"},
    {kind:"auto-review",task_id:"T-010",status:"done"}];
  assert.match(row({...task,auto_review:{state:"failed",detail:"old"}}),
    /class="rv-auto rv-auto-running" title="AI review in review_01">✦ reviewing</);
  assert.doesNotMatch(row({...task,id:"T-010"}),/rv-auto/);
  assert.deepEqual([...served.runningReviewTasks()],["T-009"]);
  served.ACTION_UI.jobs=[{kind:"auto-review",task_id:"T-009",status:"queued"}];
  assert.match(row(task),badge("queued","queued"));
  // not gated on the Copilot switch
  served.AI_USAGE={enabled:false};
  assert.match(row(task),badge("queued","queued"));
});

test("the expanded review shows the last automatic review and the related PRs that were not reviewed", () => {
  const task={id:"T-009",category:"code-review",status:"in-progress",reviews:[
    {repo:"one",pr_number:1,pr_url:"https://github.com/example/one/pull/1"}]};
  const served=draftHarness();
  const plain=served.detailRow(task,8);
  assert.doesNotMatch(plain,/rv-auto-line|rv-related/);
  const html=served.detailRow({...task,
    auto_review:{state:"failed",detail:"review timed out <2400 s",at:"2026-12-17T10:00:00Z",attempts:2},
    related_prs:[
      {pr_url:"https://github.com/example/rtl/pull/7",repo:"ip.x.hw.rtl",pr_number:7,title:"RTL <side",
        author:"dana",kind:"rtl",reason:"same Jira key"},
      {pr_url:"https://github.com/example/two/pull/3",repo:"two",pr_number:3,kind:"draft"},
      {repo:"broken"}]},8);
  assert.match(html,/class="rv-auto-line"><b>Automatic review<\/b> <span class="rv-auto rv-auto-failed">review failed<\/span> review timed out &lt;2400 s /);
  assert.match(html,/17\/12\/2026/);
  assert.match(html,/2 attempts/);
  assert.match(html,/<h4>Related PRs <span class="muted">\(not reviewed\)<\/span><\/h4>/);
  assert.match(html,/<a href="https:\/\/github.com\/example\/rtl\/pull\/7"[^>]*>ip\.x\.hw\.rtl#7<\/a> RTL &lt;side /);
  assert.match(html,/by dana/);
  assert.match(html,/class="badge rv-rel-rtl">RTL</);
  assert.match(html,/same Jira key/);
  assert.match(html,/two#3<\/a> <span class="badge rv-rel-draft">draft</);
  assert.equal((html.match(/<li><a /g)||[]).length,2);
  const done=served.detailRow({...task,auto_review:{state:"done",detail:"1 draft registered"}},8);
  assert.match(done,/rv-auto-done">reviewed<\/span> 1 draft registered/);
  assert.doesNotMatch(done+html,/rv-tokens/);
});

test("the expanded review shows the tokens its automatic reviews used, against the budget when one is set", () => {
  const usage=[{run:"r1",at:"2026-12-19T20:01:00+02:00",total:900,input:0,output:900,cache_read:0,cache_write:0},
    {run:"r2",at:"2026-12-20T08:03:00+02:00",model:"claude-opus-5-5",total:3400000,input:40,
      output:21000,cache_read:3200000,cache_write:178960}];
  const task={id:"T-009",category:"code-review",status:"in-progress",reviews:[
    {repo:"one",pr_number:1,pr_url:"https://github.com/example/one/pull/1"}],
    auto_review:{state:"done",detail:"review registered",tokens:3400900,usage}};
  const served=draftHarness();
  assert.deepEqual([0,999,1000,812345,999499,999500,3400900].map(served.fmtTokens),
    ["0","999","1k","812k","999k","1.0M","3.4M"]);
  const free=served.detailRow(task,8);
  assert.match(free,/<small class="muted rv-tokens" title="[^"]*no budget per feature is set[^"]*">3\.4M tokens<\/small><\/div>/);
  assert.match(free,/Last run \(claude-opus-5-5\): 3\.4M = input 40, output 21k, cache read 3\.2M, cache write 179k/);
  served.BOOT={settings:{settings:{reviews:{auto_budget_feature_ktok:5000}}}};
  assert.match(served.detailRow(task,8),/class="muted rv-tokens" title="[^"]*the budget per feature is 5\.0M[^"]*">3\.4M of 5\.0M tokens</);
  served.BOOT={settings:{settings:{reviews:{auto_budget_feature_ktok:3000}}}};
  assert.match(served.detailRow(task,8),/class="muted rv-tokens rv-tokens-over"[^>]*>3\.4M of 3\.0M tokens</);
  assert.equal(served.autoReviewTokensOn("2026-12-20",[task,{id:"T-010"},{...task,id:"T-011"}]),6800000);
  assert.equal(served.autoReviewTokensOn("2026-12-19",[task]),900);
  assert.equal(served.autoReviewTokensOn("2026-12-18",[task]),0);
  assert.equal(served.tokensOfBudget(6800000,0),"6.8M tokens");
  assert.equal(served.tokensOfBudget(6800000,20000),"6.8M of 20.0M tokens");
});

test("Settings lists the automatic review parameters and no interactive-review ones", () => {
  const context=vm.createContext({esc:value=>String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;"),
    SETTINGS:{defaults:{reviews:{auto_review:false,auto_repos:["o/a","o/b"],auto_max_per_run:2,auto_model:"",auto_post_verdict:false},
      terminals:{wt_window:"portal"}},
      group_limits:{reviews:{auto_max_per_run:[1,10]}}}});
  vm.runInContext(block("const SETTING_GROUPS=", "let groupsMsg="),context);
  const keys=group=>vm.runInContext(`SETTING_GROUPS.find(([g])=>g===${JSON.stringify(group)})[2].map(([k])=>k)`,context);
  assert.deepEqual([...keys("reviews")].slice(7),["auto_review","auto_repos","auto_max_per_run","auto_max_per_day",
    "auto_concurrency","auto_max_age_days","auto_skip_bases","auto_quiet_min","auto_rereview",
    "auto_rereview_author","auto_rereview_others","auto_timeout_s","auto_model","auto_max_attempts",
    "auto_required_checks","auto_check_waivers","auto_budget_feature_ktok","auto_budget_day_ktok",
    "auto_feedback_teach","auto_post_comments","auto_post_verdict","auto_post_max_impact",
    "handled_back_code","handled_back_author","handled_back_others"]);
  assert.deepEqual([...keys("ai")],["enabled","model","daily_cap","timeout_s","allow_jira_github_reads"]);
  assert.deepEqual([...keys("maintenance")],["lock_lease_min","lock_dead_grace_min"]);
  assert.doesNotMatch(block("const SETTING_GROUPS=", "function settingField("),/[Ii]nteractive/);
  const field=(key,values)=>vm.runInContext(`settingField("reviews",
    SETTING_GROUPS.find(([g])=>g==="reviews")[2].find(([k])=>k===${JSON.stringify(key)}),${JSON.stringify(values)},"")`,context);
  assert.match(field("auto_review",{auto_review:true}),/type="checkbox" id="sg-reviews-auto_review"[^>]* checked/);
  assert.match(field("auto_repos",{auto_repos:["o/a","o/b"]}),/data-list="1"\s+value="o\/a, o\/b">/);
  assert.match(field("auto_max_per_run",{auto_max_per_run:3}),/type="number"[^>]*min="1" max="10"[^>]*value="3" required/);
  // an empty model means the default one, so the field must not block Save
  const model=field("auto_model",{auto_model:""});
  assert.match(model,/type="text" id="sg-reviews-auto_model"/);
  assert.doesNotMatch(model,/required|data-list/);
  assert.match(vm.runInContext(`settingField("terminals",["wt_window","W","h"],{wt_window:"portal"},"")`,context),/required/);
});

test("morning brief shows the AI paragraph escaped, above the sections", () => {
  const context=vm.createContext({Date});
  vm.runInContext(block("// --- morning brief (pure renderer", "// --- end morning brief ---"), context);
  const out=context.briefHtml({generated_at:new Date().toISOString(),run:{status:"ok"},
    ai:{text:"**Risk** first.\n\n<img src=x> second",model:"m1"},
    sections:[{id:"a",title:"Sec",items:[]}]}, Date.now());
  assert.match(out.body,/class="brief-ai"/);
  assert.match(out.body,/<b>Risk<\/b> first\./);
  assert.match(out.body,/&lt;img src=x&gt; second/);
  assert.ok(out.body.indexOf("brief-ai")<out.body.indexOf("brief-grid"));
  assert.doesNotMatch(context.briefHtml({run:{},sections:[]},Date.now()).body,/brief-ai/);
});

test("pilot job rows show the functional name over the job id", () => {
  const context = vm.createContext({esc: v => String(v), vmIsPilot: j => /^pilot/.test(j.source||"")});
  vm.runInContext(block("const VM_DERIVED_TIP=", "function vmRow("), context);
  const named = context.vmJobName({source: "pilot-local", ws_label: "C2C snapshot", tag: "pilot-srv12-c2c-snapshot-x"});
  assert.match(named, /<b>C2C snapshot<\/b><span class="vm-jid">pilot-srv12-c2c-snapshot-x<\/span>/);
  const derived = context.vmJobName({source: "pilot-local", ws_label: "BMC: netstat", tag: "t1", name_derived: true});
  assert.match(derived, /<b class="vm-derived" title="[^"]*--label[^"]*">BMC: netstat<\/b>/);
  assert.doesNotMatch(context.vmJobName({source: "delegated", ws_label: "fw", tag: "d1"}), /vm-jid/);
});

// ---- unsaved edits ----
function field(props){
  return {tagName:"INPUT",type:"text",value:"",defaultValue:"",disabled:false,...props};
}
function draftHarnessDom(){
  const context=vm.createContext({document:{querySelectorAll:()=>context.editors},editors:[]});
  vm.runInContext(block("const DRAFT_EDITORS=","function hasOpenEditor(){"),context);
  const editor=(id,fields,visible=true)=>({className:"editor",offsetParent:visible?{}:null,fields,
    closest:sel=>sel==="tr"?null:{dataset:{id}},querySelectorAll:()=>fields});
  return {context,editor};
}
const select=(values,preset,current=preset)=>({tagName:"SELECT",type:"select-one",disabled:false,selectedIndex:current,
  options:values.map((value,i)=>({value,defaultSelected:i===preset,selected:i===current}))});

test("a field is a draft only when its value differs from what was rendered", () => {
  const {context}=draftHarnessDom();
  assert.equal(context.draftDirty(field({value:"a",defaultValue:"a"})),false);
  assert.equal(context.draftDirty(field({value:"b",defaultValue:"a"})),true);
  assert.equal(context.draftDirty(field({value:"b",defaultValue:"a",disabled:true})),false);
  assert.equal(context.draftDirty(field({type:"checkbox",checked:true,defaultChecked:false})),true);
  assert.equal(context.draftDirty(select(["x","y"],1)),false);
  assert.equal(context.draftDirty(select(["x","y"],1,0)),true);
  assert.equal(context.draftDirty(select(["x","y"],-1,0)),false);   // nothing preselected: the first option shows
  assert.equal(context.draftDirty(select([],-1,-1)),false);
});

test("a redraw puts unsaved input back in its own row and nowhere else; saved input is not put back", () => {
  const {context,editor}=draftHarnessDom();
  const one=[field({}),field({value:"typed",defaultValue:"old"})], two=[field({}),field({value:"same",defaultValue:"same"})];
  context.editors=[editor("T-1",one),editor("T-2",two)];
  assert.equal(context.hasUnsavedEdit(),true);
  const fresh=()=>[field({}),field({value:"newer",defaultValue:"newer"})];
  const redraw=()=>{ context.editors=[editor("T-2",fresh()),editor("T-1",fresh())]; };
  context.keepDrafts(redraw);
  assert.deepEqual(context.editors.map(e=>e.fields[1].value),["newer","typed"]);
  context.settleDraft(context.editors[1]);
  assert.equal(context.hasUnsavedEdit(),false);
  context.keepDrafts(redraw);
  assert.deepEqual(context.editors.map(e=>e.fields[1].value),["newer","newer"]);
  context.editors=[editor("T-1",[field({value:"typed"})],false)];
  assert.equal(context.hasUnsavedEdit(),false);                     // a collapsed row does not hold updates back
});
