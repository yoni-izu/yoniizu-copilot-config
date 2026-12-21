const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "team.js"), "utf8");
const portalSource = fs.readFileSync(path.join(__dirname, "..", "assets", "portal.js"), "utf8");
const dateHelpersStart = portalSource.indexOf("function validPortalDate");
const dateHelpersEnd = portalSource.indexOf("let TASKS", dateHelpersStart);
assert.notEqual(dateHelpersStart, -1);
assert.notEqual(dateHelpersEnd, -1);
function portalDates(){
  const context=vm.createContext({window:{}});
  vm.runInContext(portalSource.slice(dateHelpersStart,dateHelpersEnd),context);
  return context.window.PortalDates;
}

function fixture(audience = "shared") {
  return {
    audience,
    members: [{member_key: "test", display_name: "Test engineer", revision: "member-rev",
      ...(audience === "private" ? {goals: "SECRET-GOALS"} : {})}],
    assignments: [{member_key: "test", assignment_id: "assignment-1", title: "Public direction",
      status: "assigned", created_at:"2026-10-05T13:30:00Z",target_date:"2026-11-02",revision: "assignment-rev"}],
    meetings: [{member_key: "test", meeting_id: "meeting-1", title: "Session",
      meeting_date: "2026-10-25", revision: "meeting-rev",
      entries: [{entry_id: "entry-1", tag: "note", body: "Public note", visibility: "shared"}]},
    {member_key: "other", meeting_id: "other-meeting", title: "Other member session", entries: []}],
    calendar: {milestones: [{name: "MS9", started_at: "2026-10-01", ended_at: "2027-01-04"}],
      sprints: [{name: "MS9.1", started_at: "2026-10-01", ended_at: "2026-10-15"}]},
    metrics: {},
  };
}

function harness(saved = {}, data = fixture(), pulse = null, boot = {}) {
  let buttons = [];
  const store = {}, timers = new Map();
  let timerSeq = 0;
  const decode = value => value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const root = {
    _html: "",
    get innerHTML() { return this._html; },
    set innerHTML(value) {
      this._html = value;
      buttons = [...value.matchAll(/<(button|input|select|textarea|form|details|span)\b([^>]*)>/g)].map(match => {
        const attrs = Object.fromEntries([...match[2].matchAll(/([\w-]+)="([^"]*)"/g)]
          .map(m => [m[1], decode(m[2])]));
        for(const flag of match[2].matchAll(/\s(data-[\w-]+)(?=\s|$)/g)) attrs[flag[1]]="";
        const dataset = {};
        for (const [key, val] of Object.entries(attrs)) {
          if (key.startsWith("data-")) {
            dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = val;
          }
        }
        const content=value.slice(match.index+match[0].length).split(`</${match[1]}>`)[0];
        const options=[...content.matchAll(/<option([^>]*)>([^<]*)/g)];
        const option=options.find(o=>/\bselected\b/.test(o[1]))||options[0];
        const initial=match[1]==="select"&&option?(/value="([^"]*)"/.exec(option[1])?.[1]||option[2]):
          match[1]==="textarea"?decode(content.replace(/^\n/,"")):attrs.value||"";
        return {attrs, dataset, value:initial, checked:/\bchecked\b/.test(match[2]),
          selectionStart:null, focus(){}, setSelectionRange(){}, setCustomValidity(message){this.validityMessage=message;},
          reportValidity(){return false;},
          querySelector: selector=>root.querySelector(selector),
          querySelectorAll: selector=>root.querySelectorAll(selector)};
      });
    },
    querySelectorAll(selector) {
      return buttons.filter(b => selector.startsWith(".")
        ? (b.attrs.class || "").split(" ").includes(selector.slice(1))
        : Object.hasOwn(b.attrs, selector.slice(1, -1)));
    },
    querySelector(selector) {
      const match=/^\[([^=]+)="([^"]*)"\]$/.exec(selector);
      return match?buttons.find(b=>b.attrs[match[1]]===match[2]):this.querySelectorAll(selector)[0]||null;
    },
  };
  const writes = [], alerts = [], prompts = [], confirmations = [], confirmMessages = [];
  let respond = async () => ({ok: true, json: async () => fixture()});
  const context = vm.createContext({
    window: {__PORTAL__: {team: data, ...boot},PortalDates:portalDates(),...(pulse?{PortalPulse:pulse}:{})},
    document: {getElementById: id => id === "team-root" ? root : buttons.find(b => b.attrs.id === id),
      querySelectorAll: () => []},
    localStorage: {
      getItem: key => key === "team-ui-v1" ? JSON.stringify(saved) : store[key] ?? null,
      setItem: (key, val) => { if (key === "team-ui-v1") writes.push(JSON.parse(val)); else store[key] = val; },
      removeItem: key => { delete store[key]; },
    },
    setTimeout: (fn, ms) => { timers.set(++timerSeq, {fn, ms}); return timerSeq; },
    clearTimeout: id => { timers.delete(id); },
    fetch: (...args) => respond(...args),
    alert: text => alerts.push(text),
    prompt: () => prompts.shift() ?? null,
    confirm: text => { confirmMessages.push(text); return confirmations.shift() ?? false; },
    navigator:{clipboard:{writeText:async text=>copied.push(text)}},
  });
  const copied=[];
  vm.runInContext(source, context);
  const ui = context.window.TeamUI;
  ui.render();
  return {
    ui, root, writes, alerts, prompts, confirmations, confirmMessages, copied, store, timers,
    settle: async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); },
    async runTimers() {
      const due = [...timers.values()];
      timers.clear();
      for (const timer of due) timer.fn();
      await this.settle();
    },
    setFetch: fn => { respond = fn; },
    button: selector => buttons.find(b => b.attrs.id === selector || b.attrs.class?.split(" ").includes(selector)),
  };
}

test("flat member collections render existing sessions and assignments, scoped by member", () => {
  const h = harness();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /Public direction/);
  h.ui.navigate("team/members");
  const tabs = h.root.querySelectorAll("[data-member-tab]");
  tabs.find(b => b.dataset.memberTab === "oneonone").onclick();
  assert.match(h.root.innerHTML, /Public note/);
  assert.doesNotMatch(h.root.innerHTML, /Other member session/);
});

test("whole-session deletion is private-only, confirmation-gated, and uses the displayed revision", async () => {
  const h=harness();
  h.ui.navigate("member/test");
  h.root.querySelectorAll("[data-member-tab]").find(b=>b.dataset.memberTab==="oneonone").onclick();
  assert.doesNotMatch(h.root.innerHTML,/team-delete-meeting/);

  let deleted=false, post;
  h.setFetch(async(url,options={})=>{
    if(options.method==="POST"){
      post={url,options,body:JSON.parse(options.body)};
      deleted=true;
      return {ok:true,json:async()=>({result:{ok:true}})};
    }
    const data=fixture("private");
    if(deleted) data.meetings=[];
    return {ok:true,json:async()=>data};
  });
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test");
  h.root.querySelectorAll("[data-member-tab]").find(b=>b.dataset.memberTab==="oneonone").onclick();
  const deleteButton=h.root.querySelectorAll(".team-delete-meeting")[0];
  assert.ok(deleteButton);
  h.confirmations.push(false);
  await deleteButton.onclick();
  assert.equal(post,undefined);
  h.confirmations.push(true);
  await deleteButton.onclick();
  assert.equal(post.url,"/api/team");
  assert.deepEqual(post.body,{action:"meeting-delete",data:{id:"meeting-1",revision:"meeting-rev"}});
  assert.equal(post.options.headers["X-Team-Private"],"1");
  assert.match(h.confirmMessages[1],/task assignments will remain/);
  assert.doesNotMatch(h.root.innerHTML,/Session/);
});

test("member task Open only hides done and cancelled assignments and Clear restores them", () => {
  const data=fixture();
  data.assignments.push(
    {member_key:"test",assignment_id:"assignment-done",title:"Completed direction",status:"done"},
    {member_key:"test",assignment_id:"assignment-cancelled",title:"Cancelled direction",status:"cancelled"});
  const h=harness({},data);
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,/Completed direction/);
  assert.match(h.root.innerHTML,/Cancelled direction/);
  const openOnly=h.root.querySelectorAll("[data-team-open-only]")[0];
  assert.ok(openOnly);
  openOnly.checked=true;
  openOnly.onchange();
  assert.match(h.root.innerHTML,/Public direction/);
  assert.doesNotMatch(h.root.innerHTML,/Completed direction|Cancelled direction/);
  h.root.querySelectorAll("[data-team-clear]")[0].onclick();
  assert.match(h.root.innerHTML,/Completed direction/);
  assert.match(h.root.innerHTML,/Cancelled direction/);
});

test("calendar uses owner date fields and unknown metric values stay unknown", () => {
  const h = harness();
  h.ui.navigate("team/plan");
  assert.match(h.root.innerHTML, /MS9/);
  assert.match(h.root.innerHTML,/01\/10\/2026 → 04\/01\/2027/);
  assert.doesNotMatch(h.root.innerHTML, /<\/b> — → —/);
  assert.doesNotMatch(h.root.innerHTML, /<td>0<\/td>/);
});

test("private mode is not restored; leaving it discards sensitive data synchronously", async () => {
  const h = harness({mode: "private"});
  assert.match(h.root.innerHTML, />Presentation</);
  h.setFetch(async () => ({ok: true, json: async () => fixture("private")}));
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /SECRET-GOALS/);
  h.ui.hidePrivate();
  assert.doesNotMatch(h.root.innerHTML, /SECRET-GOALS/);
  assert.match(h.root.innerHTML, />Presentation</);
  assert.ok(h.writes.every(state => !Object.hasOwn(state, "mode")));
});

test("late private response cannot repopulate presentation mode", async () => {
  const h = harness();
  let finish;
  h.setFetch(() => new Promise(resolve => { finish = resolve; }));
  const pending = h.button("team-toggle-private").onclick();
  h.ui.hidePrivate();
  finish({ok: true, json: async () => fixture("private")});
  await pending;
  h.ui.navigate("member/test");
  assert.doesNotMatch(h.root.innerHTML, /SECRET-GOALS/);
});

test("focus lives in member header, tasks have their own tab, and mode has no warning", () => {
  const h = harness();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /Current focus/);
  assert.match(h.root.innerHTML, /data-member-tab="tasks"/);
  assert.doesNotMatch(h.root.innerHTML, /data-member-tab="focus"/);
  assert.doesNotMatch(h.root.innerHTML, /sensitive|filtered|Private mode enabled/);
});

test("member tasks display stable IDs, categories and priority", () => {
  const h=harness();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /assignment-1/);
  assert.match(h.root.innerHTML, /<th>Category<\/th>/);
  assert.match(h.root.innerHTML, /<th>Priority<\/th>/);
  assert.match(h.root.innerHTML, /<th data-sort-type="date">Created<\/th>/);
  assert.match(h.root.innerHTML, /<th data-sort-type="number">Age<\/th>/);
  assert.match(h.root.innerHTML, /<th data-sort-type="date">Due<\/th>/);
  assert.match(h.root.innerHTML,/05\/10\/2026 13:30:00Z/);
  assert.match(h.root.innerHTML,/02\/11\/2026/);
  assert.match(h.root.innerHTML,/data-sort-value="2026-10-05T13:30:00Z"/);
});

test("date filters use dd/mm/yyyy text while retaining ISO filter values", () => {
  const h=harness();
  h.ui.navigate("member/test");
  h.root.querySelector('[data-member-tab="activity"]').onclick();
  const from=h.root.querySelector('[data-team-date="from"]');
  assert.equal(from.attrs.type,"text");
  assert.equal(from.attrs.placeholder,"dd/mm/yyyy");
  from.value="01/10/2026";
  from.onchange();
  assert.match(h.root.innerHTML,/value="01\/10\/2026"[^>]*data-team-date="from"/);
  assert.doesNotMatch(h.root.innerHTML,/<input[^>]*type="date"/);

  const invalid=h.root.querySelector('[data-team-date="to"]');
  invalid.value="31/02/2026";
  invalid.onchange();
  assert.match(invalid.validityMessage,/dd\/mm\/yyyy/);
});

test("profile uses shared popup form and focus/profile actions share a horizontal row", async () => {
  const h=harness();
  h.setFetch(async()=>({ok:true,json:async()=>fixture("private")}));
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /class="team-member-actions"><button[^>]*team-edit-focus[^]*?team-edit-member[^]*?<\/div>/);
  const profileCode=source.slice(source.indexOf("function editMember("),source.indexOf("function attach("));
  assert.match(profileCode,/formDialog\("Edit member profile"/);
  assert.doesNotMatch(profileCode,/\bprompt\(/);
  for(const field of ["main_ip_ownership","base_country","goals"]) assert.match(profileCode,new RegExp(`name="${field}"`));
  assert.match(profileCode,/visibilitySelect\("goals_visibility"/);
  assert.match(profileCode,/revision:current.revision/);
  const css=fs.readFileSync(path.join(__dirname,"..","assets","portal.css"),"utf8");
  assert.match(css,/\.team-member-actions\s*\{[^}]*display:flex;[^}]*gap:8px/);
});

test("Log replaces 1:1 label and supports multi-type filtering", () => {
  const h=harness();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /data-member-tab="oneonone">Log</);
  h.root.querySelectorAll("[data-member-tab]").find(b=>b.dataset.memberTab==="oneonone").onclick();
  assert.match(h.root.innerHTML, /Member log/);
  assert.match(h.root.innerHTML, /data-log-type="conversation"/);
  assert.match(h.root.innerHTML, /data-log-type="meeting"/);
  assert.match(h.root.innerHTML, /data-log-type="note"/);
  const conversation=h.root.querySelectorAll("[data-log-type]").find(b=>b.dataset.logType==="conversation");
  conversation.checked=true;
  conversation.onchange();
  assert.doesNotMatch(h.root.innerHTML, /Public note/);
});

test("session form is built from typed item rows with a compact notes box", () => {
  assert.match(source, /class="team-item-toolbar"/);
  assert.match(source, /class="team-item-row"/);
  assert.match(source, /name="item_tag"/);
  assert.match(source, /name="priority"/);
  assert.match(source, /class="team-item-extra"/);
  assert.match(source, /class="team-notes-box"/);
  assert.match(source, /name="notes" rows="3"/);
  assert.match(source, /dateInput\("meeting_date",current\?\.meeting_date\|\|""\)/);
  assert.match(source, /data-date-field/);
  assert.match(source, /role="dialog" aria-modal="true"/);
  const meetingCode = source.slice(source.indexOf("async function editMeeting"), source.indexOf("function editFocus"));
  assert.doesNotMatch(meetingCode, /\bprompt\(/);
  assert.doesNotMatch(meetingCode, /name="state"|Session visibility|data\.get\("state"\)/);
  assert.doesNotMatch(meetingCode, /action_items/);
  assert.match(meetingCode, /itemTypes\(\)/);
  assert.match(meetingCode, /roadblock-raid-link/);
  assert.match(meetingCode, /\/api\/raid-new/);
});

test("log metadata uses content-sized controls and wraps on narrow screens", () => {
  const css=fs.readFileSync(path.join(__dirname,"..","assets","portal.css"),"utf8");
  assert.match(css,/\.team-session-meta\s*\{[^}]*display:flex;[^}]*flex-wrap:wrap;[^}]*gap:12px;/);
  assert.match(css,/\.team-session-meta > \*\s*\{[^}]*min-width:0;[^}]*max-width:100%;/);
  assert.match(css,/\.team-session-meta > :nth-child\(2\)\s*\{[^}]*flex:1 1 120px;/);
  assert.match(css,/\.team-session-meta :is\(input, select\)\s*\{[^}]*min-width:0;[^}]*max-width:100%;/);
  assert.match(css,/\.team-session-meta select\s*\{[^}]*width:auto;[^}]*align-self:flex-start;/);
  assert.match(css,/\.team-session-meta input\[name="meeting_date"\]\s*\{[^}]*width:calc\(10ch \+ 22px\);/);
});

test("log metadata fields retain order and visibility in create and edit dialogs", () => {
  const scenarios=[
    {name:"create",mode:"private",current:null,fields:["session_type","title","meeting_date","title_visibility"]},
    {name:"private edit",mode:"private",current:{title_visibility:"private",entries:[]},
      fields:["session_type","title","meeting_date","title_visibility"]},
    {name:"shared edit",mode:"presentation",current:{title_visibility:"shared",entries:[]},
      fields:["session_type","title","meeting_date","title_visibility"]},
    {name:"hidden topic",mode:"presentation",current:{title_visibility:"private",entries:[]},
      fields:["session_type","meeting_date"]},
  ];
  for(const scenario of scenarios){
    let markup;
    const data=fixture();
    data.log_types={one_on_one:"1:1",conversation:"A longer conversation option",meeting:"Meeting",note:"Note"};
    const context=vm.createContext({
      window:{__PORTAL__:{team:data},PortalDates:portalDates(),
        captureDialog:(_title,fields)=>{markup=fields;}},
      localStorage:{getItem:()=>null},
    });
    const instrumented=source
      .replace(source.slice(source.indexOf("  function formDialog("),
        source.indexOf("  async function editAssignment(")),
        "  function formDialog(...args){ window.captureDialog(...args); }\n")
      .replace('let mode = "presentation"',`let mode = "${scenario.mode}"`)
      .replace("window.TeamUI =", "window.openLog = meetingDialog; window.TeamUI =");
    vm.runInContext(instrumented,context);
    context.window.openLog("test",scenario.current);
    const metadata=markup.slice(markup.indexOf('<div class="team-session-meta">'),
      markup.indexOf('<div class="team-item-toolbar"'));
    const fields=[...metadata.matchAll(/name="(session_type|title|meeting_date|title_visibility)"/g)].map(m=>m[1]);
    assert.deepEqual(fields,scenario.fields,scenario.name);
    assert.match(metadata,/>A longer conversation option<\/option>/,scenario.name);
    if(scenario.fields.includes("title")){
      assert.match(metadata,/<input type="text" name="title"/,scenario.name);
      assert.match(metadata,/>Presentation<\/option>/,scenario.name);
    }else{
      assert.match(metadata,/Topic is hidden and will remain unchanged/,scenario.name);
    }
  }
});

test("Notes disclosure shows its state and previews edits in every log dialog", () => {
  const css=fs.readFileSync(path.join(__dirname,"..","assets","portal.css"),"utf8");
  assert.match(css,/\.team-notes-collapse,\s*\.team-notes-row\[open\] \.team-notes-expand\s*\{[^}]*display:none/);
  assert.match(css,/\.team-notes-row\[open\] \.team-notes-collapse\s*\{[^}]*display:inline/);
  assert.match(css,/\.team-notes-row \.team-item-row-title\s*\{[^}]*text-overflow:ellipsis/);

  for(const scenario of ["create","private-edit","shared-edit"]){
    const current=scenario==="create"?null:{
      meeting_id:"log-1",revision:"revision-1",title_visibility:"shared",
      entries:[{entry_id:"note-1",tag:"notes",body:"Saved <note>",priority:"low",visibility:"shared"}],
    };
    let markup, setup;
    const context=vm.createContext({
      window:{__PORTAL__:{team:typedFixture()},PortalDates:portalDates(),
        captureDialog:(_title,fields,_onSave,options)=>{markup=fields;setup=options.setup;}},
      localStorage:{getItem:()=>null},
    });
    const instrumented=source
      .replace(source.slice(source.indexOf("  function formDialog("),
        source.indexOf("  async function editAssignment(")),
        "  function formDialog(...args){ window.captureDialog(...args); }\n")
      .replace('let mode = "presentation"',`let mode = "${scenario==="shared-edit"?"presentation":"private"}"`)
      .replace("window.TeamUI =", "window.openLog = meetingDialog; window.TeamUI =");
    vm.runInContext(instrumented,context);
    context.window.openLog("test",current);
    assert.match(markup,/<details class="team-item-row team-notes-row" open>/);
    assert.match(markup,/<summary class="team-item-row-summary"><span class="badge">Notes<\/span>/);
    assert.match(markup,/<span class="team-notes-toggle" aria-hidden="true">/);
    assert.match(markup,/class="team-notes-expand">&#9656; Expand/);
    assert.match(markup,/class="team-notes-collapse">&#9662; Collapse/);
    if(current) assert.match(markup,/Saved &lt;note&gt;/);

    const field=value=>({
      value,listeners:{},
      addEventListener(type,handler){this.listeners[type]=handler;},
      fire(type){this.listeners[type]();},
    });
    const notes=field(current?.entries[0].body||"");
    const priority=field(current?.entries[0].priority||"medium");
    const preview={textContent:""};
    const priorityPreview={textContent:""};
    const noteRow={querySelector:selector=>({
      '[name="notes"]':notes,
      '[name="notes_priority"]':priority,
      ".team-item-row-title":preview,
      ".team-priority":priorityPreview,
    })[selector]};
    const rows={children:[],querySelectorAll:()=>[]};
    setup({
      querySelector:selector=>selector===".team-item-rows"?rows:noteRow,
      querySelectorAll:()=>[],
    });
    notes.value="Draft <text>\nsecond line";
    notes.fire("input");
    assert.equal(preview.textContent,notes.value);
    priority.value="critical";
    priority.fire("change");
    assert.equal(priorityPreview.textContent,"Priority: Critical");
    notes.value="";
    notes.fire("input");
    assert.equal(preview.textContent,"Add a short note…");
  }
});

test("log saves serialize typed items, notes and legacy entries exactly once", async () => {
  for(const scenario of ["create","private-edit","shared-edit"]){
    for(const includeTyped of [false,true]){
      const entries=[
        {entry_id:"note-1",tag:"notes",body:"Saved notes",priority:"low",visibility:"shared"},
        {entry_id:"legacy-1",tag:"custom",body:"Legacy entry",priority:"high",visibility:"shared"},
      ];
      const current=scenario==="create"?null:{
        meeting_id:"log-1",revision:"revision-1",title:"Topic",title_visibility:"shared",entries,
      };
      let save, markup, post;
      const data=typedFixture();
      const context=vm.createContext({
        window:{__PORTAL__:{team:data},PortalDates:portalDates(),
          captureDialog:(_title,fields,onSave)=>{markup=fields;save=onSave;}},
        localStorage:{getItem:()=>null},
        fetch:async(_url,options)=>{
          post=JSON.parse(options.body);
          return {ok:true,json:async()=>({result:{ok:true}})};
        },
      });
      const instrumented=source
        .replace(source.slice(source.indexOf("  function formDialog("),
          source.indexOf("  async function editAssignment(")),
          "  function formDialog(...args){ window.captureDialog(...args); }\n")
        .replace('let mode = "presentation"',`let mode = "${scenario==="shared-edit"?"presentation":"private"}"`)
        .replace("window.TeamUI =", "window.openLog = meetingDialog; window.TeamUI =");
      vm.runInContext(instrumented,context);
      context.window.openLog("test",current);
      assert.match(markup,/team-item-row team-notes-row/);

      const row=(values,dataset={})=>({
        dataset,
        querySelector:selector=>{
          const name=/^\[name="([^"]+)"\]$/.exec(selector)?.[1];
          return Object.hasOwn(values,name)?{value:values[name]}:null;
        },
      });
      const typed=includeTyped?[row({item_tag:"decision","f:decision":"Use DMA",
        priority:"critical",visibility:"shared"})]:[];
      const legacy=current?[row({tag:"custom",body:"Edited legacy",priority:"high",
        visibility:"shared"},{entryIndex:"0"})]:[];
      const notes=row({notes:"Edited notes"});
      const form={
        querySelector:selector=>selector===".team-notes-row"?notes:null,
        querySelectorAll:selector=>{
          if(selector===".team-item-rows .team-item-row") return typed;
          if(selector===".team-item-row") return [...typed,...legacy,notes];
          if(selector===".team-entry") return legacy;
          throw new Error(`Unexpected selector: ${selector}`);
        },
      };
      await save(new Map(Object.entries({
        notes:"Edited notes",notes_priority:"low",notes_visibility:"shared",
        meeting_date:"",session_type:"one_on_one",title:"Topic",title_visibility:"shared",
      })),form);
      assert.equal(post.action,scenario==="create"?"meeting-create":
        scenario==="shared-edit"?"meeting-shared-save":"meeting-save");
      assert.deepEqual(post.data.entries,[
        {...(current?{entry_id:"note-1"}:{}),tag:"notes",body:"Edited notes",priority:"low",visibility:"shared"},
        ...(includeTyped?[{tag:"decision",fields:{decision:"Use DMA"},priority:"critical",visibility:"shared"}]:[]),
        ...(current?[{entry_id:"legacy-1",tag:"custom",body:"Edited legacy",priority:"high",visibility:"shared"}]:[]),
      ]);
      if(current) assert.equal(post.data.revision,"revision-1");
      else assert.equal(post.data.member_key,"test");
    }
  }
});

test("Presentation Log exposes scoped edit while keeping each item collapsible and prioritized", () => {
  const data=typedFixture("shared");
  data.meetings=[{member_key:"test",meeting_id:"shared-log",title:"Shared topic",
    title_visibility:"shared",edit_token:"opaque",meeting_date:"2026-10-25",entries:[
      {entry_id:"low",tag:"decision",body:"Low decision",priority:"low",visibility:"shared"},
      {entry_id:"action",tag:"action",body:"Action",priority:"high",visibility:"shared"},
      {entry_id:"critical",tag:"decision",body:"Critical decision",priority:"critical",visibility:"shared"},
      {entry_id:"block",tag:"roadblock",body:"Blocker",priority:"medium",visibility:"shared"},
    ]}];
  const h=harness({},data); h.ui.navigate("member/test"); tab(h,"oneonone");
  const html=h.root.innerHTML;
  assert.match(html,/Edit shared log/);
  assert.match(html,/class="team-item-view"/);
  assert.match(html,/Priority: Critical/);
  const action=html.indexOf('data-item-type="action">Action item');
  const critical=html.indexOf('class="team-item-view-summary">Critical decision');
  const low=html.indexOf('class="team-item-view-summary">Low decision');
  const roadblock=html.indexOf('data-item-type="roadblock">Roadblock');
  assert.ok(action<critical);
  assert.ok(critical<low);
  assert.ok(low<roadblock);
  assert.doesNotMatch(html,/Private log item/);
});

test("Status update supports a standalone named activity without mutating task status", () => {
  const fieldCode=source.slice(source.indexOf("function itemFieldInput"),source.indexOf("function itemRowTitle"));
  assert.match(fieldCode,/field\.key==="activity"\?"standalone"/);
  assert.match(fieldCode,/field\.key==="status"\?"linked"/);
  assert.match(fieldCode,/data-status-mode="\$\{statusMode\}"/);
  assert.match(fieldCode,/no task \(standalone update\)/);
  const meetingCode=source.slice(source.indexOf("function meetingDialog"),source.indexOf("function findEntry"));
  assert.match(meetingCode,/const syncStatusFields=\(\)=>/);
  assert.match(meetingCode,/activity\.disabled=linked/);
  assert.match(meetingCode,/taskStatus\.disabled=!linked/);
});

test("Status activity is always visible and leads the collapsed row title", () => {
  const titleCode=source.slice(source.indexOf("function itemRowTitle"),source.indexOf("function itemRow("));
  // Collapsed title: task title when linked, else activity, else progress note.
  assert.match(titleCode,/fields\.assignment_id\?taskTitle\(fields\.assignment_id\):/);
  assert.match(titleCode,/fields\.activity\|\|fields\[spec\.summary\]\|\|"New item"/);
  const rowCode=source.slice(source.indexOf("function itemRow("),source.indexOf("function itemRowValue("));
  // Activity renders with the summary field, outside the "More details" section.
  assert.match(rowCode,/tag==="status"\?\["activity",spec\.summary\]:\[spec\.summary\]/);
  assert.match(rowCode,/detailFields=spec\.fields\.filter\(f=>!mainFields\.includes\(f\)&&f\.key!=="priority"&&/);
  assert.match(rowCode,/itemRowTitle\(tag,fields,entry\)/);
  const meetingCode=source.slice(source.indexOf("function meetingDialog"),source.indexOf("function findEntry"));
  // Live preview follows the same precedence and refreshes on activity input and task link changes.
  assert.match(meetingCode,/linkedTask\?taskTitle\(linkedTask\):\s*activity\|\|/);
  assert.match(meetingCode,/querySelectorAll\(".team-item-summary-field input,.team-item-summary-field textarea"\)\s*\.forEach\(el=>el\.addEventListener\("input",updatePreview\)\)/);
  assert.match(meetingCode,/taskStatus\.value="";\s*\}\s*updatePreview\(\);/);
});

test("member log visibility controls default to Presentation and preserve saved values", () => {
  const itemRow=source.slice(source.indexOf("function itemRow("),source.indexOf("function itemRowValue("));
  const itemValue=source.slice(source.indexOf("function itemRowValue("),source.indexOf("function meetingDialog("));
  const meeting=source.slice(source.indexOf("function meetingDialog("),source.indexOf("function findEntry("));
  assert.match(itemRow,/entry\?\.visibility\|\|spec\.default_visibility\|\|"shared"/);
  assert.match(itemValue,/vis\?\.value\|\|"shared"/);
  assert.match(meeting,/visibilitySelect\("visibility",entry\.visibility\|\|"shared"\)/);
  assert.match(meeting,/visibilitySelect\("title_visibility",current\?\.title_visibility\|\|"shared","Topic visibility"\)/);
  assert.match(meeting,/visibilitySelect\("notes_visibility",note\?\.visibility\|\|"shared","Notes visibility"\)/);
});

test("dialog dimensions and mode colors meet the requested layout", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "assets", "portal.css"), "utf8");
  assert.match(css, /\.ws-modal\.team-session-dialog\s*\{[^}]*width:94vw;[^}]*height:94vh;/);
  assert.match(css, /\.team-item-rows\s*\{[^}]*min-height:30vh/);
  assert.match(css, /\.team-notes-box textarea\s*\{[^}]*min-height:56px/);
  assert.match(css, /\.team-mode\.private .team-mode-toggle\s*\{[^}]*background:#a92936/);
  assert.match(css, /\.team-mode\.presentation .team-mode-toggle\s*\{[^}]*background:#226841/);
  assert.match(css, /\.team-mode\s*\{[^}]*justify-content:flex-end/);
});

function tab(h, name) {
  h.root.querySelectorAll("[data-member-tab]").find(b=>b.dataset.memberTab===name).onclick();
}
function search(h, query) {
  const input=h.root.querySelectorAll("[data-team-search]")[0];
  input.value=query; input.oninput();
}
function choose(h, field, value, checked=true) {
  const input=h.root.querySelectorAll("[data-team-filter]").find(b=>b.dataset.teamFilter===field&&b.dataset.value===value);
  input.checked=checked; input.onchange();
}
function rowIds(h) { return h.root.querySelectorAll("[data-team-row]").map(b=>b.dataset.rowId); }
function richFixture(audience="shared") {
  const data=fixture(audience);
  data.assignments=[
    {...data.assignments[0],category:"debug",priority:"high",status:"todo",description:"Failure trace",
      created_at:"2026-10-20T01:00:00Z",target_date:"2026-11-02",
      updates:[{note:"Measured reboot",created_at:"2026-10-25"}],
      refs:[{domain_name:"jira",target_type:"issue",target_id:"HSI-77"}]},
    {member_key:"test",assignment_id:"a2",title:"Research roadmap",category:"research",priority:"high",status:"done",revision:"r2",created_at:"2026-10-22"},
    {member_key:"test",assignment_id:"a3",title:"Driver cleanup",category:"development",priority:"low",status:"todo",revision:"r3",created_at:"2026-10-24"},
  ];
  data.meetings.push({member_key:"test",meeting_id:"m2",session_type:"conversation",title:"Conversation",
    meeting_date:"2026-10-26",revision:"m2r",entries:[{entry_id:"e2",tag:"note",body:"Discuss roadmap",visibility:"shared"}]});
  data.activity={members:{test:{observations:[
    {source:"jira",kind:"issue",title:"First activity",observed_at:"2026-10-25T00:00:00Z",url:"https://example.test/1"},
    {source:"github",kind:"pr",title:"Last activity",observed_at:"2026-10-26T23:59:59Z",url:"https://example.test/2"},
    {source:"github",kind:"review",title:"Old activity",observed_at:"2026-10-24",url:"https://example.test/3"},
    {source:"jira",kind:"issue",title:"Undated activity"},
  ]}}};
  return data;
}

test("task search covers IDs, description, progress and references; filters OR within and AND across fields", () => {
  const h=harness({},richFixture()); h.ui.navigate("member/test");
  for(const query of ["assignment-1","failure trace","measured reboot","HSI-77"]) {
    search(h,query); assert.deepEqual(rowIds(h),["assignment-1"]);
  }
  search(h,"");
  choose(h,"category","debug"); choose(h,"category","research");
  assert.deepEqual(rowIds(h),["assignment-1","a2"]);
  choose(h,"priority","high"); choose(h,"status","done");
  assert.deepEqual(rowIds(h),["a2"]);
  assert.match(h.root.innerHTML,/1 \/ 3 matching/);
  h.root.querySelectorAll("[data-team-clear]")[0].onclick();
  assert.equal(rowIds(h).length,3);
  search(h,"does-not-exist"); assert.match(h.root.innerHTML,/No matching tasks/);
});

test("Activity and Log date ranges are inclusive and queries are independent between tabs", () => {
  const h=harness({},richFixture()); h.ui.navigate("member/test");
  search(h,"cleanup"); tab(h,"activity");
  for(const [field,value] of [["from","25/10/2026"],["to","26/10/2026"]]) {
    const input=h.root.querySelectorAll("[data-team-date]").find(b=>b.dataset.teamDate===field);
    input.value=value; input.onchange();
  }
  assert.match(h.root.innerHTML,/value="25\/10\/2026"/);
  assert.match(h.root.innerHTML,/value="26\/10\/2026"/);
  assert.equal(rowIds(h).length,2);
  choose(h,"source","github"); choose(h,"kind","pr");
  assert.equal(rowIds(h).length,1);
  search(h,"Last"); assert.equal(rowIds(h).length,1);
  tab(h,"oneonone"); search(h,"roadmap");
  assert.deepEqual(rowIds(h),["m2"]);
  const to=h.root.querySelectorAll("[data-team-date]").find(b=>b.dataset.teamDate==="to");
  to.value="25/10/2026"; to.onchange(); assert.equal(rowIds(h).length,0);
  tab(h,"tasks"); assert.deepEqual(rowIds(h),["a3"]);
  assert.equal(h.root.querySelectorAll("[data-team-search]")[0].value,"cleanup");
  tab(h,"activity");
  const from=h.root.querySelectorAll("[data-team-date]").find(b=>b.dataset.teamDate==="from");
  from.value="27/10/2026"; from.onchange();
  assert.equal(rowIds(h).length,0);
  assert.match(h.root.innerHTML,/From date must not be after Through date/);
});

test("selection is visible-only, supports partial/all, and cannot include hidden rows after filtering", () => {
  const data=richFixture(); data.members.push({member_key:"other",display_name:"Other"});
  const h=harness({},data); h.ui.navigate("member/test");
  assert.equal(rowIds(h).length,3);
  const first=h.root.querySelectorAll("[data-team-row]")[0]; first.checked=true; first.onchange();
  assert.match(h.root.innerHTML,/1 selected/);
  assert.equal(h.root.querySelectorAll("[data-team-select-all]")[0].indeterminate,true);
  const all=h.root.querySelectorAll("[data-team-select-all]")[0]; all.checked=true; all.onchange();
  assert.match(h.root.innerHTML,/3 selected/);
  search(h,"cleanup"); assert.match(h.root.innerHTML,/1 selected/);
  search(h,""); assert.match(h.root.innerHTML,/1 selected/);
  h.ui.navigate("member/other"); assert.match(h.root.innerHTML,/0 selected/);
  assert.doesNotMatch(h.root.innerHTML,/data-team-bulk=/);
});

test("Activity selection copies source links without mutation or editing controls", async () => {
  const h=harness({},richFixture()); h.ui.navigate("member/test"); tab(h,"activity");
  h.setFetch(()=>{throw new Error("No network expected");});
  const all=h.root.querySelectorAll("[data-team-select-all]")[0]; all.checked=true; all.onchange();
  await h.root.querySelectorAll("[data-team-copy-links]")[0].onclick();
  assert.equal(h.copied[0].split("\n").length,3);
  assert.doesNotMatch(h.root.innerHTML,/team-inline"|data-team-bulk=/);
});

test("task rows keep edit details and remove task inline edit", async () => {
  const h=harness();
  h.setFetch(async()=>({ok:true,json:async()=>richFixture("private")}));
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,/team-edit" data-type="assignment"/);
  assert.doesNotMatch(h.root.innerHTML,/team-inline" data-type="assignment"/);
});

test("inline Log notes save preserves other entries and per-item visibility", async () => {
  const h=harness(); const data=richFixture("private"); let request;
  data.meetings[0].entries.push({entry_id:"private-e",tag:"feedback",body:"Private note",visibility:"private"});
  h.setFetch(async(url,options={})=>{
    if(options.method==="POST") {request=JSON.parse(options.body);return {ok:true,json:async()=>({result:{ok:true}})};}
    return {ok:true,json:async()=>data};
  });
  await h.button("team-toggle-private").onclick(); h.ui.navigate("member/test"); tab(h,"oneonone");
  h.root.querySelectorAll(".team-inline")[0].onclick();
  const field=h.root.querySelector("[data-team-inline-field]"); field.value="entry:entry-1"; field.onchange();
  const value=h.root.querySelector("[data-team-edit-value]"); value.value="Edited public note"; value.oninput();
  await h.root.querySelector("[data-team-inline-form]").onsubmit({preventDefault(){}});
  assert.equal(request.action,"meeting-save");
  assert.deepEqual(request.data.entries,[
    {entry_id:"entry-1",tag:"note",body:"Edited public note",visibility:"shared"},
    {entry_id:"private-e",tag:"feedback",body:"Private note",visibility:"private"},
  ]);
});

test("leaving Private clears search phrases and selections and restores only shared data", async () => {
  const h=harness({},richFixture()); h.setFetch(async()=>({ok:true,json:async()=>richFixture("private")}));
  await h.button("team-toggle-private").onclick(); h.ui.navigate("member/test"); search(h,"SECRET phrase");
  h.ui.hidePrivate();
  assert.doesNotMatch(h.root.innerHTML,/SECRET|team-inline-editor|data-team-bulk=/);
  assert.equal(rowIds(h).length,3);
});

const ITEM_TYPES={
  action:{label:"Action item",summary:"title",fields:[{key:"title",label:"Action",input:"text",required:true},
    {key:"owner",label:"Owner",input:"select",options:["me","member"]}]},
  roadblock:{label:"Roadblock",summary:"blocker",fields:[{key:"blocker",label:"Blocker",input:"text",required:true},
    {key:"unblocker",label:"Who unblocks",input:"select",options:["me","member","other"]}]},
  decision:{label:"Decision",summary:"decision",fields:[{key:"decision",label:"Decision",input:"text",required:true}]},
};
function typedFixture(audience="private", lead=false){
  const data=fixture(audience);
  data.log_item_types=ITEM_TYPES; data.manager_name="Manager";
  if(lead) data.members[0].roster_role="lead";
  data.meetings=[
    {member_key:"test",meeting_id:"t1",title:"Typed",meeting_date:"2026-10-25",revision:"r",entries:[
      {entry_id:"x1",tag:"action",body:"Write plan",fields:{title:"Write plan",owner:"member"},record_id:"assignment-1",visibility:"shared"},
      {entry_id:"x2",tag:"roadblock",body:"No board",fields:{blocker:"No board",unblocker:"me"},record_id:"rb-1",visibility:"private"}]},
    {member_key:"test",meeting_id:"t2",title:"Linked",meeting_date:"2026-10-26",revision:"r",entries:[
      {entry_id:"y1",tag:"roadblock",body:"Lab down",fields:{blocker:"Lab down"},record_id:"rb-2",raid_id:"I-007",visibility:"shared"},
      {entry_id:"y2",tag:"decision",body:"Use DMA",fields:{decision:"Use DMA"},visibility:"shared"}]},
  ];
  return data;
}

test("Log renders typed item badges, key fields, RAID chip and promote button", async () => {
  const h=harness({},typedFixture("shared"));
  h.setFetch(async()=>({ok:true,json:async()=>typedFixture("private")}));
  await h.button("team-toggle-private").onclick(); h.ui.navigate("member/test"); tab(h,"oneonone");
  const html=h.root.innerHTML;
  assert.match(html,/data-item-type="action">Action item</);
  assert.match(html,/<b>Owner:<\/b> Test engineer/);
  assert.match(html,/RAID I-007/);
  assert.equal(h.root.querySelectorAll(".team-promote-raid").length,1);
  assert.equal(h.root.querySelectorAll(".team-promote-raid")[0].dataset.entry,"x2");
  assert.match(html,/data-item-type="decision">Decision</);
});

test("Log item-type filter keeps sessions containing any selected item type", () => {
  const h=harness({},typedFixture("shared")); h.ui.navigate("member/test"); tab(h,"oneonone");
  assert.deepEqual(rowIds(h).sort(),["t1","t2"]);
  choose(h,"items","decision"); assert.deepEqual(rowIds(h),["t2"]);
  choose(h,"items","action"); assert.deepEqual(rowIds(h).sort(),["t1","t2"]);
  choose(h,"items","decision",false); assert.deepEqual(rowIds(h),["t1"]);
  assert.match(h.root.innerHTML,/> Roadblock</);
});

test("lead page labels the 1:1 counterpart as the manager", async () => {
  const h=harness({},typedFixture("shared",true));
  h.setFetch(async()=>({ok:true,json:async()=>typedFixture("private",true)}));
  await h.button("team-toggle-private").onclick(); h.ui.navigate("member/test"); tab(h,"oneonone");
  assert.match(h.root.innerHTML,/<b>Owner:<\/b> Manager \(manager\)/);
});

function trackedFixture(audience="shared"){
  const data=typedFixture(audience);
  data.item_statuses=["unspecified","open","in-progress","blocked","done","cancelled","deferred"];
  data.items=[
    {item_id:"item-task",member_key:"test",item_type:"action",body:"Tracked task",status:"todo",
      priority:"high",owner_key:"test",owner:"member",target_date:"2026-11-12",follow_up:false,
      assignment_id:"assignment-1",assignment_revision:"task-r",revision:"item-task-r",fields:{title:"Tracked task"},
      occurrences:[],updates:[]},
    {item_id:"item-decision",member_key:"test",item_type:"decision",body:"Tracked decision",status:"open",
      priority:"medium",owner:null,target_date:null,follow_up:true,revision:"item-decision-r",
      fields:{decision:"Tracked decision"},occurrences:[{meeting_id:"t2",meeting_date:"2026-10-26",
        title:"Linked",body:"Discussed the decision"}],updates:[]},
    {item_id:"item-notes",member_key:"test",item_type:"notes",body:"Tracked notes",status:"done",
      priority:"low",follow_up:false,revision:"item-notes-r",fields:null,occurrences:[],updates:[]},
    {item_id:"item-other",member_key:"other",item_type:"notes",body:"Other tracked item",status:"open",
      priority:"medium",follow_up:true,revision:"item-other-r",fields:null,occurrences:[],updates:[]},
  ];
  return data;
}

test("Items replaces Tasks and scopes all tracked types, filters and selections", () => {
  const h=harness({},trackedFixture());
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,/data-member-tab="tasks">Items</);
  assert.match(h.root.innerHTML,/Tracked task/);
  assert.match(h.root.innerHTML,/Tracked decision/);
  assert.match(h.root.innerHTML,/Tracked notes/);
  assert.doesNotMatch(h.root.innerHTML,/Other tracked item/);
  assert.deepEqual(rowIds(h),["item-task","item-decision","item-notes"]);
  choose(h,"follow_up","true");
  assert.deepEqual(rowIds(h),["item-decision"]);
  h.root.querySelector("[data-team-clear]").onclick();
  h.root.querySelector("[data-team-open-only]").checked=true;
  h.root.querySelector("[data-team-open-only]").onchange();
  assert.deepEqual(rowIds(h),["item-task","item-decision"]);
  search(h,"item-task");
  assert.deepEqual(rowIds(h),["item-task"]);
});

test("tracked log renders current status and carried-follow-up source without legacy checkbox duplication", () => {
  const data=trackedFixture();
  data.log_item_types={...ITEM_TYPES,discussion:{label:"Discussion point",summary:"topic",fields:[
    {key:"topic",label:"Topic",input:"text"},{key:"follow_up",label:"Follow-up needed",input:"checkbox"},
  ]}};
  data.meetings[0].entries=[{entry_id:"e",tag:"discussion",body:"Discussion",fields:{topic:"Discussion",follow_up:true},
    tracking:{status:"done",follow_up:false},follow_up_from:"2026-10-18",visibility:"shared"}];
  const h=harness({},data);
  h.ui.navigate("member/test"); tab(h,"oneonone");
  assert.match(h.root.innerHTML,/Follow-up from 18\/10\/2026/);
  assert.match(h.root.innerHTML,/class="chip">done/);
  assert.doesNotMatch(h.root.innerHTML,/Follow-up needed:|Follow up next 1:1/);
});

function instrumentTracking(data, captureDialog=()=>{}, fetch=async()=>({ok:true,json:async()=>({result:{ok:true}})})){
  const context=vm.createContext({
    window:{__PORTAL__:{team:data},PortalDates:portalDates(),captureDialog},
    localStorage:{getItem:()=>null,setItem:()=>{}},fetch,
  });
  const instrumented=source
    .replace(source.slice(source.indexOf("  function formDialog("),source.indexOf("  async function editAssignment(")),
      "  function formDialog(...args){ window.captureDialog(...args); }\n")
    .replace('let mode = "presentation"','let mode = "private"')
    .replace("window.TeamUI =",`window.tracking={controls:trackingControls,values:trackingValues,
      row:itemRow,serialize:itemRowValue,open:meetingDialog,newMeeting,editItem,onboardMember,editMember}; window.TeamUI =`);
  vm.runInContext(instrumented,context);
  return context.window.tracking;
}

function trackingRow(values,dataset={}){
  return {dataset,querySelector:selector=>{
    const name=/^\[name="([^"]+)"\]$/.exec(selector)?.[1];
    if(!Object.hasOwn(values,name)) return null;
    return name==="follow_up"?{checked:values[name]}:{value:values[name]};
  }};
}

test("tracking serialization preserves item identity, changed status, due and follow-up without replaying unchanged state", () => {
  const tracking=instrumentTracking(trackedFixture("private"));
  const original={item_id:"item-decision",item_revision:"rev",tracking:{status:"open",owner:null,target_date:null}};
  const values=tracking.values(trackingRow({follow_up:true,tracking_status:"open",tracking_owner:"",tracking_due:""}),original);
  assert.equal(values.item_id,"item-decision");
  assert.equal(values.item_revision,"rev");
  assert.equal(values.follow_up,true);
  assert.equal(values.tracking_status,undefined);
  assert.equal(values.tracking_owner,undefined);
  assert.equal(values.tracking_due,undefined);
  const changed=tracking.values(trackingRow({follow_up:false,tracking_status:"done",
    tracking_owner:"member",tracking_due:"12/11/2026"}),original);
  assert.equal(changed.tracking_status,"done");
  assert.equal(changed.tracking_due,"2026-11-12");
  assert.throws(()=>tracking.values(trackingRow({follow_up:true,tracking_status:"open",tracking_due:"31/02/2026"})),/valid due date/);
});

test("prepared rows show follow-up marks and serialize typed and freeform items using the same identity", () => {
  const tracking=instrumentTracking(trackedFixture("private"));
  const original={entry_id:"draft-note",item_id:"item-notes",item_revision:"rev",tag:"notes",body:"Carried note",
    tracking_status:"open",tracking_owner:null,tracking_due:null,follow_up:true,follow_up_from:"2026-11-01"};
  const html=tracking.row("test","notes",original);
  assert.match(html,/data-follow-up-item="item-notes"/);
  assert.match(html,/Follow-up from 01\/11\/2026/);
  assert.match(html,/name="follow_up" checked/);
  assert.match(html,/name="body"/);
  const entry=tracking.serialize(trackingRow({item_tag:"notes",body:"Discussed note",priority:"medium",
    visibility:"private",follow_up:false,tracking_status:"open",tracking_owner:"",tracking_due:""},
    {entryId:"draft-note",itemGeneric:"true"}),{"draft-note":original});
  assert.equal(entry.item_id,"item-notes");
  assert.equal(entry.item_revision,"rev");
  assert.equal(entry.body,"Discussed note");
  assert.equal(entry.follow_up,false);
  assert.equal(entry.fields,undefined);
});

test("new 1:1 preparation uses the owner API and failures do not become empty successful drafts", async () => {
  const posts=[],dialogs=[];
  const data=trackedFixture("private");
  const tracking=instrumentTracking(data,(...args)=>dialogs.push(args),async(_url,options)=>{
    posts.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({result:{entity:{entries:[],meeting_date:"2026-11-05"}}})};
  });
  await tracking.newMeeting("test");
  assert.equal(posts[0].action,"meeting-prepare");
  assert.equal(posts[0].data.member_key,"test");
  assert.equal(dialogs.length,1);
  const failed=instrumentTracking(data,()=>{throw new Error("Must not open");},async()=>({
    ok:false,json:async()=>({error:"Preparation failed"}),
  }));
  await assert.rejects(failed.newMeeting("test"),/Preparation failed/);
});

test("item edit updates common tracking through the owner API rather than creating a task", async () => {
  let save,post;
  const tracking=instrumentTracking(trackedFixture("private"),(_title,_html,onSave)=>{save=onSave;},
    async(_url,options)=>{
      post=JSON.parse(options.body);
      return {ok:true,json:async()=>({result:{ok:true}})};
    });
  tracking.editItem("item-decision");
  await save(new Map([["priority","high"],["visibility","shared"]]),trackingRow({
    follow_up:false,tracking_status:"done",tracking_owner:"member",tracking_due:"12/11/2026",
  }));
  assert.equal(post.action,"item-set");
  assert.equal(post.data.id,"item-decision");
  assert.equal(post.data.revision,"item-decision-r");
  assert.equal(post.data.status,"done");
  assert.equal(post.data.target_date,"2026-11-12");
  assert.equal(post.data.follow_up,false);
});

const ONBOARDING_SPEC={
  fields:[
    {key:"member_key",label:"Member key",input:"text",need:"required"},
    {key:"display_name",label:"Full name",input:"text",need:"required"},
    {key:"onboarding_date",label:"Start date",input:"date",need:"required"},
    {key:"employment_type",label:"Employment type",input:"select",options:["full-time","student"],need:"readiness",impact:"Capacity unknown."},
    {key:"buddy_key",label:"Onboarding buddy",input:"member",need:"readiness",impact:"No buddy."},
    {key:"goals",label:"Initial goals (private)",input:"textarea",need:"optional"},
  ],
  checklist:[],stages:[],
};
function onboardingFixture(audience="private"){
  const data=fixture(audience);
  data.onboarding={test:{member_key:"test",total:11,done:3,cancelled:0,open:8,overdue:2,complete:false,
    next:"Hold the first 1:1",steps:[],...(audience==="private"?{gaps:[{field:"jira_account_id",label:"Jira account ID",impact:"Jira metrics stay unknown."}]}:{})}};
  if(audience==="private") data.onboarding_spec=ONBOARDING_SPEC;
  return data;
}
function fakeForm(){
  const nodes={'[type="submit"]':{textContent:"Save"},".team-onboarding-preview":{innerHTML:""},".ws-modal-msg":{textContent:""}};
  const listeners={};
  return {nodes,listeners,querySelector:s=>nodes[s],addEventListener:(type,fn)=>{listeners[type]=fn;}};
}

test("Add member is private-only and progress shows without leaking private readiness gaps", async () => {
  const h=harness({},onboardingFixture("shared"));
  assert.equal(h.button("team-onboard"),undefined);
  assert.match(h.root.innerHTML,/Onboarding 3\/11 · 2 overdue/);
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,/Onboarding: 3\/11 done · <b>2 overdue<\/b> · next: Hold the first 1:1/);
  assert.doesNotMatch(h.root.innerHTML,/Missing for readiness/);
  h.setFetch(async()=>({ok:true,json:async()=>onboardingFixture("private")}));
  await h.button("team-toggle-private").onclick();
  assert.ok(h.button("team-onboard"));
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,/Missing for readiness: <span title="Jira metrics stay unknown.">Jira account ID<\/span>/);
});

test("Add member previews through the owner API before registering the reviewed plan", async () => {
  const posts=[],dialogs=[];
  const plan={member_key:"newbie",member:{display_name:"New Member"},task_visibility:"private",
    plan_revision:"rev-1",errors:[],gaps:[{label:"Jira account ID",impact:"unknown"}],not_done:["Nothing granted."],
    tasks:[{stage:"Before arrival",target_date:"2026-11-26",owner_key:"newbie",title:"Request accounts and access"}]};
  const tracking=instrumentTracking(onboardingFixture("private"),(...args)=>dialogs.push(args),async(_url,options)=>{
    const body=JSON.parse(options.body); posts.push(body);
    return {ok:true,json:async()=>({result:body.action==="onboarding-preview"?{entity:plan}:{id:"newbie"}})};
  });
  tracking.onboardMember();
  const [title,html,onSave,options]=dialogs[0];
  assert.equal(title,"Add team member");
  for(const field of ["member_key","display_name","goals","task_visibility"]) assert.match(html,new RegExp(`name="${field}"`));
  assert.match(html,/name="onboarding_date" data-date-field/);
  assert.match(html,/<option value="test">Test engineer<\/option>/);
  const form=fakeForm();
  options.setup(form);
  assert.equal(form.nodes['[type="submit"]'].textContent,"Preview");
  const intake=new Map([["member_key","newbie"],["display_name","New Member"],["onboarding_date","2026-12-01"],["buddy_key",""]]);
  await assert.rejects(onSave(intake,form),/Review the preview/);
  assert.deepEqual(posts.map(p=>p.action),["onboarding-preview"]);
  assert.equal(posts[0].data.buddy_key,undefined);
  assert.match(form.nodes[".team-onboarding-preview"].innerHTML,/Request accounts and access/);
  assert.match(form.nodes[".team-onboarding-preview"].innerHTML,/Missing for readiness/);
  assert.equal(form.nodes['[type="submit"]'].textContent,"Register");
  form.listeners.input();
  assert.equal(form.nodes['[type="submit"]'].textContent,"Preview");
  await assert.rejects(onSave(intake,form),/Review the preview/);
  await onSave(intake,form);
  assert.deepEqual(posts.map(p=>p.action),["onboarding-preview","onboarding-preview","onboarding-apply"]);
  assert.equal(posts[2].data.plan_revision,"rev-1");
  assert.equal(posts[2].data.member_key,"newbie");
});

test("Add member preview errors keep the dialog in preview mode", async () => {
  const dialogs=[];
  const tracking=instrumentTracking(onboardingFixture("private"),(...args)=>dialogs.push(args),async()=>({
    ok:true,json:async()=>({result:{entity:{member_key:"test",member:{},plan_revision:"r",tasks:[],gaps:[],not_done:[],
      errors:["member already exists: test"]}}})}));
  tracking.onboardMember();
  const [,,onSave,options]=dialogs[0], form=fakeForm();
  options.setup(form);
  await assert.rejects(onSave(new Map([["member_key","test"]]),form),/Fix the problems/);
  assert.match(form.nodes[".team-onboarding-preview"].innerHTML,/member already exists: test/);
  assert.equal(form.nodes['[type="submit"]'].textContent,"Preview");
});

test("Edit profile can complete onboarding identity gaps", async () => {
  let save,post;
  const tracking=instrumentTracking(onboardingFixture("private"),(_t,html,onSave)=>{
    for(const field of ["role_title","employment_type","jira_account_id","github_handle"]) assert.match(html,new RegExp(`name="${field}"`));
    save=onSave;
  },async(_url,options)=>{post=JSON.parse(options.body);return {ok:true,json:async()=>({result:{ok:true}})};});
  tracking.editMember("test");
  await save(new Map([["jira_account_id","acc-1"],["github_handle",""],["goals_visibility","private"]]));
  assert.equal(post.action,"member-set");
  assert.equal(post.data.jira_account_id,"acc-1");
  assert.equal(post.data.github_handle,null);
  assert.equal(post.data.revision,"member-rev");
});

test("team overview and member header show the shared 7-day activity summary", () => {
  const Pulse = require(path.join(__dirname, "..", "assets", "pulse.js"));
  const data = fixture();
  data.activity = {members: {test: {known: true, sources: {jira: {last_success_at: new Date().toISOString()}},
    observations: [{kind: "github-pr-review", observed_at: new Date(Date.now() - 864e5).toISOString()}]}}};
  const h = harness({}, data, Pulse);
  h.ui.navigate("team/overview");
  assert.match(h.root.innerHTML, /<th[^>]*>Activity \(7 days\)<\/th>/);
  assert.match(h.root.innerHTML, /class="ma"[\s\S]*Reviews <b>1<\/b>/);
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /class="team-activity"[\s\S]*Reviews <b>1<\/b>/);
  const bare = harness();
  bare.ui.navigate("team/overview");
  assert.doesNotMatch(bare.root.innerHTML, /class="ma"/);    // degrades silently without pulse.js
});

test("member header links to the latest dated 1:1 of the loaded payload, by date only", async () => {
  const extra = [
    {member_key: "test", meeting_id: "meeting-old", title: "Old", meeting_date: "2026-09-01", entries: []},
    {member_key: "test", meeting_id: "meeting-chat", title: "Chat", meeting_date: "2026-11-20",
      session_type: "conversation", entries: []},
    {member_key: "test", meeting_id: "meeting-undated", title: "Working file", session_type: "one_on_one", entries: []},
  ];
  const data = fixture();
  data.members.push({member_key: "other", display_name: "Other engineer"});
  data.meetings.push(...extra);
  const h = harness({}, data);
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML,
    /Last 1:1: <a class="team-log-link" href="#member\/test\/log\/meeting-1"[^>]*>25\/10\/2026<\/a><\/p>/);
  h.ui.navigate("member/other");
  assert.match(h.root.innerHTML, /Last 1:1: none shared<\/p>/);    // private sessions may exist

  h.setFetch(async () => {
    const all = fixture("private");
    all.members.push({member_key: "other", display_name: "Other engineer"});
    all.meetings.push(...extra, {member_key: "test", meeting_id: "meeting-private", title: "PRIVATE-TOPIC",
      meeting_date: "2026-11-12", session_type: "one_on_one", entries: []});
    return {ok: true, json: async () => all};
  });
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /Last 1:1: <a[^>]*href="#member\/test\/log\/meeting-private"[^>]*>12\/11\/2026<\/a>/);
  h.ui.navigate("member/other");
  assert.match(h.root.innerHTML, /Last 1:1: none recorded<\/p>/);
  h.ui.hidePrivate();
  h.ui.navigate("member/test");
  assert.match(h.root.innerHTML, /href="#member\/test\/log\/meeting-1"/);
  assert.doesNotMatch(h.root.innerHTML, /meeting-private|PRIVATE-TOPIC/);
});

test("log entry route opens the Log tab on that entry and clears filters that would hide it", () => {
  const data = fixture();
  data.meetings.push({member_key: "test", meeting_id: "meeting-empty", title: "Bare session",
    meeting_date: "2026-11-01", entries: []});
  const h = harness({view: {logTypes: ["note"]}}, data);
  h.ui.navigate("member/test/log/meeting-empty");
  assert.match(h.root.innerHTML, /Member log/);
  assert.match(h.root.innerHTML, /Bare session/);    // matched by ID: the entry has no items
  assert.doesNotMatch(h.root.innerHTML, /Public note/);
  assert.equal(h.root.querySelectorAll("[data-team-search]")[0].value, "meeting-empty");
  assert.equal(h.root.querySelectorAll("[data-log-type]").some(b => b.checked), false);
  h.ui.navigate("member/test/log/meeting-1");
  assert.match(h.root.innerHTML, /Public note/);
  assert.doesNotMatch(h.root.innerHTML, /Bare session/);
  h.ui.navigate("member/test");    // plain member links keep working
  assert.match(h.root.innerHTML, /Test engineer/);
});

// ---- 1:1 tab: Open Loops and notepad. All note text below is invented. ----

function ooTeam(audience = "private") {
  const data = fixture(audience);
  const isPrivate = audience === "private";
  const loop = (id, text, extra = {}) => ({loop_id: id, member_key: "test", text, kind: "action", owner: "member",
    status: "open", opened_meeting_id: null, closed_meeting_id: null, due: null, jira_key: null,
    opened_at: "2026-11-20T09:00:00Z", closed_at: null, private: false, carried: 0, legacy: false, events: [],
    ...(isPrivate ? {revision: `rev-${id}`} : {}), ...extra});
  data.manager_name = "Lead Person";
  data.one_on_one = {
    markers: [
      {marker: ">", kind: "action", owner: "member", label: "action for them"},
      {marker: "*", kind: "action", owner: "me", label: "action for me"},
      {marker: "!", kind: "blocker", owner: null, label: "blocker"},
      {marker: "=", kind: "decision", owner: null, label: "decision"},
      {marker: "?", kind: "topic", owner: null, label: "raise next time"},
      {marker: "(p)", kind: null, owner: null, label: "private line"},
    ],
    kinds: ["action", "blocker", "decision", "topic"],
    members: {test: {
      loops: [
        loop("loop-a", "Send the bring-up checklist", {carried: 3, jira_key: "DEMO-12", due: "2026-11-01"}),
        loop("loop-b", "Book the lab slot", {owner: "me"}),
        ...(isPrivate ? [loop("loop-c", "INVENTED-PRIVATE-TOPIC", {kind: "topic", private: true})] : []),
        loop("loop-d", "Old finished thing", {status: "done", closed_meeting_id: "oo-1", closed_at: "2026-12-01T10:00:00Z"}),
      ],
      meetings: [
        {meeting_id: "oo-1", member_key: "test", meeting_date: "2026-12-01", state: "done", legacy: false,
          recap: "1:1 recap, 1 Dec 2026\n\nDecisions\n- Ship the demo first",
          ...(isPrivate ? {title: "1:1", private_summary: "", recap_copied_at: null, has_notes: true} : {})},
        ...(isPrivate ? [{meeting_id: "meeting-1", member_key: "test", meeting_date: "2026-10-25", state: "done",
          legacy: true, recap: "", private_summary: "INVENTED-OLD-SUMMARY", title: "Session", has_notes: false,
          recap_copied_at: null}] : []),
      ],
      draft: null, stats: {},
    }},
  };
  return data;
}

// `posts` are the team mutations; `posts.actions` the prep/AI actions of /api/team/one-on-one and
// `posts.runs` the polled AI runs. `replies.actions` and `replies.runs` answer the latter two.
function ooServer(h, state, replies = {}) {
  const posts = [];
  posts.actions = []; posts.runs = [];
  h.setFetch(async (url, options = {}) => {
    url = String(url);
    if (url.startsWith("/api/ai/run/")) {
      const id = decodeURIComponent(url.slice("/api/ai/run/".length));
      posts.runs.push({id, headers: options.headers});
      const run = (replies.runs || {})[id];
      const out = typeof run === "function" ? run() : run;
      return out ? {ok: true, json: async () => out} : {ok: false, json: async () => ({error: "unknown run"})};
    }
    if (options.method === "POST" && url === "/api/team/one-on-one") {
      const body = JSON.parse(options.body);
      posts.actions.push({action: body.action, data: body.data, headers: options.headers});
      const reply = (replies.actions || {})[body.action];
      const out = typeof reply === "function" ? reply(body.data, state) : reply;
      if (out && out.error) return {ok: false, json: async () => ({error: out.error})};
      return {ok: true, json: async () => ({result: out || {}})};
    }
    if (options.method === "POST") {
      const body = JSON.parse(options.body);
      posts.push({action: body.action, data: body.data, headers: options.headers});
      const reply = replies[body.action];
      const out = typeof reply === "function" ? reply(body.data, state) : reply;
      if (out && out.error) return {ok: false, json: async () => ({error: out.error})};
      return {ok: true, json: async () => ({result: {ok: true, action: body.action, entity: out || {}}})};
    }
    return {ok: true, json: async () => String(url).includes("audience=private") ? state.private : state.shared};
  });
  return posts;
}

const ooDraft = (notes = "", hash = "h0") => ({meeting_id: "oo-2", member_key: "test", meeting_date: "2026-12-20",
  state: "draft", legacy: false, notes, notes_hash: hash, parsed: [], read_back: [], resumed: false});
const ooParsed = [
  {line: 1, marker: ">", kind: "action", owner: "member", text: "Send the invented checklist", private: false},
  {line: 2, marker: "(p)", kind: "note", owner: null, text: "INVENTED-PRIVATE-REMARK", private: true},
];

async function ooPrivate(replies = {}) {
  const state = {shared: ooTeam("shared"), private: ooTeam("private")};
  const h = harness({}, state.shared);
  const posts = ooServer(h, state, replies);
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test/1on1");
  return {h, state, posts};
}
async function ooLive(replies = {}) {
  const ctx = await ooPrivate({"one-on-one-start": () => ooDraft(), ...replies});
  await ctx.h.button("oo-start").onclick();
  return ctx;
}

test("1:1 tab renders without 1:1 data and in Presentation shows only shared loops and recaps", () => {
  const empty = harness();
  empty.ui.navigate("member/test/1on1");
  assert.match(empty.root.innerHTML, /No open loops\./);

  const h = harness({}, ooTeam("shared"));
  h.ui.navigate("member/test/1on1");
  assert.match(h.root.innerHTML, /Send the bring-up checklist/);
  assert.match(h.root.innerHTML, /Ship the demo first/);
  assert.match(h.root.innerHTML, /carried 3×/);
  assert.doesNotMatch(h.root.innerHTML, /INVENTED-PRIVATE-TOPIC|INVENTED-OLD-SUMMARY/);
  for (const control of ["oo-start", "oo-add", "oo-loop-set", "oo-loop-edit"]) assert.equal(h.button(control), undefined);
  h.root.querySelectorAll("[data-oo-pane]").find(b => b.dataset.ooPane === "history").onclick();
  assert.match(h.root.innerHTML, /Ship the demo first/);
  for (const control of ["oo-notes-toggle", "oo-reopen", "oo-resume"]) assert.equal(h.button(control), undefined);
  // The header points at the newest 1:1, which is the notepad one, not the older logged session.
  assert.match(h.root.innerHTML, /class="team-oo-link" href="#member\/test\/1on1\/oo-1"/);
});

test("1:1 cadence and stale-carry thresholds come from Settings", () => {
  const strict = harness({}, ooTeam("shared"), null, {settings: {settings: {one_on_one: {cadence_days: 1, stale_carry: 3}}}});
  strict.ui.navigate("member/test/1on1");
  assert.match(strict.root.innerHTML, /days past the 1-day target/);
  assert.match(strict.root.innerHTML, /class="badge oo-stale"/);
  const loose = harness({}, ooTeam("shared"), null, {settings: {settings: {one_on_one: {cadence_days: 90, stale_carry: 4}}}});
  loose.ui.navigate("member/test/1on1");
  assert.doesNotMatch(loose.root.innerHTML, /class="badge oo-stale"/);
  assert.match(loose.root.innerHTML, /carried 4\+ times/);
});

test("Start 1:1 opens the notepad in focus mode with the carried loops and the marker cheat sheet", async () => {
  const {h, posts} = await ooLive();
  assert.deepEqual(posts[0].data, {member_key: "test"});
  assert.equal(posts[0].action, "one-on-one-start");
  assert.equal(posts[0].headers["X-Team-Private"], "1");
  assert.equal(h.root.querySelector("[data-oo-notes]").dataset.ooNotes, "oo-2");
  assert.match(h.root.innerHTML, /action for them/);
  assert.match(h.root.innerHTML, /Send the bring-up checklist/);
  assert.match(h.root.innerHTML, /INVENTED-PRIVATE-TOPIC/);
  assert.doesNotMatch(h.root.innerHTML, /Old finished thing/);
  // Focus mode: no member header, picker or member tabs around the notepad.
  assert.equal(h.button("team-edit-focus"), undefined);
  assert.equal(h.root.querySelectorAll("[data-member-tab]").length, 0);
});

test("typing is stashed locally, autosaved against the loaded hash, and parsed without a re-render", async () => {
  const hashes = ["h1", "h2"];
  const {h, posts} = await ooLive({"one-on-one-notes": () => ({...ooDraft("", hashes.shift()),
    parsed: ooParsed, read_back: [ooParsed[0]], saved_at: "2026-12-20T10:00:00Z"})});
  const notes = h.root.querySelector("[data-oo-notes]");
  const html = h.root.innerHTML;
  notes.value = "> Send the invented checklist\n(p) INVENTED-PRIVATE-REMARK";
  notes.oninput();
  assert.equal(JSON.parse(h.store["team-1on1-notes:oo-2"]).text, notes.value);
  assert.equal(h.timers.size, 1);
  assert.equal(posts.length, 1);
  await h.runTimers();
  assert.deepEqual(posts[1], {action: "one-on-one-notes", data: {id: "oo-2", notes: notes.value, base: "h0"},
    headers: posts[1].headers});
  assert.equal(h.store["team-1on1-notes:oo-2"], undefined);
  assert.equal(h.root.innerHTML, html);
  assert.match(h.root.querySelector("[data-oo-status]").textContent, /^Saved/);
  assert.match(h.root.querySelector("[data-oo-preview]").innerHTML, /1 for them/);
  assert.match(h.root.querySelector("[data-oo-preview]").innerHTML, /1 private/);
  const readBack = h.root.querySelector("[data-oo-readback]").innerHTML;
  assert.match(readBack, /Send the invented checklist/);
  assert.doesNotMatch(readBack, /INVENTED-PRIVATE-REMARK/);

  notes.value += "\nmore";
  notes.oninput();
  await h.runTimers();
  assert.equal(posts[2].data.base, "h1");
  assert.equal(h.timers.size, 0);
});

test("a failed autosave keeps the text in the browser and retries; a conflict offers both versions", async () => {
  let mode = "offline";
  const {h, posts} = await ooLive({
    "one-on-one-notes": data => mode === "offline" ? {error: "database is busy"}
      : data.force ? {...ooDraft(data.notes, "h9"), saved_at: "2026-12-20T10:00:00Z"}
      : {error: "stale revision; the notes changed in another window"},
    "one-on-one-get": () => ooDraft("INVENTED other window text", "h5"),
  });
  let notes = h.root.querySelector("[data-oo-notes]");
  notes.value = "invented line";
  notes.oninput();
  await h.runTimers();
  assert.match(h.root.querySelector("[data-oo-status]").textContent, /Not saved \(database is busy\)/);
  assert.equal(JSON.parse(h.store["team-1on1-notes:oo-2"]).text, "invented line");
  assert.equal(h.timers.size, 1, "a retry is scheduled");

  mode = "conflict";
  await h.runTimers();
  assert.match(h.root.innerHTML, /changed in another window/);
  assert.equal(h.timers.size, 0, "a conflict is not retried blindly");
  await h.button("oo-keep-mine").onclick();
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", notes: "invented line", base: "h0", force: true});
  assert.equal(h.button("oo-keep-mine"), undefined);
  assert.equal(h.store["team-1on1-notes:oo-2"], undefined);

  notes = h.root.querySelector("[data-oo-notes]");
  notes.value = "second edit";
  notes.oninput();
  await h.runTimers();
  await h.button("oo-load-other").onclick();
  assert.equal(h.root.querySelector("[data-oo-notes]").value, "INVENTED other window text");
  assert.equal(h.button("oo-load-other"), undefined);
});

test("unsaved text left in the browser is offered when the draft is resumed", async () => {
  const state = {shared: ooTeam("shared"), private: ooTeam("private")};
  const h = harness({}, state.shared);
  h.store["team-1on1-notes:oo-2"] = JSON.stringify({text: "invented unsaved text", at: 1});
  const posts = ooServer(h, state, {"one-on-one-start": () => ({...ooDraft("saved text", "h3"), resumed: true}),
    "one-on-one-notes": data => ({...ooDraft(data.notes, "h4"), saved_at: "2026-12-20T10:00:00Z"})});
  await h.button("team-toggle-private").onclick();
  h.ui.navigate("member/test/1on1");
  await h.button("oo-start").onclick();
  assert.equal(h.root.querySelector("[data-oo-notes]").value, "saved text");
  await h.button("oo-stash-restore").onclick();
  assert.equal(h.root.querySelector("[data-oo-notes]").value, "invented unsaved text");
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", notes: "invented unsaved text", base: "h3"});
  assert.equal(h.button("oo-stash-restore"), undefined);
});

test("carried loops are marked done, still open or dropped with one click", async () => {
  const {h, state, posts} = await ooLive({"one-on-one-mark": (data, st) => {
    const loop = st.private.one_on_one.members.test.loops.find(l => l.loop_id === data.loop_id);
    Object.assign(loop, {status: "done", closed_meeting_id: "oo-2"});
    return loop;
  }});
  const mark = (loop, value) => h.root.querySelectorAll(".oo-mark").find(b => b.dataset.loop === loop && b.dataset.mark === value);
  assert.equal(mark("loop-a", "done").attrs["aria-pressed"], "false");
  await mark("loop-a", "done").onclick();
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", loop_id: "loop-a", mark: "done"});
  assert.equal(mark("loop-a", "done").attrs["aria-pressed"], "true");
  assert.equal(state.private.one_on_one.members.test.loops[0].status, "done");
  assert.ok(h.root.querySelector("[data-oo-notes]"), "the notepad stays open");
});

test("Finish proposes loops from the marked lines; the lead edits, saves and copies the recap", async () => {
  const proposal = (line, text, extra = {}) => ({line, text, kind: "action", owner: "member", private: false,
    jira_key: null, due: null, status: "open", exists: false, ...extra});
  const {h, state, posts} = await ooLive({
    "one-on-one-propose": data => ({meeting_id: "oo-2", notes_hash: "h1", read_back: [],
      recap: data.loops ? "REBUILT RECAP" : "1:1 recap, 20 Dec 2026\n\nActions for Test\n- Send the invented checklist",
      proposals: [proposal(1, "Send the invented checklist"),
        proposal(3, "Ship the invented demo", {kind: "decision", owner: null, status: "done"}),
        proposal(4, "INVENTED-PRIVATE-TOPIC-2", {kind: "topic", owner: null, private: true}),
        proposal(5, "Already there", {exists: true})]}),
    "one-on-one-finish": (data, st) => {
      st.private.one_on_one.members.test.meetings.unshift({meeting_id: "oo-2", member_key: "test",
        meeting_date: "2026-12-20", state: "done", legacy: false, recap: data.recap, has_notes: true,
        recap_copied_at: null, private_summary: ""});
      return {meeting_id: "oo-2", loops_opened: data.loops.length};
    },
  });
  await h.button("oo-finish").onclick();
  assert.deepEqual(posts.at(-1), {action: "one-on-one-propose", data: {id: "oo-2"}, headers: posts.at(-1).headers});
  const field = (index, name) => h.root.querySelectorAll("[data-oo-prop]")
    .find(i => i.dataset.ooProp === String(index) && i.dataset.ooField === name);
  assert.equal(field(0, "accept").checked, true);
  assert.equal(field(3, "accept").checked, false, "a line that is already a loop is not proposed again");
  assert.equal(field(2, "private").checked, true);

  field(1, "accept").checked = false; field(1, "accept").onchange();
  field(0, "text").value = "Send the checklist by Friday"; field(0, "text").oninput();
  field(0, "jira_key").value = "demo-7"; field(0, "jira_key").oninput();
  field(0, "due").value = "05/01/2027"; field(0, "due").oninput();
  await h.button("oo-rebuild").onclick();
  const chosen = [
    {text: "Send the checklist by Friday", kind: "action", owner: "member", due: "2027-01-05", jira_key: "DEMO-7", private: false},
    {text: "INVENTED-PRIVATE-TOPIC-2", kind: "topic", owner: "member", due: null, jira_key: null, private: true},
  ];
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", loops: chosen});
  const recap = h.root.querySelector("[data-oo-recap]");
  assert.equal(recap.value, "REBUILT RECAP");
  recap.value = "invented edited recap"; recap.oninput();

  await h.button("oo-save-finish").onclick();
  const finish = posts.find(p => p.action === "one-on-one-finish");
  assert.deepEqual(finish.data, {id: "oo-2", loops: chosen, recap: "invented edited recap", base: "h1"});
  assert.equal(h.root.querySelector("[data-oo-notes]"), null, "the notepad is closed");
  assert.match(h.root.innerHTML, /1:1 history/);
  assert.match(h.root.innerHTML, /invented edited recap/);

  state.private.one_on_one.members.test.meetings[0].recap_copied_at = "2026-12-20T11:00:00Z";
  await h.root.querySelectorAll(".oo-copy").find(b => b.dataset.meeting === "oo-2").onclick();
  assert.deepEqual(h.copied, ["invented edited recap"]);
  assert.deepEqual(posts.at(-1).data, {id: "oo-2"});
  assert.equal(posts.at(-1).action, "one-on-one-recap-copied");
  assert.match(h.root.innerHTML, /recap copied/);
  assert.equal(h.root.querySelector("[data-oo-msg]").textContent, "Recap copied.");
});

test("a recap rejected for carrying a private line keeps the review open with the reason", async () => {
  const {h} = await ooLive({
    "one-on-one-propose": () => ({meeting_id: "oo-2", notes_hash: "h1", read_back: [], recap: "invented recap", proposals: []}),
    "one-on-one-finish": () => ({error: "the recap contains a private line; remove it from the recap or unmark it: invented"}),
  });
  await h.button("oo-finish").onclick();
  assert.match(h.root.innerHTML, /No marked lines in the notes/);
  await h.button("oo-save-finish").onclick();
  assert.match(h.root.querySelector("[data-oo-msg]").textContent, /recap contains a private line/);
  assert.ok(h.button("oo-save-finish"), "still in review");
  h.button("oo-back").onclick();
  assert.ok(h.root.querySelector("[data-oo-notes]"));
});

test("open loops are closed, added, edited and reopened from Prep with the displayed revision", async () => {
  const {h, posts} = await ooPrivate();
  const row = (cls, loop) => h.root.querySelectorAll(cls).find(b => b.dataset.loop === loop);
  await h.root.querySelectorAll(".oo-loop-set").find(b => b.dataset.loop === "loop-a" && b.dataset.status === "done").onclick();
  assert.deepEqual(posts.at(-1), {action: "loop-set", data: {id: "loop-a", revision: "rev-loop-a", status: "done"},
    headers: posts.at(-1).headers});
  await h.root.querySelectorAll(".oo-loop-set").find(b => b.dataset.loop === "loop-d").onclick();
  assert.deepEqual(posts.at(-1).data, {id: "loop-d", revision: "rev-loop-d", status: "open"});

  h.button("oo-add").onclick();
  const add = name => h.root.querySelectorAll("[data-oo-new]").find(i => i.dataset.ooNew === name);
  await h.button("oo-add-save").onclick();
  assert.equal(h.root.querySelector("[data-oo-msg]").textContent, "Write what is open.");
  add("text").value = "Invented new loop"; add("kind").value = "blocker"; add("owner").value = "me";
  add("due").value = "05/01/2027"; add("jira_key").value = "demo-9"; add("private").checked = true;
  await h.button("oo-add-save").onclick();
  assert.deepEqual(posts.at(-1), {action: "loop-add", data: {member_key: "test", text: "Invented new loop",
    kind: "blocker", owner: "me", due: "2027-01-05", jira_key: "DEMO-9", private: true}, headers: posts.at(-1).headers});
  assert.equal(h.button("oo-add-save"), undefined);

  row(".oo-loop-edit", "loop-a").onclick();
  const edit = name => h.root.querySelectorAll("[data-oo-edit]").find(i => i.dataset.ooEdit === name);
  assert.equal(edit("text").value, "Send the bring-up checklist");
  assert.equal(edit("due").value, "01/11/2026");
  edit("text").value = "Send the checklist v2";
  const before = posts.length;
  await row(".oo-edit-save", "loop-a").onclick();
  assert.deepEqual(posts[before].data, {id: "loop-a", revision: "rev-loop-a", text: "Send the checklist v2"});
});

test("History shows notes only on request, reopens a finished 1:1 and links old sessions to the Log", async () => {
  const {h, posts} = await ooPrivate({
    "one-on-one-get": () => ({...ooDraft("INVENTED stored notes", "h7"), meeting_id: "oo-1", meeting_date: "2026-12-01"}),
  });
  h.ui.navigate("member/test/1on1/oo-1");
  assert.match(h.root.innerHTML, /class="oo-meeting oo-focus"/);
  assert.match(h.root.innerHTML, /INVENTED-OLD-SUMMARY/);
  assert.match(h.root.innerHTML, /href="#member\/test\/log\/meeting-1"/);
  assert.doesNotMatch(h.root.innerHTML, /INVENTED stored notes/);
  const toggles = h.root.querySelectorAll(".oo-notes-toggle");
  assert.deepEqual(toggles.map(b => b.dataset.meeting), ["oo-1"], "an old session without notes has no notes button");
  await toggles[0].onclick();
  assert.deepEqual(posts.at(-1), {action: "one-on-one-get", data: {id: "oo-1"}, headers: posts.at(-1).headers});
  assert.match(h.root.innerHTML, /INVENTED stored notes/);
  await h.root.querySelectorAll(".oo-notes-toggle")[0].onclick();
  assert.doesNotMatch(h.root.innerHTML, /INVENTED stored notes/);

  const search = h.root.querySelector("[data-oo-history-search]");
  search.value = "no such text"; search.oninput();
  assert.match(h.root.innerHTML, /No 1:1 matches\./);
  h.root.querySelector("[data-oo-history-search]").value = "";
  h.root.querySelector("[data-oo-history-search]").oninput();

  assert.deepEqual(h.root.querySelectorAll(".oo-reopen").map(b => b.dataset.meeting), ["oo-1"]);
  await h.root.querySelectorAll(".oo-reopen")[0].onclick();
  assert.deepEqual(posts.slice(-2).map(p => p.action), ["one-on-one-reopen", "one-on-one-get"]);
  assert.equal(h.root.querySelector("[data-oo-notes]").value, "INVENTED stored notes");
});

test("leaving private mode saves pending notes first and drops them from the page", async () => {
  const {h, posts} = await ooLive({"one-on-one-notes": data => ({...ooDraft(data.notes, "h1"), saved_at: "2026-12-20T10:00:00Z"})});
  const notes = h.root.querySelector("[data-oo-notes]");
  notes.value = "INVENTED pending text";
  notes.oninput();
  await h.button("team-toggle-private").onclick();
  await h.settle();
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", notes: "INVENTED pending text", base: "h0"});
  assert.equal(posts.at(-1).headers["X-Team-Private"], "1");
  assert.equal(h.timers.size, 0);
  assert.doesNotMatch(h.root.innerHTML, /INVENTED pending text|INVENTED-PRIVATE-TOPIC|data-oo-notes/);
  assert.equal(h.store["team-1on1-notes:oo-2"], undefined);
});

test("closing the notepad saves it and keeps the draft; discarding asks first", async () => {
  const {h, state, posts} = await ooLive({"one-on-one-notes": data => ({...ooDraft(data.notes, "h1"), saved_at: "2026-12-20T10:00:00Z"}),
    "one-on-one-discard": () => ({meeting_id: "oo-2", loops_reopened: 0})});
  const draft = {meeting_id: "oo-2", member_key: "test", meeting_date: "2026-12-20", state: "draft", legacy: false,
    recap: "", private_summary: "", has_notes: true, recap_copied_at: null};
  state.private.one_on_one.members.test.meetings.unshift(draft);
  state.private.one_on_one.members.test.draft = "oo-2";
  const notes = h.root.querySelector("[data-oo-notes]");
  notes.value = "invented"; notes.oninput();
  await h.button("oo-close").onclick();
  assert.equal(posts.at(-1).action, "one-on-one-notes");
  assert.equal(h.root.querySelector("[data-oo-notes]"), null);
  assert.match(h.button("oo-start").attrs.id, /oo-start/);
  assert.match(h.root.innerHTML, /Resume 1:1 \(draft of 20\/12\/2026\)/);

  await h.button("oo-start").onclick();
  h.confirmations.push(false);
  await h.button("oo-discard").onclick();
  assert.notEqual(posts.at(-1).action, "one-on-one-discard");
  h.confirmations.push(true);
  await h.button("oo-discard").onclick();
  assert.deepEqual(posts.at(-1).data, {id: "oo-2"});
  assert.equal(posts.at(-1).action, "one-on-one-discard");
  assert.equal(h.root.querySelector("[data-oo-notes]"), null);
});

const ooStored = (extra = {}) => ({member_key: "test", source: "confluence", fetched_at: "2026-12-20T08:00:00Z",
  page_id: "501", title: "INVENTED prep page", version: 4, modified: "2026-12-19T10:00:00Z",
  url: "https://example.atlassian.net/wiki/pages/viewpage.action?pageId=501", mode: "section", section: "2026-12-20",
  text: "## 2026-12-20\n- INVENTED prep line", truncated: false, digest: null, prep_ref: "confluence:501@4", ...extra});

test("stored prep text loads in private mode only; Confluence is read only on a click", async () => {
  let stored = null;
  const {h, posts} = await ooPrivate({actions: {
    "prep-get": () => ({prep: stored, has_page: true, fetch: true, digest: true}),
    "prep-fetch": () => ({prep: stored = ooStored()}),
    "prep-paste": data => ({prep: stored = ooStored({source: "pasted", title: "Pasted prep text", mode: "pasted",
      fetched_at: "2026-12-20T23:30:00Z",
      section: null, url: null, page_id: null, version: null, text: data.text, prep_ref: "pasted"})}),
    "prep-clear": () => ({prep: stored = null}),
  }});
  assert.match(h.root.innerHTML, /Loading the stored prep text/);
  await h.settle();
  assert.deepEqual(posts.actions.map(a => a.action), ["prep-get"]);
  assert.deepEqual(posts.actions[0].data, {member_key: "test"});
  assert.equal(posts.actions[0].headers["X-Team-Private"], "1");
  assert.match(h.root.innerHTML, /No prep text stored\. Read prep page reads this member’s Confluence page \(read-only\)/);
  assert.equal(h.button("oo-prep-clear"), undefined);

  await h.button("oo-prep-fetch").onclick();
  assert.deepEqual(posts.actions.at(-1), {action: "prep-fetch", data: {member_key: "test"}, headers: posts.actions.at(-1).headers});
  assert.match(h.root.innerHTML, /INVENTED prep page<\/a> · version 4 · newest dated section “2026-12-20” · read 20\/12\/2026/);
  assert.match(h.root.innerHTML, /<details class="oo-prep-text" open>/);
  assert.match(h.root.innerHTML, /INVENTED prep line/);
  assert.match(h.root.innerHTML, /Read again/);

  h.button("oo-prep-paste").onclick();
  const area = h.root.querySelector("[data-oo-paste]");
  area.value = "INVENTED pasted prep"; area.oninput();
  await h.button("oo-prep-paste-save").onclick();
  assert.deepEqual(posts.actions.at(-1).data, {member_key: "test", text: "INVENTED pasted prep"});
  // The stamp is UTC; the day shown is the local one, like the clock beside it.
  const at = new Date("2026-12-20T23:30:00Z"), two = n => String(n).padStart(2, "0");
  assert.ok(h.root.innerHTML.includes(`Pasted ${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()} `));
  assert.match(h.root.innerHTML, /INVENTED pasted prep/);
  assert.equal(h.root.querySelector("[data-oo-paste]"), null);

  h.confirmations.push(false);
  await h.button("oo-prep-clear").onclick();
  assert.equal(posts.actions.at(-1).action, "prep-paste");
  assert.match(h.confirmMessages.at(-1), /Confluence is not touched/);
  h.confirmations.push(true);
  await h.button("oo-prep-clear").onclick();
  assert.equal(posts.actions.at(-1).action, "prep-clear");
  assert.match(h.root.innerHTML, /No prep text stored/);
  assert.equal(posts.length, 0, "prep never writes team records");

  // Presentation: the prep text leaves the page and nothing is asked for.
  await h.button("oo-prep-fetch").onclick();
  h.ui.navigate("member/test"); h.ui.navigate("member/test/1on1");
  assert.match(h.root.innerHTML, /INVENTED prep line/);
  const asked = posts.actions.length;
  assert.equal(posts.actions.filter(a => a.action === "prep-get").length, 1, "the stored text is asked for once");
  await h.button("team-toggle-private").onclick();
  await h.settle();
  assert.doesNotMatch(h.root.innerHTML, /INVENTED prep|oo-prep-page|Prep page:/);
  assert.equal(posts.actions.length, asked);
});

test("prep follows the Settings switches and a failed read keeps the tab usable", async () => {
  const off = await ooPrivate({actions: {"prep-get": () => ({prep: null, has_page: true, fetch: false, digest: false})}});
  await off.h.settle();
  assert.equal(off.h.button("oo-prep-fetch"), undefined);
  assert.equal(off.h.button("oo-prep-digest"), undefined);
  assert.match(off.h.root.innerHTML, /Reading from Confluence is turned off in Settings/);
  assert.ok(off.h.button("oo-prep-paste"));

  const none = await ooPrivate({actions: {"prep-get": () => ({prep: null, has_page: false, fetch: true, digest: true})}});
  await none.h.settle();
  assert.equal(none.h.button("oo-prep-fetch"), undefined);
  assert.match(none.h.root.innerHTML, /No Confluence page is on record for this member/);

  const failing = await ooPrivate({actions: {
    "prep-get": () => ({prep: null, has_page: true, fetch: true, digest: true}),
    "prep-fetch": () => ({error: "Confluence read failed: HTTP 403"}),
  }});
  await failing.h.settle();
  await failing.h.button("oo-prep-fetch").onclick();
  assert.equal(failing.h.root.querySelector("[data-oo-msg]").textContent, "Confluence read failed: HTTP 403");
  assert.ok(failing.h.button("oo-prep-fetch"), "the read can be tried again");
  assert.ok(failing.h.button("oo-start"));

  const down = await ooPrivate({actions: {"prep-get": () => ({error: "prep store is busy"})}});
  await down.h.settle();
  assert.match(down.h.root.innerHTML, /Prep is not available: prep store is busy/);
  assert.ok(down.h.button("oo-start"));
});

test("Prep digest runs on a click, is polled and shows the server-rendered result", async () => {
  let stored = ooStored(), status = "running";
  const {h, posts} = await ooPrivate({
    actions: {"prep-get": () => ({prep: stored, has_page: true, fetch: true, digest: true}),
      digest: () => ({run_id: "run-d", job: "job-d"})},
    runs: {"run-d": () => ({run_id: "run-d", status, error: status === "error" ? "invented failure" : null})},
  });
  await h.settle();
  assert.equal(h.timers.size, 0);
  await h.button("oo-prep-digest").onclick();
  assert.deepEqual(posts.actions.at(-1).data, {member_key: "test"});
  assert.match(h.root.innerHTML, /Writing the prep digest/);
  assert.ok(Object.hasOwn(h.button("oo-prep-digest").attrs, "disabled") || /id="oo-prep-digest" disabled/.test(h.root.innerHTML));
  await h.runTimers();
  assert.equal(posts.runs.at(-1).headers["X-Team-Private"], "1");
  assert.match(h.root.innerHTML, /Writing the prep digest/);
  assert.equal(h.timers.size, 1, "still polling");

  status = "done";
  stored = ooStored({digest: {text: "### Still open\n- INVENTED digest point", at: "2026-12-20T09:00:00Z", run_id: "run-d",
    html: "<h3>Still open</h3><ul><li>INVENTED digest point</li></ul>"}});
  await h.runTimers();
  assert.equal(posts.actions.at(-1).action, "prep-get");
  assert.match(h.root.innerHTML, /<div class="oo-digest"><h4>Prep digest <span class="cap">AI · 20\/12\/2026/);
  assert.match(h.root.innerHTML, /<li>INVENTED digest point<\/li>/);
  assert.doesNotMatch(h.root.innerHTML, /Writing the prep digest/);
  assert.equal(h.timers.size, 0);

  status = "error";
  await h.button("oo-prep-digest").onclick();
  await h.runTimers();
  assert.match(h.root.innerHTML, /class="oo-msg bad" data-oo-msg role="status">Prep digest failed: invented failure</);
  assert.equal(posts.length, 0);
});

const ooAiProposal = (line, text, extra = {}) => ({line, text, kind: "action", owner: "member", private: false,
  jira_key: null, due: null, status: "open", exists: false, ...extra});
const ooAiResult = () => ({
  loops: [
    {line: 4, lines: [4, 5], text: "INVENTED AI loop", kind: "blocker", owner: null, private: false, jira_key: null,
      jira_suggest: null, due: null, status: "open", source: "ai"},
    {line: 6, lines: [6], text: "INVENTED-AI-PRIVATE-LOOP", kind: "topic", owner: null, private: true, jira_key: null,
      jira_suggest: null, due: null, status: "open", source: "ai"},
    {line: 1, lines: [1], text: "send the invented checklist", kind: "action", owner: "member", private: false,
      jira_key: null, jira_suggest: null, due: null, status: "open", source: "ai"},
  ],
  enrich: [{line: 1, due: "2027-01-08", jira_suggest: {key: "DEMO-5", title: "Invented ticket"}}],
  updates: [
    {loop_id: "loop-a", text: "Send the bring-up checklist", kind: "action", mark: "done", note: "invented note", lines: [2], from_private: false},
    {loop_id: "loop-b", text: "Book the lab slot", kind: "action", mark: "open", note: "INVENTED-PRIVATE-NOTE", lines: [6], from_private: true},
    {loop_id: "loop-d", text: "Old finished thing", kind: "action", mark: "done", note: "", lines: [2], from_private: false},
  ],
  discussed: [{text: "INVENTED discussed line", lines: [3]}, {text: "INVENTED second line", lines: [5]}],
  filtered: {private: 1, withheld: 1, invalid: 2},
});
const ooAiReplies = (run, extra = {}) => ({
  "one-on-one-propose": data => ({meeting_id: "oo-2", notes_hash: "h0", read_back: [], withheld: data.discussed ? 1 : 0,
    recap: data.loops ? "REBUILT RECAP" : "INVENTED first recap", proposals: [ooAiProposal(1, "Send the invented checklist")]}),
  "one-on-one-finish": data => ({meeting_id: "oo-2", loops_opened: data.loops.length}),
  actions: {consolidate: () => ({run_id: "run-1", job: "job-1", prep_ref: ""})},
  runs: {"run-1": run},
  ...extra,
});

test("Finish starts the AI pass; its loops, updates and recap lines join the review and wait for the lead", async () => {
  let status = "running";
  const {h, posts} = await ooLive(ooAiReplies(() => status === "done"
    ? {run_id: "run-1", status, result: ooAiResult()} : {run_id: "run-1", status}));
  await h.button("oo-finish").onclick();
  assert.deepEqual(posts.actions.at(-1), {action: "consolidate", data: {meeting_id: "oo-2"}, headers: posts.actions.at(-1).headers});
  assert.deepEqual(posts.at(-1).data, {id: "oo-2"});
  assert.match(h.root.innerHTML, /The AI is reading the notes/);
  assert.match(h.root.innerHTML, /INVENTED first recap/);
  assert.equal(h.root.querySelectorAll("[data-oo-upd]").length, 0);
  await h.runTimers();
  assert.match(h.root.innerHTML, /The AI is reading the notes/);
  const before = posts.length;

  status = "done";
  await h.runTimers();
  assert.equal(h.timers.size, 0);
  const html = h.root.innerHTML;
  assert.match(html, /AI pass: 2 loops, 2 loop updates, 2 recap lines proposed\. 1 loop kept private for touching a private line; 1 recap line withheld for repeating a private line; 2 dropped as not backed by the notes\. Nothing is saved until you save the 1:1\./);
  assert.equal((html.match(/class="badge oo-ai"/g) || []).length, 2, "the marked line stays the lead's, without a duplicate");
  assert.match(html, /title="Proposed by the AI from note line 4, 5"/);
  const field = (index, name) => h.root.querySelectorAll("[data-oo-prop]")
    .find(i => i.dataset.ooProp === String(index) && i.dataset.ooField === name);
  assert.equal(field(1, "text").value, "INVENTED AI loop");
  assert.equal(field(1, "accept").checked, true);
  assert.equal(field(2, "private").checked, true);
  // The recap was rebuilt once with the AI's lines; the update from a private line is not ticked.
  const marks = [{loop_id: "loop-a", mark: "done", note: "invented note"}];
  const loops = [
    {text: "Send the invented checklist", kind: "action", owner: "member", due: null, jira_key: null, private: false},
    {text: "INVENTED AI loop", kind: "blocker", owner: "member", due: null, jira_key: null, private: false},
    {text: "INVENTED-AI-PRIVATE-LOOP", kind: "topic", owner: "member", due: null, jira_key: null, private: true},
  ];
  assert.equal(posts.length, before + 1);
  assert.deepEqual(posts.at(-1), {action: "one-on-one-propose", headers: posts.at(-1).headers,
    data: {id: "oo-2", loops, discussed: ["INVENTED discussed line", "INVENTED second line"], marks}});
  assert.equal(h.root.querySelector("[data-oo-recap]").value, "REBUILT RECAP");
  assert.match(html, /1 recap line was left out for repeating a private line/);
  assert.equal(posts.some(p => ["one-on-one-finish", "one-on-one-mark", "loop-set", "loop-add"].includes(p.action)), false);

  // A date or a Jira key the AI found is offered, never applied on its own.
  assert.equal(field(0, "due").value, "");
  assert.equal(field(0, "jira_key").value, "");
  const chip = name => h.root.querySelectorAll(".oo-suggest").find(b => b.dataset.ooSuggest === "0" && b.dataset.field === name);
  assert.match(html, /due 08\/01\/2027\?/);
  assert.equal(chip("jira_key").attrs.title, "Invented ticket; click to link it");
  chip("due").onclick();
  chip("jira_key").onclick();
  assert.equal(field(0, "due").value, "08/01/2027");
  assert.equal(field(0, "jira_key").value, "DEMO-5");
  assert.equal(h.root.querySelectorAll(".oo-suggest").length, 0);

  const upd = (index, name) => h.root.querySelectorAll("[data-oo-upd]")
    .find(i => i.dataset.ooUpd === String(index) && i.dataset.ooField === name);
  const dis = (index, name) => h.root.querySelectorAll("[data-oo-dis]")
    .find(i => i.dataset.ooDis === String(index) && i.dataset.ooField === name);
  assert.equal(h.root.querySelectorAll("[data-oo-upd]").length, 6, "a loop that is already closed gets no update");
  assert.equal(upd(0, "accept").checked, true);
  assert.equal(upd(1, "accept").checked, false);
  assert.match(h.root.innerHTML, /from a private line/);
  upd(1, "accept").checked = true; upd(1, "accept").onchange();
  upd(1, "note").value = "  "; upd(1, "note").oninput();
  upd(0, "mark").value = "dropped"; upd(0, "mark").onchange();
  dis(1, "accept").checked = false; dis(1, "accept").onchange();
  dis(0, "text").value = "INVENTED edited line"; dis(0, "text").oninput();
  await h.button("oo-rebuild").onclick();
  const chosen = [{...loops[0], due: "2027-01-08", jira_key: "DEMO-5"}, loops[1], loops[2]];
  const final = [{loop_id: "loop-a", mark: "dropped", note: "invented note"}, {loop_id: "loop-b", mark: "open"}];
  assert.deepEqual(posts.at(-1).data, {id: "oo-2", loops: chosen, discussed: ["INVENTED edited line"], marks: final});

  await h.button("oo-save-finish").onclick();
  const finish = posts.find(p => p.action === "one-on-one-finish");
  assert.deepEqual(finish.data, {id: "oo-2", loops: chosen, recap: "REBUILT RECAP", base: "h0", marks: final});
  assert.equal(posts.actions.filter(a => a.action === "consolidate").length, 1);
});

test("an edited recap is not replaced when the AI pass comes back", async () => {
  const {h, posts} = await ooLive(ooAiReplies(() => ({run_id: "run-1", status: "done", result: ooAiResult()})));
  await h.button("oo-finish").onclick();
  const recap = h.root.querySelector("[data-oo-recap]");
  recap.value = "invented edited recap"; recap.oninput();
  const before = posts.length;
  await h.runTimers();
  assert.equal(posts.length, before, "no rebuild over the lead's text");
  assert.equal(h.root.querySelector("[data-oo-recap]").value, "invented edited recap");
  assert.match(h.root.innerHTML, /The recap does not include the AI’s lines yet; rebuild it to add them\./);
  h.confirmations.push(true);
  await h.button("oo-rebuild").onclick();
  assert.equal(h.root.querySelector("[data-oo-recap]").value, "REBUILT RECAP");
  assert.doesNotMatch(h.root.innerHTML, /does not include the AI’s lines/);
});

test("without an AI pass the marked lines are proposed on their own", async () => {
  const off = await ooLive(ooAiReplies(null, {actions: {consolidate: () => ({run_id: null, skipped: "the AI pass is off in Settings", prep_ref: ""})}}));
  await off.h.button("oo-finish").onclick();
  assert.match(off.h.root.innerHTML, /No AI pass: the AI pass is off in Settings\. The marked lines are proposed on their own\./);
  assert.equal(off.h.timers.size, 0);
  assert.equal(off.posts.at(-1).action, "one-on-one-propose");
  await off.h.button("oo-save-finish").onclick();
  assert.deepEqual(off.posts.find(p => p.action === "one-on-one-finish").data, {id: "oo-2",
    loops: [{text: "Send the invented checklist", kind: "action", owner: "member", due: null, jira_key: null, private: false}],
    recap: "INVENTED first recap", base: "h0"});

  const capped = await ooLive(ooAiReplies(null, {actions: {consolidate: () => ({error: "daily AI run limit reached"})}}));
  await capped.h.button("oo-finish").onclick();
  assert.match(capped.h.root.innerHTML, /class="oo-bar bad" role="status">AI pass failed: daily AI run limit reached\./);
  assert.ok(capped.h.button("oo-save-finish"));

  const failed = await ooLive(ooAiReplies(() => ({run_id: "run-1", status: "error", error: "invented failure"})));
  await failed.h.button("oo-finish").onclick();
  await failed.h.runTimers();
  assert.match(failed.h.root.innerHTML, /AI pass failed: invented failure\./);
  assert.equal(failed.h.root.querySelectorAll("[data-oo-prop]").length > 0, true);
  assert.equal(failed.h.root.querySelectorAll("[data-oo-upd]").length, 0);

  const skipped = await ooLive(ooAiReplies(() => ({run_id: "run-1", status: "done", result: ooAiResult()})));
  await skipped.h.button("oo-finish").onclick();
  await skipped.h.button("oo-ai-skip").onclick();
  assert.match(skipped.h.root.innerHTML, /No AI pass: skipped\./);
  await skipped.h.runTimers();
  assert.equal(skipped.posts.runs.length, 0, "a skipped run is not read");
  assert.doesNotMatch(skipped.h.root.innerHTML, /INVENTED AI loop/);
});

test("an AI pass over unchanged notes is reused; changed notes get a new one", async () => {
  const hashes = ["h1"];
  const {h, posts} = await ooLive(ooAiReplies(() => ({run_id: "run-1", status: "done", result: ooAiResult()}), {
    "one-on-one-notes": data => ({...ooDraft(data.notes, hashes.shift()), saved_at: "2026-12-20T10:00:00Z"}),
  }));
  const passes = () => posts.actions.filter(a => a.action === "consolidate").length;
  await h.button("oo-finish").onclick();
  await h.runTimers();
  assert.match(h.root.innerHTML, /INVENTED AI loop/);
  h.button("oo-back").onclick();
  await h.button("oo-finish").onclick();
  assert.equal(passes(), 1);
  assert.match(h.root.innerHTML, /INVENTED AI loop/);
  assert.equal(h.timers.size, 0);

  h.button("oo-back").onclick();
  const notes = h.root.querySelector("[data-oo-notes]");
  notes.value = "invented new line"; notes.oninput();
  await h.button("oo-finish").onclick();
  assert.equal(passes(), 2);
  assert.match(h.root.innerHTML, /The AI is reading the notes/);
});

test("the stored prep text sits beside the notepad", async () => {
  const {h} = await ooPrivate({"one-on-one-start": () => ooDraft(),
    actions: {"prep-get": () => ({prep: ooStored(), has_page: true, fetch: true, digest: true})}});
  await h.settle();
  await h.button("oo-start").onclick();
  assert.ok(h.root.querySelector("[data-oo-notes]"));
  assert.match(h.root.innerHTML, /<details class="oo-prep-text" >/);
  assert.match(h.root.innerHTML, /INVENTED prep line/);
  assert.equal(h.button("oo-prep-fetch"), undefined);
});
