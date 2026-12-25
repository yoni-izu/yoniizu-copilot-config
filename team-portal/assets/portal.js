// Team Portal client. Served from /assets/portal.js by `portal.py serve`,
// and inlined into the static `portal.py dashboard` export. Every payload arrives
// through the one `window.__PORTAL__` bootstrap object the page defines just
// above this script; the fetches in init() then refresh them when served.
const BOOT = window.__PORTAL__ || {};
function validPortalDate(year, month, day){
  if(year<1||year>9999||month<1||month>12) return false;
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  return day>=1&&day<=days[month-1];
}
function formatPortalDate(value){
  const raw=String(value??"").trim();
  const match=/^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(raw);
  if(!match) return raw||"—";
  const [,yearText,monthText,dayText,suffix]=match;
  const year=Number(yearText), month=Number(monthText), day=Number(dayText);
  if(!validPortalDate(year,month,day)) return raw||"—";
  const date=`${dayText}/${monthText}/${yearText}`;
  if(!suffix) return date;
  const time=/^[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(suffix);
  return time?`${date} ${time[1]}${time[2]||""}`:raw;
}
function formatPortalDateInput(value){
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value??"").trim());
  if(!match || !validPortalDate(Number(match[1]),Number(match[2]),Number(match[3]))) return "";
  return `${match[3]}/${match[2]}/${match[1]}`;
}
function parsePortalDateInput(value){
  const raw=String(value??"").trim();
  if(!raw) return "";
  const match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if(!match) return null;
  const [,dayText,monthText,yearText]=match;
  const year=Number(yearText), month=Number(monthText), day=Number(dayText);
  if(!validPortalDate(year,month,day)) return null;
  return `${yearText}-${monthText}-${dayText}`;
}
window.PortalDates=Object.freeze({
  display:formatPortalDate,
  input:formatPortalDateInput,
  parse:parsePortalDateInput,
});
let TASKS = BOOT.tasks || [];
let WORKSPACES = BOOT.workspaces || {};
const selectedTaskIds = new Set();
let taskSelectionMessage = "";
let BUGS = BOOT.bugs || {};
let TRIAGE = BOOT.triage || {};
let OVERVIEW = BOOT.overview || {};
let PRS = BOOT.prs || {};
let RAID = BOOT.raid || {};
let VMLOG = BOOT.vmlog || {};
let AUTOMATIONS = BOOT.automations || {};
// Oded's CI/CD pipeline explorer — linked to, never called.
const PE_URL = (BOOT.explorer||{}).url || "";
const PE_VIEWS=[["/open-prs","Open PRs & merge queue"],["/pipeline-history","Pipeline history"],
  ["/queue","Integration queue"],["/branch-timeline","Branch timeline"],
  ["/manifest-versions","Manifest versions"],["/bkc","BKC firmware"],["/diagnostics","Diagnostics"]];
function peLink(path){ return PE_URL ? PE_URL+path : ""; }
function pePr(url){ return url ? peLink("/pr?url="+encodeURIComponent(url)) : ""; }
function peRun(url){ return url ? peLink("/workflow?url="+encodeURIComponent(url)) : ""; }
// An opaque no-cors fetch resolves when the explorer answers and rejects when
// it is down, so the sidebar dot can say whether its links will work.
function peProbe(){
  const dot=document.querySelector(".pe-dot:not(.gf-dot)"); if(!dot||!PE_URL) return;
  fetch(PE_URL+"/diagnostics",{mode:"no-cors",cache:"no-store"})
    .then(()=>{ dot.classList.add("up"); dot.title="explorer is up"; })
    .catch(()=>{ dot.classList.add("down");
      dot.title="explorer not reachable \u2014 systemctl --user start pipeline-explorer"; });
}
// Grafana + Platform portal: linked to; Grafana health is probed via the server.
const GRAFANA = BOOT.grafana || {};
const PLATFORM = BOOT.platform || {};
function gfDash(key, extra){
  const d=(GRAFANA.dashboards||{})[key]; return d ? d.url+(extra||"") : "";
}
function gfProbe(){
  const dot=document.querySelector(".gf-dot"); if(!dot||!SERVED) return;
  fetch("/api/grafana-health",{cache:"no-store"}).then(r=>r.json()).then(h=>{
    dot.classList.add(h.ok?"up":"down");
    dot.title=h.ok?("Grafana "+(h.version||"up")):("Grafana not reachable: "+(h.error||"unhealthy"));
  }).catch(()=>{ dot.classList.add("down"); dot.title="Grafana health unknown"; });
}
// Offset between this browser's clock and the server's, measured ONCE when a
// payload arrives. It must never be recomputed per tick: Date.now()-now_ts
// grows exactly as fast as the clock, so using it live cancels the elapsed
// time out and freezes the counter.
let vmSkewSec = (VMLOG && VMLOG.now_ts) ? (Date.now()/1000 - VMLOG.now_ts) : 0;
function vmAdoptPayload(d){
  if(d && d.now_ts) vmSkewSec = Date.now()/1000 - d.now_ts;
  VMLOG = d;
  return d;
}
let SERVED = false;
const JIRA_BASE = BOOT.jira_base || "";
const STATUS_ORDER = ["in-progress","blocked","todo","backlog","done","cancelled"];
const PRI_ORDER = ["critical","high","medium","low"];
const CPX_ORDER = ["trivial","small","medium","large","epic"];
const CATEGORIES = ["development","code-review","planning","testing","track","misc"];
const RV_ORDER = ["pending","in-progress","commented","changes-requested","waiting-for-author","waiting-for-re-review","approved","merged"];
// Per-PR review statuses that can be *set* from the editor (excludes the
// consolidated-only "waiting-for-author").
const RV_SETTABLE = RV_ORDER.filter(s=>s!=="waiting-for-author");
const TABLE_STD_KEY = "portal-table-std-v1";
const TABLE_STD_SKIP_SORT = new Set(["tbl", "bug-tbl"]);
const TABLE_STD_MIN = 32;   // px — the narrowest a column can be dragged
const tableStd = readTableStd();

function readTableStd(){
  try{ return JSON.parse(localStorage.getItem(TABLE_STD_KEY)||"{}"); }
  catch{ return {}; }
}
function saveTableStd(){
  try{ localStorage.setItem(TABLE_STD_KEY, JSON.stringify(tableStd)); }catch(_){}
}
function tableStdKey(table){
  return table.dataset.tableKey || table.id || (table.classList && table.classList[0]) || "table";
}
function tableStdPref(table){
  const key = tableStdKey(table);
  return tableStd[key] = tableStd[key] || {};
}
// Storage name of a column: its position in the table's full column list when
// the renderer gives one (Tasks hides columns), its field name, or its index.
// null marks a column that cannot be resized.
function tableStdCol(th, index){
  const data = th.dataset || {};
  if(data.noResize!==undefined) return null;
  if(data.stdIndex!==undefined){
    const fixed = Number(data.stdIndex);
    return Number.isInteger(fixed) && fixed>=0 ? String(fixed) : null;
  }
  return data.colKey || data.bkey || String(index);
}
function tableStdSaved(pref, col, index){
  if(col===null) return 0;
  const widths = pref.widths || {};
  const own = Number(widths[col]);
  if(own>0) return own;
  // Widths saved before a column had a name are stored under its position.
  return /^\d+$/.test(col) ? 0 : Number(widths[index])||0;
}
function tableStdForget(pref, col, index){
  if(!pref.widths) return;
  delete pref.widths[col];
  if(!/^\d+$/.test(col)) delete pref.widths[index];
}
// Column widths of a resized table: the user's width where one is saved, the
// natural width elsewhere. The last column takes up the slack, so the table
// never ends short of its frame; beyond the frame it scrolls sideways.
function tableStdLayout(natural, saved, room){
  const widths = natural.map((width,i)=>
    saved[i]>0 ? Math.max(TABLE_STD_MIN, Math.round(saved[i])) : Math.floor(width));
  const slack = Math.floor(room) - widths.reduce((sum,width)=>sum+width, 0);
  if(slack>0 && widths.length) widths[widths.length-1] += slack;
  return widths;
}
// A table whose columns moved while they got their names: carry the widths and
// the sort saved by position over to the columns they were set on. ``names`` are
// the old columns in order ("" for one that is gone), ``now`` their new positions.
function tableStdRename(pref, names, now){
  if(!pref || pref.named) return false;
  const widths = {};
  Object.entries(pref.widths||{}).forEach(([col,width])=>{
    const name = /^\d+$/.test(col) ? names[col] : col;
    if(name) widths[name] = width;
  });
  if(pref.widths) pref.widths = widths;
  if(pref.sort){
    if(now[pref.sort.index]===undefined) delete pref.sort;
    else pref.sort.index = now[pref.sort.index];
  }
  pref.named = 1;
  return true;
}
// Reviews: Verdict went in before Review, Added before Age. A browser with nothing
// saved is marked too, so what it saves later is never taken for the old layout.
if(tableStdRename(tableStd["rv-tbl"] = tableStd["rv-tbl"] || {},
    ["id","feature","prs","author","state","impact","review","jira","age"], [0,1,2,3,4,5,7,8,10])) saveTableStd();
// PRs: Added and Changed went in before Actions.
if(tableStdRename(tableStd["pr-feature-tbl"] = tableStd["pr-feature-tbl"] || {},
    ["sel","feature","priority","state","prs","actions"], [0,1,2,3,4,7])) saveTableStd();
function tableStdSkips(table){
  return table.dataset.noResize!==undefined || !!table.closest(".md, .ai-answer");
}
function tableStdCells(table){
  const head = table.tHead && table.tHead.rows && table.tHead.rows[0];
  return head ? [...head.cells] : [];
}
// A resized table sits in a frame that scrolls sideways.
function tableStdFrame(table){
  const parent = table.parentElement;
  if(parent.classList.contains("tbl-frame") || /auto|scroll/.test(getComputedStyle(parent).overflowX)) return parent;
  const frame = document.createElement("div");
  frame.className = "tbl-frame";
  parent.insertBefore(frame, table);
  frame.appendChild(table);
  return frame;
}
function tableStdRoom(frame){
  const style = getComputedStyle(frame);
  const edges = ["paddingLeft","paddingRight","borderLeftWidth","borderRightWidth"]
    .reduce((sum,side)=>sum+(parseFloat(style[side])||0), 0);
  return Math.floor(frame.getBoundingClientRect().width - edges);
}
// Back to the table's own layout; returns the width each column takes there.
function tableStdMeasure(table, cells){
  cells.forEach(th=>{
    if(th.dataset.stdBase===undefined) th.dataset.stdBase = th.style.width;
    th.style.width = th.dataset.stdBase;
  });
  table.style.tableLayout = table.style.width = table.style.minWidth = "";
  table.classList.remove("tbl-sized");
  return cells.map(th=>th.getBoundingClientRect().width);
}
function tableStdPaint(table, cells, widths){
  cells.forEach((th,i)=>{ th.style.width = widths[i]+"px"; });
  table.style.tableLayout = "fixed";
  table.style.minWidth = "0";
  table.style.width = widths.reduce((sum,width)=>sum+width, 0)+"px";
  table.classList.add("tbl-sized");
}
// A frame that changes width (window resize, a hidden view being shown) lays
// its resized table out again.
const tableStdFrameWidth = new WeakMap();
const tableStdWatch = typeof ResizeObserver==="function" ? new ResizeObserver(entries=>{
  entries.forEach(entry=>{
    const width = Math.floor(entry.contentRect.width);
    if(tableStdFrameWidth.get(entry.target)===width) return;
    tableStdFrameWidth.set(entry.target, width);
    entry.target.querySelectorAll(":scope > table").forEach(table=>sizeTable(table));
  });
}) : null;
function sizeTable(table){
  const pref = tableStdPref(table);
  const cells = tableStdCells(table);
  const saved = cells.map((th,i)=>tableStdSaved(pref, tableStdCol(th,i), i));
  const natural = tableStdMeasure(table, cells);
  if(!saved.some(width=>width>0)) return;
  if(!table.getClientRects().length){
    // Hidden: laid out once its container gets a size.
    if(tableStdWatch) tableStdWatch.observe(table.parentElement);
    return;
  }
  const frame = tableStdFrame(table);
  const room = tableStdRoom(frame);
  tableStdFrameWidth.set(frame, room);
  if(tableStdWatch) tableStdWatch.observe(frame);
  tableStdPaint(table, cells, tableStdLayout(natural, saved, room));
}
function resetTableWidths(){
  Object.values(tableStd).forEach(pref=>{ delete pref.widths; });
  saveTableStd();
  document.querySelectorAll("table").forEach(table=>{ if(!tableStdSkips(table)) sizeTable(table); });
}
function ensureSortMarker(th){
  let marker = th.querySelector(".table-sort-ind");
  if(!marker){
    marker = document.createElement("span");
    marker.className = "table-sort-ind";
    th.appendChild(marker);
  }
  return marker;
}
function rowIsDetail(row){
  return row.classList.contains("detail") || row.classList.contains("prf-detail")
    || row.classList.contains("vm-detail")
    || !!row.dataset.for;
}
function groupedRows(tbody){
  const groups=[]; let current=null;
  [...tbody.rows].forEach(row=>{
    if(rowIsDetail(row) && current){ current.extra.push(row); return; }
    current={main:row,extra:[]}; groups.push(current);
  });
  return groups;
}
function parseSort(raw,type){
  if(type==="number"){
    const n = Number(String(raw).replace(/[^\d.+-]/g,""));
    return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY;
  }
  if(type==="date"){
    const t = Date.parse(String(raw));
    return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
  }
  return String(raw||"").toLowerCase();
}
function sortTableRows(table, index, dir, type){
  const tbody = table.tBodies[0];
  if(!tbody) return;
  const groups = groupedRows(tbody).map(group=>{
    const cell = group.main.cells[index];
    const raw = (cell && (cell.dataset.sortValue || cell.textContent)) ? (cell.dataset.sortValue || cell.textContent).trim() : "";
    return {group, value:parseSort(raw,type)};
  });
  groups.sort((a,b)=>{
    if(a.value===b.value) return 0;
    return (a.value > b.value ? 1 : -1) * dir;
  });
  groups.forEach(({group})=>{
    tbody.appendChild(group.main);
    group.extra.forEach(row=>tbody.appendChild(row));
  });
}
function wireResizer(table, th, col, index){
  const pref = tableStdPref(table);
  const grip = document.createElement("span");
  grip.className = "col-resizer";
  grip.setAttribute("aria-hidden","true");
  grip.title = "Drag to resize · double-click to reset";
  th.appendChild(grip);
  // The header cell's own click (sort) must not fire for the grip.
  grip.addEventListener("click", event=>event.stopPropagation());
  grip.addEventListener("dblclick", event=>{
    event.preventDefault();
    event.stopPropagation();
    tableStdForget(pref, col, index);
    saveTableStd();
    sizeTable(table);
  });
  grip.addEventListener("pointerdown", event=>{
    if(event.button) return;
    event.preventDefault();
    event.stopPropagation();
    const cells = tableStdCells(table);
    const at = cells.indexOf(th);
    const startX = event.clientX;
    const startWidth = Math.round(th.getBoundingClientRect().width);
    const saved = cells.map((cell,i)=>tableStdSaved(pref, tableStdCol(cell,i), i));
    const natural = tableStdMeasure(table, cells);
    const room = tableStdRoom(tableStdFrame(table));
    tableStdPaint(table, cells, tableStdLayout(natural, saved, room));
    table.classList.add("table-resizing");
    let moved = false;
    const move = ev=>{
      const width = Math.max(TABLE_STD_MIN, startWidth + Math.round(ev.clientX - startX));
      if(!moved && width===startWidth) return;
      moved = true;
      saved[at] = width;
      pref.widths = pref.widths || {};
      pref.widths[col] = width;
      tableStdPaint(table, cells, tableStdLayout(natural, saved, room));
    };
    const up = ()=>{
      table.classList.remove("table-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if(moved){
        saveTableStd();
        // A drag that ends off the grip must not count as a header click.
        const swallow = ev=>ev.stopPropagation();
        window.addEventListener("click", swallow, {capture:true, once:true});
        setTimeout(()=>window.removeEventListener("click", swallow, {capture:true}), 0);
      }
      sizeTable(table);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
}
// A renderer that rewrites a header cell's content drops its grip.
function tableStdWired(th){
  return th.dataset.stdWired==="fixed" || (th.dataset.stdWired==="grip" && !!th.querySelector(":scope > .col-resizer"));
}
// Column resizing for one table: a grip on every resizable header cell and the
// saved widths applied. Safe to call again after any re-render.
function wireTableResize(table){
  if(tableStdSkips(table)) return;
  tableStdCells(table).forEach((th,index)=>{
    if(tableStdWired(th)) return;
    const col = tableStdCol(th, index);
    th.dataset.stdWired = col===null ? "fixed" : "grip";
    if(col!==null) wireResizer(table, th, col, index);
  });
  sizeTable(table);
}
function applyTableStandards(scope=document){
  const root = scope && scope.querySelectorAll ? scope : document;
  const tables = root.tagName==="TABLE" ? [root] : [...root.querySelectorAll("table")];
  tables.forEach(table=>{
    if(tableStdSkips(table)) return;
    const pref = tableStdPref(table);
    const head = table.tHead && table.tHead.rows && table.tHead.rows[0];
    if(!head) return;
    wireTableResize(table);
    [...head.cells].forEach((th,index)=>{
      const blocked = th.dataset.noSort!==undefined
        || !!th.querySelector("input,select,button")
        || TABLE_STD_SKIP_SORT.has(table.id);
      if(blocked){
        th.classList.add("th-nosort");
        const marker=th.querySelector(".table-sort-ind"); if(marker) marker.textContent="";
        return;
      }
      th.classList.add("th-sortable");
      ensureSortMarker(th);
      if(th.dataset.stdSortBound==="1") return;
      th.dataset.stdSortBound="1";
      th.addEventListener("click", event=>{
        if(event.target.closest(".col-resizer")) return;
        const sort = pref.sort || {index,dir:1};
        sort.dir = sort.index===index ? -sort.dir : 1;
        sort.index = index;
        pref.sort = sort;
        saveTableStd();
        applyTableStandards(table.parentElement || document);
      });
    });
    if(pref.sort){
      const th = head.cells[pref.sort.index];
      if(th && !th.classList.contains("th-nosort")){
        sortTableRows(table, pref.sort.index, pref.sort.dir, th.dataset.sortType || "text");
      }
    }
    [...head.cells].forEach((th, idx)=>{
      const marker=th.querySelector(".table-sort-ind");
      if(marker){
        marker.textContent = pref.sort && pref.sort.index===idx ? (pref.sort.dir>0?" ▲":" ▼") : "";
      }
    });
  });
}
window.PortalTableUI = {apply: applyTableStandards};
// Column resizing is a portal-wide standard: tables rendered later, by any
// script, get it without their renderer asking.
let tableStdScan = false;
function watchTables(){
  if(typeof MutationObserver!=="function") return;
  new MutationObserver(()=>{
    if(tableStdScan) return;
    tableStdScan = true;
    requestAnimationFrame(()=>{
      tableStdScan = false;
      document.querySelectorAll("table").forEach(table=>{
        if(tableStdCells(table).some(th=>!tableStdWired(th))) wireTableResize(table);
      });
    });
  }).observe(document.body, {childList:true, subtree:true});
}
if(document.body) watchTables();
else document.addEventListener("DOMContentLoaded", watchTables);

// Which workspaces are tracked, and how they are grouped, is user-editable and
// lives in the workspace-manager store — the client renders whatever the server
// sends rather than carrying its own roster.
function wsRoster(){ return (WORKSPACES&&WORKSPACES.roster)||[]; }
function wsGroups(){ return (WORKSPACES&&WORKSPACES.groups)||[]; }
function wsAllows(workspace, activity){
  const purpose=workspace.purpose||"general";
  const uses=workspace.allowed_uses||(WORKSPACES.purpose_uses||{})[purpose]||
    (purpose==="general"?["*"]:[]);
  return uses.includes("*")||uses.includes(activity);
}
function wsPurposeOptions(selected){
  return Object.entries(WORKSPACES.purposes||{general:"General"}).map(([id,label])=>
    `<option value="${esc(id)}"${id===selected?" selected":""}>${esc(label)}</option>`).join("");
}
function wsPurposeLabel(workspace){
  const purpose=workspace.purpose||"general";
  return (WORKSPACES.purposes||{})[purpose]||purpose;
}
function wsTaskAllows(workspace, task){
  return wsAllows(workspace, task.category==="code-review"?"review":"development");
}
let wsPurposeFilter=[];
let wsGridCols = 3;   // Workspace State grid: 3 columns (3×2) or 2 columns (2×3)

const COLUMNS = [
  {key:"id",      label:"ID",        on:true},
  {key:"title",   label:"Title / Feature", on:true},
  {key:"category",label:"Category",  on:true},
  {key:"priority",label:"Priority",  on:true},
  {key:"status",  label:"Status",    on:true},
  {key:"complexity",label:"Cx",      on:false},
  {key:"cost",    label:"Est",       on:false},
  {key:"jira",    label:"Jira",      on:false},
  {key:"workspace",label:"WS",       on:false},
  {key:"age",     label:"Age",       on:true},
  {key:"worked",  label:"Worked",    on:false},
];

// Column key -> how to extract a comparable value
function sortVal(t,key){
  switch(key){
    case "id": return t.id||"";
    case "title": return (t.title||"").toLowerCase();
    case "category": return t.category||"";
    case "priority": return idx(PRI_ORDER,t.priority);
    case "status": return idx(STATUS_ORDER,t.status);
    case "complexity": return idx(CPX_ORDER,t.complexity);
    case "cost": return t.cost_hours||0;
    case "jira": return t.jira||"~";
    case "workspace": return t.workspace||"~";
    case "age": return t.created||"";        // ascending = oldest first
    case "created": return t.created||"";
    case "worked": return lastWorked(t)||"";
  }
  return "";
}
function idx(o,v){ const i=o.indexOf(v); return i<0?99:i; }

// Sort state: header clicks set this; dropdown also sets it.
const sortState = {key:"priority", dir:1};   // dir 1=asc, -1=desc

function daysSince(iso){ if(!iso) return null;
  const d=new Date(iso+"T00:00:00"); if(isNaN(d)) return null;
  return Math.floor((Date.now()-d)/(864e5)); }
function lastWorked(t){
  const cands=[]; if(t.updated) cands.push(t.updated);
  (t.notes||[]).forEach(n=>{ const m=/^(\d{4}-\d{2}-\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?:/.exec(n); if(m) cands.push(m[1]); });
  if(!cands.length) return null;
  return cands.sort().slice(-1)[0];
}
function workedLabel(t){ const iso=lastWorked(t); if(!iso) return "—";
  const n=daysSince(iso); return n===0?"today":n+"d ago"; }
function prs(t){ return t.reviews && t.reviews.length ? t.reviews : (t.review?[t.review]:[]); }
// Incoming reviews are task-owner records with category "code-review". They are
// listed in the Reviews section only; the Tasks section shows everything else.
function isReviewTask(t){ return t.category==="code-review"; }
function workTasks(){ return TASKS.filter(t=>!isReviewTask(t)); }
function reviewTasks(){ return TASKS.filter(isReviewTask); }
// Collapse per-PR review statuses into one overall task review status.
// Mirrors consolidate_review_status() in the Python CLI; lives in pulse.js.
function consolidateReviewStatus(pl){ return PortalPulse.consolidateReviewStatus(pl); }
function esc(s){ return (s==null?"":String(s)).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c])); }

// ---- workspace alignment (manual-review checkout) progress banner ----
// Tones map to classes in portal.css so the banner follows the theme; the
// per-repo rows are the only place that needs a tone other than ok/warn/bad.
const ALIGN_ICONS={"checked-out":"✓","skipped-dirty":"⚠","approval-required":"⚠","error":"✕","not-found":"✕","already":"✓"};
function alignRepoRow(r){
  const ic=r.icon||ALIGN_ICONS[r.action]||"·";
  const tone=r.tone||(r.action==="checked-out"?"ok":(["skipped-dirty","approval-required"].includes(r.action)?"warn":"bad"));
  const tag=r.role==="review"?' <b class="ab-tag">[PR]</b>':"";
  return `<div class="ab-row"><span class="ab-${tone}">${ic}</span> `
    +`<code>${esc(r.name)}</code>${tag} — ${esc(r.detail||r.action)}</div>`;
}
const WS_STEP_ICONS={done:"\u2713",error:"\u2715",running:"\u25b6"};
function wsStepRow(st){
  const tone=st.state==="done"?"ok":(st.state==="error"?"bad":"info");
  const count=st.total?` <span class="ab-count">${st.done||0}/${st.total}</span>`:"";
  const live=st.state==="running"&&(st.detail||st.current)
    ?`<div class="ab-detail"><code>${esc(st.detail||st.current)}</code></div>`:"";
  const errs=(st.errors||[]).length
    ?`<details class="ab-errs"><summary class="ab-bad">${st.errors.length} repo failure(s)</summary>`
      +`<div>${esc(wsErrorSummary(st.errors.map(e=>e.replace(/^[^:]*: /,"")).join("; ")))}</div>`
      +`<ul>${st.errors.map(e=>`<li><code>${esc(e)}</code></li>`).join("")}</ul></details>`:"";
  return `<div class="ab-row ab-step ab-step-${esc(st.state)}"><span class="ab-${tone}">${WS_STEP_ICONS[st.state]||"\u00b7"}</span> `
    +`${esc(st.label)}${count}${live}${errs}</div>`;
}
// ---- one shell for every overlay dialog ----
// Shows the overlay and wires what each dialog needs: Escape and a click on the backdrop
// close it (asking first when something was typed), Tab stays inside, and focus returns to
// where it was. `busy()` true blocks closing, `keepsText` skips the question. Returns
// close(); the dialog's own buttons call it and are not asked.
function dialogShell(overlay,{busy=()=>false,keepsText=false}={}){
  const previousFocus=document.activeElement;
  let pressed=null, typed=false;
  document.body.appendChild(overlay);
  const close=()=>{
    if(busy()) return;
    overlay.remove();
    if(previousFocus&&previousFocus.isConnected!==false) previousFocus.focus?.();
  };
  const leave=()=>{
    if(busy()) return;
    if(!typed||keepsText||confirm("Close and discard what you typed?")) close();
  };
  overlay.addEventListener("input",()=>{ typed=true; });
  // A text selection dragged out of a box ends on the backdrop: only a click that began there closes.
  overlay.addEventListener("mousedown",event=>{ pressed=event.target; });
  overlay.addEventListener("click",event=>{
    if(event.target===overlay&&(!pressed||pressed===overlay)) leave(); });
  overlay.addEventListener("keydown",event=>{
    if(event.key==="Escape"){ event.preventDefault(); event.stopPropagation?.(); leave(); }
    else if(event.key==="Tab"){
      const controls=[...overlay.querySelectorAll("button,input,select,textarea,a[href],summary")].filter(el=>!el.disabled);
      const first=controls[0], last=controls[controls.length-1];
      if(!first) return;
      if(event.shiftKey&&document.activeElement===first){ event.preventDefault(); last.focus(); }
      else if(!event.shiftKey&&document.activeElement===last){ event.preventDefault(); first.focus(); }
    }
  });
  return close;
}
// One JSON POST: the answer, or an Error with the server's reason.
async function postJson(path,body={}){
  const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||data.error) throw new Error(data.error||`request failed (${r.status})`);
  return data;
}

const ACTION_UI={jobs:[],selected:null,dismissed:false,refreshing:false,open:false,cleared:new Set()};
// "Clear finished" only hides rows in this browser; the queue store is untouched.
const AQ_CLEARED_KEY="portal.actionQueue.cleared";
const AQ_ACTIVE=["queued","running","approval_required"];
try{ ACTION_UI.cleared=new Set(JSON.parse(localStorage.getItem(AQ_CLEARED_KEY)||"[]")); }catch(_){}
function saveClearedActions(){
  try{ localStorage.setItem(AQ_CLEARED_KEY,JSON.stringify([...ACTION_UI.cleared])); }catch(_){}
}
function visibleActions(actions){
  return actions.filter(job=>AQ_ACTIVE.includes(job.status)||!ACTION_UI.cleared.has(job.id));
}
function clearFinishedActions(){
  ACTION_UI.jobs.filter(job=>!AQ_ACTIVE.includes(job.status)).forEach(job=>ACTION_UI.cleared.add(job.id));
  saveClearedActions();
  renderActionQueue({actions:ACTION_UI.jobs});
}
function restoreClearedActions(){
  ACTION_UI.cleared.clear();
  saveClearedActions();
  renderActionQueue({actions:ACTION_UI.jobs});
}
// The queue lives in a drop-down under the Actions card; nothing opens it but
// the user. The card itself carries the running summary.
function setActionsOpen(open){
  ACTION_UI.open=!!open;
  const banner=document.getElementById("align-banner");
  const opener=document.getElementById("action-queue-open");
  if(banner) banner.style.display=ACTION_UI.open?"block":"none";
  if(opener) opener.setAttribute("aria-expanded",String(ACTION_UI.open));
}
// Pure: the one-line card summary for a list of queue rows.
function actionCardSummary(actions){
  const running=actions.filter(job=>job.status==="running");
  const queued=actions.filter(job=>job.status==="queued");
  const approval=actions.filter(job=>job.status==="approval_required");
  const wait=queued.length?` · ${queued.length} waiting`:"";
  if(running.length===1){
    const job=running[0];
    const step=job.current||job.phase||"";
    return {tone:"run",busy:true,text:actionLabel(job)+(step?" · "+step:"")+wait};
  }
  if(running.length>1) return {tone:"run",busy:true,text:`${running.length} running${wait}`};
  if(queued.length) return {tone:"run",busy:false,text:`${queued.length} waiting`};
  if(approval.length) return {tone:"warn",busy:false,text:`${approval.length} need approval`};
  return {tone:"idle",busy:false,text:"Idle"};
}
// Running work is only stoppable where the server has an interrupt point:
// the copilot call of an AI job and the AI step of an automatic review.
const AQ_INTERRUPTIBLE=new Set(["ai","auto-review"]);
function actionCancellable(job){
  if(["queued","approval_required"].includes(job.status)) return true;
  return job.status==="running"&&!job.cancel_requested
    &&AQ_INTERRUPTIBLE.has(job.kind);
}
function actionStateText(job){
  if(job.status==="queued") return "Waiting #"+job.queue_position;
  if(job.status==="approval_required") return "Approval required";
  if(job.status==="running"&&job.cancel_requested) return "cancelling";
  return job.status;
}
async function cancelAction(id){
  const job=ACTION_UI.jobs.find(j=>j.id===id);
  const what=job?actionLabel(job):"this action";
  const ask=job?.status==="running"
    ?`Stop "${what}" now? Its work so far is discarded.`
    :`Cancel "${what}"? It will not run.`;
  if(!confirm(ask)) return;
  const r=await fetch("/api/actions/"+encodeURIComponent(id)+"/cancel",{method:"POST",
    headers:{"Content-Type":"application/json"},body:"{}"});
  const data=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(data.error||`cancel failed (${r.status})`);
  await refreshActionQueue();
}
function actionLabel(job){
  if(job.kind==="vm-refresh")
    return "Refresh machine activity"+(job.target?" · "+job.target:"");
  if(job.kind==="vm-cancel") return job.slot||"Cancel machine job";
  if(job.kind==="review-post")
    return (job.mode==="verdict"?"Post verdict":"Post comments")+" · "+(job.task_id||job.slot||"");
  if(job.kind==="auto-review") return job.title||("Automatic review · "+(job.task_id||job.slot||""));
  const labels={"pr-scan":"Scan PRs","review-scan":"Scan reviews","auto-review-scan":"Find HSI reviews",
    align:"Align workspace",pldm:"Submit PLDM test"};
  return (job.kind==="workspace-action"?job.action:labels[job.kind]||job.kind)+" · "+(job.slot||"");
}
// Pure: what made an action fail, without the parts that differ between two failures
// of the same cause (paths, task, workspace and commit names, numbers).
function actionCause(job){
  if(job.status!=="error") return "";
  return String(job.message||"failed").replace(/\S*\/(\S+)/g,"$1")
    .replace(/\b(T-\d+|\w+_\d+|[0-9a-f]{7,40}|\d+)\b/g,"#");
}
// Pure: the rows of the list; failures that share a cause become one group.
function actionGroups(jobs){
  const groups=new Map(), rows=[];
  for(const job of jobs){
    const cause=actionCause(job), held=cause&&groups.get(cause);
    if(held){ held.jobs.push(job); continue; }
    const row={cause,jobs:[job]};
    if(cause) groups.set(cause,row);
    rows.push(row);
  }
  return rows;
}
const ACTION_GROUPS_OPEN=new Set();
const ACTION_BLOCKS={"auto-review":"blocks automatic reviews","review-scan":"reviews are out of date",
  "auto-review-scan":"no new reviews are found","pr-scan":"PRs are out of date"};
function actionGroupHtml(row,item){
  if(row.jobs.length===1) return item(row.jobs[0]);
  const open=ACTION_GROUPS_OPEN.has(row.cause), first=row.jobs[0];
  const effect=[...new Set(row.jobs.map(j=>ACTION_BLOCKS[j.kind]).filter(Boolean))].join(", ");
  return `<button type="button" class="ab-queue-item ab-group" data-aq-group="${esc(row.cause)}" aria-expanded="${open}" title="${esc(first.message||"")}">
      <span>${open?"\u25be":"\u25b8"} ${esc(first.message||"failed")}</span><b class="ab-bad">1 cause, ${row.jobs.length} failures${effect?" \u00b7 "+esc(effect):""}</b></button>`
    +(open?`<div class="ab-group-items">${row.jobs.map(item).join("")}</div>`:"");
}
function renderActionQueue(data){
  const reviewKey=()=>typeof runningReviewTasks==="function"?[...runningReviewTasks()].sort().join():"";
  const reviewsBefore=reviewKey();
  ACTION_UI.jobs=data.actions;
  if(reviewKey()!==reviewsBefore&&typeof render==="function"&&typeof TASKS!=="undefined"&&!hasUnsavedEdit()) render();
  const panel=document.getElementById("action-queue");
  if(!panel) return;
  const active=data.actions.filter(job=>["queued","running"].includes(job.status));
  const opener=document.getElementById("action-queue-open");
  if(opener){
    const sum=actionCardSummary(data.actions);
    opener.hidden=false;
    opener.dataset.tone=sum.tone;
    opener.title=sum.text;
    document.getElementById("aq-summary").textContent=sum.text;
    document.getElementById("aq-spin").style.visibility=sum.busy?"visible":"hidden";
  }
  // Forget cleared ids the store has already pruned; skip on an empty read.
  if(data.actions.length&&[...ACTION_UI.cleared].some(id=>!data.actions.some(job=>job.id===id))){
    ACTION_UI.cleared=new Set([...ACTION_UI.cleared].filter(id=>data.actions.some(job=>job.id===id)));
    saveClearedActions();
  }
  const shown=visibleActions(data.actions);
  const hiddenCount=data.actions.length-shown.length;
  const finishedShown=shown.filter(job=>!AQ_ACTIVE.includes(job.status)).length;
  if(!ACTION_UI.selected||!shown.some(job=>job.id===ACTION_UI.selected))
    ACTION_UI.selected=(active[0]||shown[0])?.id||null;
  const focused=document.activeElement?.closest?.("[data-action-id]")?.dataset.actionId;
  const tools=(finishedShown?`<button type="button" class="ab-link" data-aq-clear title="Hide finished and failed actions from this view">Clear finished</button>`:"")
    +(hiddenCount?`<button type="button" class="ab-link" data-aq-restore>Show ${hiddenCount} cleared</button>`:"");
  panel.innerHTML=`<div class="ab-queue-count"><span role="status">${active.filter(job=>job.status==="running").length} running · ${active.filter(job=>job.status==="queued").length} waiting</span>${tools}</div>`
    +(shown.length?"":`<div class="ab-queue-empty">No actions in view.</div>`)
    +actionGroups(shown).map(row=>actionGroupHtml(row,job=>`<button type="button" class="ab-queue-item${job.id===ACTION_UI.selected?" selected":""}"
      data-action-id="${esc(job.id)}" aria-pressed="${job.id===ACTION_UI.selected}">
      <span>${esc(actionLabel(job))}</span><b class="${job.status==="error"?"ab-bad":job.status==="cancelled"?"ab-muted":""}">${esc(actionStateText(job))}</b></button>`)).join("");
  if(focused) [...panel.querySelectorAll("[data-action-id]")].find(button=>button.dataset.actionId===focused)?.focus();
  const selected=shown.find(job=>job.id===ACTION_UI.selected);
  if(selected&&!ACTION_UI.dismissed) renderAlign(selected);
  else if(!selected){
    const spin=document.getElementById("align-spin"), title=document.getElementById("align-title"), body=document.getElementById("align-body");
    if(spin) spin.style.display="none";
    if(title) title.textContent="Action queue";
    if(body) body.innerHTML="";
  }
}
async function refreshActionQueue(){
  if(ACTION_UI.refreshing) return;
  ACTION_UI.refreshing=true;
  try{
    const response=await fetch("/api/actions",{cache:"no-store"});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error||`request failed (${response.status})`);
    if(data.error) throw new Error(data.error);
    const finished=data.actions.filter(job=>!["queued","running"].includes(job.status)
      &&ACTION_UI.jobs.some(previous=>previous.id===job.id&&["queued","running"].includes(previous.status)));
    for(const job of finished) await refreshActionResult(job);
    renderActionQueue(data);
  }catch(error){
    const panel=document.getElementById("action-queue");
    if(panel) panel.textContent="Action queue unavailable: "+error.message;
    const opener=document.getElementById("action-queue-open");
    if(opener){ opener.hidden=false; opener.dataset.tone="warn";
      document.getElementById("aq-summary").textContent="Unavailable"; }
  }finally{ ACTION_UI.refreshing=false; }
}
async function refreshActionResult(job){
  if(job.kind==="workspace-action"||job.kind==="align"){
    await wsReload();
  }else if(["review-scan","review-post","auto-review","auto-review-scan"].includes(job.kind)){
    const response=await fetch("/api/tasks",{cache:"no-store"});
    if(!response.ok) throw new Error("Action finished, but tasks could not be refreshed");
    const data=await response.json();
    TASKS=data.tasks;
    if(data.workspaces) WORKSPACES=data.workspaces;
    buildFilters(); render();
  }else if(job.kind==="pr-scan"){
    const response=await fetch("/api/prs",{cache:"no-store"});
    if(response.ok){ PRS=await response.json(); renderPrs(); }
  }else if(job.kind==="vm-refresh"||job.kind==="vm-cancel"){
    const response=await fetch("/api/vm-jobs",{cache:"no-store"});
    if(response.ok){ vmAdoptPayload(await response.json()); renderVmlog(); }
  }
  buildSections();
}
function renderAlign(job){
  const body=document.getElementById("align-body");
  if(job.status==="cancelled"){
    const spin=document.getElementById("align-spin"), title=document.getElementById("align-title");
    if(!body) return;
    spin.style.display="none";
    title.innerHTML=`<span class="ab-muted">Cancelled · ${esc(actionLabel(job))}</span>`;
    body.innerHTML=job.message?`<div class="ab-msg">${esc(job.message)}</div>`:"";
    return;
  }
  renderAlignDetail(job);
  if(!body) return;
  if(job.status==="running"&&job.cancel_requested)
    document.getElementById("align-title").textContent=`Cancelling · ${actionLabel(job)}`;
  else if(actionCancellable(job))
    body.insertAdjacentHTML("beforeend",`<div class="ab-cancel"><button type="button" class="btn"
      data-aq-cancel="${esc(job.id)}">${job.status==="running"?"Stop":"Cancel"}</button></div>`);
}
function renderAlignDetail(job){
  const banner=document.getElementById("align-banner");
  const spin=document.getElementById("align-spin");
  const title=document.getElementById("align-title");
  const body=document.getElementById("align-body");
  if(!banner) return;
  const running=job.status==="running";
  if(job.status==="queued"){
    spin.style.display="none";
    title.textContent=`Waiting${job.queue_position?" #"+job.queue_position:""} · ${actionLabel(job)}`;
    body.textContent=job.waiting_reason
      ?`${job.waiting_reason}. Independent actions may run first.`
      :"Queued. This action will start when its resources and an execution slot are available.";
    return;
  }
  const reset=job.kind==="reset";
  const prScan=job.kind==="pr-scan";
  const sync=job.kind==="sync";
  const revScan=job.kind==="review-scan";
  if(job.kind==="vm-refresh"||job.kind==="pldm"||job.kind==="review-post"){
    spin.style.display=running?"inline-block":"none";
    title.textContent=`${actionLabel(job)} · ${running?(job.current||job.phase||"starting"):job.status}`;
    body.innerHTML=(job.repos||[]).map(alignRepoRow).join("")
      +(job.message?`<div class="ab-msg${job.status==="error"?" ab-bad":""}">${esc(job.message)}</div>`:"");
    return;
  }
  if(job.kind==="workspace-action"){
    spin.style.display=running?"inline-block":"none";
    const steps=job.steps||[];
    const cur=steps.length?steps[steps.length-1]:null;
    const count=s=>s&&s.total?` (${s.done||0}/${s.total})`:"";
    const state=job.status==="approval_required"?"approval required":job.status;
    title.textContent=`${job.action} · ${job.slot} · `
      +(running?(cur?cur.label+count(cur):"starting…"):state);
    const review=job.status==="approval_required"
      ?`<button type="button" class="btn" data-workspace-approval="${esc(job.id)}">${job.action==="sync"?"Force sync":"Review confirmation"}</button>`:"";
    const stashes=(job.stashes||[]).length
      ?`<details class="ab-errs"><summary>Saved changes (${job.stashes.length} stashes)</summary>
        <p>Restore the original branch, then apply the stash with <code>git stash apply --index &lt;stash-id&gt;</code>.</p>
        <ul>${job.stashes.map(s=>`<li><code>${esc(s.path)}</code> · ${esc(s.branch||"detached HEAD")}
          · <code>${esc(s.oid)}</code></li>`).join("")}</ul></details>`:"";
    const warnings=(job.warnings||[]).map(w=>`<div class="ab-msg ab-bad">${esc(w)}</div>`).join("");
    body.innerHTML=warnings+steps.map(wsStepRow).join("")
      +(running?"":(job.repos||[]).map(alignRepoRow).join(""))
      +(job.message?`<div class="ab-msg">${esc(wsErrorSummary(job.message))}</div>`:"")+review+stashes;
    return;
  }
  spin.style.display=running?"inline-block":"none";
  if(running){
    const prog=job.total?` (${job.repos.length}/${job.total})`:"";
    if(prScan){
      title.textContent=`Scanning PRs${prog}`+(job.current?" · "+job.current:"");
    }else if(revScan){
      const rp=job.total?` (${job.scanned||0}/${job.total})`:"";
      title.textContent=`Scanning reviews${rp}`+(job.current?" · "+esc(job.current):"");
    }else if(sync){
      title.textContent=`Syncing ${esc(job.slot)}${prog}${job.current?" · "+esc(job.current):""}`;
    }else{
      const verb=reset?"Resetting":"Aligning";
      title.textContent=`${verb} ${esc(job.slot)}${prog}${job.current?" · "+esc(job.current):""}`;
    }
  }else if(job.status==="error"){
    const what=prScan?"PR scan":(revScan?"Review scan":(sync?"Sync":(reset?"Reset":"Alignment")));
    title.innerHTML=`<span class="ab-bad">✕ ${what} failed</span>`;
  }else{
    const done=prScan?`✓ Probed ${job.repos.length} PRs`
      :(revScan?`✓ Checked ${job.total||job.scanned||0} review PR(s)`
      :(sync?`✓ ${esc(job.slot)} synced`
      :(reset?`✓ ${esc(job.slot)} reset to main`:`✓ Aligned ${esc(job.slot)}`)));
    title.innerHTML=`<span class="ab-ok">${done}</span>`;
  }
  const rows=(job.repos||[]).map(alignRepoRow).join("");
  const msg=job.message?`<div class="ab-msg">${esc(job.message)}</div>`:"";
  const output=job.output?`<pre class="ab-out">${esc(job.output)}</pre>`:"";
  body.innerHTML=rows+msg+output;
  if(running) body.scrollTop=body.scrollHeight;
}
async function pollAlign(jobId,label){
  ACTION_UI.selected=jobId;
  ACTION_UI.dismissed=false;
  document.getElementById("align-spin").style.display="inline-block";
  document.getElementById("align-title").textContent=label||"Aligning workspace…";
  document.getElementById("align-body").innerHTML="";
  let done=false, last=null;
  while(!done){
    try{
      const r=await fetch("/api/align/"+encodeURIComponent(jobId),{cache:"no-store"});
      if(!r.ok){ document.getElementById("align-title").textContent="Alignment status unavailable"; return null; }
      last=await r.json();
      if(ACTION_UI.selected===jobId&&!ACTION_UI.dismissed) renderAlign(last);
      done=!["queued","running"].includes(last.status);
    }catch(err){ document.getElementById("align-title").textContent="Network error during alignment"; return null; }
    if(!done) await new Promise(res=>setTimeout(res,900));
  }
  return last;
}
document.addEventListener("click",e=>{
  const approvalId=e.target?.closest?.("[data-workspace-approval]")?.dataset.workspaceApproval;
  if(approvalId) wsReviewApproval(approvalId).catch(error=>alert(error.message));
  const cancelId=e.target?.closest?.("[data-aq-cancel]")?.dataset.aqCancel;
  if(cancelId){ cancelAction(cancelId).catch(error=>alert(error.message)); return; }
  // Re-rendering detaches the clicked button, so stop before the outside-click check.
  const cause=e.target?.closest?.("[data-aq-group]")?.dataset.aqGroup;
  if(cause){
    if(!ACTION_GROUPS_OPEN.delete(cause)) ACTION_GROUPS_OPEN.add(cause);
    renderActionQueue({actions:ACTION_UI.jobs}); return;
  }
  if(e.target?.closest?.("[data-aq-clear]")){ clearFinishedActions(); return; }
  if(e.target?.closest?.("[data-aq-restore]")){ restoreClearedActions(); return; }
  const actionId=e.target?.closest?.("[data-action-id]")?.dataset.actionId;
  if(actionId){
    ACTION_UI.selected=actionId;
    ACTION_UI.dismissed=false;
    renderActionQueue({actions:ACTION_UI.jobs});
    const job=ACTION_UI.jobs.find(job=>job.id===actionId);
    if(job) renderAlign(job);
  }
  if(e.target?.closest?.("#action-queue-open")){
    ACTION_UI.dismissed=false;
    setActionsOpen(!ACTION_UI.open);
    if(ACTION_UI.open) refreshActionQueue();
    return;
  }
  if(ACTION_UI.open&&!e.target?.closest?.("#aq-anchor")) setActionsOpen(false);
  if(e.target && e.target.id==="align-toggle"){
    const body=document.getElementById("align-body");
    body.hidden=!body.hidden;
    const queue=document.getElementById("action-queue");
    if(queue) queue.hidden=body.hidden;
    e.target.setAttribute("aria-expanded",String(!body.hidden));
    e.target.textContent=body.hidden?"Expand":"Collapse";
  }
  if(e.target && e.target.id==="align-close") setActionsOpen(false);
});
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&ACTION_UI.open){
    setActionsOpen(false);
    document.getElementById("action-queue-open")?.focus();
  }
});

function feature(t){
  let d=(t.description||"").trim();
  let f = d ? d.split(". ")[0] : (t.title||"").replace(/^Review:\s*/i,"");
  f=f.replace(/\s+/g," ").trim();
  return f.length>90 ? f.slice(0,89)+"…" : f;
}

// ---- build filter dropdowns ----
function uniq(arr){ return [...new Set(arr)]; }
const DD_GROUPS = ["status","category","priority","complexity","workspace"];
function ddItem(container, value, label, group){
  const lab=document.createElement("label"); lab.className="dd-opt";
  lab.innerHTML=`<input type="checkbox" data-group="${group}" value="${esc(value)}"> ${esc(label)}`;
  const cb=lab.querySelector("input");
  cb.addEventListener("change",()=>{ updateDdLabel(group); render(); });
  container.appendChild(lab);
}
function updateDdLabel(group){
  const dd=document.getElementById("dd-"+group); if(!dd) return;
  const btn=dd.querySelector(".dd-btn"); const lbl=btn.querySelector(".dd-label");
  const vals=checkedVals(group);
  btn.classList.toggle("has-sel", vals.length>0);
  lbl.textContent = vals.length===0 ? "All" : (vals.length===1 ? vals[0] : vals.length+" selected");
}
function buildFilters(){
  // The options are rebuilt after every save; what was picked stays picked.
  const keep=new Map(DD_GROUPS.map(g=>[g,new Set(checkedVals(g))]));
  DD_GROUPS.forEach(g=>{ const el=document.getElementById("f-"+g); if(el) el.innerHTML=""; });
  const tasks=workTasks();
  STATUS_ORDER.filter(s=>tasks.some(t=>t.status===s))
    .forEach(s=>ddItem(document.getElementById("f-status"),s,s,"status"));
  uniq(tasks.map(t=>t.category)).sort()
    .forEach(c=>ddItem(document.getElementById("f-category"),c,c,"category"));
  PRI_ORDER.filter(p=>tasks.some(t=>t.priority===p))
    .forEach(p=>ddItem(document.getElementById("f-priority"),p,p,"priority"));
  CPX_ORDER.filter(c=>tasks.some(t=>t.complexity===c))
    .forEach(c=>ddItem(document.getElementById("f-complexity"),c,c,"complexity"));
  uniq(tasks.map(t=>t.workspace).filter(Boolean)).sort()
    .forEach(w=>ddItem(document.getElementById("f-workspace"),w,w,"workspace"));
  keep.forEach((vals,g)=>document.querySelectorAll(`input[data-group="${g}"]`)
    .forEach(cb=>{ if(vals.has(cb.value)) cb.checked=true; }));
  DD_GROUPS.forEach(updateDdLabel);
  buildReviewFilters();
}

function checkedVals(group){
  return [...document.querySelectorAll(`input[data-group="${group}"]:checked`)].map(c=>c.value);
}

// ---- dropdown open/close ----
document.querySelectorAll(".dd").forEach(dd=>{
  dd.querySelector(".dd-btn").addEventListener("click",e=>{
    e.stopPropagation();
    const wasOpen=dd.classList.contains("open");
    document.querySelectorAll(".dd.open").forEach(o=>o.classList.remove("open"));
    if(!wasOpen) dd.classList.add("open");
  });
  dd.querySelector(".dd-panel").addEventListener("click",e=>e.stopPropagation());
});
document.addEventListener("click",()=>document.querySelectorAll(".dd.open").forEach(o=>o.classList.remove("open")));

// ---- multi-select filter dropdowns (portal standard) ----
// Every filter is multi-choice: mark a filter <select> with `data-filter` and it is
// upgraded automatically (at startup and whenever it is rendered later). The first
// option with value "" is the empty-state label ("All", "Any status"). Read the
// picks with msVals(sel) and match with msHas/msAny (OR within a field, empty = all).
// The <select> stays as the hidden, `multiple` state holder, so code that rebuilds
// its options or resets it with `.value=""` keeps working and `change` still fires.
// Sort pickers and editor fields are single-value by nature and stay plain selects.
function msVals(sel){
  if(typeof sel==="string") sel=document.getElementById(sel);
  if(!sel) return [];
  msLabel(sel);
  return [...sel.selectedOptions].map(o=>o.value).filter(v=>v!=="");
}
function msHas(vals, v){ return !vals.length || vals.includes(v); }
function msAny(vals, arr){ return !vals.length || vals.some(v=>(arr||[]).includes(v)); }
function msLabel(sel){
  const dd=sel._msDD; if(!dd) return;
  const on=[...sel.options].filter(o=>o.value!=="" && o.selected);
  const btn=dd.querySelector(".dd-btn");
  btn.classList.toggle("has-sel", on.length>0);
  btn.querySelector(".dd-label").textContent =
    !on.length ? sel._msAll : (on.length===1 ? on[0].textContent : on.length+" selected");
  btn.title = on.length ? on.map(o=>o.textContent).join(", ") : (sel.title||"");
}
function msPanel(sel){
  const panel=sel._msDD.querySelector(".dd-panel");
  const opts=[...sel.options].filter(o=>o.value!=="");
  const any=opts.some(o=>o.selected);
  panel.innerHTML = opts.length
    ? opts.map(o=>`<label class="dd-opt"><input type="checkbox" data-i="${o.index}"${o.selected?" checked":""}> ${esc(o.textContent)}</label>`).join("")
      +(any?'<button type="button" class="dd-clear">Clear</button>':"")
    : '<div class="dd-opt muted">No values</div>';
}
function msEnhance(sel){
  if(!sel || sel._msDD) return;
  const first=sel.options[0];
  sel._msAll = first && first.value==="" ? first.textContent : "All";
  sel.multiple=true;
  if(first && first.value==="") first.selected=false;
  sel.style.display="none";
  const dd=document.createElement("div"); dd.className="dd ms";
  dd.innerHTML='<button type="button" class="dd-btn"><span class="dd-label"></span><span class="dd-caret">\u25be</span></button><div class="dd-panel"></div>';
  sel.after(dd); sel._msDD=dd;
  const panel=dd.querySelector(".dd-panel");
  const fire=()=>{ msLabel(sel); sel.dispatchEvent(new Event("change")); };
  dd.querySelector(".dd-btn").addEventListener("click",e=>{
    e.stopPropagation();
    const was=dd.classList.contains("open");
    document.querySelectorAll(".dd.open").forEach(o=>o.classList.remove("open"));
    if(!was){ msPanel(sel); dd.classList.add("open"); }
  });
  panel.addEventListener("click",e=>{
    e.stopPropagation();
    if(!e.target.classList.contains("dd-clear")) return;
    [...sel.options].forEach(o=>{ o.selected=false; });
    msPanel(sel); fire();
  });
  panel.addEventListener("change",e=>{
    const cb=e.target; if(cb.dataset.i==null) return;
    sel.options[+cb.dataset.i].selected=cb.checked;
    if(sel.options[0] && sel.options[0].value==="") sel.options[0].selected=false;
    const any=[...sel.options].some(o=>o.value!=="" && o.selected), clr=panel.querySelector(".dd-clear");
    if(any && !clr) panel.insertAdjacentHTML("beforeend",'<button type="button" class="dd-clear">Clear</button>');
    if(!any && clr) clr.remove();
    fire();
  });
  new MutationObserver(()=>{ if(dd.classList.contains("open")) msPanel(sel); msLabel(sel); })
    .observe(sel,{childList:true});
  msLabel(sel);
}
function msAuto(root){
  (root||document).querySelectorAll("select[data-filter]").forEach(msEnhance);
}
new MutationObserver(muts=>{
  for(const m of muts) for(const n of m.addedNodes){
    if(n.nodeType!==1) continue;
    if(n.matches("select[data-filter]")) msEnhance(n); else msAuto(n);
  }
}).observe(document.documentElement,{childList:true,subtree:true});

// ---- filtering ----
function applyFilters(){
  const q=document.getElementById("q").value.trim().toLowerCase();
  const st=checkedVals("status"), cat=checkedVals("category"), pri=checkedVals("priority");
  const cpx=checkedVals("complexity"), ws=checkedVals("workspace");
  const openOnly=document.getElementById("o-hidedone").checked;
  const needJira=document.getElementById("o-jira").checked;
  const needWs=document.getElementById("o-ws").checked;

  return workTasks().filter(t=>{
    if(openOnly && (t.status==="done"||t.status==="cancelled")) return false;
    if(st.length && !st.includes(t.status)) return false;
    if(cat.length && !cat.includes(t.category)) return false;
    if(pri.length && !pri.includes(t.priority)) return false;
    if(cpx.length && !cpx.includes(t.complexity)) return false;
    if(ws.length && !ws.includes(t.workspace)) return false;
    if(needJira && !t.jira) return false;
    if(needWs && !t.workspace) return false;
    if(q){
      const hay=[t.id,t.title,t.description,t.context,t.jira,t.workspace,
                 (t.notes||[]).join(" ")]
                 .join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
}

function sortTasks(arr){
  const {key,dir}=sortState;
  const cp=[...arr];
  cp.sort((a,b)=>{
    let va=sortVal(a,key), vb=sortVal(b,key);
    let c = (va<vb?-1:va>vb?1:0);
    if(c===0 && key!=="id") c = (a.id<b.id?-1:a.id>b.id?1:0);  // stable tiebreak
    return c*dir;
  });
  return cp;
}

// ---- rendering ----
function cellFor(t,key){
  switch(key){
    case "id": return `<td class="id">${esc(t.id)}</td>`;
    case "title": return `<td class="title-cell"><div class="title-line">`+
      `<button class="task-toggle" aria-expanded="false" title="Expand task details">\u25b8</button>`+
      `<span class="title-text">${esc(t.title)}</span></div></td>`;
    case "category": return `<td><span class="cat">${esc(t.category)}</span></td>`;
    case "priority": return `<td><span class="badge p-${esc(t.priority)}">${esc(t.priority)}</span></td>`;
    case "status": return `<td><span class="badge s-${esc(t.status)}">${esc(t.status)}</span></td>`;
    case "complexity": return `<td>${esc(t.complexity||"—")}</td>`;
    case "cost": return `<td>${t.cost_hours!=null?t.cost_hours+"h":"—"}</td>`;
    case "jira": return `<td>${t.jira?`<a href="${JIRA_BASE+encodeURIComponent(t.jira)}" target="_blank" onclick="event.stopPropagation()">${esc(t.jira)}</a>`:"—"}</td>`;
    case "workspace": return `<td>${esc(t.workspace||"—")}</td>`;
    case "age": { const n=daysSince(t.created); return `<td>${n==null?"—":n+"d"}</td>`; }
    case "worked": return `<td>${esc(workedLabel(t))}</td>`;
  }
  return "<td></td>";
}

function selOpts(values, current){
  return values.map(v=>`<option value="${esc(v)}" ${v===current?"selected":""}>${esc(v)}</option>`).join("");
}

function editorHtml(t){
  if(!SERVED) return `<div class="ro-note">Read-only. Run <code>portal.py serve</code> and open the served page to edit.</div>`;
  const p=prs(t), review=isReviewTask(t);
  const reviewRow = (review && p.length) ? `<div class="fields">
      <label>Review status<select class="e-review-status"><option value="">— set on all PRs —</option>${selOpts(RV_SETTABLE,"")}</select></label>
      <span class="hint">Applies to all ${p.length} PR${p.length>1?"s":""}; task status is re-derived.</span>
    </div>` : "";
  return `<div class="editor" data-id="${esc(t.id)}">
    <div class="fields">
      <label>Status<select class="e-status">${selOpts(STATUS_ORDER,t.status)}</select></label>
      <label>Priority<select class="e-priority">${selOpts(PRI_ORDER,t.priority)}</select></label>
      ${review?"":`<label>Category<select class="e-category">${selOpts(CATEGORIES.filter(c=>c!=="code-review"),t.category)}</select></label>
      <label>Complexity<select class="e-complexity"><option value="">—</option>${selOpts(CPX_ORDER,t.complexity||"")}</select></label>
      <label>Est (h)<input type="number" step="0.5" class="e-cost" value="${t.cost_hours!=null?t.cost_hours:""}" style="min-width:90px"></label>`}
      <label>Workspace<input class="e-workspace" type="text" list="task-workspace-${esc(t.id)}" value="${esc(t.workspace||"")}">
        <datalist id="task-workspace-${esc(t.id)}">${
        wsRoster().filter(s=>s.slot===t.workspace||wsTaskAllows(s,t)).map(s=>
          `<option value="${esc(s.slot)}">${esc(s.label||s.slot)} · ${esc(wsPurposeLabel(s))}</option>`).join("")
      }</datalist></label>
    </div>
    ${reviewRow}
    <div class="fields">
      <label style="flex:1">Add note<textarea class="e-note" placeholder="Optional note to append…"></textarea></label>
    </div>
    <div class="actions">
      <button class="primary e-save">Save changes</button>
      <span class="msg"></span>
    </div>
  </div>`;
}

function reviewDraftsHtml(t){
  const drafts=reviewDraftList(t);
  if(!drafts.length) return "";
  const link=(d,label)=>SERVED
    ?`<a class="btn review-draft-link" href="/review-drafts/${encodeURIComponent(t.id)}/${encodeURIComponent(d.id)}" target="_blank" rel="noopener">${label}</a>`
    :`<span>${label} (open the served portal to read)</span>`;
  const heads=d=>d.heads.map(h=>`${esc(prLabel(h))} <code>${esc(h.head_sha||"")}</code>`).join(", ");
  const row=(d,label)=>`${link(d,label)} <small>${d.legacy?"Per-PR draft · ":d.kind==="combined"?"Combined from per-PR drafts · ":""}${d.pass&&d.pass.of>1?esc(reviewPassTitle(d.pass))+" · ":""}Saved ${esc(formatPortalDate(d.updated_at))} · ${heads(d)}</small>`;
  // Every registered report is a review pass (d.pass, from tm.py); the rest are
  // drafts from before passes were told apart.
  const passes=drafts.filter(d=>d.pass), rest=drafts.slice(1).filter(d=>!d.pass);
  const name=d=>SERVED
    ?`<a class="rv-pass-n" href="/review-drafts/${encodeURIComponent(t.id)}/${encodeURIComponent(d.id)}" target="_blank" rel="noopener">Pass ${d.pass.n}</a>`
    :`<b class="rv-pass-n">Pass ${d.pass.n}</b>`;
  const told=d=>d.instructions?`<div class="rv-pass-told"><b>Your instructions:</b> <span>${esc(d.instructions)}</span></div>`:"";
  return `<div class="review-drafts">${row(drafts[0],"Open review draft")}${passes.length>1?"":told(drafts[0])}${reviewImpactWhy(t)}`+
    (passes.length>1?`<div class="rv-passes"><b>Review passes</b> <small>${passes.length}, newest first</small><ul class="rv-pass-list">`+
      passes.map(d=>`<li>${name(d)} <span class="badge rv-kind rv-kind-${esc(d.pass.kind)}">${esc(d.pass.kind)}</span> `+
        `<small>${esc(formatPortalDate(d.updated_at))} · ${esc(d.pass.why)} · ${heads(d)}</small>${reviewFindingsHtml(d)}${told(d)}</li>`).join("")+`</ul></div>`:"")+
    (rest.length?`<details><summary>Earlier drafts (${rest.length})</summary><ul>`+
      rest.map(d=>`<li>${row(d,"Open earlier draft")}</li>`).join("")+`</ul></details>`:"")+`</div>`;
}

// Registered drafts plus legacy per-PR ones, newest first.
function reviewDraftList(t){
  return [
    ...(t.review_drafts||[]).map(d=>({...d,heads:d.heads||[]})),
    ...prs(t).flatMap(r=>(r.drafts||[]).map(d=>({...d,legacy:true,
      heads:[{repo:r.repo,pr_number:r.pr_number,head_sha:d.head_sha}]}))),
  ].sort((a,b)=>(b.updated_at||"").localeCompare(a.updated_at||""));
}
function prLabel(h){ return `${h.repo||"?"}#${h.pr_number??"?"}`; }
function reviewPassTitle(pass){ return `Pass ${pass.n} of ${pass.of} · ${pass.kind}: ${pass.why}`; }
// What a review pass found and what was already posted from it. Only a draft
// with a findings file (written by pr-review beside the report) can be posted.
const RV_SEVERITIES=["blocker","suggestion","nit","question","praise"];
const RV_VERDICTS=["approve","comment","request-changes"];
const RV_EVENT_VERDICT={APPROVE:"approve",COMMENT:"comment",REQUEST_CHANGES:"request-changes"};
function reviewCountsHtml(draft){
  const counts=(draft.findings||{}).counts||{};
  return RV_SEVERITIES.filter(s=>counts[s])
    .map(s=>`<span class="rv-sev rv-sev-${s}">${counts[s]} ${s}</span>`).join(" ")||'<span class="muted">no findings</span>';
}
function reviewVerdicts(draft){
  return [...new Set(Object.values(((draft||{}).findings||{}).verdicts||{}))];
}
function reviewVerdictsHtml(verdicts){
  return verdicts.map(v=>`<b class="rv-verdict rv-verdict-${esc(v)}">${esc(v)}</b>`).join(" ");
}
// The last post per PR, as the verdicts they carried.
function reviewPosted(draft){
  const last={};
  (draft.posts||[]).forEach(post=>{ last[post.pr_url]=post; });
  const posts=Object.values(last);
  return {posts,verdicts:[...new Set(posts.map(post=>RV_EVENT_VERDICT[post.event]||post.event))],
    title:posts.map(post=>`${prLabel((draft.heads||[]).find(h=>h.pr_url===post.pr_url)||{})}: ${RV_EVENT_VERDICT[post.event]||post.event}, ${formatPortalDate(post.at)}${post.stale?" (head had moved)":""}`).join("\n")};
}
// Per PR of the review, in the order the row lists them: the newest verdict on it, the
// pass that gave it, and the last post that reached GitHub. A PR no pass covered has no
// verdict; "approve" for the reviewed PRs must never read as an approval of that one.
function reviewPrVerdicts(t){
  const drafts=reviewDraftList(t), newest=drafts[0];
  return prs(t).map(r=>{
    const given=drafts.find(d=>((d.findings||{}).verdicts||{})[r.pr_url]);
    const posts=d=>(d.posts||[]).filter(post=>post.pr_url===r.pr_url);
    const from=drafts.find(d=>posts(d).length), list=from?posts(from):[], post=list[list.length-1];
    return {pr:r,label:prLabel(r),verdict:given?given.findings.verdicts[r.pr_url]:"",draft:given||null,
      older:!!given&&given!==newest,post:post||null,postDraft:from||null,postCurrent:!!post&&from===given};
  });
}
function reviewPassName(draft){ return draft&&draft.pass?`pass ${draft.pass.n}`:"an earlier review"; }
function reviewPrVerdictHtml(v){
  if(!v.verdict) return `<span class="rv-unreviewed" title="${esc(`${v.label}: no review pass covered this PR.`)}">${v.pr.merged||v.pr.closed?"—":"not reviewed"}</span>`;
  return reviewVerdictsHtml([v.verdict])+(v.older?` <small class="muted" title="The newest pass did not cover this PR.">${esc(reviewPassName(v.draft))}</small>`:"");
}
function reviewPrPostHtml(v){
  if(!v.post) return v.verdict?'<span class="muted">not posted</span>':"";
  const event=RV_EVENT_VERDICT[v.post.event]||v.post.event;
  const when=`${v.label}: ${event}, ${formatPortalDate(v.post.at)}${v.post.stale?" (head had moved)":""}`;
  if(v.postCurrent) return `<span class="rv-posted" title="${esc(when)}">✓ posted${event===v.verdict?"":" "+esc(event)}</span>`;
  return `<span class="rv-posted-old" title="${esc(`Posted from ${reviewPassName(v.postDraft)}; the newest verdict is not posted.\n${when}`)}">on GitHub: ${esc(event)}</span>`;
}
function reviewPostedHtml(draft){
  const {posts,verdicts,title}=reviewPosted(draft), of=Object.keys((draft.findings||{}).verdicts||{}).length;
  return posts.length?`<span class="rv-posted" title="${esc(title)}">✓ posted ${esc(verdicts.join(", "))}${posts.length<of?` (${posts.length} of ${of} PRs)`:""}</span>`:"";
}
// What a pass recommends: one verdict when its PRs agree, else each PR with its own.
function reviewRecommendsHtml(draft){
  const verdicts=reviewVerdicts(draft), per=Object.entries((draft.findings||{}).verdicts||{});
  if(verdicts.length<2) return reviewVerdictsHtml(verdicts)+(per.length>1?` <small class="muted">(all ${per.length} PRs it covered)</small>`:"");
  return per.map(([url,v])=>`<span class="rv-pr-verdict">${esc(prLabel((draft.heads||[]).find(h=>h.pr_url===url)||{}))} ${reviewVerdictsHtml([v])}</span>`).join(" ");
}
function reviewFindingsHtml(draft){
  if(!draft||!draft.findings) return "";
  const verdicts=reviewVerdicts(draft), posted=reviewPostedHtml(draft);
  return `<div class="rv-findings">${reviewCountsHtml(draft)}`
    +(verdicts.length?` <span class="muted">· recommends</span> ${reviewRecommendsHtml(draft)}`:"")
    +(posted?" · "+posted:"")+`</div>`;
}
// Impact: pr-review's assessment, per PR, of how much the change can affect overall
// project functionality (1-5 with a reason). A feature takes its highest PR score;
// Settings > Reviews map it to the attention it suggests.
const RV_IMPACT_LABELS=["","None","Low","Moderate","High","Critical"];
const RV_ATTN_LEVELS={full:"Review every line",skim:"Skim",trust:"Post as is",none:"Not assessed"};
function reviewImpact(t){
  const draft=reviewDraftList(t)[0], per=(draft&&draft.findings&&draft.findings.impact)||{};
  const list=Object.entries(per).map(([url,i])=>({...i,
    label:prLabel((draft.heads||[]).find(h=>h.pr_url===url)||{})}));
  if(!list.length) return {score:0,level:"none",prs:[]};
  const score=Math.max(...list.map(i=>i.score));
  const cfg=((BOOT.settings||{}).settings||{}).reviews||{};
  const full=cfg.impact_full_from||4, skim=cfg.impact_skim_from||3;
  return {score,level:score>=full?"full":score>=skim?"skim":"trust",prs:list};
}
function reviewImpactBadge(i){
  return `<span class="badge rv-impact rv-impact-${i.score}">${i.score}/5 ${RV_IMPACT_LABELS[i.score]||""}</span>`;
}
function reviewImpactWhy(t){
  const i=reviewImpact(t);
  if(!i.score) return "";
  return `<div class="rv-impact-why"><b>Impact</b> ${reviewImpactBadge(i)} <span class="rv-attn rv-attn-${i.level}">${RV_ATTN_LEVELS[i.level]}</span><ul>`
    +i.prs.map(p=>`<li>${esc(p.label)}: ${p.score}/5 ${RV_IMPACT_LABELS[p.score]||""}. ${esc(p.reason)}</li>`).join("")+`</ul></div>`;
}

function detailRow(t,ncols){
  const p=prs(t);
  const autoBtn=reviewNowButton(t);
  const judged=isReviewTask(t)&&reviewDraftList(t).some(d=>reviewVerdicts(d).length)
    ?new Map(reviewPrVerdicts(t).map(v=>[v.pr,v])):new Map();
  const prHtml = p.length ? `<div><h4>Pull Requests <span class="badge rv-${esc(consolidateReviewStatus(p))}">overall: ${esc(consolidateReviewStatus(p))}</span>${autoBtn}</h4><div class="pr-list">`+
    p.map(r=>`<div class="pr"><a href="${esc(r.pr_url)}" target="_blank">${esc(r.repo)}#${esc(r.pr_number)}</a> `+
      `by ${esc(r.author||"?")} · <code>${esc(r.branch||"?")}</code> · ${r.files_changed||0} files `+
      `+${r.additions||0}/-${r.deletions||0} · <b>${esc(r.review_status||"")}</b>${r.merged?" · merged":""}${judged.has(r)?` · my review: ${reviewPrVerdictHtml(judged.get(r))} ${reviewPrPostHtml(judged.get(r))}`:""}</div>`).join("")+
    `</div>${reviewHandledLine(t)}${reviewWorkspaceLine(t)}${autoReviewLine(t)}${reviewInstructionsLine(t)}${reviewUpdatesHtml(t)}${reviewDraftsHtml(t)}${reviewFeedbackHtml(t)}${relatedPrsHtml(t)}</div>` : "";
  // Notes and the editor fold into collapsed disclosures so the expanded row
  // leads with the description, metadata and (for reviews) the PR list.
  const notesHtml=(t.notes||[]).length?`<details class="task-notes"><summary>Notes <span class="muted">(${t.notes.length})</span></summary><ul class="notes">`+
    t.notes.map(n=>`<li>${esc(n)}</li>`).join("")+`</ul></details>`:"";
  const editHtml=SERVED
    ?`<details class="task-edit-wrap"><summary>${isReviewTask(t)?"Edit review":"Edit task"}</summary>${editorHtml(t)}</details>`
    :editorHtml(t);
  return `<tr class="detail"><td colspan="${ncols}"><div class="detail-box">`+
    (t.description?`<div><h4>Description</h4>${esc(t.description)}</div>`
                  :`<div class="feature">${esc(feature(t))}</div>`)+
    `<div class="kv">`+
      (t.context?`<span><b>Context:</b> ${esc(t.context)}</span>`:"")+
      `<span><b>Created:</b> ${esc(formatPortalDate(t.created))}</span>`+
      `<span><b>Updated:</b> ${esc(formatPortalDate(t.updated))}</span>`+
      (t.due?`<span><b>Due:</b> ${esc(formatPortalDate(t.due))}</span>`:"")+
      (t.completed?`<span><b>Completed:</b> ${esc(formatPortalDate(t.completed))}</span>`:"")+
      (t.jira?`<span><b>Jira:</b> <a href="${JIRA_BASE+encodeURIComponent(t.jira)}" target="_blank" rel="noopener">${esc(t.jira)}</a></span>`:"")+
      (t.cost_hours!=null?`<span><b>Est:</b> ${t.cost_hours}h</span>`:"")+
      (t.workspace?`<span><b>WS:</b> ${esc(t.workspace)}</span>`:"")+
      `<span><b>Worked:</b> ${esc(workedLabel(t))}</span>`+
    `</div>`+ prHtml + notesHtml + editHtml +
    `</div></td></tr>`;
}

function wireEditor(detEl,t){
  const ed=detEl.querySelector(".editor"); if(!ed) return;
  const btn=ed.querySelector(".e-save"); const msg=ed.querySelector(".msg");
  btn.addEventListener("click", async (e)=>{
    e.stopPropagation();
    const payload={};
    // Review records have no category/complexity/estimate fields.
    const v=s=>{ const el=ed.querySelector(s); return el?el.value:null; };
    if(v(".e-status")!==t.status) payload.status=v(".e-status");
    if(v(".e-priority")!==t.priority) payload.priority=v(".e-priority");
    const cat=v(".e-category"); if(cat!==null && cat!==t.category) payload.category=cat;
    const cpx=v(".e-complexity"); if(cpx!==null && (cpx||null)!==(t.complexity||null)) payload.complexity=cpx;
    const cost=v(".e-cost"); if(cost!==null && cost!=="" && Number(cost)!==t.cost_hours) payload.cost_hours=Number(cost);
    const ws=v(".e-workspace"); if(ws!==(t.workspace||"")) payload.workspace=ws;
    const rvSel=ed.querySelector(".e-review-status");
    if(rvSel && rvSel.value) payload.review_status=rvSel.value;
    const note=v(".e-note").trim(); if(note) payload.add_note=note;
    if(Object.keys(payload).length===0){ msg.textContent="No changes."; return; }
    btn.disabled=true; msg.textContent="Saving…";
    try{
      payload.expected_revision=t.revision;
      const res=await fetch("/api/task/"+encodeURIComponent(t.id),{
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)});
      const data=await res.json();
      if(!res.ok){ msg.textContent="Error: "+(data.error||res.status); btn.disabled=false; return; }
      settleDraft(ed);
      TASKS=data.tasks; buildFilters(); render();
      const fresh=document.querySelector(`#body .editor[data-id="${CSS.escape(t.id)}"] .msg,#rv-body .editor[data-id="${CSS.escape(t.id)}"] .msg`);
      (fresh||msg).textContent="Saved.";
      if(data.align_job) pollAlign(data.align_job);
    }catch(err){ msg.textContent="Network error: "+err; btn.disabled=false; }
  });
  ed.querySelectorAll("select,input,textarea").forEach(el=>
    el.addEventListener("click",e=>e.stopPropagation()));
}

function taskHasOpenReview(t){
  return t.category==="code-review" && !["done","cancelled"].includes(t.status) &&
    prs(t).some(p=>!p.merged&&!p.closed&&p.review_status!=="merged"&&p.review_status!=="closed");
}

// ---- automatic (AI) review of a feature: state, Review now, related PRs ----
// The server keeps the last automatic review on the record (t.auto_review);
// a queued or running "auto-review" action is the live state and wins.
function reviewJob(t){
  return (ACTION_UI.jobs||[]).find(j=>j.kind==="auto-review"&&j.task_id===t.id
    &&["queued","running"].includes(j.status))||null;
}
// Task ids with an automatic review queued/running.
function runningReviewTasks(){
  return new Set((ACTION_UI.jobs||[]).filter(j=>j.kind==="auto-review"
    &&["queued","running"].includes(j.status)&&j.task_id).map(j=>j.task_id));
}
const AUTO_REVIEW_STATES={queued:"queued",running:"reviewing",done:"reviewed",failed:"review failed",skipped:"skipped"};
function autoReviewState(t){
  const job=reviewJob(t), rec=t.auto_review||{};
  if(job) return {state:job.status,detail:job.current||job.message||rec.detail||"",at:rec.at||"",live:true};
  if(!AUTO_REVIEW_STATES[rec.state]) return null;
  // The server marks a review queued/running before its action shows up here.
  return {state:rec.state,detail:rec.detail||"",at:rec.at||"",live:false};
}
// Collapsed rows only show state; the button lives in the expanded view.
function aiReviewMarker(t){
  const s=autoReviewState(t);
  if(!s||s.state==="done") return "";
  const title=s.detail||{queued:"An automatic review is queued - see Actions",
    running:"An automatic review is being written - see Actions"}[s.state]||"";
  return ` <span class="rv-auto rv-auto-${s.state}" title="${esc(title)}">✦ ${AUTO_REVIEW_STATES[s.state]}</span>`;
}
// What happened on a review's open PRs since each was last reviewed: tm.py keeps
// ``updates`` per PR (new commits, reviews and comments by others, author
// comments), refreshed by "Scan open reviews" and the automatic scan. A record
// taken against an earlier review of the PR does not count.
const RV_REVIEW_STATES={APPROVED:"approved",CHANGES_REQUESTED:"requested changes",COMMENTED:"commented",DISMISSED:"had a review dismissed"};
function prUpdates(t,r){
  const u=r.updates;
  if(!u||r.merged||r.closed) return null;
  let since="";
  [...(t.review_drafts||[])].sort((a,b)=>(a.updated_at||"").localeCompare(b.updated_at||"")).forEach(d=>{
    if(d.updated_at&&(d.heads||[]).some(h=>h.pr_url===r.pr_url)) since=d.updated_at;
  });
  if(!since&&r.my_review&&r.my_review.at) since=r.my_review.at;
  if(!since||u.since!==since) return null;
  const parts=[];
  if(u.code) parts.push("new commits");
  if((u.reviews||[]).length) parts.push(uniq(u.reviews.map(v=>`${v.by} ${RV_REVIEW_STATES[v.state]||"reviewed"}`)).join(", "));
  if(u.comments) parts.push(`${u.comments} comment(s) by others`);
  if(u.author) parts.push(`${u.author} author comment(s)`);
  return parts.length?{label:prLabel(r),text:parts.join(" \u00b7 "),checked:u.checked_at||""}:null;
}
function reviewUpdates(t){
  if(["done","cancelled"].includes(t.status)) return [];
  return prs(t).map(r=>prUpdates(t,r)).filter(Boolean);
}
function reviewUpdatesMarker(t){
  const list=reviewUpdates(t);
  if(!list.length) return "";
  return ` <span class="rv-updated" title="${esc("Since your review:\n"+list.map(u=>`${u.label}: ${u.text}`).join("\n"))}">\u25cf changed</span>`;
}
function reviewUpdatesHtml(t){
  const list=reviewUpdates(t);
  if(!list.length) return "";
  return `<div class="rv-updates"><b>Since your review</b> <small class="muted">checked ${esc(formatPortalDate(list[0].checked))}</small><ul>`
    +list.map(u=>`<li>${esc(u.label)}: ${esc(u.text)}</li>`).join("")+`</ul></div>`;
}
function taskHasDraft(t){
  return (t.review_drafts||[]).length>0||prs(t).some(r=>(r.drafts||[]).length>0);
}
function reviewNowState(t){
  if(!SERVED||!taskHasOpenReview(t)) return null;
  const hold=reviewHold(t), byHand=!!hold&&!hold.auto;
  const busy=!!reviewJob(t)||byHand, again=taskHasDraft(t);
  const title=byHand?`Taken on by hand in ${hold.label}: an automatic review syncs its workspace and would discard that work. Free the workspace first.`
    :busy?"An automatic review of this feature is already queued or running - see Actions"
    :(again?"Review again now: only what changed since the reviewed heads, in a free review workspace synced to latest main."
           :"Review now: pr-review reviews the PRs together in a free review workspace synced to latest main.")
      +" The review and its findings are registered here; nothing is posted unless automatic posting is on in Settings."
      +" Asks first, and takes instructions for the pass.";
  return {busy,title,label:again?"↻ Re-review now…":"✦ Review now…"};
}
function reviewNowButton(t){
  const s=reviewNowState(t);
  return !s?"":` <button type="button" class="btn rv-now" data-review-now="${esc(t.id)}"${s.busy?" disabled":""} title="${esc(s.title)}">${s.label}</button>`;
}
// Tokens of the automatic review runs, as tm.py keeps them on t.auto_review: input +
// output + cache read + cache write, which is what the budgets of Settings \u203a Reviews
// count (in thousands; 0 = no limit).
function fmtTokens(n){
  n=Number(n)||0;
  return n<1000?String(n):n<999500?Math.round(n/1000)+"k":(n/1e6).toFixed(1)+"M";
}
function reviewsCfg(){
  return ((typeof BOOT!=="undefined"&&BOOT.settings||{}).settings||{}).reviews||{};
}
function tokensOfBudget(used,ktok){
  return `${fmtTokens(used)}${ktok?` of ${fmtTokens(ktok*1000)}`:""} tokens`;
}
function autoReviewTokens(t){
  const a=t.auto_review||{}, runs=a.usage||[], last=runs[runs.length-1];
  if(!a.tokens) return "";
  const budget=reviewsCfg().auto_budget_feature_ktok||0;
  const title="Tokens used by every automatic review run of this feature (input + output + cache read + cache write)"
    +(budget?`; the budget per feature is ${fmtTokens(budget*1000)}`:"; no budget per feature is set")+" (Settings \u203a Reviews)."
    +(last?`\nLast run${last.model?` (${last.model})`:""}: ${fmtTokens(last.total)} = input ${fmtTokens(last.input)}, output ${fmtTokens(last.output)}`
      +`, cache read ${fmtTokens(last.cache_read)}, cache write ${fmtTokens(last.cache_write)}`:"");
  return ` <small class="muted rv-tokens${budget&&a.tokens>=budget*1000?" rv-tokens-over":""}" title="${esc(title)}">${tokensOfBudget(a.tokens,budget)}</small>`;
}
// Tokens of the automatic review runs recorded on a local day (YYYY-MM-DD), all reviews.
function autoReviewTokensOn(day,tasks){
  return (tasks||[]).reduce((sum,t)=>sum+((t.auto_review||{}).usage||[])
    .filter(u=>String(u.at||"").startsWith(day)).reduce((n,u)=>n+(Number(u.total)||0),0),0);
}
function autoReviewLine(t){
  const s=autoReviewState(t);
  if(!s) return "";
  const n=(t.auto_review||{}).attempts;
  return `<div class="rv-auto-line"><b>Automatic review</b> <span class="rv-auto rv-auto-${s.state}">${AUTO_REVIEW_STATES[s.state]}</span>`
    +(s.detail?` ${esc(s.detail)}`:"")
    +(s.at?` <small class="muted">${esc(formatPortalDate(s.at))}</small>`:"")
    +(n>1&&s.state==="failed"?` <small class="muted">${n} attempts</small>`:"")+autoReviewTokens(t)+`</div>`;
}
// ---- manual review: take a review on by hand in a workspace ----
// The hold lives in the workspace-manager store (t.workspace). An automatic
// review holds its workspace too while it runs, so the two are told apart.
function reviewHold(t){
  if(!t.workspace) return null;
  const s=wsRoster().find(x=>x.slot===t.workspace)||{};
  const auto=t.auto_review||{};
  return {slot:t.workspace,label:s.label||t.workspace,
    auto:!!reviewJob(t)||(["queued","running"].includes(auto.state)&&auto.slot===t.workspace)};
}
// Free workspaces whose purpose allows a review.
function reviewWorkspaces(t){
  return wsRoster().filter(s=>wsTaskAllows(s,t)&&!wsHolder(s.slot)&&!(s.status||{}).mirror&&!wsUnknown(s));
}
function reviewHoldMarker(t){
  const h=reviewHold(t);
  if(!h||h.auto) return "";
  return ` <span class="rv-ws" title="${esc(`Taken on by hand in ${h.label}. Automatic reviews of this feature wait until the workspace is freed.`)}">\u2302 ${esc(h.label)}</span>`;
}
// Handled: nothing on the review waits for me now - my review is posted on every open PR,
// or I marked it handled by hand - until something new comes in. tm.py derives it
// (t.handled: handled, how, at, back) with the "back on" switches of Settings > Reviews,
// as of the last scan; ``back`` says what came in on a review that was handled.
function reviewHandled(t){ return t.handled||{}; }
function reviewIsHandled(t){ return !!reviewHandled(t).handled; }
function reviewHandledHow(h){
  return `${h.how==="marked"?"marked handled by hand":"your review was posted"} ${formatPortalDate(h.at)}`;
}
function reviewHandledMarker(t){
  const h=reviewHandled(t), back=h.back||[];
  if(h.handled) return ` <span class="rv-handled" title="${esc(`Handled: ${reviewHandledHow(h)}. It comes back when something new happens on its PRs.`)}">\u2713 handled</span>`;
  if(back.length) return ` <span class="rv-back" title="${esc(`Was handled (${reviewHandledHow(h)}); needs you again:\n${back.join("\n")}`)}">\u21ba back</span>`;
  return "";
}
function reviewHandledLine(t){
  const h=reviewHandled(t), back=h.back||[];
  if(!h.handled&&!back.length) return "";
  return `<div class="rv-handled-line"><b>Handled</b> `+(h.handled
    ?`<span class="rv-handled">\u2713 handled</span> <small>${esc(reviewHandledHow(h))} \u00b7 comes back when something new happens on its PRs</small>`
    :`<span class="rv-back">\u21ba back</span> <small>${esc(reviewHandledHow(h))}; since then:</small><ul>${back.map(b=>`<li>${esc(b)}</li>`).join("")}</ul>`)+`</div>`;
}
function reviewWorkspaceLine(t){
  if(!SERVED) return "";
  const h=reviewHold(t);
  if(h&&h.auto) return `<div class="rv-ws-line"><b>Workspace</b> <span class="badge">${esc(h.label)}</span> <small class="muted">held by the automatic review</small></div>`;
  if(h) return `<div class="rv-ws-line"><b>Manual review</b> in <span class="badge">${esc(h.label)}</span> `
    +`<button type="button" class="btn" data-review-free="${esc(h.slot)}" title="Return the workspace to its manifest revision and free it">Free workspace</button> `
    +`<small class="muted">Automatic reviews of this feature wait meanwhile.</small> <span class="rv-ws-msg" role="status"></span></div>`;
  if(!taskHasOpenReview(t)) return "";
  const free=reviewWorkspaces(t), busy=!!reviewJob(t);
  const title=busy?"An automatic review of this feature is queued or running - stop it in Actions or wait for it"
    :!free.length?"No workspace that allows reviews is free - see Workspaces"
    :"Occupy the workspace with this review and check its PR branches out there, for a review by hand. No AI runs and nothing is posted. Works whether or not an automatic review happened.";
  return `<div class="rv-ws-line"><b>Manual review</b> `
    +(free.length?`<select class="rv-ws-pick" aria-label="Workspace for a review by hand">`
      +free.map(s=>`<option value="${esc(s.slot)}">${esc(s.label||s.slot)} \u00b7 ${esc(s.target?"remote \u00b7 "+s.target:"Main VM")}</option>`).join("")+`</select> `
      +`<label class="rv-ws-sync" title="Bring the workspace to the latest revision of its manifest before the PR branches are checked out"><input type="checkbox" class="rv-ws-sync-box" checked> sync first</label> `
      :`<small class="muted">no free review workspace</small> `)
    +`<button type="button" class="btn" data-review-take="${esc(t.id)}"${busy||!free.length?" disabled":""} title="${esc(title)}">\u2302 Take on by hand</button>`
    +` <span class="rv-ws-msg" role="status"></span></div>`;
}
// ---- feedback on the review's report: revise it and teach the reviewer ----
// tm.py keeps the feedback on the review (t.review_feedback). Sending it starts a
// review pass that is shown it; the pass registers the revised report and marks
// the feedback applied, with the knowledge-base lessons it recorded.
const RV_FEEDBACK_TEXT=new Map();   // review id -> text typed but not sent yet
const RV_NOW_TEXT=new Map();        // review id -> instructions typed in the Review now dialog, not sent yet
// Instructions for the next pass (t.review_instructions, kept by tm.py until a pass
// registers a report with them).
function reviewInstructionsWaiting(t){
  return ((t&&t.review_instructions)||{}).text||"";
}
function reviewInstructionsMarker(t){
  if(!reviewInstructionsWaiting(t)||reviewJob(t)||["done","cancelled"].includes(t.status)) return "";
  return ` <span class="rv-fb-mark" title="Instructions wait for the next review of this feature, which follows them.">✎ instructions</span>`;
}
function reviewInstructionsLine(t){
  const text=reviewInstructionsWaiting(t);
  if(!text) return "";
  const busy=!!reviewJob(t);
  return `<div class="rv-told" data-review-told="${esc(t.id)}"><b>Instructions for ${busy?"this":"the next"} pass</b> `
    +`<small class="muted">${esc(formatPortalDate(t.review_instructions.at))} · ${busy?"given to the review that is queued or running":"waiting: the next review of this feature follows them"}</small>`
    +(SERVED&&!busy?` <button type="button" class="btn rv-fb-drop" data-told-drop title="Withdraw these instructions" aria-label="Withdraw these instructions">✕</button> <span class="rv-fb-msg" role="status"></span>`:"")
    +`<div class="rv-told-text">${esc(text)}</div></div>`;
}
function reviewFeedbackWaiting(t){
  return (t.review_feedback||[]).filter(f=>f.state==="pending");
}
function reviewFeedbackMarker(t){
  const n=reviewFeedbackWaiting(t).length;
  if(!n||["done","cancelled"].includes(t.status)) return "";
  return ` <span class="rv-fb-mark" title="${esc(`${n} feedback note(s) wait for the next review of this feature, which revises the report with them.`)}">✎ feedback</span>`;
}
function reviewFeedbackHtml(t){
  if(!(t.review_drafts||[]).length) return "";
  const all=t.review_feedback||[], waiting=reviewFeedbackWaiting(t);
  const applied=all.filter(f=>f.state==="applied").reverse();
  const open=SERVED&&taskHasOpenReview(t);
  if(!open&&!all.length) return "";
  const hold=reviewHold(t), byHand=!!hold&&!hold.auto, busy=!!reviewJob(t);
  const cfg=((typeof BOOT!=="undefined"&&BOOT.settings||{}).settings||{}).reviews||{};
  const teach=cfg.auto_feedback_teach!==false;
  const later=busy?"A review of this feature is queued or running: the feedback is saved and the next review applies it."
    :byHand?`Taken on by hand in ${hold.label}: the feedback is saved and applied once the workspace is freed.`:"";
  const title=later||"Save the feedback and run pr-review again with it, in a free review workspace synced to latest main. The revised report replaces this one; nothing is posted unless automatic posting is on in Settings."
    +(teach?" The reviewer also keeps the reusable lesson for later reviews.":"");
  const item=(f,done)=>`<li><span class="rv-fb-text-shown">${esc(f.text)}</span> <small class="muted">${esc(formatPortalDate(done?f.applied_at:f.at))}`
    +(done?(f.lessons||[]).length?` · taught the reviewer: ${esc(f.lessons.join("; "))}`:" · no reusable lesson recorded":" · waiting")+`</small>`
    +(!done&&SERVED?` <button type="button" class="btn rv-fb-drop" data-fb-drop="${esc(f.id)}" title="Withdraw this feedback" aria-label="Withdraw this feedback">✕</button>`:"")+`</li>`;
  return `<div class="rv-fb" data-review-fb="${esc(t.id)}"><b>Feedback on the report</b> `
    +`<small class="muted">${open?`revises the report${teach?" and teaches the reviewer":""}`:"the review is closed"}</small>`
    +(waiting.length?`<ul class="rv-fb-list">${waiting.map(f=>item(f,false)).join("")}</ul>`:"")
    +(open?`<textarea class="rv-fb-text" rows="2" maxlength="4000" aria-label="Feedback on the report of ${esc(t.id)}" `
      +`placeholder="What should change? e.g. finding 2 is wrong, the caller holds the lock · too many style nits · you missed the error path">${esc(RV_FEEDBACK_TEXT.get(t.id)||"")}</textarea>`
      +`<div class="rv-fb-actions"><button type="button" class="btn" data-fb-send title="${esc(title)}">${later?"Save feedback":"↻ Revise with feedback"}</button>`
      +(later?` <small class="muted">${esc(later)}</small>`:"")+` <span class="rv-fb-msg" role="status"></span></div>`:"")
    +(applied.length?`<details class="rv-fb-done"><summary>Applied feedback (${applied.length})</summary><ul class="rv-fb-list">${applied.map(f=>item(f,true)).join("")}</ul></details>`:"")
    +`</div>`;
}
const RELATED_KINDS={rtl:"RTL",unknown:"not classified",draft:"draft",software:"software"};
function relatedPrsHtml(t){
  const list=(t.related_prs||[]).filter(r=>r&&r.pr_url);
  if(!list.length) return "";
  return `<div class="rv-related"><h4>Related PRs <span class="muted">(not reviewed)</span></h4><ul>`+
    list.map(r=>`<li><a href="${esc(r.pr_url)}" target="_blank" rel="noopener">${esc(r.repo||"?")}#${esc(r.pr_number||"?")}</a>`
      +(r.title?` ${esc(r.title)}`:"")+(r.author?` <small class="muted">by ${esc(r.author)}</small>`:"")
      +(RELATED_KINDS[r.kind]?` <span class="badge rv-rel-${esc(r.kind)}">${RELATED_KINDS[r.kind]}</span>`:"")
      +(r.reason?` <small class="muted">${esc(r.reason)}</small>`:"")+`</li>`).join("")+`</ul></div>`;
}
function selectedVisibleTasks(tasks){
  return tasks.filter(task=>selectedTaskIds.has(task.id));
}

function pruneTaskSelection(tasks){
  const visibleIds=new Set(tasks.map(task=>task.id));
  for(const id of selectedTaskIds) if(!visibleIds.has(id)) selectedTaskIds.delete(id);
}

function openReviewTaskIds(tasks){
  return tasks.filter(taskHasOpenReview).map(task=>task.id);
}

function taskBulkEdits(tasks, values){
  return selectedVisibleTasks(tasks).map(task=>({id:task.id,expected_revision:task.revision,...values}));
}

function taskBulkDialog(tasks){
  if(!SERVED) return;
  const selected=selectedVisibleTasks(tasks);
  if(!selected.length) return;
  const optionList=values=>'<option value="" selected disabled>Choose…</option>'+
    values.map(value=>`<option value="${esc(value)}">${esc(value)}</option>`).join("");
  const field=(key,label,control)=>`<div class="task-bulk-field">
    <label><input type="checkbox" data-bulk-enabled="${key}"> Apply ${label}</label>${control}</div>`;
  const overlay=document.createElement("div");
  overlay.className="task-bulk-overlay";
  overlay.innerHTML=`<form class="task-bulk-dialog" role="dialog" aria-modal="true" aria-labelledby="task-bulk-title">
    <h3 id="task-bulk-title">Edit ${selected.length} selected tasks</h3>
    <p>Check each field to apply its chosen value to every selected task.</p>
    <div class="task-bulk-fields">
      ${field("status","Status",`<select aria-label="Status" data-bulk-value="status" disabled>${optionList(STATUS_ORDER)}</select>`)}
      ${field("priority","Priority",`<select aria-label="Priority" data-bulk-value="priority" disabled>${optionList(PRI_ORDER)}</select>`)}
      ${field("category","Category",`<select aria-label="Category" data-bulk-value="category" disabled>${optionList(CATEGORIES.filter(value=>value!=="code-review"))}</select>`)}
      ${field("complexity","Complexity",`<select aria-label="Complexity" data-bulk-value="complexity" disabled>
        <option value="" selected disabled>Choose…</option><option value="__clear__">Clear</option>
        ${CPX_ORDER.map(value=>`<option value="${esc(value)}">${esc(value)}</option>`).join("")}</select>`)}
      ${field("cost_hours","Estimated hours",'<input type="number" min="0" step="0.5" aria-label="Estimated hours" data-bulk-value="cost_hours" disabled>')}
    </div>
    <details class="task-bulk-preview"><summary>Review the ${selected.length} affected tasks</summary>
      <ul>${selected.map(task=>`<li><code>${esc(task.id)}</code> ${esc(task.title||"")}</li>`).join("")}</ul>
    </details>
    <div class="task-bulk-actions"><button type="button" class="btn" data-bulk-cancel>Cancel</button>
      <span class="task-bulk-error" role="status"></span>
      <button type="submit" class="primary" data-bulk-save>Save selected</button></div>
  </form>`;
  const form=overlay.querySelector("form");
  overlay.querySelectorAll("[data-bulk-enabled]").forEach(input=>{
    input.addEventListener("change",()=>{
      const control=form.querySelector(`[data-bulk-value="${input.dataset.bulkEnabled}"]`);
      control.disabled=!input.checked;
      if(input.checked) control.focus();
    });
  });
  const close=dialogShell(overlay);
  overlay.querySelector("[data-bulk-cancel]").addEventListener("click",close);
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const error=overlay.querySelector(".task-bulk-error");
    const save=overlay.querySelector("[data-bulk-save]");
    const values={};
    for(const input of form.querySelectorAll("[data-bulk-enabled]:checked")){
      const key=input.dataset.bulkEnabled;
      const control=form.querySelector(`[data-bulk-value="${key}"]`);
      if(key==="cost_hours"){
        if(control.value===""||!Number.isFinite(Number(control.value))||Number(control.value)<0){
          error.textContent="Estimated hours must be a non-negative number.";
          control.focus();
          return;
        }
        values[key]=Number(control.value);
      }else if(!control.value){
        error.textContent=`Choose a value for ${key}.`;
        control.focus();
        return;
      }else{
        values[key]=key==="complexity"&&control.value==="__clear__"?"":control.value;
      }
    }
    if(!Object.keys(values).length){
      error.textContent="Select at least one field to update.";
      return;
    }
    const edits=taskBulkEdits(selected,values);
    save.disabled=true;
    error.textContent="Saving…";
    try{
      const response=await fetch("/api/tasks/bulk-edit",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({edits})});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||`request failed (${response.status})`);
      TASKS=result.tasks;
      selectedTaskIds.clear();
      taskSelectionMessage=result.message||`Updated ${selected.length} task(s).`;
      buildFilters();
      render();
      close();
    }catch(err){
      error.textContent="Save failed: "+err.message;
      save.disabled=false;
    }
  });
}

const taskOpenRows=new Set();                 // expanded rows survive a redraw
function render(){ keepDrafts(drawTasks); }
function drawTasks(){
  const bulkButton=document.getElementById("task-bulk-edit");
  bulkButton.style.display=SERVED?"":"none";
  const cols=COLUMNS.filter(c=>c.on);
  document.getElementById("head").innerHTML='<th class="th-nosort task-select-head" data-std-index="-1" scope="col">Select</th>'+
    cols.map((c,index)=>{
    const active=sortState.key===c.key;
    const arr=active?(sortState.dir>0?"▲":"▼"):"";
    return `<th class="th-sortable" data-std-index="${index}" data-key="${c.key}">${esc(c.label)}<span class="arr">${arr}</span></th>`;
  }).join("");
  document.querySelectorAll("#head th[data-key]").forEach(th=>{
    th.addEventListener("click",()=>{
      const k=th.dataset.key;
      if(sortState.key===k){ sortState.dir*=-1; }
      else { sortState.key=k; sortState.dir = (k==="age")?1:( ["priority","status","complexity"].includes(k)?1:1 ); }
      // sync dropdown when the column maps to one of its options
      const dd=document.getElementById("sort");
      if([...dd.options].some(o=>o.value===k)) dd.value=k;
      render();
    });
  });
  const data=sortTasks(applyFilters());
  pruneTaskSelection(data);
  const selectedCount=selectedTaskIds.size;
  const selectionBar=document.getElementById("task-selectionbar");
  selectionBar.innerHTML=`<label><input type="checkbox" id="task-select-visible" aria-label="Select all visible tasks">
    Select visible</label><span id="task-selection-count" role="status">${selectedCount} selected</span>
    <button type="button" class="btn" id="task-deselect" ${selectedCount?"":"disabled"}>Deselect</button>
    <span id="task-selection-message" role="status">${esc(taskSelectionMessage)}</span>`;
  const allSelected=data.length>0&&selectedCount===data.length;
  const visibleToggle=document.getElementById("task-select-visible");
  visibleToggle.checked=allSelected;
  visibleToggle.indeterminate=selectedCount>0&&!allSelected;
  visibleToggle.disabled=!data.length;
  visibleToggle.addEventListener("change",()=>{
    selectedTaskIds.clear();
    if(visibleToggle.checked) data.forEach(task=>selectedTaskIds.add(task.id));
    taskSelectionMessage="";
    render();
  });
  const deselect=document.getElementById("task-deselect");
  deselect.addEventListener("click",()=>{
    selectedTaskIds.clear();
    taskSelectionMessage="";
    render();
  });
  bulkButton.disabled=!selectedCount;
  bulkButton.onclick=()=>taskBulkDialog(data);
  const body=document.getElementById("body");
  body.innerHTML="";
  if(!data.length){ body.innerHTML=`<tr><td class="empty" colspan="${cols.length+1}">No tasks match the current filters.</td></tr>`; }
  data.forEach(t=>{
    const tr=document.createElement("tr"); tr.className="task"; tr.dataset.id=t.id;
    tr.innerHTML=`<td class="task-select-cell"><input type="checkbox" class="task-row-select"
      data-task-select="${esc(t.id)}" aria-label="Select ${esc(t.id)}" ${selectedTaskIds.has(t.id)?"checked":""}></td>`+
      cols.map(c=>cellFor(t,c.key)).join("");
    const det=document.createElement("template");
    det.innerHTML=detailRow(t,cols.length+1);
    const detEl=det.content.firstChild; detEl.style.display="none";
    const setOpen=show=>{
      if(show) taskOpenRows.add(t.id); else taskOpenRows.delete(t.id);
      detEl.style.display = show?"":"none";
      const toggle=tr.querySelector(".task-toggle");
      if(toggle){
        toggle.textContent=show?"\u25be":"\u25b8";
        toggle.title=(show?"Collapse":"Expand")+" task details";
        toggle.setAttribute("aria-expanded",String(show));
      }
      if(show) wireEditor(detEl,t);
    };
    tr.addEventListener("click",event=>{
      if(!event.target.closest(".task-row-select")) setOpen(detEl.style.display==="none");
    });
    const checkbox=tr.querySelector(".task-row-select");
    checkbox.addEventListener("click",event=>event.stopPropagation());
    checkbox.addEventListener("change",()=>{
      if(checkbox.checked) selectedTaskIds.add(t.id); else selectedTaskIds.delete(t.id);
      taskSelectionMessage="";
      render();
    });
    body.appendChild(tr); body.appendChild(detEl);
    if(taskOpenRows.has(t.id)) setOpen(true);
  });
  taskSelectionMessage="";
  document.getElementById("count").textContent=`Showing ${data.length} of ${workTasks().length} tasks`;
  renderStats();
  applyTableStandards(document.getElementById("sec-work"));
  renderReviews();
}

// ---- workspace state view ----
// Occupancy lives in the workspace-manager store (WORKSPACES), not on tasks.
function wsHolder(slot){ const r=WORKSPACES.slots&&WORKSPACES.slots[slot]; return (r&&r.holder)||null; }
// Per-repo failures arrive joined with "; "; identical ones collapse to one line with a count.
function wsErrorSummary(error){
  const counts=new Map();
  String(error||"").split("; ").map(x=>x.trim()).filter(Boolean).forEach(m=>counts.set(m,(counts.get(m)||0)+1));
  return [...counts].map(([m,n])=>n>1?`${m} (\u00d7${n} repos)`:m).join("; ");
}
function wsUnknown(s){ return !!s.target&&(!(s.status||{}).checked||!!(s.status||{}).error||(s.status||{}).exists===false); }
function wsTaskById(id){ return TASKS.find(t=>t.id===id)||null; }
function activeTaskList(){ return TASKS.filter(t=>!["done","cancelled"].includes(t.status)); }
function ago(iso){ if(!iso) return ""; const n=daysSince(iso); return n==null?"":(n===0?"today":n+"d ago"); }
const WS_ADHOC_TAGS=["monitor","debug","development","experiment","other","review","build","test"];

// POST a slot occupy/free to the workspace API, then refresh the whole view.
async function wsSlotPost(slot, payload, msgEl, onAccepted){
  if(!SERVED){ if(msgEl) msgEl.textContent="Read-only — run portal.py serve to edit."; return null; }
  if(msgEl) msgEl.textContent="Saving…";
  try{
    const res=await fetch("/api/workspace/"+encodeURIComponent(slot),{
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)});
    const data=await res.json();
    if(!res.ok){ if(msgEl) msgEl.textContent="Error: "+(data.error||res.status); return null; }
    if(!data.align_job) throw new Error("Workspace action returned no job");
    if(onAccepted) onAccepted();
    const job=await pollAlign(data.align_job);
    if(!job) throw new Error("Action status unavailable; check Actions before retrying");
    try{ await wsReload(); }
    catch(error){ alert("Action finished, but workspace data could not be reloaded: "+error.message); }
    return job;
  }catch(err){ if(msgEl) msgEl.textContent="Workspace action error: "+err.message; return null; }
}

async function wsSyncSlot(slot){
  if(!SERVED) return;
  try{
    const res=await fetch("/api/ws-sync/"+encodeURIComponent(slot),{method:"POST"});
    const data=await res.json();
    if(!res.ok){ alert("Sync failed: "+(data.error||res.status)); return; }
    if(!data.align_job) throw new Error("Sync returned no job");
    const job=await pollAlign(data.align_job, `Syncing ${slot}…`);
    if(!job) throw new Error("Sync status unavailable; check Actions before retrying");
    await wsReload();
    if(job.status==="approval_required") wsReturnApprovalDialog(slot,job);
  }catch(err){ alert("Network error: "+err); }
}

async function wsReload(){
  const res=await fetch("/api/tasks",{cache:"no-store"});
  if(!res.ok) throw new Error("Could not reload workspace data");
  const data=await res.json();
  TASKS=data.tasks; WORKSPACES=data.workspaces;
  buildFilters(); buildSections(); renderWorkspaces();
}

async function wsRefresh(slot=null,scope="local"){
  const path=scope==="remote"?"/api/ws-check-vm":
    "/api/ws-refresh"+(slot?"/"+encodeURIComponent(slot):"");
  const res=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  const data=await res.json();
  if(!res.ok) throw new Error(data.error||"Workspace refresh failed");
  const job=await pollAlign(data.align_job,slot?"Checking workspace…":
    scope==="remote"?"Checking workspaces on other machines…":"Checking workspaces…");
  await wsReload();
  if(!job||job.status!=="done") throw new Error(job?.message||"Workspace status check failed");
}

async function wsShowLog(slot){
  const res=await fetch("/api/workspace-log/"+encodeURIComponent(slot),{cache:"no-store"});
  const data=await res.json();
  if(!res.ok) throw new Error(data.error||"Could not read action log");
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<div class="ws-modal ws-history"><h3>Workspace action log</h3>
    <p class="ro-note">Latest 200 controller and 200 last-fetched machine events. Full logs remain on disk.</p>
    <pre>${esc(data.events.map(e=>`${formatPortalDate(e.at)} · ${e.origin||"controller"} · ${e.action} · ${e.outcome}\n${e.detail||""}`).join("\n\n")||"No actions recorded yet.")}</pre>
    <button class="btn">Close</button></div>`;
  const close=dialogShell(ov);
  ov.querySelector("button").addEventListener("click",close);
}

function wsReturnApprovalDialog(slot, job){
  if(!SERVED) return;
  const workspace=wsRoster().find(s=>s.slot===slot);
  if(!workspace){ alert("Workspace is no longer tracked. Refresh the workspace list."); return; }
  const approval=job.approval;
  const syncing=job.action==="sync";
  const action=syncing?"sync":"free";
  const blockers=approval.blockers||[];
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<form class="ws-modal ws-history ws-return-dialog" role="dialog" aria-modal="true"
      aria-labelledby="ws-return-title" aria-describedby="ws-return-warning">
    <h3 id="ws-return-title">${syncing?"Force sync":"Return"} ${esc(workspace.label||slot)}?</h3>
    <p id="ws-return-warning">This workspace is not clean. Approval stashes staged, unstaged and
      untracked files, then checks out each manifest revision and syncs. Ignored files are not stashed.
      Existing branches and their commits are retained; no hard reset is performed.</p>
    <p class="ro-note">${esc(workspace.target?"Remote · "+workspace.target:"Main VM")} ·
      <code>${esc(workspace.path||slot)}</code> · default revision <code>${esc(approval.revision)}</code></p>
    <ul>${(approval.repos||[]).map(r=>`<li><code>${esc(r.path)}</code> ·
      ${esc(r.branch||("detached "+String(r.head||"").slice(0,12)))} → <code>${esc(r.revision)}</code>
      <br>${esc((r.reasons||[]).join("; "))}</li>`).join("")}</ul>
    ${blockers.length?`<p><b>Cannot safely return until these issues are resolved:</b></p>
      <ul>${blockers.map(reason=>`<li>${esc(reason)}</li>`).join("")}</ul>`:""}
    <p class="ro-note">${syncing?"Force sync is only available while this workspace is free and independent. It does not occupy or release the workspace.":"The hold or mirror stays in place if return or verification fails."}
      Stash IDs and original branches are recorded in the action log.</p>
    <div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>
      <button type="button" class="ws-modal-cancel">Cancel</button>
      <button type="submit" class="primary ws-modal-ok"${blockers.length?" disabled":""}>${syncing?"Force sync":"Stash and return"}</button></div>
  </form>`;
  const form=ov.querySelector("form");
  const submit=ov.querySelector(".ws-modal-ok");
  const msg=ov.querySelector(".ws-modal-msg");
  let saving=false;
  const close=dialogShell(ov,{busy:()=>saving});
  ov.querySelector(".ws-modal-cancel").addEventListener("click",close);
  ov.querySelector(".ws-modal-cancel").focus();
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving||blockers.length) return;
    saving=true;
    submit.disabled=true;
    let accepted=false;
    const next=await wsSlotPost(slot,{action,force:true,approval_job:job.id},msg,()=>{
      accepted=true;
      saving=false;
      close();
    });
    if(!accepted){ saving=false; submit.disabled=false; return; }
    if(next?.status==="approval_required") wsReturnApprovalDialog(slot,next);
  });
}

async function wsReviewApproval(jobId){
  const res=await fetch("/api/align/"+encodeURIComponent(jobId),{cache:"no-store"});
  const job=await res.json();
  if(!res.ok) throw new Error(job.error||"Could not read workspace approval");
  if(job.status!=="approval_required"||!job.approval)
    throw new Error("Workspace approval is no longer available");
  wsReturnApprovalDialog(job.slot,job);
}

function wsTaskCard(t, holder){
  const acq=holder&&holder.since; const rel=ago(acq);
  const detail=(holder&&holder.detail)||"";
  return `<div class="ws-task">
    <div class="t-title">${esc(t.id)} · ${esc(t.title)}</div>
    <div class="t-meta">
      <span class="badge s-${esc(t.status)}">${esc(t.status)}</span>
      ${t.priority?`<span class="badge p-${esc(t.priority)}">${esc(t.priority)}</span>`:""}
      ${detail&&detail!==t.workspace?`<span><b>path</b> <code>${esc(detail)}</code></span>`:""}
      <span><b>acquired</b> ${acq?esc(acq)+(rel?` (${esc(rel)})`:""):"—"}</span>
      ${t.jira?`<span><a href="${JIRA_BASE+encodeURIComponent(t.jira)}" target="_blank">${esc(t.jira)}</a></span>`:""}
    </div>
  </div>`;
}

function wsAdhocCard(holder){
  const acq=holder.since; const rel=ago(acq);
  return `<div class="ws-task">
    <div class="t-title">${esc(holder.label||"")}</div>
    <div class="t-meta">
      <span class="badge ws-badge-occupied">ad-hoc</span>
      <span class="badge">${esc(holder.tag||"other")}</span>
      <span><b>since</b> ${acq?esc(acq)+(rel?` (${esc(rel)})`:""):"—"}</span>
    </div>
  </div>`;
}

// Topic-based card title: what work is happening on this slot, not the slot name.
// Honors an explicit holder.header; otherwise derives from the task/ad-hoc hold.
function holderHeader(holder){
  if(!holder) return "";
  if(holder.header) return esc(holder.header);
  if(holder.type==="task"){
    const t=wsTaskById(holder.task_id);
    if(!t) return esc(holder.task_id);
    let s=(t.title||"").replace(/^review:\s*/i,"").replace(/^\[[^\]]*\]\s*/,"").trim();
    if(t.category==="code-review" && !/\breview\b|\bPR\b/i.test(s)) s+=" PR review";
    if(s.length>52) s=s.slice(0,51)+"…";
    return esc(s+" ("+t.id+")");
  }
  let s=holder.label||"";
  if(s.length>60) s=s.slice(0,59)+"…";
  return esc(s);
}

function wsCard(s){
  const holder=wsHolder(s.slot);
  const reading=s.status||{};
  const mirror=reading.mirror;
  const occ=!!holder||!!mirror;
  const reference=s.purpose==="read-only";
  const deployed=reading.deployed_manifest||{};
  let bodyHtml;
  if(mirror){
    bodyHtml=`<div class="ws-task"><div class="t-title">Mirror of ${esc(mirror.source_path||"main VM workspace")}</div>
      <div class="t-meta"><span class="badge">${esc(mirror.state||"unknown")}</span>
      <code>${esc(mirror.source_id||"source ID unknown")}</code></div></div>`;
  }else if(!holder && wsUnknown(s)){
    bodyHtml=`<div class="ws-empty">Remote availability unverified — refresh this workspace before treating it as free.</div>`;
  }else if(reference&&!holder){
    bodyHtml=`<div class="ws-empty">Reference only — no task holds, edits, builds, tests or mirrors.
      Sync automatically stashes local changes; octl sync may rebase local commits.</div>`;
  }else if(!holder){
    bodyHtml=`<div class="ws-empty">Free — no task or ad-hoc hold.</div>`;
  }else if(holder.type==="task"){
    const t=wsTaskById(holder.task_id);
    bodyHtml=t?wsTaskCard(t,holder):`<div class="ws-empty">Held by ${esc(holder.task_id)} (not in view)</div>`;
  }else{
    bodyHtml=wsAdhocCard(holder);
  }
  let ctlHtml="";
  if(SERVED){
    if(reference){
      ctlHtml=`<div class="ws-actions">
        <button class="link ws-sync" data-slot="${esc(s.slot)}">⟳ Sync</button>
        <span class="ws-msg"></span></div>`;
    }else if(occ){
      ctlHtml=`<div class="ws-actions">
        <button class="link ws-free" data-slot="${esc(s.slot)}">${mirror?"Release mirror":"Set free"}</button>
        <button class="link ws-sync" data-slot="${esc(s.slot)}">⟳ Sync</button>
        <span class="ws-msg"></span></div>`;
    }else{
      const cand=activeTaskList().filter(t=>!t.workspace&&wsTaskAllows(s,t));
      const tags=WS_ADHOC_TAGS.filter(tag=>wsAllows(s,"adhoc:"+tag));
      ctlHtml=`<div class="ws-actions ws-occupy-box" data-slot="${esc(s.slot)}">
        <div class="ws-occ-row">
          <select class="ws-pick"><option value="">— occupy with a task —</option>${
            cand.map(t=>`<option value="${esc(t.id)}">${esc(t.id)} · ${esc((t.title||"").slice(0,48))}${t.workspace?` (moves from ${esc(t.workspace)})`:""}</option>`).join("")}</select>
          <button class="primary ws-occupy-task"${cand.length?"":" disabled"}>Occupy</button>
        </div>
        <div class="ws-occ-row">
          <input type="text" class="ws-adhoc-label" placeholder="…or an ad-hoc purpose (e.g. monitor PRs)">
          <select class="ws-adhoc-tag">${tags.map(g=>`<option value="${g}">${g}</option>`).join("")}</select>
          <button class="ws-occupy-adhoc"${tags.length?"":" disabled"}>Hold</button>
        </div>
        <div class="ws-occ-row">
          <button class="link ws-sync" data-slot="${esc(s.slot)}">⟳ Sync</button>
          <button class="link ws-free" data-slot="${esc(s.slot)}">Return &amp; free</button>
        </div>
        <span class="ws-msg"></span></div>`;
    }
  }else{
    ctlHtml=`<div class="ro-note">Read-only. Run <code>portal.py serve</code> and open the served page to change occupancy.</div>`;
  }
  const headTitle = mirror
    ? `<span class="ws-topic">${esc(s.label||s.slot)} · mirror</span>` : occ
    ? `<span class="ws-topic">${holderHeader(holder)}</span>`
    : `<span class="ws-topic ws-free-name">${esc(s.label||s.slot)}</span>`;
  const pinned = s.rev && s.rev!=="main";
  const revChip = pinned
    ? `<span class="ws-rev" title="pinned revision / manifest">${esc(s.rev)}</span>` : "";
  const missing = s.exists===false
    ? `<span class="ws-rev ws-missing" title="${esc(s.path||"")}">missing</span>` : "";
  const wsTerm = WORKSPACES.workspace_terminals ? (s.id
    ? `<span class="term-split"><button type="button" class="ws-mini ws-term" data-wsid="${esc(s.id)}"
        title="Open a terminal in this workspace${s.target?"; does not start or renew a VM":""}" aria-label="Open terminal for ${esc(s.label||s.slot)}">&gt;_</button>${
        termMoreBtn({kind:"workspace",workspace:s.id},"ws-"+s.id,"the workspace terminal")}</span>`
    : `<button type="button" class="ws-mini ws-term" disabled title="Workspace identity unavailable; refresh the roster">&gt;_</button>`) : "";
  const tools = SERVED ? `<span class="ws-cardtools">
      ${wsTerm}
      <button class="ws-mini ws-edit" data-slot="${esc(s.slot)}" title="Edit workspace" aria-label="Edit ${esc(s.label||s.slot)}">Edit</button>
      <button class="ws-mini ws-refresh" data-slot="${esc(s.slot)}" title="Refresh ${s.target?"remote ":""}workspace status" aria-label="Refresh ${esc(s.label||s.slot)} status">&#8635;</button>
      <button class="ws-mini ws-log" data-slot="${esc(s.slot)}" title="Action log" aria-label="Action log for ${esc(s.label||s.slot)}">&#9776;</button>
      <button class="ws-mini ws-group-btn" data-slot="${esc(s.slot)}" title="Group">\u25c7</button>
      <button class="ws-mini ws-untrack" data-slot="${esc(s.slot)}" title="Stop tracking">\u2715</button>
    </span>${wsGroupMenu(s)}` : "";
  const purposeChip=s.purpose&&s.purpose!=="general"
    ?`<span class="badge ws-purpose" title="Dedicated use only">${esc(wsPurposeLabel(s))}${reference?"":" only"}</span>`:"";
  return `<div class="ws-card ${occ?"occupied":"free"}${pinned?" special":""}" title="${esc(s.path||"")}">
    <div class="ws-head">
      <div class="ws-name"><span class="num${pinned?" special":""}">${esc(String(s.badge||s.slot))}</span>${headTitle}${revChip}${missing}</div>
      <span class="ws-headright"><span class="badge ws-badge-${occ?"occupied":"free"}">${occ?"occupied":wsUnknown(s)?"unverified":"free"}</span>${tools}</span>
    </div>
    <div class="ws-body">
      <div class="ws-location"><span class="badge">${s.target?"Remote · "+esc(s.target):"Main VM"}</span>
        ${purposeChip}<code class="ws-id">${esc(s.id||"")}</code></div>
      <div class="ws-path">${esc(s.path||"")}</div>
      ${reference?`<div class="ro-note">Deployed manifest: ${deployed.error?esc(deployed.error):
        deployed.project&&deployed.revision?`${esc(deployed.project)} @ ${esc(deployed.revision)}`:
        "not checked"} · repository baseline: ${esc(s.rev||"main")}</div>`:""}
      <div class="ro-note">Last checked: ${reading.checked?esc(formatPortalDate(reading.checked)):"never"}
        ${reading.checked?" · "+(reading.clean?"clean baseline":reading.exists===false?"missing":"not clean baseline"):""}</div>
      ${reading.error?`<div class="ws-error">Check/operation failed: ${esc(wsErrorSummary(reading.error))}. ${reading.checked?"Last successful reading retained.":"No successful reading yet."}</div>`:""}
      ${bodyHtml}
      ${reading.reasons&&reading.reasons.length?`<details class="ws-reasons"><summary>${reading.reasons.length} status detail(s)</summary><ul>${reading.reasons.map(r=>`<li>${esc(r)}</li>`).join("")}</ul></details>`:""}
    </div>
    ${ctlHtml}
  </div>`;
}

// Per-card group picker. Rendered collapsed; the \u25c7 button toggles it.
function wsGroupMenu(s){
  const opts=wsGroups().map(g=>`<button class="ws-gopt${g.id===s.group?" on":""}" data-slot="${esc(s.slot)}" data-gid="${esc(g.id)}">`
    +`<span class="ws-gdot" style="background:${esc(g.color||"#94a3b8")}"></span>${esc(g.name)}</button>`).join("");
  return `<div class="ws-gmenu" data-slot="${esc(s.slot)}" hidden>
    <button class="ws-gopt${s.group?"":" on"}" data-slot="${esc(s.slot)}" data-gid="">\u2014 ungrouped \u2014</button>
    ${opts}
    <button class="ws-gopt ws-gnew">\uff0b New group\u2026</button>
  </div>`;
}

// Roster mutations (track / untrack / group / group CRUD) all return the whole
// refreshed workspace payload, so every one of them re-renders from the server.
async function wsRosterPost(path, payload){
  if(!SERVED){ alert("Read-only — run portal.py serve to edit the roster."); return null; }
  const res=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(payload||{})});
  const data=await res.json();
  if(!res.ok){ alert(data.error||("Error "+res.status)); return null; }
  if(data.workspaces) WORKSPACES=data.workspaces;
  if(data.tasks) TASKS=data.tasks;
  renderWorkspaces();
  return data;
}

function wsUntrackDialog(slot){
  if(!SERVED) return;
  const workspace=wsRoster().find(s=>s.slot===slot);
  if(!workspace){ alert("Workspace is no longer tracked. Refresh the workspace list."); return; }
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<form class="ws-modal" role="dialog" aria-modal="true" aria-labelledby="ws-untrack-title">
    <h3 id="ws-untrack-title">Stop tracking ${esc(workspace.label||slot)}?</h3>
    <p class="ro-note">${esc(workspace.path||slot)}. The directory itself is left untouched.</p>
    <label class="ws-untrack-override"><input name="force" type="checkbox" aria-describedby="ws-untrack-warning">
      Override occupancy/mirror checks</label>
    <p id="ws-untrack-warning" class="ro-note">Override removes only the roster entry. Task holds, mirror state and history remain intact.
      It does not free the workspace or release its mirror. Active-operation locks still apply.</p>
    <div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>
      <button type="button" class="ws-modal-cancel">Cancel</button>
      <button type="submit" class="primary ws-modal-ok">Stop tracking</button></div>
  </form>`;
  const form=ov.querySelector("form");
  const submit=ov.querySelector(".ws-modal-ok");
  const msg=ov.querySelector(".ws-modal-msg");
  let saving=false;
  const close=dialogShell(ov,{busy:()=>saving});
  ov.querySelector(".ws-modal-cancel").addEventListener("click",close);
  ov.querySelector(".ws-modal-cancel").focus();
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving) return;
    saving=true;
    submit.disabled=true;
    msg.textContent="Stopping tracking...";
    try{
      const result=await wsRosterPost("/api/ws-untrack/"+encodeURIComponent(slot),
        {force:form.elements.namedItem("force").checked});
      saving=false;
      if(result) close();
      else msg.textContent="Untracking failed. Review the error or explicitly override the checks and retry.";
    }catch(error){
      saving=false;
      msg.textContent="Untracking failed: "+error.message;
    }finally{
      submit.disabled=false;
    }
  });
}

function wsEditDialog(slot){
  if(!SERVED) return;
  const workspace=wsRoster().find(s=>s.slot===slot);
  if(!workspace){ alert("Workspace is no longer tracked. Refresh the workspace list."); return; }
  const revisionLocked=!!wsHolder(slot)||!!workspace.status?.mirror;
  const values={label:workspace.label||slot, badge:workspace.badge||"",
    group:workspace.group||"", rev:workspace.rev||"main", purpose:workspace.purpose||"general"};
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<form class="ws-modal" role="dialog" aria-modal="true" aria-labelledby="ws-edit-title">
    <h3 id="ws-edit-title">Edit workspace</h3>
    <p class="ro-note">${esc(workspace.path||slot)}. Metadata only; saving does not sync or change checkout branches.</p>
    <label>Label<input name="label" type="text" value="${esc(values.label)}" required></label>
    <div class="ws-modal-row">
      <label>Badge<input name="badge" type="text" value="${esc(values.badge)}" maxlength="4" required></label>
      <label>Revision<input name="rev" type="text" value="${esc(values.rev)}" required ${revisionLocked?"disabled":""}></label>
    </div>
    ${revisionLocked?'<p class="ro-note">Free the workspace or release its mirror before changing revision.</p>':""}
    <label>Dedicated purpose<select name="purpose"${revisionLocked?" disabled":""}>${wsPurposeOptions(values.purpose)}</select></label>
    <p class="ro-note">Dedicated purpose restricts assignments and execution and persists after Free. Changing it requires an idle workspace with no hold or mirror.</p>
    <label>Group<select name="group"><option value="">— ungrouped —</option>
      ${wsGroups().map(g=>`<option value="${esc(g.id)}"${g.id===values.group?" selected":""}>${esc(g.name)}</option>`).join("")}</select></label>
    <div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>
      <button type="button" class="ws-modal-cancel">Cancel</button>
      <button type="submit" class="primary ws-modal-ok">Save</button></div>
  </form>`;
  const form=ov.querySelector("form");
  const save=ov.querySelector(".ws-modal-ok");
  const msg=ov.querySelector(".ws-modal-msg");
  let saving=false;
  const close=dialogShell(ov,{busy:()=>saving});
  ov.querySelector(".ws-modal-cancel").addEventListener("click",close);
  form.elements.namedItem("label").focus();
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving||!form.reportValidity()) return;
    const changes={};
    for(const key of Object.keys(values)){
      const control=form.elements.namedItem(key);
      if(!control.disabled&&control.value.trim()!==values[key]) changes[key]=control.value.trim();
    }
    if(!Object.keys(changes).length){ close(); return; }
    saving=true;
    save.disabled=true;
    msg.textContent="Saving…";
    try{
      const result=await wsRosterPost("/api/ws-meta/"+encodeURIComponent(slot),changes);
      saving=false;
      if(result) close();
      else msg.textContent="Save failed. Your edits have been kept; correct the issue and retry.";
    }catch(error){
      saving=false;
      msg.textContent="Save failed: "+error.message;
    }finally{
      save.disabled=false;
    }
  });
}

// Modal for "+ Track workspace". A path is all that's required; the slot name
// is the directory's basename, which is what every other view keys on.
function wsTrackDialog(){
  const groupOpts=wsGroups().map(g=>`<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("");
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<div class="ws-modal">
    <h3>Track a workspace</h3>
    <label>Machine<select id="wstk-target"><option value="">Main VM (this machine)</option>
      ${(WORKSPACES.targets||[]).filter(t=>!(WORKSPACES.home_targets||[]).includes(t)).map(t=>`<option value="${esc(t)}">Remote · ${esc(t)}</option>`).join("")}</select></label>
    <p class="ro-note">The portal runs on the main VM, so its own workspaces need no machine target. Other machines use registered mctl targets. Tracking does not connect to or start the machine; use the card refresh to check it.</p>
    <label>Path<input type="text" id="wstk-path" placeholder="~/projects/iridium/seven" autocomplete="off"></label>
    <label>Label <span class="opt">optional</span><input type="text" id="wstk-label" placeholder="defaults to the directory name"></label>
    <div class="ws-modal-row">
      <label>Revision <span class="opt">optional</span><input type="text" id="wstk-rev" placeholder="main"></label>
      <label>Badge <span class="opt">optional</span><input type="text" id="wstk-badge" placeholder="auto" maxlength="4"></label>
    </div>
    <label>Group<select id="wstk-group"><option value="">— ungrouped —</option>${groupOpts}</select></label>
    <label>Dedicated purpose<select id="wstk-purpose">${wsPurposeOptions("general")}</select></label>
    <p class="ro-note">General allows any use. Review, Development, Build root, Mirror and Read-only restrict this workspace to their designated work.</p>
    <div class="ws-modal-act">
      <span class="ws-modal-msg"></span>
      <button class="ws-modal-cancel">Cancel</button>
      <button class="primary ws-modal-ok">Track</button>
    </div>
  </div>`;
  const close=dialogShell(ov);
  ov.querySelector(".ws-modal-cancel").addEventListener("click",close);
  const path=ov.querySelector("#wstk-path"); path.focus();
  const submit=async()=>{
    const msg=ov.querySelector(".ws-modal-msg");
    if(!path.value.trim()){ msg.textContent="A path is required."; return; }
    msg.textContent="Saving…";
    const ok=await wsRosterPost("/api/ws-track",{
      path:path.value.trim(),
      target:ov.querySelector("#wstk-target").value,
      label:ov.querySelector("#wstk-label").value.trim(),
      rev:ov.querySelector("#wstk-rev").value.trim(),
      badge:ov.querySelector("#wstk-badge").value.trim(),
      purpose:ov.querySelector("#wstk-purpose").value,
      group:ov.querySelector("#wstk-group").value});
    if(ok) close(); else msg.textContent="";
  };
  ov.querySelector(".ws-modal-ok").addEventListener("click",submit);
  path.addEventListener("keydown",e=>{ if(e.key==="Enter") submit(); });
}

async function wsNewGroup(slot){
  const name=prompt("New group name:");
  if(!name||!name.trim()) return;
  const data=await wsRosterPost("/api/ws-groups",{action:"add",name:name.trim()});
  if(data && data.group_id && slot) wsRosterPost("/api/ws-meta/"+encodeURIComponent(slot),{group:data.group_id});
}

// Group manager: one editable row per group plus an add row.
function wsGroupPanelHtml(){
  const rows=wsGroups().map(g=>{
    const n=wsRoster().filter(s=>s.group===g.id).length;
    return `<div class="ws-grow" data-gid="${esc(g.id)}">
      <input type="color" class="ws-gcolor" value="${esc(g.color||"#2563eb")}">
      <input type="text" class="ws-gnamein" value="${esc(g.name)}">
      <span class="ws-gcount">${n} ws</span>
      <button class="link ws-gsave">Save</button>
      <button class="link danger ws-gdel">Delete</button>
    </div>`;}).join("");
  return `<div class="ws-gpanel-in">
    <div class="ws-gpanel-h">Groups</div>
    ${rows||`<div class="ws-empty">No groups yet.</div>`}
    <div class="ws-grow ws-gadd">
      <input type="color" class="ws-gcolor" value="#2563eb">
      <input type="text" class="ws-gnamein" placeholder="new group name">
      <button class="primary ws-gaddbtn">Add group</button>
    </div>
  </div>`;
}

// Cards are laid out per group when any group exists, flat otherwise.
const WS_GCOLLAPSED=new Set();
function wsGroupKey(g){ return g.id||"__loose__"; }
function wsBuckets(roster){
  const gs=wsGroups();
  if(!gs.length) return null;
  const ids=new Set(gs.map(g=>g.id));
  const buckets=gs.map(g=>({g, items:roster.filter(s=>s.group===g.id)}));
  const loose=roster.filter(s=>!s.group||!ids.has(s.group));
  if(loose.length) buckets.push({g:{id:"",name:"Ungrouped",color:"#94a3b8"}, items:loose});
  return buckets.filter(b=>b.items.length);
}
function wsGrids(roster){
  const buckets=wsBuckets(roster);
  if(!buckets) return `<div class="ws-grid cols-${wsGridCols}">${roster.map(wsCard).join("")}</div>`;
  return buckets.map(b=>{
    const key=wsGroupKey(b.g), off=WS_GCOLLAPSED.has(key);
    const held=b.items.filter(s=>wsHolder(s.slot)||(s.status||{}).mirror).length;
    const unverified=b.items.filter(s=>!wsHolder(s.slot)&&!(s.status||{}).mirror&&wsUnknown(s)).length;
    return `<div class="ws-group" data-gkey="${esc(key)}">
    <div class="ws-ghead">
      <button class="ws-gtoggle" title="Collapse or expand this group">${off?"\u25b8":"\u25be"}</button>
      <span class="ws-gdot" style="background:${esc(b.g.color||"#94a3b8")}"></span>
      <span class="ws-gname">${esc(b.g.name)}</span><span class="ws-gcount">${b.items.length}</span>
      ${off?`<span class="ws-gheld">${held} occupied \u00b7 ${b.items.length-held-unverified} free${unverified?` · ${unverified} unverified`:""}</span>`:""}
    </div>
    <div class="ws-grid cols-${wsGridCols}"${off?" hidden":""}>${b.items.map(wsCard).join("")}</div>
  </div>`;
  }).join("");
}

function wsSetGroupCollapsed(key,on){
  if(on) WS_GCOLLAPSED.add(key); else WS_GCOLLAPSED.delete(key);
}

let wsGroupPanelOpen=false;

function renderWorkspaces(){ keepDrafts(drawWorkspaces); }
function drawWorkspaces(){
  const box=document.getElementById("wsview");
  const roster=wsRoster().filter(s=>!wsPurposeFilter.length||wsPurposeFilter.includes(s.purpose||"general"));
  const occupied=roster.filter(s=>wsHolder(s.slot)||(s.status||{}).mirror).length;
  const free=roster.filter(s=>!wsHolder(s.slot)&&!(s.status||{}).mirror&&!wsUnknown(s)).length;
  const unknown=roster.length-occupied-free;
  const stats=`<div class="stats">
    <div class="stat"><div class="n">${roster.length}</div><div class="l">Workspaces</div></div>
    <div class="stat"><div class="n">${occupied}</div><div class="l">Occupied</div></div>
    <div class="stat"><div class="n">${free}</div><div class="l">Free</div></div>
    ${unknown?`<div class="stat"><div class="n">${unknown}</div><div class="l">Unverified</div></div>`:""}
  </div>`;
  const layout=`<div class="ws-layout"><span class="lbl">Layout</span>
    <div class="ws-seg">
      <button data-cols="3" class="${wsGridCols===3?"on":""}">3×2</button>
      <button data-cols="2" class="${wsGridCols===2?"on":""}">2×3</button>
    </div></div>`;
  const buckets=wsBuckets(roster);
  const allOff=buckets&&buckets.length&&buckets.every(b=>WS_GCOLLAPSED.has(wsGroupKey(b.g)));
  const collapse=buckets&&buckets.length?`<button class="ws-collapse-btn"
      title="Collapse or expand every group">${allOff?"\u21f2 Expand all":"\u21f1 Collapse all"}</button>`:"";
  const others=wsRoster().some(s=>s.target);
  const tools=SERVED?`<div class="ws-tools">
      <button class="ws-refresh-local btn" title="Check live status of the tracked workspaces on the main VM (this machine) and save the readings; never connects to other machines">↻ Check status</button>
      ${others?`<button class="ws-check-vm btn" title="Check live status of tracked workspaces on other machines and save the readings; does not start machines">↻ Check other machines</button>`:""}
      <button class="ws-groups-btn${wsGroupPanelOpen?" on":""}">\u2699 Groups</button>
      <button class="primary ws-track-btn">\uff0b Track workspace</button>
    </div>`:"";
  const purposeFilter=`<label>Purpose <select class="ws-purpose-filter" data-filter multiple>
    <option value="">All purposes</option>${Object.entries(WORKSPACES.purposes||{general:"General"}).map(([id,label])=>
      `<option value="${esc(id)}"${wsPurposeFilter.includes(id)?" selected":""}>${esc(label)}</option>`).join("")}</select></label>`;
  box.innerHTML = `<div class="ws-toolbar">${stats}<div class="ws-toolbar-r">${purposeFilter}${layout}${collapse}${tools}</div></div>`
    + (wsGroupPanelOpen?`<div class="ws-gpanel">${wsGroupPanelHtml()}</div>`:"")
    + wsGrids(roster);
  box.querySelector(".ws-purpose-filter").addEventListener("change",e=>{
    wsPurposeFilter=msVals(e.target); renderWorkspaces();
  });
  // layout toggle
  box.querySelectorAll(".ws-seg button").forEach(b=>b.addEventListener("click",()=>{
    wsGridCols=Number(b.dataset.cols); renderWorkspaces();
  }));
  // group collapse / expand
  box.querySelectorAll(".ws-ghead").forEach(h=>h.addEventListener("click",()=>{
    const key=h.closest(".ws-group").dataset.gkey;
    wsSetGroupCollapsed(key,!WS_GCOLLAPSED.has(key));
    renderWorkspaces();
  }));
  const collapseBtn=box.querySelector(".ws-collapse-btn");
  if(collapseBtn) collapseBtn.addEventListener("click",()=>{
    box.querySelectorAll(".ws-group").forEach(g=>wsSetGroupCollapsed(g.dataset.gkey,!allOff));
    renderWorkspaces();
  });
  // roster: track / untrack / group
  const trackBtn=box.querySelector(".ws-track-btn");
  if(trackBtn) trackBtn.addEventListener("click",wsTrackDialog);
  box.querySelectorAll(".ws-term[data-wsid]").forEach(b=>b.addEventListener("click",()=>
    termOpen({kind:"workspace",workspace:b.dataset.wsid},"ws-"+b.dataset.wsid)));
  box.querySelectorAll(".ws-edit").forEach(b=>b.addEventListener("click",()=>wsEditDialog(b.dataset.slot)));
  box.querySelectorAll(".ws-refresh, .ws-refresh-local, .ws-check-vm").forEach(b=>b.addEventListener("click",async()=>{
    b.disabled=true;
    try{ await wsRefresh(b.dataset.slot||null,b.classList.contains("ws-check-vm")?"remote":"local"); }
    catch(e){ alert(e.message); }
    finally{ b.disabled=false; }
  }));
  box.querySelectorAll(".ws-log").forEach(b=>b.addEventListener("click",()=>{
    wsShowLog(b.dataset.slot).catch(e=>alert(e.message));
  }));
  const groupsBtn=box.querySelector(".ws-groups-btn");
  if(groupsBtn) groupsBtn.addEventListener("click",()=>{ wsGroupPanelOpen=!wsGroupPanelOpen; renderWorkspaces(); });
  box.querySelectorAll(".ws-untrack").forEach(b=>b.addEventListener("click",()=>wsUntrackDialog(b.dataset.slot)));
  box.querySelectorAll(".ws-group-btn").forEach(b=>b.addEventListener("click",e=>{
    e.stopPropagation();
    const menu=b.closest(".ws-head").parentElement.querySelector(".ws-gmenu");
    const wasHidden=menu.hidden;
    box.querySelectorAll(".ws-gmenu").forEach(m=>m.hidden=true);
    menu.hidden=!wasHidden;
  }));
  box.querySelectorAll(".ws-gopt[data-gid]").forEach(b=>b.addEventListener("click",()=>{
    wsRosterPost("/api/ws-meta/"+encodeURIComponent(b.dataset.slot),{group:b.dataset.gid});
  }));
  box.querySelectorAll(".ws-gnew").forEach(b=>b.addEventListener("click",()=>
    wsNewGroup(b.closest(".ws-gmenu").dataset.slot)));
  // group manager rows
  box.querySelectorAll(".ws-gsave").forEach(b=>b.addEventListener("click",()=>{
    const row=b.closest(".ws-grow");
    wsRosterPost("/api/ws-groups",{action:"edit", id:row.dataset.gid,
      name:row.querySelector(".ws-gnamein").value, color:row.querySelector(".ws-gcolor").value});
  }));
  box.querySelectorAll(".ws-gdel").forEach(b=>b.addEventListener("click",()=>{
    const row=b.closest(".ws-grow");
    if(!confirm("Delete this group? Its workspaces become ungrouped.")) return;
    wsRosterPost("/api/ws-groups",{action:"delete", id:row.dataset.gid});
  }));
  const addBtn=box.querySelector(".ws-gaddbtn");
  if(addBtn) addBtn.addEventListener("click",()=>{
    const row=addBtn.closest(".ws-grow");
    const name=row.querySelector(".ws-gnamein").value.trim();
    if(!name){ row.querySelector(".ws-gnamein").focus(); return; }
    wsRosterPost("/api/ws-groups",{action:"add", name, color:row.querySelector(".ws-gcolor").value});
  });
  // wire controls
  box.querySelectorAll(".ws-free").forEach(b=>b.addEventListener("click",async()=>{
    if(!confirm("Return every repository to its manifest revision and sync before freeing this workspace? You will be asked before stashing changes or returning an unexpected branch.")) return;
    const msg=b.closest(".ws-actions").querySelector(".ws-msg");
    b.disabled=true;
    try{
      const job=await wsSlotPost(b.dataset.slot,{action:"free"},msg);
      if(job?.status==="approval_required") wsReturnApprovalDialog(b.dataset.slot,job);
    }finally{ b.disabled=false; }
  }));
  box.querySelectorAll(".ws-sync").forEach(b=>b.addEventListener("click",()=>wsSyncSlot(b.dataset.slot)));
  box.querySelectorAll(".ws-occupy-task").forEach(b=>b.addEventListener("click",()=>{
    const wrap=b.closest(".ws-occupy-box");
    const sel=wrap.querySelector(".ws-pick"); const msg=wrap.querySelector(".ws-msg");
    if(!sel.value){ msg.textContent="Pick a task first."; return; }
    wsSlotPost(wrap.dataset.slot,{action:"occupy",type:"task",task_id:sel.value},msg);
  }));
  box.querySelectorAll(".ws-occupy-adhoc").forEach(b=>b.addEventListener("click",()=>{
    const wrap=b.closest(".ws-occupy-box");
    const lbl=wrap.querySelector(".ws-adhoc-label"); const tag=wrap.querySelector(".ws-adhoc-tag");
    const msg=wrap.querySelector(".ws-msg");
    if(!lbl.value.trim()){ msg.textContent="Describe the ad-hoc hold first."; return; }
    wsSlotPost(wrap.dataset.slot,{action:"occupy",type:"adhoc",label:lbl.value.trim(),tag:tag.value},msg);
  }));
}

// ---- column toggles ----
function buildColumns(){
  const colsBox=document.getElementById("cols");
  colsBox.innerHTML="";
  COLUMNS.forEach(c=>{
    const lab=document.createElement("label"); lab.className="dd-opt";
    lab.innerHTML=`<input type="checkbox" ${c.on?"checked":""}> ${esc(c.label)}`;
    const cb=lab.querySelector("input");
    cb.addEventListener("change",()=>{ c.on=cb.checked; render(); });
    colsBox.appendChild(lab);
  });
}

function renderStats(){
  const categories=checkedVals("category");
  const category=categories.length===1 ? categories[0] : "";
  const scope = categories.length ? workTasks().filter(t=>categories.includes(t.category)) : workTasks();
  const c={}; scope.forEach(t=>c[t.status]=(c[t.status]||0)+1);
  const open=scope.filter(t=>!["done","cancelled"].includes(t.status));
  const est=open.reduce((s,t)=>s+(t.cost_hours||0),0);
  const cards=[
    ["Total",scope.length],["Open",open.length],
    ["In&nbsp;progress",c["in-progress"]||0],["Blocked",c["blocked"]||0],
    ["Todo",c["todo"]||0],["Done",c["done"]||0],
    ["Est&nbsp;remaining",est+"h"],
  ];
  if(category==="development"){
    const ws=new Set(open.map(t=>t.workspace).filter(Boolean));
    cards.push(["Workspaces&nbsp;busy",ws.size]);
  } else if(category==="planning"){
    cards.push(["With&nbsp;Jira",scope.filter(t=>t.jira).length]);
  }
  document.getElementById("stats").innerHTML=cards.map(([l,n])=>
    `<div class="stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");
}

// ---- events ----
document.getElementById("q").addEventListener("input",render);
document.getElementById("sort").addEventListener("change",e=>{
  sortState.key=e.target.value;
  sortState.dir = (e.target.value==="created"||e.target.value==="worked"||e.target.value==="cost")?-1:1;
  render();
});
["o-hidedone","o-jira","o-ws"]
  .forEach(id=>document.getElementById(id).addEventListener("change",render));
document.querySelectorAll("#o-jira,#o-ws,#o-hidedone").forEach(cb=>
  cb.addEventListener("change",()=>cb.closest(".chip").classList.toggle("on",cb.checked)));
document.getElementById("reset").addEventListener("click",()=>{
  document.getElementById("q").value="";
  document.querySelectorAll('.dd-panel input[data-group]').forEach(cb=>{cb.checked=false;});
  DD_GROUPS.forEach(updateDdLabel);
  document.querySelectorAll(".dd.open").forEach(o=>o.classList.remove("open"));
  sortState.key="priority"; sortState.dir=1; document.getElementById("sort").value="priority";
  const hd=document.getElementById("o-hidedone"); hd.checked=true; hd.closest(".chip").classList.add("on");
  ["o-jira","o-ws"].forEach(id=>{const cb=document.getElementById(id); cb.checked=false; cb.closest(".chip").classList.remove("on");});
  render();
});

// ============================================================================
// Reviews section — incoming feature reviews. Records are task-owner entries
// (tm.py, category "code-review"): one row per feature with its PRs, the
// consolidated review state and the registered review drafts.
// ============================================================================
// Rows that need me come first, then those waiting on the author or a merge.
const RV_ATTENTION = ["pending","waiting-for-re-review","in-progress","commented",
  "changes-requested","waiting-for-author","approved","merged"];
function reviewState(t){ const p=prs(t); return p.length?consolidateReviewStatus(p):"none"; }
function reviewWaitsOnMe(t){
  return !["done","cancelled"].includes(t.status) && prs(t).length>0 && !reviewIsHandled(t) &&
    !["approved","merged","waiting-for-author"].includes(reviewState(t));
}
function buildReviewFilters(){
  if(!document.getElementById("rv-state")) return;
  const all=reviewTasks(), allPrs=all.flatMap(t=>prs(t));
  const fill=(id, vals, label=v=>v)=>{
    const sel=document.getElementById(id); const keep=msVals(sel);
    sel.innerHTML='<option value="">All</option>'+vals.map(v=>
      `<option value="${esc(v)}"${keep.includes(v)?" selected":""}>${esc(label(v))}</option>`).join("");
  };
  const states=all.map(reviewState);
  fill("rv-state", [...RV_ATTENTION,"none"].filter(s=>states.includes(s)));
  const levels=all.map(t=>reviewImpact(t).level);
  fill("rv-impact", Object.keys(RV_ATTN_LEVELS).filter(l=>levels.includes(l)), l=>RV_ATTN_LEVELS[l]);
  fill("rv-author", uniq(allPrs.map(r=>r.author||"?")).sort());
  fill("rv-repo", uniq(allPrs.map(r=>r.repo||"?")).sort());
}
// The reviews every filter but Hide handled lets through: the scan button works on
// these, so a hidden handled review is still looked at and can come back.
function reviewMatches(){
  const q=(document.getElementById("rv-q").value||"").trim().toLowerCase();
  const states=msVals("rv-state"), authors=msVals("rv-author"), repos=msVals("rv-repo");
  const impacts=msVals("rv-impact");
  const hideDone=document.getElementById("rv-hidedone").checked;
  const needDraft=document.getElementById("rv-hasdraft").checked;
  const needUpdates=document.getElementById("rv-updated").checked;
  const rank=t=>idx([...RV_ATTENTION,"none"],reviewState(t));
  return reviewTasks().filter(t=>{
    const p=prs(t);
    if(hideDone && ["done","cancelled"].includes(t.status)) return false;
    if(!msHas(states,reviewState(t))) return false;
    if(!msHas(impacts,reviewImpact(t).level)) return false;
    if(!msAny(authors,p.map(r=>r.author||"?"))) return false;
    if(!msAny(repos,p.map(r=>r.repo||"?"))) return false;
    if(needDraft && !taskHasDraft(t)) return false;
    if(needUpdates && !reviewUpdates(t).length) return false;
    if(q){
      const hay=[t.id,t.title,t.description,t.context,t.jira,t.workspace,(t.notes||[]).join(" "),
                 p.map(r=>[r.repo,r.pr_number,r.author,r.branch].join(" ")).join(" ")]
                 .join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  }).sort((a,b)=>rank(a)-rank(b)||(b.created||"").localeCompare(a.created||"")||(a.id<b.id?-1:a.id>b.id?1:0));
}
function reviewRows(){
  const rows=reviewMatches();
  return document.getElementById("rv-hidehandled").checked?rows.filter(t=>!reviewIsHandled(t)):rows;
}
// ---- several reviews at once: Mark handled, Re-review ----
const reviewPicked=new Set();
let reviewBulkNote="", reviewBulkBusy=false;
function renderReviewBulk(rows){
  const bar=document.getElementById("rv-bulk"); if(!bar) return;
  const can=rows.filter(t=>SERVED&&taskHasOpenReview(t)), ids=new Set(can.map(t=>t.id));
  [...reviewPicked].forEach(id=>{ if(!ids.has(id)) reviewPicked.delete(id); });   // never act on a hidden row
  const n=reviewPicked.size, off=n&&!reviewBulkBusy?"":" disabled";
  bar.style.display=can.length?"":"none";
  bar.innerHTML=`<label><input type="checkbox" id="rv-pick-all" aria-label="Select all visible open reviews"> Select visible</label>
    <span role="status">${n} selected</span>
    <button type="button" class="btn" data-rv-bulk="handled"${off}>\u2713 Mark handled</button>
    <button type="button" class="btn" data-rv-bulk="again"${off}>\u21bb Review again\u2026</button>
    <span role="status">${esc(reviewBulkNote)}</span>`;
  const all=bar.querySelector("#rv-pick-all");
  all.checked=n>0&&n===can.length; all.indeterminate=n>0&&n<can.length;
  all.addEventListener("change",()=>{
    reviewPicked.clear(); if(all.checked) can.forEach(t=>reviewPicked.add(t.id));
    reviewBulkNote=""; renderReviews();
  });
  bar.querySelectorAll("[data-rv-bulk]").forEach(b=>b.addEventListener("click",()=>reviewBulk(b.dataset.rvBulk)));
}
async function reviewBulk(what){
  const ids=[...reviewPicked];
  if(!ids.length||reviewBulkBusy) return;
  const again=what==="again";
  if(again&&!confirm(`Queue ${ids.length} automatic review${ids.length===1?"":"s"} now (${ids.join(", ")})?\n\nEach one starts a Claude run. They share the review workspaces, so some wait their turn, and they do not count against the scan's daily limit. Nothing is posted unless automatic posting is on in Settings.`)) return;
  reviewBulkBusy=true; reviewBulkNote=`Working on ${ids.length}\u2026`; renderReviews();
  const failed=[];
  for(const id of ids){
    try{
      await reviewPostCall(again?"/api/reviews/auto-review":"/api/reviews/handled",
        again?{task_id:id}:{task_id:id,handled:true});
      reviewPicked.delete(id);
    }catch(e){ failed.push(`${id}: ${e.message}`); }
  }
  reviewBulkBusy=false;
  reviewBulkNote=`${ids.length-failed.length} ${again?"queued":"marked handled"}`+(failed.length?` \u00b7 ${failed.length} not: ${failed.join("; ")}`:"");
  try{ await reviewTasksReload(); }
  catch(e){ reviewBulkNote+=" \u00b7 the list could not be refreshed"; }
  buildSections(); renderReviews();
  if(again) refreshActionQueue();
}
// Automatic reviews that keep failing before they start (same rule as review_auto.outage).
function reviewOutage(tasks){
  let ran=""; const failed=[];
  tasks.forEach(t=>{
    const a=t.auto_review||{};
    if(a.environment){ if(!["done","cancelled"].includes(t.status)) failed.push(a); }
    else if(["done","failed"].includes(a.state)&&String(a.at||"")>ran) ran=String(a.at||"");
  });
  const now=failed.filter(a=>String(a.at||"")>ran).sort((x,y)=>String(x.at)<String(y.at)?-1:1);
  const count=now.reduce((n,a)=>n+Number(a.environment),0);
  return count<2?null:{count,since:now[0].at,cause:now[now.length-1].detail||""};
}
function renderReviewOutage(){
  const box=document.getElementById("rv-outage"); if(!box) return;
  const out=reviewOutage(reviewTasks());
  box.hidden=!out;
  box.textContent=out?`Automatic reviews are down: ${out.count} could not start since ${formatPortalDate(out.since)}. Cause: ${out.cause}`:"";
}
function reviewRowHtml(t){
  const p=prs(t), state=reviewState(t), draft=reviewDraftList(t)[0];
  const closed=["done","cancelled"].includes(t.status);
  const prCell=p.length?p.map(r=>`<a href="${esc(r.pr_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(r.repo)}#${esc(r.pr_number)}</a>${r.merged?" ✓":""}`).join("<br>"):"—";
  const day=draft?esc(formatPortalDate(String(draft.updated_at||"").slice(0,10))):"";
  const written=draft?esc(`Review written ${formatPortalDate(draft.updated_at)}`):"";
  const draftCell=!draft?"—":(SERVED
    ?`<a class="rv-report" href="/review-drafts/${encodeURIComponent(t.id)}/${encodeURIComponent(draft.id)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="${written} - open it">${day}</a>`
    :`<span title="${written}">${day}</span>`)
    +(draft.pass&&draft.pass.n>1?` <span class="badge rv-pass" title="${esc(reviewPassTitle(draft.pass))}">pass ${draft.pass.n}</span>`:"")
    +(draft.findings?`<div class="rv-findings">${reviewCountsHtml(draft)}</div>`:"");
  const age=daysSince(t.created), impact=reviewImpact(t);
  const impactCell=!impact.score?`<td data-sort-value="0"><span class="muted">—</span></td>`
    :`<td data-sort-value="${impact.score}" title="${esc(impact.prs.map(p=>`${p.label}: ${p.score}/5 ${RV_IMPACT_LABELS[p.score]||""}. ${p.reason}`).join("\n"))}">`
      +`${reviewImpactBadge(impact)}<br><small class="rv-attn rv-attn-${impact.level}">${RV_ATTN_LEVELS[impact.level]}</small></td>`;
  return `<td class="id">${SERVED&&taskHasOpenReview(t)?`<input type="checkbox" class="rv-pick" value="${esc(t.id)}" aria-label="Select ${esc(t.id)}"${reviewPicked.has(t.id)?" checked":""}> `:""}${esc(t.id)}</td>`+
    `<td class="title-cell"><div class="title-line">`+
      `<button class="task-toggle" aria-expanded="false" title="Expand review details">▸</button>`+
      `<span class="title-text">${esc(t.title)}</span>${aiReviewMarker(t)}${reviewHoldMarker(t)}${reviewFeedbackMarker(t)}${reviewInstructionsMarker(t)}</div></td>`+
    `<td>${prCell}</td>`+
    `<td>${p.length?esc(uniq(p.map(r=>r.author||"?")).join(", ")):"—"}</td>`+
    `<td data-sort-value="${idx([...RV_ATTENTION,"none"],state)}">${p.length?`<span class="badge rv-${esc(state)}">${esc(state)}</span>`:"—"}${reviewUpdatesMarker(t)}${reviewHandledMarker(t)}`+
      `${closed?` <span class="badge s-${esc(t.status)}">${esc(t.status)}</span>`:""}</td>`+
    impactCell+
    reviewVerdictCell(t)+
    `<td data-sort-value="${esc(draft?draft.updated_at||"":"")}">${draftCell}</td>`+
    `<td>${t.jira?`<a href="${JIRA_BASE+encodeURIComponent(t.jira)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(t.jira)}</a>`:"—"}</td>`+
    `<td data-sort-value="${esc(t.created||"")}">${t.created?esc(formatPortalDate(String(t.created).slice(0,10))):"—"}</td>`+
    `<td data-sort-value="${age==null?-1:age}">${age==null?"—":age+"d"}</td>`+
    `<td class="rv-actions-cell">${SERVED?`<button type="button" class="btn rv-actions" aria-haspopup="menu" aria-expanded="false" title="Actions" aria-label="Actions for ${esc(t.id)}">⋯</button>`:""}</td>`;
}
// Verdict column. One PR: what the newest pass recommends, then what GitHub already got -
// from that pass, or from an earlier one when the newest was not posted. Several PRs: one
// line per PR, in the order of the PRs column.
const RV_VERDICT_RANK={approve:1,comment:2,"request-changes":3};
function reviewVerdictCell(t){
  const drafts=reviewDraftList(t), draft=drafts[0], verdicts=reviewVerdicts(draft);
  if(!verdicts.length&&!drafts.some(d=>reviewVerdicts(d).length)) return `<td data-sort-value="0"><span class="muted"${draft?' title="This review has no findings file: its verdict is in the report."':""}>—</span></td>`;
  if(prs(t).length>1){
    const per=reviewPrVerdicts(t);
    return `<td data-sort-value="${Math.max(0,...per.map(v=>RV_VERDICT_RANK[v.verdict]||0))}"><ul class="rv-verdicts">`
      +per.map(v=>`<li title="${esc(v.label)}"><span class="rv-pr-no">#${esc(v.pr.pr_number)}</span> ${reviewPrVerdictHtml(v)} <small>${reviewPrPostHtml(v)}</small></li>`).join("")+`</ul></td>`;
  }
  const before=drafts.slice(1).find(d=>(d.posts||[]).length), old=before&&reviewPosted(before);
  const posted=reviewPostedHtml(draft)
    ||(old?`<span class="rv-posted-old" title="${esc(`Posted from ${before.pass?`pass ${before.pass.n}`:"an earlier review"}; the newest pass is not posted.\n${old.title}`)}">on GitHub: ${esc(old.verdicts.join(", "))}${before.pass?` · pass ${before.pass.n}`:""}</span>`
           :`<span class="muted">not posted</span>`);
  return `<td data-sort-value="${Math.max(...verdicts.map(v=>RV_VERDICT_RANK[v]||0))}">${reviewVerdictsHtml(verdicts)}<br><small>${posted}</small></td>`;
}
// One actions menu per row (the ⋯ button) instead of a button each. Every action is always
// listed; one that cannot run is disabled and says why in its tooltip.
function reviewActions(t){
  if(!SERVED) return [];
  const draft=reviewDraftList(t)[0], open=taskHasOpenReview(t), now=reviewNowState(t), hold=reviewHold(t);
  const shut=["done","cancelled"].includes(t.status)?"This review is closed.":"Every PR of this review is merged or closed.";
  const cannot=!draft?"No review was written yet."
    :!draft.findings?"This draft has no findings file (written before posting from the portal existed); it can only be viewed."
    :["done","cancelled"].includes(t.status)?"This review is closed.":"";
  const post=(mode,label,title)=>({act:"post-"+mode,label,title,off:cannot,draft:draft?draft.id:""});
  return [
    {label:"View review",title:"Open the newest review report in a new tab",off:draft?"":"No review was written yet.",
      href:draft?`/review-drafts/${encodeURIComponent(t.id)}/${encodeURIComponent(draft.id)}`:""},
    post("comments","Post comments…","Post the findings as review comments, one review per PR, without a verdict. Shows what will be posted first."),
    post("verdict","Post verdict…","Approve, comment or request changes per PR; findings not posted yet go with it. Shows what will be posted first."),
    {sep:true},
    now?{act:"review-now",label:now.label,title:now.title,off:now.busy?now.title:""}
       :{act:"review-now",label:taskHasDraft(t)?"↻ Re-review now…":"✦ Review now…",off:shut},
    {act:"show",focus:".rv-fb-text",label:"✎ Give feedback…",
      title:"Shows the feedback box in the review's details: feedback revises the report and teaches the reviewer.",
      off:!(t.review_drafts||[]).length?"Feedback is given on a written review; there is none yet.":open?"":shut},
    hold&&hold.auto?{act:"show",label:"⌂ Take on by hand…",off:`The automatic review holds ${hold.label} while it runs.`}
      :hold?{act:"show",focus:"[data-review-free]",label:`⌂ Manual review in ${hold.label}…`,title:"Shows the workspace line in the review's details, where the workspace is freed."}
      :{act:"show",focus:".rv-ws-pick, [data-review-take]",label:"⌂ Take on by hand…",off:open?"":shut,
        title:"Shows the workspace picker in the review's details, for a review by hand in a free review workspace."},
    {sep:true},
    reviewIsHandled(t)?{act:"unhandled",label:"\u21ba Needs my attention",
        title:"List this review as needing you again, until you post a review of it or mark it handled."}
      :{act:"handled",label:"\u2713 Mark handled",off:open?"":shut,
        title:"Nothing for you to do here now: it is hidden by Hide handled and no longer counts as waiting on you, until new commits, comments or a new review pass bring it back."},
  ];
}
function reviewMenuHtml(items){
  return items.map(i=>i.sep?`<div class="menu-sep" role="separator"></div>`
    :i.href&&!i.off?`<a role="menuitem" href="${esc(i.href)}" target="_blank" rel="noopener" title="${esc(i.title||"")}">${esc(i.label)}</a>`
    :`<button type="button" role="menuitem" data-act="${esc(i.act||"")}"${i.draft?` data-draft="${esc(i.draft)}"`:""}${i.focus?` data-focus="${esc(i.focus)}"`:""}`
      +`${i.off?" disabled":""} title="${esc(i.off||i.title||"")}">${esc(i.label)}</button>`).join("");
}
// The rows may have been rebuilt while the menu was open: act on the review as it is now.
function reviewAct(tid,item){
  const t=TASKS.find(x=>x.id===tid), act=item.dataset.act;
  if(!t) return;
  if(act==="post-comments"||act==="post-verdict") return reviewPostDialog(t,item.dataset.draft,act.slice(5));
  if(act==="review-now") return reviewNow(tid,{});
  if(act==="handled"||act==="unhandled") return reviewSetHandled(tid,act==="handled");
  const tr=document.querySelector(`#rv-body tr.task[data-id="${CSS.escape(tid)}"]`);
  if(!tr) return;
  if(!tr.classList.contains("rv-open")) tr.click();
  const target=item.dataset.focus&&tr.nextElementSibling.querySelector(item.dataset.focus);
  if(target){ target.scrollIntoView({block:"center"}); target.focus(); }
}
// Mark handled / Needs my attention: the task owner keeps the mark, the list follows.
async function reviewSetHandled(tid,handled){
  try{
    await reviewPostCall("/api/reviews/handled",{task_id:tid,handled});
    const tr=await fetch("/api/tasks",{cache:"no-store"});
    const td=tr.ok?await tr.json():{};
    if(td.tasks){ TASKS=td.tasks; if(td.workspaces) WORKSPACES=td.workspaces; buildFilters(); render(); buildSections(); }
  }catch(e){ alert(e.message); }
}
// The confirmation dialog's body: per PR what would be posted, from pr-review's plan.
function reviewPlanHtml(plan,mode){
  const n=(count,one,many)=>`${count} ${count===1?one:many}`;
  return plan.prs.map(pr=>{
    const go=["post","confirm-stale"].includes(pr.action);
    const chosen=pr.action==="skip"?"skip":RV_EVENT_VERDICT[pr.event]||pr.recommended;
    const pick=mode!=="verdict"?"":`<select data-rv-event="${esc(pr.pr_url)}" aria-label="Verdict for ${esc(pr.label)}">`
      +[...RV_VERDICTS,"skip"].map(v=>`<option value="${v}"${v===chosen?" selected":""}>${v==="skip"?"skip this PR":v}${v===pr.recommended?" (recommended)":""}</option>`).join("")+`</select>`;
    const items=[...pr.inline.map(f=>({...f,how:"inline"})),
      ...pr.in_body.map(f=>({...f,how:"in the review body: "+f.reason})),
      ...pr.replies.map(f=>({...f,how:"reply in its thread"}))];
    const parts=[pr.inline.length?n(pr.inline.length,"inline comment","inline comments"):"",
      pr.in_body.length?n(pr.in_body.length,"finding","findings")+" in the review body":"",
      pr.replies.length?n(pr.replies.length,"thread reply","thread replies"):""].filter(Boolean);
    const extra=[pr.already_posted?`${pr.already_posted} already posted`:"",
      pr.filtered_out?`${pr.filtered_out} left out by Settings › Reviews`:""].filter(Boolean);
    return `<section class="rv-plan-pr${go?"":" rv-plan-off"}">
      <header><a href="${esc(pr.pr_url)}" target="_blank" rel="noopener">${esc(pr.label)}</a>${pick}</header>`
      +(go?`<div>${esc(parts.join(" · ")||"verdict only, no comments")}</div>`
          :`<div class="${pr.action==="blocked"?"rv-plan-bad":"muted"}">${pr.action==="blocked"?"Not posted: ":""}${esc(pr.reason)}</div>`)
      +(go&&pr.stale?`<div class="rv-plan-warn">⚠ This PR changed since the review: reviewed <code>${esc((pr.head_reviewed||"").slice(0,12))}</code>, now <code>${esc((pr.head_live||"").slice(0,12))}</code>. You will be asked to confirm.</div>`:"")
      +(go?pr.warnings.filter(w=>!pr.stale||!w.startsWith("the PR head moved")).map(w=>`<div class="rv-plan-warn">⚠ ${esc(w)}</div>`).join(""):"")
      +(go&&pr.stale?pr.warnings.filter(w=>w.includes("no longer in the PR")).map(()=>`<div class="rv-plan-warn">⚠ The reviewed commit is gone from the PR (branch rewritten): every finding goes into the review body.</div>`).join(""):"")
      +(extra.length?`<small class="muted">${esc(extra.join(" · "))}</small>`:"")
      +(go&&items.length?`<details><summary>${n(items.length,"finding","findings")} to post</summary><ul>`
        +items.map(f=>`<li><span class="rv-sev rv-sev-${esc(f.severity)}">${esc(f.severity)}</span> <code>${esc(f.where||"general")}</code> <small class="muted">${esc(f.how)}</small></li>`).join("")+`</ul></details>`:"")
      +`</section>`;
  }).join("");
}
// The dialog repeats the impact, so a high-impact review is not posted unread by accident.
function reviewImpactNote(t){
  const i=reviewImpact(t);
  if(!i.score) return "";
  const advice={full:"read the review and the change line by line before posting",
    skim:"skim the review before posting",trust:"fine to post as is"}[i.level];
  return `<p class="rv-impact-note rv-attn-${i.level}">Impact ${i.score}/5 (${RV_IMPACT_LABELS[i.score]||""}): ${advice}.</p>`;
}
async function reviewPostCall(path,body){ return postJson(path,body); }
// Post comments / Post verdict: show the plan (GitHub reads only), post on confirm.
// A PR whose head moved since the review needs a second, explicit confirmation.
function reviewPostDialog(t,draftId,mode){
  if(!SERVED) return;
  const overlay=document.createElement("div");
  overlay.className="task-bulk-overlay";
  overlay.innerHTML=`<form class="task-bulk-dialog rv-post-dialog" role="dialog" aria-modal="true" aria-labelledby="rv-post-title">
    <h3 id="rv-post-title">${mode==="verdict"?"Post verdict":"Post comments"} · ${esc(t.id)}</h3>
    <p>${esc(t.title||"")}</p>${reviewImpactNote(t)}
    <div class="rv-post-plan" aria-live="polite"></div>
    <div class="task-bulk-actions"><button type="button" class="btn" data-rv-cancel>Cancel</button>
      <span class="task-bulk-error" role="status"></span>
      <button type="submit" class="primary" data-rv-submit disabled>Post</button></div></form>`;
  const planEl=overlay.querySelector(".rv-post-plan"), error=overlay.querySelector(".task-bulk-error");
  const submit=overlay.querySelector("[data-rv-submit]");
  const events={};
  let plan=null, token=0;
  const close=dialogShell(overlay);
  overlay.querySelector("[data-rv-cancel]").addEventListener("click",close);
  const load=async()=>{
    const mine=++token;
    plan=null; submit.disabled=true; error.textContent="";
    if(!planEl.innerHTML) planEl.textContent="Checking the PRs on GitHub…";
    else planEl.classList.add("rv-plan-busy");
    try{
      const data=await reviewPostCall("/api/reviews/post-plan",{task_id:t.id,draft_id:draftId,mode,events});
      if(mine!==token) return;
      plan=data.plan;
      planEl.innerHTML=reviewPlanHtml(plan,mode);
      planEl.querySelectorAll("[data-rv-event]").forEach(sel=>sel.addEventListener("change",()=>{
        events[sel.dataset.rvEvent]=sel.value; load(); }));
      submit.disabled=!plan.postable;
      submit.textContent=plan.postable?`Post to ${plan.postable} PR${plan.postable===1?"":"s"}`:"Nothing to post";
    }catch(e){
      if(mine!==token) return;
      if(!plan) planEl.textContent="";
      error.textContent=e.message;
    }finally{ if(mine===token) planEl.classList.remove("rv-plan-busy"); }
  };
  overlay.querySelector("form").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!plan||!plan.postable) return;
    const go=plan.prs.filter(pr=>["post","confirm-stale"].includes(pr.action));
    const stale=go.filter(pr=>pr.action==="confirm-stale");
    if(stale.length&&!confirm(`${stale.map(pr=>pr.label).join(", ")} changed since this review was written.\n\n`
        +"The findings refer to the older revision and may no longer apply. Are you sure you want to post them?")) return;
    submit.disabled=true; error.textContent="";
    try{
      const data=await reviewPostCall("/api/reviews/post",{task_id:t.id,draft_id:draftId,mode,events,
        allow_stale:stale.length>0,expect:Object.fromEntries(go.map(pr=>[pr.pr_url,pr.head_live]))});
      close();
      await pollAlign(data.align_job,"Posting review…");
      const tr=await fetch("/api/tasks",{cache:"no-store"});
      const td=tr.ok?await tr.json():{};
      if(td.tasks){ TASKS=td.tasks; if(td.workspaces) WORKSPACES=td.workspaces; buildFilters(); render(); buildSections(); }
    }catch(e){
      if(overlay.isConnected){ error.textContent=e.message; submit.disabled=false; }
      else alert(e.message);
    }
  });
  load();
}
function renderReviewStats(){
  const open=reviewTasks().filter(t=>!["done","cancelled"].includes(t.status));
  const by={}; open.forEach(t=>{ const s=reviewState(t); by[s]=(by[s]||0)+1; });
  const cards=[
    ["Open",open.length],
    ["Waiting&nbsp;on&nbsp;me",open.filter(reviewWaitsOnMe).length],
    ["Handled",open.filter(reviewIsHandled).length],
    ["Re-review",by["waiting-for-re-review"]||0],
    ["Waiting&nbsp;author",by["waiting-for-author"]||0],
    ["Approved",by["approved"]||0],
    ["With&nbsp;draft",open.filter(taskHasDraft).length],
    ["Open&nbsp;PRs",open.flatMap(t=>prs(t)).filter(r=>!r.merged&&!r.closed).length],
  ];
  document.getElementById("rv-stats").innerHTML=cards.map(([l,n])=>
    `<div class="stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");
}
function renderReviewScanButton(rows){
  const btn=document.getElementById("review-scan");
  const n=openReviewTaskIds(rows).length, hidden=rows.length-reviewRows().length;
  btn.style.display=SERVED?"":"none";
  btn.disabled=!n;
  btn.title=n?`Probe GitHub for the unresolved PRs of the ${n} listed open review(s) and re-derive their state.`
               +(hidden?` ${hidden} of them handled and hidden: a scan is what brings them back.`:"")
             :"No listed review has an unresolved PR.";
  btn.textContent=`↻ Scan open reviews${n?` (${n})`:""}`;
  const auto=document.getElementById("review-auto-run");
  if(auto){
    const busy=typeof ACTION_UI!=="undefined"&&(ACTION_UI.jobs||[]).some(j=>j.kind==="auto-review-scan"&&["queued","running"].includes(j.status));
    auto.style.display=SERVED?"":"none";
    auto.disabled=!SERVED||busy;
    auto.title=busy?"A search for HSI reviews is already queued or running - see Actions"
      :"Look for open, ready PRs in the HSI repos (Settings \u203a Reviews), bundle each with the PRs delivered with it and review them in the free review workspaces.";
  }
}
function renderReviews(){
  const body=document.getElementById("rv-body");
  if(!body) return;
  // Re-rendering rebuilds the rows; keep the ones the user had expanded open.
  const open=new Set([...body.querySelectorAll("tr.task.rv-open")].map(tr=>tr.dataset.id));
  const typing=reviewFeedbackFocus(body);
  const matches=reviewMatches(), rows=reviewRows();
  const NCOLS=12;
  body.innerHTML="";
  if(!rows.length) body.innerHTML=`<tr><td class="empty" colspan="${NCOLS}">No reviews match the current filters.</td></tr>`;
  rows.forEach(t=>{
    const tr=document.createElement("tr"); tr.className="task"; tr.dataset.id=t.id;
    tr.innerHTML=reviewRowHtml(t);
    const actions=tr.querySelector(".rv-actions");
    if(actions) actions.addEventListener("click",event=>{
      event.stopPropagation();
      menuOpen(actions,reviewMenuHtml(reviewActions(t)),item=>reviewAct(t.id,item),"rv-menu");
    });
    const det=document.createElement("template");
    det.innerHTML=detailRow(t,NCOLS);
    const detEl=det.content.firstChild; detEl.style.display="none";
    const setOpen=show=>{
      detEl.style.display=show?"":"none";
      tr.classList.toggle("rv-open",show);
      const toggle=tr.querySelector(".task-toggle");
      toggle.textContent=show?"▾":"▸";
      toggle.title=(show?"Collapse":"Expand")+" review details";
      toggle.setAttribute("aria-expanded",String(show));
      if(show && !detEl.dataset.wired){ detEl.dataset.wired="1"; wireEditor(detEl,t); }
    };
    tr.addEventListener("click",()=>setOpen(detEl.style.display==="none"));
    const pick=tr.querySelector(".rv-pick");
    if(pick){
      pick.addEventListener("click",event=>event.stopPropagation());
      pick.addEventListener("change",()=>{
        if(pick.checked) reviewPicked.add(t.id); else reviewPicked.delete(t.id);
        reviewBulkNote=""; renderReviewBulk(rows);
      });
    }
    body.appendChild(tr); body.appendChild(detEl);
    if(open.has(t.id)) setOpen(true);
  });
  const spent=autoReviewTokensOn(isoDay(new Date()),reviewTasks());
  document.getElementById("rv-count").textContent=`Showing ${rows.length} of ${reviewTasks().length} reviews`
    +(matches.length>rows.length?` \u00b7 ${matches.length-rows.length} handled hidden`:"")
    +(spent?` \u00b7 automatic reviews today: ${tokensOfBudget(spent,reviewsCfg().auto_budget_day_ktok||0)}`:"");
  renderReviewStats();
  renderReviewOutage();
  renderReviewBulk(rows);
  renderReviewScanButton(matches);
  applyTableStandards(document.getElementById("sec-reviews"));
  if(typing) typing();
}
function resetReviewFilters(){
  document.getElementById("rv-q").value="";
  ["rv-state","rv-impact","rv-author","rv-repo"].forEach(id=>{
    const sel=document.getElementById(id);
    [...sel.options].forEach(o=>{ o.selected=false; }); msLabel(sel);
  });
  ["rv-hidedone","rv-hidehandled"].forEach(id=>{
    const cb=document.getElementById(id); cb.checked=true; cb.closest(".chip").classList.add("on");
  });
  ["rv-hasdraft","rv-updated"].forEach(id=>{
    const cb=document.getElementById(id); cb.checked=false; cb.closest(".chip").classList.remove("on");
  });
}
// Deep link (#review/T-123, and #task/T-123 for a review): show the row, expanded.
function goReview(t){
  selectSection("reviews");
  resetReviewFilters();
  if(["done","cancelled"].includes(t.status)){
    const hd=document.getElementById("rv-hidedone"); hd.checked=false; hd.closest(".chip").classList.remove("on");
  }
  if(reviewIsHandled(t)){
    const hh=document.getElementById("rv-hidehandled"); hh.checked=false; hh.closest(".chip").classList.remove("on");
  }
  renderReviews();
  const tr=document.querySelector(`#rv-body tr.task[data-id="${CSS.escape(t.id)}"]`);
  if(tr){ if(!tr.classList.contains("rv-open")) tr.click(); tr.scrollIntoView({block:"center"}); }
  setHash("review/"+t.id);
}
document.getElementById("rv-q").addEventListener("input",renderReviews);
["rv-state","rv-impact","rv-author","rv-repo"].forEach(id=>
  document.getElementById(id).addEventListener("change",renderReviews));
["rv-hidedone","rv-hidehandled","rv-hasdraft","rv-updated"].forEach(id=>{
  const cb=document.getElementById(id);
  cb.addEventListener("change",()=>{ cb.closest(".chip").classList.toggle("on",cb.checked); renderReviews(); });
});
document.getElementById("rv-reset").addEventListener("click",()=>{ resetReviewFilters(); renderReviews(); });

// ============================================================================
// Bugs section — HSI bug monitor (store: ~/tasks/bugs.json, owned by bm.py)
// ============================================================================
const SIGNALS = ["dormant","stalled","slow","moving","closed"];
const SIGNAL_ICON = {moving:"🟢", slow:"🟡", stalled:"🟠", dormant:"🔴", closed:"✅"};
const TRIAGE_STATES = ["untriaged","in-triage","triaged","deferred"];
const TRIAGE_VERDICTS = ["new","reproduction","duplicate","known-error","not-a-bug","not-ours"];
const BUG_SEVERITIES = ["critical","high","medium","low"];
const WATCH_STATES = ["active","muted","resolved"];
const JIRA_PRI_ORDER = ["Blocker","Critical","High","Medium","Low"];
const FAM_TAB = "__families__";
const PH_TAB = "__phenomena__";
// Bug tabs are saved filter presets, not categories.
const BUG_TABS = [
  ["open","Open"], ["new","New"], ["untriaged","Untriaged"],
  ["attention","Needs attention"], [FAM_TAB,"Families"], [PH_TAB,"Phenomena"], ["all","All"],
];
let bugTab = "open";
let bugSigFilter = new Set();
const bugSort = {key:"signal", dir:1};

function bugList(){ return (BUGS && BUGS.bugs) || []; }
function bugFamilies(){ return (BUGS && BUGS.families) || []; }
function famById(id){ return bugFamilies().find(f=>f.id===id)||null; }
function bugTri(b){ return b.triage||{}; }
function bugNeedsAttention(b){ return PortalPulse.bugNeedsAttention(b); }
function bugMatchesTab(b, tab){
  switch(tab){
    case "open":      return b.open;
    case "new":       return b.open && b.is_new;
    case "untriaged": return b.open && (bugTri(b).state||"untriaged")==="untriaged";
    case "attention": return bugNeedsAttention(b);
    case "all":       return true;
  }
  return true;
}
function bugTabCount(tab){
  if(tab===FAM_TAB) return bugFamilies().filter(f=>f.status!=="closed").length;
  if(tab===PH_TAB) return phList().filter(phIsOpen).length;
  return bugList().filter(b=>bugMatchesTab(b,tab)).length;
}
function buildBugTabs(){
  const box=document.getElementById("bug-tabs");
  box.innerHTML=BUG_TABS.map(([k,l])=>
    `<button class="tab${k===bugTab?" on":""}" data-btab="${esc(k)}">${esc(l)}<span class="badge-count">${bugTabCount(k)}</span></button>`).join("");
  box.querySelectorAll(".tab").forEach(t=>t.addEventListener("click",()=>selectBugTab(t.dataset.btab)));
}
function selectBugTab(tab){
  bugTab=tab;
  if(typeof bugBulkSync==="function") bugBulkSync();
  document.querySelectorAll("#bug-tabs .tab").forEach(t=>t.classList.toggle("on",t.dataset.btab===tab));
  const fam = tab===FAM_TAB, phx = tab===PH_TAB, alt = fam||phx;
  document.getElementById("bug-controls").style.display = alt?"none":"";
  document.getElementById("bug-tbl").style.display     = alt?"none":"";
  document.getElementById("bug-count").style.display   = alt?"none":"";
  document.getElementById("bug-stats").style.display   = alt?"none":"";
  document.getElementById("famview").style.display     = fam?"":"none";
  document.getElementById("phview").style.display      = phx?"":"none";
  applyBugTabPreset(tab);
  renderBugs();
}
// Tabs are presets: "All" opens the whole mirror (incl. closed + muted);
// every other tab is an open-bug lens.
function applyBugTabPreset(tab){
  if(tab===FAM_TAB || tab===PH_TAB) return;
  const set=(id,on)=>{ const cb=document.getElementById(id);
    cb.checked=on; cb.closest(".chip").classList.toggle("on",on); };
  set("b-openonly", tab!=="all");
  set("b-hidemuted", tab!=="all");
}

function buildBugFilters(){
  const bugs=bugList();
  const fill=(id, vals, labelFn)=>{
    const sel=document.getElementById(id); const keep=msVals(sel);
    sel.innerHTML='<option value="">All</option>'+vals.map(v=>
      `<option value="${esc(v)}"${keep.includes(v)?" selected":""}>${esc(labelFn?labelFn(v):v)}</option>`).join("");
  };
  fill("b-owner", [...new Set(bugs.map(b=>b.assignee||"unassigned"))].sort());
  fill("b-priority", JIRA_PRI_ORDER.filter(p=>bugs.some(b=>b.priority===p)));
  fill("b-component", [...new Set(bugs.flatMap(b=>b.components||[]))].sort());
  fill("b-family", bugFamilies().map(f=>f.id), id=>{
    const f=famById(id); return f?`${id} · ${f.title.slice(0,40)}`:id; });
  const sig=document.getElementById("bug-signals");
  if(!sig.dataset.built){
    sig.innerHTML=SIGNALS.map(s=>
      `<label class="chip"><input type="checkbox" data-sig="${s}"> ${SIGNAL_ICON[s]} ${s}</label>`).join("");
    sig.querySelectorAll("input[data-sig]").forEach(cb=>cb.addEventListener("change",()=>{
      cb.closest(".chip").classList.toggle("on",cb.checked);
      if(cb.checked) bugSigFilter.add(cb.dataset.sig); else bugSigFilter.delete(cb.dataset.sig);
      renderBugs();
    }));
    sig.dataset.built="1";
  }
  const scan=document.getElementById("bug-scanline");
  const stale=daysSince((BUGS.last_scan||"").slice(0,10));
  const advice=SERVED ? "hit Scan Jira" : "run <code>bm.py scan</code>";
  scan.innerHTML = BUGS.last_scan
    ? `Jira mirror last scanned ${esc(BUGS.last_scan)}` +
      (stale!=null && stale>=1 ? ` <span class="stale-note">— ${stale}d old; ${advice}</span>` : "")
    : `<span class="stale-note">Never scanned — ${advice}</span>`;
  const btn=document.getElementById("bug-scan");
  btn.style.display = SERVED ? "" : "none";
  applyTableStandards(document.getElementById("sec-bugs"));
}

// Server-side Jira pull via bm.do_scan — REST only, no model call.
async function scanBugs(){
  const btn=document.getElementById("bug-scan"), line=document.getElementById("bug-scanline");
  btn.disabled=true; btn.innerHTML='<span class="spin">↻</span> Scanning…';
  line.innerHTML="pulling from Jira…";
  try{
    const r=await fetch("/api/bug-scan",{method:"POST"});
    const j=await r.json();
    if(!r.ok||j.error) throw new Error(j.error||"scan failed");
    BUGS=j; renderBugs(); buildSections();
    const s=j.scan||{};
    const bits=[(s.fetched||0)+" mirrored"];
    if((s.new||[]).length) bits.push("<b>"+s.new.length+" new</b>: "+s.new.slice(0,4).map(esc).join(", "));
    if(s.changed) bits.push(s.changed+" changed");
    if((s.closed||[]).length) bits.push(s.closed.length+" closed");
    if(s.activity) bits.push(s.activity+" refreshed");
    if(s.pings) bits.push(s.pings+" 📣");
    if(s.ci_runs) bits.push(s.ci_runs+" CI links");
    line.innerHTML=bits.join(" · ");
  }catch(e){
    line.innerHTML='<span class="stale-note">Scan failed: '+esc(e.message)+'</span>';
  }finally{
    btn.disabled=false; btn.textContent="↻ Scan Jira";
  }
}
document.getElementById("bug-scan").addEventListener("click",scanBugs);

// Server-side gh probe of selected open review PRs, then re-derive only their
// task statuses. Runs as a background job with a live progress banner.
async function scanReviews(){
  const btn=document.getElementById("review-scan"), note=document.getElementById("review-scan-note");
  if(!SERVED){ note.style.display=""; note.textContent="Run portal.py serve to scan."; return; }
  const taskIds=openReviewTaskIds(reviewMatches());
  if(!taskIds.length){ note.style.display=""; note.textContent="No listed review has an unresolved PR."; return; }
  btn.disabled=true; btn.innerHTML='<span class="spin">↻</span> Scanning…';
  note.style.display=""; note.textContent=`probing the PRs of ${taskIds.length} review(s) via gh…`;
  try{
    const r=await fetch("/api/review-scan",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({task_ids:taskIds})});
    const data=await r.json();
    if(!r.ok||data.error) throw new Error(data.error||"scan failed");
    const job=await pollAlign(data.align_job,"Scanning reviews…");
    if(!job||job.status!=="done") throw new Error(job?.message||"review scan failed");
    const tr=await fetch("/api/tasks",{cache:"no-store"});
    if(!tr.ok) throw new Error("scan completed, but task data could not be refreshed");
    const td=await tr.json();
    if(!td.tasks) throw new Error("scan completed, but refreshed task data was missing");
    TASKS=td.tasks;
    if(td.workspaces) WORKSPACES=td.workspaces;
    buildFilters();
    render();
    buildSections();
    const res=(job&&job.result)||{};
    const bits=[(res.scanned||0)+" PR(s) checked"];
    if((res.changed||[]).length) bits.push("<b>"+res.changed.length+" changed</b>");
    if((res.removed||[]).length) bits.push(res.removed.length+" closed→removed");
    if((res.completed||[]).length) bits.push(res.completed.length+" merged→done");
    if((res.cancelled||[]).length) bits.push(res.cancelled.length+" emptied→cancelled");
    if((res.errors||[]).length) bits.push('<span class="stale-note">'+res.errors.length+" error(s)</span>");
    note.innerHTML=bits.join(" · ");
  }catch(e){
    note.innerHTML='<span class="stale-note">'+esc(e.message)+'</span>';
  }finally{
    renderReviewScanButton(reviewRows());
  }
}
document.getElementById("review-scan").addEventListener("click",scanReviews);

// Discovery of open, ready HSI PRs on demand: the same scan the Automations
// entry runs on schedule. It queues one automatic review per feature found.
async function findHsiReviews(){
  const btn=document.getElementById("review-auto-run"), note=document.getElementById("review-scan-note");
  if(!SERVED) return;
  if(!confirm("Look for open, ready HSI PRs now and start automatic reviews in the free review workspaces?")) return;
  btn.disabled=true;
  note.style.display=""; note.textContent="looking for open HSI PRs via gh…";
  try{
    const r=await fetch("/api/reviews/auto-run",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({manual:true})});
    const data=await r.json().catch(()=>({}));
    if(!r.ok||data.error) throw new Error(data.error||"the search could not be started");
    const job=await pollAlign(data.align_job,"Finding HSI reviews…");
    if(!job||job.status!=="done") throw new Error(job?.message||"the search for HSI reviews failed");
    const tr=await fetch("/api/tasks",{cache:"no-store"});
    if(tr.ok){
      const td=await tr.json();
      if(td.tasks){ TASKS=td.tasks; if(td.workspaces) WORKSPACES=td.workspaces; buildFilters(); render(); buildSections(); }
    }
    note.textContent=job.message||"search finished";
  }catch(e){
    note.innerHTML='<span class="stale-note">'+esc(e.message)+'</span>';
  }finally{
    renderReviewScanButton(reviewRows());
  }
}
{ const auto=document.getElementById("review-auto-run"); if(auto) auto.addEventListener("click",findHsiReviews); }

function bugFilters(){
  const q=(document.getElementById("bq").value||"").toLowerCase().trim();
  const owner=msVals("b-owner");
  const pri=msVals("b-priority");
  const comp=msVals("b-component");
  const fam=msVals("b-family");
  const openOnly=document.getElementById("b-openonly").checked;
  const untriOnly=document.getElementById("b-untriaged").checked;
  const flagged=document.getElementById("b-flagged").checked;
  const hideMuted=document.getElementById("b-hidemuted").checked;
  const evid=msVals("b-evidence");
  const orig=msVals("b-origin");
  return bugList().filter(b=>{
    if(!bugMatchesTab(b,bugTab)) return false;
    if(openOnly && !b.open) return false;
    if(untriOnly && (bugTri(b).state||"untriaged")!=="untriaged") return false;
    if(flagged && !(b.flags||[]).length) return false;
    if(hideMuted && b.watch==="muted") return false;
    if(bugSigFilter.size && !bugSigFilter.has(b.signal)) return false;
    if(!msHas(owner, b.assignee||"unassigned")) return false;
    if(!msHas(pri, b.priority)) return false;
    if(!msAny(comp, b.components)) return false;
    if(!msHas(fam, bugTri(b).family)) return false;
    if(evid.length && !evid.some(m=>bugEvidenceMatch(b,m))) return false;
    if(!msHas(orig, b.origin||"internal")) return false;
    if(q){
      const hay=[b.key,b.summary,b.description,b.assignee,b.status,
                 bugTri(b).root_cause,bugTri(b).next_step,b.family_title,
                 (b.components||[]).join(" "),(b.labels||[]).join(" "),
                 (b.notes||[]).join(" "), b.root_cause,
                 bugPh(b).map(p=>p.id+" "+(p.title||"")).join(" "),
                 bugNotes(b).map(n=>n.name).join(" "), b.origin, b.origin_why].join(" ").toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
}
function bugSortVal(b,key){
  switch(key){
    case "signal": return SIGNALS.indexOf(b.signal);
    case "idle": return -(b.idle_days==null?-1:b.idle_days);
    case "age": return -(b.age_days||0);
    case "priority": { const i=JIRA_PRI_ORDER.indexOf(b.priority); return i<0?99:i; }
    case "key": return b.key||"";
    case "status": return b.status||"";
    case "owner": return b.assignee||"~";
    case "triage": return TRIAGE_STATES.indexOf(bugTri(b).state||"untriaged");
    case "family": return bugTri(b).family||"~";
    case "pings": return -(b.oded_pings||0);
    case "evidence": return -(bugPh(b).length*100 + bugStrongNotes(b).length*10 + bugNotes(b).length);
    case "ci": return -((b.ci_runs||[]).length);
    case "summary": return (b.summary||"").toLowerCase();
  }
  return "";
}
const BUG_COLS=[
  {key:"signal", label:""}, {key:"key", label:"Bug"}, {key:"summary", label:"Summary"},
  {key:"priority", label:"Pri"}, {key:"status", label:"Status"}, {key:"owner", label:"Owner"},
  {key:"idle", label:"Idle"}, {key:"age", label:"Age"}, {key:"pings", label:"\uD83D\uDCE3"},
  {key:"ci", label:"CI"},
  {key:"triage", label:"Triage"}, {key:"family", label:"Fam"}, {key:"flags", label:"Flags"},
  {key:"evidence", label:"\uD83D\uDD2C"},
];
function bugCell(b,key){
  switch(key){
    case "signal": return `<td title="${esc(b.signal)}">${SIGNAL_ICON[b.signal]||""}</td>`;
    case "key": return `<td class="id"><a href="${esc(b.url)}" target="_blank" rel="noopener"
        onclick="event.stopPropagation()">${esc(b.key)}</a>${originBadge(b.origin,b.origin_why)}</td>`;
    case "summary": return `<td class="title-cell">${esc(b.summary)}${
        b.family_title?`<div class="feature">🧬 ${esc(b.family_title)}</div>`:""}</td>`;
    case "priority": return `<td><span class="badge p-${esc((b.priority||"").toLowerCase())}">${esc(b.priority||"—")}</span></td>`;
    case "status": return `<td><span class="badge sg-${esc(b.signal)}">${esc(b.status||"—")}</span></td>`;
    case "owner": return `<td>${esc(b.assignee||"unassigned")}</td>`;
    case "idle": return `<td>${b.idle_days==null?"—":b.idle_days+"d"}</td>`;
    case "age": return `<td>${b.age_days==null?"—":b.age_days+"d"}</td>`;
    case "pings": { const n=b.oded_pings||0;
      const man=b.manual_pings||0;
      const src=man?` (${b.jira_pings||0} in Jira + ${man} manual)`:"";
      return `<td title="Pings from Oded${src}${b.last_ping?` · last ${esc(formatPortalDate(b.last_ping))}`:""}"${
        n?' style="font-weight:700;color:#c2410c;"':''}>${n||"—"}</td>`; }
    case "ci": { const runs=b.ci_runs||[], r=runs[0];
      if(!r) return `<td>—</td>`;
      const more=runs.length>1?`<span class="feature">+${runs.length-1}</span>`:"";
      return `<td><a href="${esc(r.url)}" target="_blank" rel="noopener"`
        +` onclick="event.stopPropagation()"`
        +` title="${esc(formatPortalDate(r.at)+(r.station?" · "+r.station:""))}">run</a>${more}</td>`; }
    case "triage": { const s=bugTri(b).state||"untriaged";
      const v=bugTri(b).verdict;
      return `<td><span class="badge tr-${esc(s)}">${esc(s)}</span>${v?`<div class="feature">${esc(v)}</div>`:""}</td>`; }
    case "family": return `<td>${esc(bugTri(b).family||"—")}</td>`;
    case "evidence": return bugEvidenceCell(b);
    case "flags": return `<td>${(b.flags||[]).map(f=>
        `<span class="flag${["untriaged","unassigned","overdue","pinged"].includes(f)?" warn":""}">${esc(f)}</span>`).join("")||"—"}</td>`;
  }
  return "<td></td>";
}
function bugDetail(b,span){
  const t=bugTri(b), a=b.activity||{};
  const opts=(list,cur)=>list.map(v=>`<option value="${esc(v)}"${v===cur?" selected":""}>${esc(v)}</option>`).join("");
  const famOpts=bugFamilies().map(f=>
    `<option value="${esc(f.id)}"${f.id===t.family?" selected":""}>${esc(f.id+" · "+f.title.slice(0,44))}</option>`).join("");
  const editor=`
    <div class="editor" data-key="${esc(b.key)}">
      <h4>Triage &amp; monitoring — local only, never written to Jira</h4>
      <div class="fields">
        <label>Triage state<select class="b-state">${opts(TRIAGE_STATES,t.state||"untriaged")}</select></label>
        <label>Verdict<select class="b-verdict"><option value="">—</option>${opts(TRIAGE_VERDICTS,t.verdict)}</select></label>
        <label>Severity call<select class="b-severity"><option value="">—</option>${opts(BUG_SEVERITIES,t.severity_call)}</select></label>
        <label>Family<select class="b-family2"><option value="">—</option>${famOpts}</select></label>
        <label>Origin<select class="b-origin2" title="Who raised it. Auto infers from aqua-external links and linked phenomena">
          <option value="">auto (${esc(t.origin?"inferred":(b.origin||"internal"))})</option>${opts(["customer","internal"],t.origin)}</select></label>
        <label>Watch<select class="b-watch">${opts(WATCH_STATES,b.watch||"active")}</select></label>
        <label>Pings from Oded<input type="number" class="b-pings" min="0" style="width:64px;" value="${b.oded_pings||0}" title="Overrides the auto-derived count until the next scan"></label>
        <label>&nbsp;<button class="b-ping" title="Oded chased outside Jira — bump the manual counter and save">📣 +1 ping</button></label>
      </div>
      <div class="fields">
        <label style="flex:1;">Root cause${b.root_cause_from?` <span class="opt">owned by ${esc(b.root_cause_from)}</span>`:""}<input type="text" class="b-root" style="min-width:320px;" value="${esc((b.root_cause_from?b.root_cause:t.root_cause)||"")}"${
          b.root_cause_from?` readonly disabled title="Root cause lives on ${esc(b.root_cause_from)} — edit it in the Phenomena tab"`:""}></label>
        <label style="flex:1;">Next step<input type="text" class="b-next" style="min-width:320px;" value="${esc(t.next_step||"")}"></label>
        <label>Owner (driver)<input type="text" class="b-owner2" value="${esc(t.owner||"")}"></label>
      </div>
      <div class="fields">
        <label style="flex:1;">Append note<textarea class="b-note" placeholder="What you observed / decided"></textarea></label>
      </div>
      <div class="actions">
        <button class="primary b-save">Save</button>
        <span class="msg"></span>
        ${SERVED?"":'<span class="hint">read-only — run portal.py serve to edit</span>'}
      </div>
    </div>`;
  return `<tr class="detail"><td colspan="${span}"><div class="detail-box">
    <div class="kv">
      <span><b>Jira</b> <a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.key)}</a></span>
      <span><b>Project</b> ${esc(b.project||"—")}</span>
      <span><b>Reporter</b> ${esc(b.reporter||"—")}</span>
      <span><b>Origin</b> ${originBadge(b.origin,b.origin_why)} <span class="feature">${esc(b.origin_why||"")}</span></span>
      <span><b>Components</b> ${esc((b.components||[]).join(", ")||"—")}</span>
      <span><b>Labels</b> ${esc((b.labels||[]).join(", ")||"—")}</span>
    </div>
    <div class="kv">
      <span><b>Milestone</b> ${esc(b.milestone||"—")}</span>
      <span><b>Sprint</b> ${esc((b.sprints||[]).join(", ")||"—")}</span>
      <span><b>Estimate</b> ${b.estimate_h?esc(b.estimate_h)+"h":"—"}</span>
      <span><b>Due</b> ${esc(formatPortalDate(b.duedate))}</span>
      <span><b>Created</b> ${esc(formatPortalDate(b.created))}</span>
      <span><b>First seen</b> ${esc(formatPortalDate(b.first_seen))}</span>
    </div>
    <div class="kv">
      <span><b>Last activity</b> ${esc(formatPortalDate(b.last_activity))} (${b.idle_days==null?"—":b.idle_days+"d idle"})</span>
      <span><b>Comments</b> ${esc(a.comment_count||0)}${a.last_comment?` (last ${esc(formatPortalDate(a.last_comment))} by ${esc(a.last_comment_by||"—")})`:""}</span>
      <span><b>Field changes</b> ${esc(a.change_count||0)}</span>
      <span><b>Last status change</b> ${esc(formatPortalDate(a.last_status_change))}</span>
      <span><b>Pings from Oded</b> ${b.oded_pings||0}${
        b.manual_pings?` (${b.jira_pings||0} in Jira + ${b.manual_pings} manual)`:""}${
        b.last_ping?` (last ${esc(formatPortalDate(b.last_ping))}${b.days_since_ping==null?"":`, ${b.days_since_ping}d ago`})`:""}</span>
    </div>
    ${(b.ci_runs||[]).length?`<div><h4>CI runs <span class="feature">scraped from Jira comments</span></h4><div class="kv">${
      b.ci_runs.map(r=>`<span><a href="${esc(r.url)}" target="_blank" rel="noopener">run ${esc(r.run_id)}</a> ${esc(formatPortalDate(r.at))}${r.station?` · ${esc(r.station)}`:""}</span>`).join("")}</div></div>`:""}
    ${(b.links||[]).length?`<div><h4>Jira links</h4><div class="kv">${
      b.links.map(l=>`<span>${esc(l.type||"relates")} <a href="${JIRA_BASE}${esc(l.key)}" target="_blank" rel="noopener">${esc(l.key)}</a></span>`).join("")}</div></div>`:""}
    ${b.description?`<div><h4>Description</h4><pre style="white-space:pre-wrap;margin:0;font-size:12px;">${esc(b.description)}</pre></div>`:""}
    ${(b.changes||[]).length?`<div><h4>Observed changes</h4><ul class="notes">${
      b.changes.slice(-6).reverse().map(c=>`<li>${esc(formatPortalDate(c.at))}: ${esc(c.diff.join("; "))}</li>`).join("")}</ul></div>`:""}
    ${(b.notes||[]).length?`<div><h4>Notes</h4><ul class="notes">${
      b.notes.slice(-8).reverse().map(n=>`<li>${esc(n)}</li>`).join("")}</ul></div>`:""}
    ${bugTriageBlock(b)}
    ${editor}
  </div></td></tr>`;
}
function wireBugEditor(row,b){
  row.dataset.wired="1";
  const tb=row.querySelector(".tri-block"); if(tb) wireTriageBlock(tb,b);
  const ed=row.querySelector(".editor"); if(!ed) return;
  const btn=ed.querySelector(".b-save"), msg=ed.querySelector(".msg");
  const pingBtn=ed.querySelector(".b-ping");
  if(!SERVED){ btn.disabled=true; if(pingBtn) pingBtn.disabled=true; return; }
  async function post(payload,who){
    who.disabled=true; msg.textContent="Saving…";
    try{
      const res=await fetch("/api/bug/"+encodeURIComponent(b.key),{
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload)});
      const data=await res.json();
      if(!res.ok){ msg.textContent="Error: "+(data.error||res.status); who.disabled=false; return; }
      if(who===btn) settleDraft(ed);
      BUGS=data.bugs; buildBugFilters(); buildBugTabs(); buildSections(); renderBugs();
      const fresh=document.querySelector(`#bug-body .editor[data-key="${CSS.escape(b.key)}"] .msg`);
      (fresh||msg).textContent="Saved.";
    }catch(err){ msg.textContent="Network error: "+err; who.disabled=false; }
  }
  btn.addEventListener("click",e=>{
    e.stopPropagation();
    // Only what was changed goes out: an untouched field must not undo a newer value,
    // and an untouched ping count must not become a manual override.
    const edit={};
    [["triage_state",".b-state"],["verdict",".b-verdict"],["severity",".b-severity"],["family",".b-family2"],
     ["watch",".b-watch"],["origin",".b-origin2"],["oded_pings",".b-pings"],["root_cause",".b-root"],
     ["next_step",".b-next"],["owner",".b-owner2"]].forEach(([key,selector])=>{
      const el=ed.querySelector(selector);
      if(el&&draftDirty(el)) edit[key]=el.value;
    });
    const note=ed.querySelector(".b-note").value.trim();
    if(note) edit.note=note;
    if(!Object.keys(edit).length){ msg.textContent="Nothing changed."; return; }
    post(edit, btn);
  });
  // Bumping a ping is its own one-click action so it never drags along a
  // half-filled triage form.
  pingBtn.addEventListener("click",e=>{ e.stopPropagation(); post({ping:1}, pingBtn); });
  ed.querySelectorAll("select,input,textarea,button").forEach(el=>
    el.addEventListener("click",e=>e.stopPropagation()));
}
function renderBugStats(){
  const bugs=bugList(), open=bugs.filter(b=>b.open);
  const n=f=>open.filter(f).length;
  const cards=[
    ["Open", open.length],
    ["New", n(b=>b.is_new)],
    ["Untriaged", n(b=>(bugTri(b).state||"untriaged")==="untriaged")],
    ["Stalled", n(b=>["stalled","dormant"].includes(b.signal))],
    ["Unassigned", n(b=>!b.assignee)],
    ["Pinged", n(b=>b.oded_pings)],
    ["Families", bugFamilies().filter(f=>f.status!=="closed").length],
  ];
  document.getElementById("bug-stats").innerHTML=cards.map(([l,v])=>
    `<div class="stat"><div class="n">${v}</div><div class="l">${esc(l)}</div></div>`).join("");
}
function renderFamilies(){
  const box=document.getElementById("famview");
  const fams=bugFamilies();
  if(!fams.length){
    box.innerHTML=`<div class="empty">No duplicate families yet.<br>
      Run <code>bm.py dups</code> to get proposals, then <code>bm.py family new …</code> to confirm one.</div>`;
    return;
  }
  const byKey=Object.fromEntries(bugList().map(b=>[b.key,b]));
  box.innerHTML='<div class="fam-grid">'+fams.map(f=>{
    const members=(f.members||[]).map(k=>byKey[k]).filter(Boolean);
    const openN=members.filter(m=>m.open).length;
    return `<div class="fam-card${f.status==="closed"?" closed":""}">
      <div class="fam-title">${esc(f.id)} · ${esc(f.title)}</div>
      <div class="fam-meta">
        <span>${esc(f.status||"open")}</span>
        <span>${openN} open / ${(f.members||[]).length} members</span>
        <span>primary ${esc(f.primary||"—")}</span>
        ${f.created?`<span>since ${esc(formatPortalDate(f.created))}</span>`:""}
      </div>
      ${f.root_cause?`<div style="font-size:13px;"><b style="color:var(--muted);">Root cause</b> ${esc(f.root_cause)}</div>`:""}
      <div class="fam-members">${(f.members||[]).map(k=>{
        const m=byKey[k];
        if(!m) return `<div class="m"><span>${esc(k)}</span><span class="feature">not in store</span></div>`;
        return `<div class="m${k===f.primary?" primary":""}">
          <span>${SIGNAL_ICON[m.signal]||""}</span>
          <a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(k)}</a>
          <span class="badge sg-${esc(m.signal)}">${esc(m.status||"—")}</span>
          <span class="feature" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.summary)}</span>
        </div>`;}).join("")}</div>
      ${(f.notes||[]).length?`<ul class="notes">${f.notes.slice(-3).map(n=>`<li>${esc(n)}</li>`).join("")}</ul>`:""}
    </div>`;}).join("")+'</div>';
}
// ---------------- Bug-triage (phenomena · investigations) ----------------
// Data comes from the shared ~/tasks/bugs.db via ph.portal_payload(); every
// edit is applied server-side by ph.apply_ph_edit(), the same code path the
// bug-triage CLI uses.
const PH_SIGNALS = ["hot","active","slow","quiet","fixed","closed","unknown"];
const PH_CLOSED = PortalPulse.PH_CLOSED;
const PH_ALARM = PortalPulse.PH_ALARM;
const SRC_LABEL = {explicit:"linked", filename:"by file name", mention:"mentioned"};
let phFilter = {q:"", status:[], platform:[], flag:[], signal:[], origin:[], openOnly:true};
const phOpenRows = new Set();
const bugOpenKeys = new Set();

function phList(){ return (TRIAGE && TRIAGE.phenomena) || []; }
function phById(id){ return phList().find(p=>p.id===id) || null; }
function phIsOpen(p){ return PortalPulse.phIsOpen(p); }
function phIcon(p){ return ((TRIAGE.signal_icon||{})[p.signal]) || "⚪"; }
function invMeta(name){ return (TRIAGE.investigations||[]).find(i=>i.name===name) || {name}; }
function bugPh(b){ return b.phenomena || []; }
function bugNotes(b){ return b.investigations || []; }
function bugStrongNotes(b){ return bugNotes(b).filter(n=>n.source!=="mention"); }
function bugEvidenceMatch(b, mode){
  const ph=bugPh(b).length, strong=bugStrongNotes(b).length, all=bugNotes(b).length;
  switch(mode){
    case "ph": return ph>0;
    case "note": return strong>0;
    case "mention": return bugNotes(b).some(n=>n.source==="mention");
    case "any": return ph+all>0;
    case "none": return ph+all===0;
  }
  return true;
}
function originBadge(o, why){
  const c=o==="customer";
  return `<span class="org org-${c?"customer":"internal"}" title="${esc((c?"Reported by the customer":"Raised internally")+(why?" — "+why:""))}">${c?"customer":"internal"}</span>`;
}
function srcBadge(src){ return `<span class="src src-${esc(src)}">${esc(SRC_LABEL[src]||src)}</span>`; }
function phChip(id){ return `<button class="ph-chip" data-goph="${esc(id)}" title="Open ${esc(id)} in the Phenomena tab">${esc(id)}</button>`; }

function bugEvidenceCell(b){
  const ph=bugPh(b), strong=bugStrongNotes(b).length, weak=bugNotes(b).length-strong;
  if(!ph.length && !strong && !weak) return `<td class="ev-cell">—</td>`;
  return `<td class="ev-cell">${ph.map(p=>phChip(p.id)).join("")}${
    strong?`<span class="ev-n" title="${strong} investigation note(s) linked or named after this bug">📄${strong}</span>`:""}${
    weak?`<span class="ev-n weak" title="mentioned in ${weak} investigation note(s)">…${weak}</span>`:""}</td>`;
}

function bugTriageBlock(b){
  const ph=bugPh(b), notes=bugNotes(b);
  const linkable=phList().filter(p=>phIsOpen(p) && !ph.some(x=>x.id===p.id));
  const cards=ph.map(x=>{
    const p=phById(x.id)||x;
    return `<div class="ph-card" data-ph="${esc(x.id)}">
      <div class="ph-card-h">
        <span title="${esc(p.signal||"")}">${phIcon(p)}</span>
        ${phChip(x.id)}
        <span class="ph-card-t">${esc(p.title||"")}</span>
        <span class="badge phs-${esc(p.status||"")}">${esc(p.status||"—")}</span>
        ${p.severity?`<span class="badge p-${esc(p.severity)}">${esc(p.severity)}</span>`:""}
        ${srcBadge(x.source)}
      </div>
      <div class="ph-card-m">
        <span>${esc((p.platforms||[]).join(", ")||"—")}</span>
        <span>${p.count||0} sighting${p.count===1?"":"s"}</span>
        ${p.last_seen?`<span>last ${esc(formatPortalDate(p.last_seen))}</span>`:""}
        ${(p.flags||[]).map(f=>`<span class="flag${PH_ALARM.includes(f)?" warn":""}">${esc(f)}</span>`).join("")}
      </div>
      ${p.root_cause?`<div class="ph-card-rc"><b>Root cause</b> ${esc(p.root_cause)}</div>`:""}
      ${x.source==="explicit"&&SERVED?`<button class="ghost-x ph-unlink" data-ph="${esc(x.id)}" title="Unlink ${esc(b.key)} from ${esc(x.id)}">unlink</button>`:""}
    </div>`;}).join("");
  const noteRows=notes.map(n=>{
    const m=invMeta(n.name);
    return `<li class="${n.source==="mention"?"weak":""}"><button class="note-open" data-note="${esc(n.name)}">📄 ${esc(m.title||n.name)}</button>
      ${srcBadge(n.source)}<span class="feature">${esc(formatPortalDate(m.date))}</span></li>`;}).join("");
  return `<div class="tri-block">
    <h4>🔬 Bug-triage <span class="feature">bugs.db · shared with the bug-triage skill</span></h4>
    ${ph.length?`<div class="ph-cards">${cards}</div>`:`<div class="ro-note">No phenomenon linked.</div>`}
    ${notes.length?`<ul class="inv-list">${noteRows}</ul>`:""}
    ${SERVED&&linkable.length?`<div class="tri-link">
      <select class="b-phlink"><option value="">Link to phenomenon…</option>${
        linkable.map(p=>`<option value="${esc(p.id)}">${esc(p.id+" · "+(p.title||"").slice(0,60))}</option>`).join("")}</select>
      <button class="ci-btn b-phlink-go" disabled>Link</button><span class="msg tri-msg"></span></div>`:""}
  </div>`;
}

async function phPost(id, payload, editor=null){
  const j=await postJson("/api/phenomenon/"+encodeURIComponent(id),payload);
  settleDraft(editor);
  TRIAGE=j.triage||TRIAGE; BUGS=j.bugs||BUGS;
  buildBugFilters(); buildBugTabs(); buildSections(); renderBugs();
  return j.message;
}

function wireTriageBlock(root, b){
  root.querySelectorAll("[data-goph]").forEach(el=>el.addEventListener("click",e=>{
    e.stopPropagation(); goPhenomenon(el.dataset.goph); }));
  root.querySelectorAll(".note-open").forEach(el=>el.addEventListener("click",e=>{
    e.stopPropagation(); openNote(el.dataset.note); }));
  root.querySelectorAll(".ph-unlink").forEach(el=>el.addEventListener("click",async e=>{
    e.stopPropagation();
    if(!confirm(`Unlink ${b.key} from ${el.dataset.ph}?`)) return;
    el.disabled=true;
    try{ await phPost(el.dataset.ph,{unlink_jira:b.key}); }
    catch(err){ alert("Unlink failed: "+err.message); el.disabled=false; }
  }));
  const sel=root.querySelector(".b-phlink"), go=root.querySelector(".b-phlink-go");
  if(sel&&go){
    sel.addEventListener("click",e=>e.stopPropagation());
    sel.addEventListener("change",()=>{ go.disabled=!sel.value; });
    go.addEventListener("click",async e=>{
      e.stopPropagation(); go.disabled=true;
      const msg=root.querySelector(".tri-msg"); msg.textContent="Linking…";
      try{ await phPost(sel.value,{link_jira:b.key}); }
      catch(err){ msg.textContent="Error: "+err.message; go.disabled=false; }
    });
  }
}

function goPhenomenon(id){
  phOpenRows.add(id);
  const p=phById(id);
  if(p && !phIsOpen(p)) phFilter.openOnly=false;
  phFilter.q=""; ["status","platform","flag","signal","origin"].forEach(k=>{ phFilter[k]=[]; });
  const bar=document.querySelector("#phview .ph-bar");
  if(bar) delete bar.dataset.built;
  selectBugTab(PH_TAB);
  const row=document.querySelector(`#ph-body tr.task[data-ph="${CSS.escape(id)}"]`);
  if(row) row.scrollIntoView({block:"center", behavior:"smooth"});
}
function goBug(key){
  bugOpenKeys.add(key);
  selectBugTab("all");
  document.getElementById("b-reset").click();          // no filter may hide the linked bug
  const bug=bugList().find(b=>b.key===key);
  [["b-openonly",bug&&!bug.open],["b-hidemuted",true]].forEach(([id,off])=>{
    const cb=document.getElementById(id);
    if(off&&cb.checked){ cb.checked=false; cb.closest(".chip").classList.remove("on"); }
  });
  document.getElementById("bq").value=key;
  renderBugs();
}

// ---- Phenomena tab ----
function phMatches(p){
  const f=phFilter;
  if(f.openOnly && !phIsOpen(p)) return false;
  if(!msHas(f.status, p.status)) return false;
  if(!msHas(f.signal, p.signal)) return false;
  if(!msAny(f.platform, p.platforms)) return false;
  if(!msAny(f.flag, p.flags)) return false;
  if(!msHas(f.origin, p.origin||"internal")) return false;
  if(f.q){
    const hay=[p.id,p.title,p.component,p.owner,p.root_cause,(p.tags||[]).join(" "),
      (p.jira||[]).join(" "),(p.notes||[]).join(" "),
      (p.sightings||[]).map(s=>[s.raw,s.note,s.where,s.fw,s.reporter].join(" ")).join(" "),
      (p.signatures||[]).map(s=>s.text).join(" ")].join(" ").toLowerCase();
    if(!hay.includes(f.q)) return false;
  }
  return true;
}
function phSortKey(p){
  const sev=BUG_SEVERITIES.indexOf(p.severity); 
  return [phIsOpen(p)?0:1, PH_SIGNALS.indexOf(p.signal), sev<0?9:sev, -(Date.parse(p.last_seen||"")||0)];
}
function buildPhBar(box){
  const bar=box.querySelector(".ph-bar");
  if(bar.dataset.built) return;
  const all=phList();
  const opt=(vals,cur,lab)=>'<option value="">'+lab+'</option>'+vals.map(v=>
    `<option value="${esc(v)}"${(cur||[]).includes(v)?" selected":""}>${esc(v)}</option>`).join("");
  const flags=[...new Set(all.flatMap(p=>p.flags||[]))].sort();
  const plats=[...new Set(all.flatMap(p=>p.platforms||[]))].sort();
  bar.innerHTML=`
    <input type="search" class="ph-q" placeholder="Search id, title, signature, sightings, notes…" value="${esc(phFilter.q)}">
    <select class="ph-f" data-filter data-k="status">${opt(TRIAGE.statuses||[],phFilter.status,"Any status")}</select>
    <select class="ph-f" data-filter data-k="signal">${opt(PH_SIGNALS,phFilter.signal,"Any signal")}</select>
    <select class="ph-f" data-filter data-k="platform">${opt(plats,phFilter.platform,"Any platform")}</select>
    <select class="ph-f" data-filter data-k="flag">${opt(flags,phFilter.flag,"Any flag")}</select>
    <select class="ph-f" data-filter data-k="origin">${opt(["customer","internal"],phFilter.origin,"Any origin")}</select>
    <label class="chip${phFilter.openOnly?" on":""}"><input type="checkbox" class="ph-openonly"${phFilter.openOnly?" checked":""}> Open only</label>
    <span class="ro-note ph-count"></span>`;
  bar.querySelector(".ph-q").addEventListener("input",e=>{ phFilter.q=e.target.value.toLowerCase().trim(); renderPhRows(); });
  msAuto(bar);
  bar.querySelectorAll(".ph-f").forEach(s=>{
    s.addEventListener("change",()=>{ phFilter[s.dataset.k]=msVals(s); renderPhRows(); }); });
  const cb=bar.querySelector(".ph-openonly");
  cb.addEventListener("change",()=>{ phFilter.openOnly=cb.checked; cb.closest(".chip").classList.toggle("on",cb.checked); renderPhRows(); });
  bar.dataset.built="1";
}
function renderPhenomena(){
  const box=document.getElementById("phview");
  if(!box.querySelector(".ph-bar")){
    box.innerHTML=`<div class="ph-head"><div class="ph-bar bug-controls"></div></div>
      <div class="ro-note ph-src"></div>
      <table id="ph-tbl"><thead><tr>
        <th></th><th>ID</th><th>Phenomenon</th><th>Sev</th><th>Status</th><th>Platforms</th>
        <th>Seen</th><th>Last</th><th>Owner</th><th>Flags</th><th>Bugs</th>
      </tr></thead><tbody id="ph-body"></tbody></table>`;
  }
  buildPhBar(box);
  box.querySelector(".ph-src").innerHTML = TRIAGE.error
    ? `<span class="stale-note">Registry unavailable: ${esc(TRIAGE.error)}</span>`
    : `Registry <code>${esc(TRIAGE.db||"bugs.db")}</code> — the same rows <code>ph.py</code> reads and writes.`;
  renderPhRows();
  applyTableStandards(document.getElementById("sec-bugs"));
}
function renderPhRows(){
  const body=document.getElementById("ph-body"); if(!body) return;
  const rows=phList().filter(phMatches).sort((a,b)=>{
    const x=phSortKey(a), y=phSortKey(b);
    for(let i=0;i<x.length;i++){ if(x[i]!==y[i]) return x[i]<y[i]?-1:1; }
    return a.id<b.id?-1:1;
  });
  document.querySelector("#phview .ph-count").textContent=`${rows.length} of ${phList().length} phenomena`;
  body.innerHTML="";
  if(!rows.length){
    body.innerHTML=`<tr><td class="empty" colspan="11">${phList().length
      ?"No phenomena match the current filters."
      :"The registry is empty. Record one with <code>ph.py sight --new …</code>."}</td></tr>`;
    return;
  }
  const bugKeys=new Set(bugList().map(b=>b.key));
  rows.forEach(p=>{
    const tr=document.createElement("tr"); tr.className="task"; tr.dataset.ph=p.id;
    const jira=p.jira||[];
    tr.innerHTML=`
      <td title="${esc(p.signal)}">${phIcon(p)}</td>
      <td class="id">${esc(p.id)}${originBadge(p.origin,p.origin_why)}</td>
      <td class="title-cell">${esc(p.title||"")}${p.component?`<div class="feature">${esc(p.component)}</div>`:""}</td>
      <td>${p.severity?`<span class="badge p-${esc(p.severity)}">${esc(p.severity)}</span>`:"—"}</td>
      <td><span class="badge phs-${esc(p.status)}">${esc(p.status)}</span></td>
      <td>${esc((p.platforms||[]).join(", ")||"—")}</td>
      <td>${p.count||0}×</td>
      <td>${esc(formatPortalDate(p.last_seen))}${p.idle_days!=null?`<div class="feature">${p.idle_days}d ago</div>`:""}</td>
      <td>${esc(p.owner||"—")}</td>
      <td>${(p.flags||[]).map(f=>`<span class="flag${PH_ALARM.includes(f)||f==="no-owner"?" warn":""}">${esc(f)}</span>`).join("")||"—"}</td>
      <td>${jira.length?jira.map(k=>`<span class="ev-n${bugKeys.has(k)?"":" weak"}">${esc(k)}</span>`).join(" "):"—"}</td>`;
    const tpl=document.createElement("template");
    tpl.innerHTML=phDetail(p,11);
    const det=tpl.content.firstElementChild;
    const open=phOpenRows.has(p.id);
    det.style.display=open?"":"none";
    if(open) wirePhDetail(det,p);
    tr.addEventListener("click",()=>{
      const show=det.style.display==="none";
      det.style.display=show?"":"none";
      if(show){ phOpenRows.add(p.id); if(!det.dataset.wired) wirePhDetail(det,p); }
      else phOpenRows.delete(p.id);
    });
    body.appendChild(tr); body.appendChild(det);
  });
  applyTableStandards(document.getElementById("sec-bugs"));
}
function phDetail(p, span){
  const ev=((TRIAGE.evidence||{}).phenomena||{})[p.id]||{};
  const fix=p.fix||{};
  const bugKeys=new Set(bugList().map(b=>b.key));
  const linkedBugs=(ev.bugs||[]).map(x=>`<span class="bug-link">${
      bugKeys.has(x.key)?`<button class="go-bug" data-key="${esc(x.key)}">${esc(x.key)}</button>`
        :`<a href="${JIRA_BASE}${esc(x.key)}" target="_blank" rel="noopener">${esc(x.key)}</a>`}
      ${srcBadge(x.source)}${x.source==="explicit"&&SERVED?`<button class="ghost-x ph-unjira" data-key="${esc(x.key)}" title="Unlink">×</button>`:""}</span>`).join("");
  const notes=(ev.investigations||[]).map(n=>{
    const m=invMeta(n.name);
    return `<li class="${n.source==="mention"?"weak":""}"><button class="note-open" data-note="${esc(n.name)}">📄 ${esc(m.title||n.name)}</button>
      ${srcBadge(n.source)}<span class="feature">${esc(formatPortalDate(m.date))}</span>${
      n.source==="explicit"&&SERVED?`<button class="ghost-x ph-unnote" data-note="${esc(n.name)}" title="Unlink note">×</button>`:""}</li>`;}).join("");
  const sightings=(p.sightings||[]).slice().reverse().map(s=>`<tr>
      <td class="id">${esc(s.id)}</td><td>${esc(formatPortalDate(s.at))}</td><td>${esc(s.platform||"—")}</td>
      <td>${esc(s.where||"—")}</td><td>${esc(s.fw||"—")}${s.after_fix?' <span class="flag warn">after-fix</span>':""}</td>
      <td>${esc(s.reporter||s.source||"—")}</td>
      <td>${esc(s.note||"")}${s.raw?`<details><summary>raw evidence</summary><pre class="ph-raw">${esc(s.raw)}</pre></details>`:""}</td></tr>`).join("");
  const sigs=(p.signatures||[]).map(s=>`<div class="ph-sig"><span class="feature">${esc(s.label||"")} · ${esc(s.fp||"")} · ${esc(formatPortalDate(s.added))}</span><pre class="ph-raw">${esc(s.text||"")}</pre></div>`).join("");
  const invOpts=(TRIAGE.investigations||[]).filter(i=>!(ev.investigations||[]).some(n=>n.name===i.name&&n.source==="explicit"))
    .map(i=>`<option value="${esc(i.name)}">${esc((i.title||i.name).slice(0,70))}</option>`).join("");
  const opt=(list,cur,blank)=>(blank?'<option value="">—</option>':"")+list.map(v=>`<option value="${esc(v)}"${v===cur?" selected":""}>${esc(v)}</option>`).join("");
  const inp=(k,v,cls="")=>`<input type="text" class="pe ${cls}" data-k="${k}" data-orig="${esc(v||"")}" value="${esc(v||"")}">`;
  return `<tr class="detail"><td colspan="${span}"><div class="detail-box">
    <div class="kv">
      <span><b>Origin</b> ${originBadge(p.origin,p.origin_why)} <span class="feature">${esc(p.origin_why||"")}${p.origin_why&&p.origin_why.startsWith("tagged")?"":" · tag customer/internal to override"}</span></span>
      <span><b>Component</b> ${esc(p.component||"—")}</span>
      <span><b>Owner</b> ${esc(p.owner||"—")}</span>
      <span><b>Created</b> ${esc(formatPortalDate(p.created))}</span>
      <span><b>First / last seen</b> ${esc(formatPortalDate(p.first_seen))} → ${esc(formatPortalDate(p.last_seen))}</span>
      <span><b>Sightings</b> ${p.count||0}</span>
      <span><b>Sources</b> ${esc((p.sources||[]).join(", ")||"—")}</span>
      <span><b>Tags</b> ${esc((p.tags||[]).join(", ")||"—")}</span>
    </div>
    ${p.root_cause?`<div><h4>Root cause</h4><div class="ph-rc">${esc(p.root_cause)}</div></div>`:""}
    ${Object.keys(fix).length?`<div><h4>Fix</h4><div class="kv">
      ${fix.version?`<span><b>Version</b> ${esc(fix.version)}</span>`:""}
      ${fix.pr?`<span><b>PR</b> <a href="${esc(fix.pr)}" target="_blank" rel="noopener">${esc(fix.pr.replace(/^https:\/\/github.com\//,""))}</a></span>`:""}
      ${fix.commit?`<span><b>Commit</b> <code>${esc(fix.commit.slice(0,12))}</code></span>`:""}
      ${fix.repo?`<span><b>Repo</b> ${esc(fix.repo)}</span>`:""}
      ${fix.at?`<span><b>Fixed</b> ${esc(formatPortalDate(fix.at))}</span>`:""}</div></div>`:""}
    <div><h4>Linked bugs</h4>${linkedBugs?`<div class="kv">${linkedBugs}</div>`:'<span class="ro-note">none</span>'}</div>
    ${notes?`<div><h4>Investigation notes</h4><ul class="inv-list">${notes}</ul></div>`:""}
    ${sightings?`<div><h4>Sightings</h4><div class="tbl-scroll"><table class="ph-sight" data-table-key="ph-sightings"><thead><tr>
      <th>ID</th><th>At</th><th>Platform</th><th>Where</th><th>FW</th><th>Reporter</th><th>Note</th></tr></thead>
      <tbody>${sightings}</tbody></table></div></div>`:""}
    ${sigs?`<div><h4>Signatures</h4>${sigs}</div>`:""}
    ${(p.notes||[]).length?`<div><h4>Activity</h4><ul class="notes">${
      p.notes.slice().reverse().map(n=>`<li>${mdInline(n)}</li>`).join("")}</ul></div>`:""}
    <div class="editor ph-editor">
      <h4>Edit ${esc(p.id)} — writes bugs.db, the bug-triage registry</h4>
      <div class="fields">
        <label style="flex:1;">Title${inp("title",p.title,"wide")}</label>
        <label>Status<select class="pe" data-k="status" data-orig="${esc(p.status||"")}">${opt(TRIAGE.statuses||[],p.status)}</select></label>
        <label>Severity<select class="pe" data-k="severity" data-orig="${esc(p.severity||"")}">${opt(TRIAGE.severities||[],p.severity,true)}</select></label>
        <label>Owner${inp("owner",p.owner)}</label>
        <label>Component${inp("component",p.component)}</label>
      </div>
      <div class="fields">
        <label style="flex:1;">Root cause<textarea class="pe" data-k="root_cause" data-orig="${esc(p.root_cause||"")}">${esc(p.root_cause||"")}</textarea></label>
      </div>
      <div class="fields">
        <label>Fix version${inp("fix_version",fix.version)}</label>
        <label style="flex:1;">Fix PR${inp("fix_pr",fix.pr,"wide")}</label>
        <label>Fix commit${inp("fix_commit",fix.commit)}</label>
        <label>Fix repo${inp("fix_repo",fix.repo)}</label>
      </div>
      <div class="fields">
        <label>Add tags<input type="text" class="pe-tags" placeholder="comma separated"></label>
        <label>Link Jira<input type="text" class="pe-jira" placeholder="KEY-123, KEY-456"></label>
        <label>Link note<select class="pe-note"><option value="">—</option>${invOpts}</select></label>
      </div>
      <div class="fields">
        <label style="flex:1;">Append note<textarea class="pe-log" placeholder="What you observed / decided"></textarea></label>
      </div>
      <div class="actions">
        <button class="primary ph-save">Save</button><span class="msg"></span>
        ${SERVED?"":'<span class="hint">read-only — run portal.py serve to edit</span>'}
      </div>
    </div>
  </div></td></tr>`;
}
function wirePhDetail(det, p){
  det.dataset.wired="1";
  det.querySelectorAll("a,button,select,input,textarea,summary,details,pre").forEach(el=>
    el.addEventListener("click",e=>e.stopPropagation()));
  det.querySelectorAll(".note-open").forEach(el=>el.addEventListener("click",()=>openNote(el.dataset.note)));
  det.querySelectorAll(".go-bug").forEach(el=>el.addEventListener("click",()=>goBug(el.dataset.key)));
  const ed=det.querySelector(".ph-editor"), btn=ed.querySelector(".ph-save"), msg=ed.querySelector(".msg");
  const send=async(payload,who)=>{
    who.disabled=true; msg.textContent="Saving…";
    try{
      const m=await phPost(p.id,payload,who===btn?ed:null);
      const fresh=document.querySelector(`#ph-body tr.task[data-ph="${CSS.escape(p.id)}"]`);
      const nmsg=fresh&&fresh.nextElementSibling.querySelector(".ph-editor .msg");
      if(nmsg) nmsg.textContent=m||"Saved.";
    }catch(err){ msg.textContent="Error: "+err.message; who.disabled=false; }
  };
  det.querySelectorAll(".ph-unjira").forEach(el=>el.addEventListener("click",()=>{
    if(confirm(`Unlink ${el.dataset.key} from ${p.id}?`)) send({unlink_jira:el.dataset.key},el); }));
  det.querySelectorAll(".ph-unnote").forEach(el=>el.addEventListener("click",()=>{
    if(confirm(`Unlink ${el.dataset.note} from ${p.id}?`)) send({unlink_note:el.dataset.note},el); }));
  if(!SERVED){ btn.disabled=true; return; }
  btn.addEventListener("click",()=>{
    const payload={};
    ed.querySelectorAll(".pe").forEach(el=>{ if(el.value!==el.dataset.orig) payload[el.dataset.k]=el.value; });
    const split=s=>s.split(/[,\s]+/).map(x=>x.trim()).filter(Boolean);
    const tags=split(ed.querySelector(".pe-tags").value); if(tags.length) payload.tag_add=tags;
    const jira=split(ed.querySelector(".pe-jira").value); if(jira.length) payload.link_jira=jira;
    const note=ed.querySelector(".pe-note").value; if(note) payload.link_note=note;
    const log=ed.querySelector(".pe-log").value.trim(); if(log) payload.note=log;
    if(!Object.keys(payload).length){ msg.textContent="Nothing changed."; return; }
    send(payload,btn);
  });
}

// ---- Investigation note viewer ----
function mdSpan(s){
  // Split on code spans first so nothing inside them is re-formatted.
  return String(s||"").split(/(``.+?``|`[^`]+`)/).map(part=>{
    const cm=part.match(/^(``?)\s?([\s\S]+?)\s?\1$/);
    if(cm && part.length>2) return "<code>"+esc(cm[2])+"</code>";
    return esc(part)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,'<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g,'$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g,"$1<i>$2</i>")
      .replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:]|$)/g,"$1<i>$2</i>");
  }).join("");
}
function mdBlock(md){
  const lines=String(md||"").replace(/\r/g,"").split("\n");
  const out=[]; let i=0, para=[];
  const flush=()=>{ if(para.length){ out.push("<p>"+mdSpan(para.join(" "))+"</p>"); para=[]; } };
  const cells=l=>l.trim().replace(/^\|/,"").replace(/\|$/,"").split("|").map(c=>c.trim());
  while(i<lines.length){
    const l=lines[i];
    if(/^\s*```/.test(l)){
      flush(); const buf=[]; i++;
      while(i<lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++; out.push("<pre>"+esc(buf.join("\n"))+"</pre>"); continue;
    }
    let m=l.match(/^(#{1,6})\s+(.*)$/);
    if(m){ flush(); const h=Math.min(6,m[1].length+2); out.push(`<h${h}>${mdSpan(m[2])}</h${h}>`); i++; continue; }
    if(/^\s*\|/.test(l) && i+1<lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i+1])){
      flush(); const head=cells(l); i+=2; const body=[];
      while(i<lines.length && /^\s*\|/.test(lines[i])) body.push(cells(lines[i++]));
      out.push('<div class="tbl-scroll"><table><thead><tr>'+head.map(c=>"<th>"+mdSpan(c)+"</th>").join("")
        +"</tr></thead><tbody>"+body.map(r=>"<tr>"+r.map(c=>"<td>"+mdSpan(c)+"</td>").join("")+"</tr>").join("")
        +"</tbody></table></div>");
      continue;
    }
    if(/^\s*([-*+]|\d+[.)])\s+/.test(l)){
      flush(); const ordered=/^\s*\d/.test(l); const items=[];
      while(i<lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))){
        const li=lines[i].match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
        if(li) items.push({d:Math.min(3,Math.floor(li[1].length/2)), t:li[2]});
        else items[items.length-1].t+=" "+lines[i].trim();
        i++;
      }
      const tag=ordered?"ol":"ul";
      out.push(`<${tag}>`+items.map(x=>`<li style="margin-left:${x.d*16}px">${mdSpan(x.t.replace(/^\[( |x)\]\s*/i,(_,c)=>c.trim()?"☑ ":"☐ "))}</li>`).join("")+`</${tag}>`);
      continue;
    }
    if(/^\s*>/.test(l)){
      flush(); const buf=[];
      while(i<lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/,""));
      out.push("<blockquote>"+mdSpan(buf.join(" "))+"</blockquote>"); continue;
    }
    if(/^\s*(-{3,}|\*{3,})\s*$/.test(l)){ flush(); out.push("<hr>"); i++; continue; }
    if(!l.trim()){ flush(); i++; continue; }
    para.push(l.trim()); i++;
  }
  flush();
  return out.join("\n");
}
async function openNote(name){
  const meta=invMeta(name);
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML=`<div class="note-modal" role="dialog" aria-label="${esc(name)}">
    <div class="note-h"><div><div class="note-t">${esc(meta.title||name)}</div>
      <div class="feature">${esc(name)}${meta.date?" · "+esc(formatPortalDate(meta.date)):""}${
        (meta.phs||[]).length?" · "+meta.phs.map(esc).join(", "):""}${
        (meta.keys||[]).length?" · "+meta.keys.map(esc).join(", "):""}</div></div>
      <button class="ghost-x note-x" title="Close (Esc)">✕</button></div>
    <div class="note-b md">Loading…</div></div>`;
  const close=dialogShell(ov);
  ov.querySelector(".note-x").addEventListener("click",close);
  const body=ov.querySelector(".note-b");
  if(!SERVED){
    body.innerHTML=`<div class="ro-note">The note viewer needs the served portal (<code>portal.py serve</code>).<br>
      File: <code>~/.copilot-private/skills/bug-triage/investigations/${esc(name)}</code></div>`;
    return;
  }
  try{
    const r=await fetch("/api/investigation?name="+encodeURIComponent(name),{cache:"no-store"});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||r.status);
    body.innerHTML=mdBlock(j.text);
  }catch(err){ body.innerHTML=`<div class="stale-note">Could not load note: ${esc(err.message)}</div>`; }
}

function renderBugs(){ keepDrafts(drawBugs); }
function drawBugs(){
  if(bugTab===FAM_TAB){ renderFamilies(); return; }
  if(bugTab===PH_TAB){ renderPhenomena(); return; }
  renderBugStats();
  document.getElementById("bug-head").innerHTML='<th class="sel-col"><input type="checkbox" id="b-selall" title="Tick every bug shown"></th>'+BUG_COLS.map(c=>{
    const arr=bugSort.key===c.key?(bugSort.dir>0?"▲":"▼"):"";
    return `<th data-bkey="${c.key}">${esc(c.label)}<span class="arr">${arr}</span></th>`;
  }).join("");
  document.querySelectorAll("#bug-head th[data-bkey]").forEach(th=>th.addEventListener("click",()=>{
    const k=th.dataset.bkey;
    if(bugSort.key===k) bugSort.dir*=-1; else { bugSort.key=k; bugSort.dir=1; }
    const dd=document.getElementById("b-sort");
    if([...dd.options].some(o=>o.value===k)) dd.value=k;
    renderBugs();
  }));
  const rows=bugFilters().slice().sort((x,y)=>{
    const a=bugSortVal(x,bugSort.key), b=bugSortVal(y,bugSort.key);
    return (a<b?-1:a>b?1:0)*bugSort.dir || (x.key<y.key?-1:1);
  });
  const body=document.getElementById("bug-body");
  body.innerHTML="";
  if(!rows.length){
    body.innerHTML=`<tr><td class="empty" colspan="${BUG_COLS.length+1}">No bugs match the current filters.</td></tr>`;
  }
  // A tick survives a re-render only while its bug is still on screen, so a
  // bulk action can never reach a row the current filters hide.
  const shown=new Set(rows.map(b=>b.key));
  [...bugSel].forEach(k=>{ if(!shown.has(k)) bugSel.delete(k); });
  rows.forEach(b=>{
    const tr=document.createElement("tr"); tr.className="task"; tr.dataset.key=b.key;
    tr.innerHTML='<td class="sel-col"><input type="checkbox" class="b-sel" data-key="'+esc(b.key)+'"'
      +(bugSel.has(b.key)?" checked":"")+'></td>'+BUG_COLS.map(c=>bugCell(b,c.key)).join("");
    tr.querySelector(".b-sel").addEventListener("click",e=>{
      e.stopPropagation();
      if(e.target.checked) bugSel.add(b.key); else bugSel.delete(b.key);
      bugBulkSync();
    });
    const tpl=document.createElement("template");
    tpl.innerHTML=bugDetail(b,BUG_COLS.length+1);
    const det=tpl.content.firstChild;
    const open=bugOpenKeys.has(b.key);
    det.style.display=open?"":"none";
    if(open) wireBugEditor(det,b);
    tr.querySelectorAll("[data-goph]").forEach(el=>el.addEventListener("click",e=>{
      e.stopPropagation(); goPhenomenon(el.dataset.goph); }));
    tr.addEventListener("click",()=>{
      const show=det.style.display==="none";
      det.style.display=show?"":"none";
      if(show){ bugOpenKeys.add(b.key); if(!det.dataset.wired) wireBugEditor(det,b); }
      else bugOpenKeys.delete(b.key);
    });
    body.appendChild(tr); body.appendChild(det);
  });
  document.getElementById("bug-count").textContent=
    `Showing ${rows.length} of ${bugList().length} bugs`;
  const all=document.getElementById("b-selall");
  all.addEventListener("click",e=>{
    e.stopPropagation();
    rows.forEach(b=>{ if(all.checked) bugSel.add(b.key); else bugSel.delete(b.key); });
    body.querySelectorAll(".b-sel").forEach(cb=>{ cb.checked=all.checked; });
    bugBulkSync();
  });
  bugBulkSync();
}
// ---- bulk actions on ticked bugs (local monitoring fields only, never Jira) ----
const bugSel=new Set();
function bugBulkSync(){
  const bar=document.getElementById("b-bulk"); if(!bar) return;
  bar.hidden=!bugSel.size||bugTab===FAM_TAB||bugTab===PH_TAB;
  document.getElementById("b-bulk-n").textContent=bugSel.size+" ticked";
  const all=document.getElementById("b-selall"), n=document.querySelectorAll("#bug-body .b-sel").length;
  if(all){ all.checked=n>0&&bugSel.size>=n; all.indeterminate=bugSel.size>0&&bugSel.size<n; }
  bar.querySelectorAll("button:not(#b-bulk-clear),select").forEach(el=>{ el.disabled=!SERVED; });
}
async function bugBulkPost(payload,what){
  const keys=[...bugSel], msg=document.getElementById("b-bulk-msg");
  if(!keys.length||!SERVED) return;
  if(!confirm(what+" on "+keys.length+" bug"+(keys.length>1?"s":"")+"?\n\n"+keys.join(", ")
    +"\n\nLocal monitoring fields only \u2014 nothing is written to Jira.")) return;
  let ok=0, last=null; const bad=[];
  for(const k of keys){
    msg.textContent="Saving "+(ok+bad.length+1)+"/"+keys.length+"\u2026";
    try{
      const res=await fetch("/api/bug/"+encodeURIComponent(k),{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const data=await res.json();
      if(res.ok){ ok++; last=data; } else bad.push(k+": "+(data.error||res.status));
    }catch(err){ bad.push(k+": "+err); }
  }
  if(last){ BUGS=last.bugs; buildBugFilters(); buildBugTabs(); buildSections(); renderBugs(); }
  document.getElementById("b-bulk-msg").textContent=what+": "+ok+" saved"+(bad.length?" \u00b7 failed "+bad.join("; "):"");
}
(function wireBugBulk(){
  const st=document.getElementById("b-bulk-state"); if(!st) return;
  st.innerHTML='<option value="">set triage\u2026</option>'+TRIAGE_STATES.map(s=>'<option>'+esc(s)+'</option>').join("");
  st.addEventListener("change",()=>{ const v=st.value; st.value=""; if(v) bugBulkPost({triage_state:v},"Set triage \u2192 "+v); });
  document.getElementById("b-bulk-ping").addEventListener("click",()=>bugBulkPost({ping:1},"+1 ping"));
  document.getElementById("b-bulk-clear").addEventListener("click",()=>{
    bugSel.clear(); document.querySelectorAll("#bug-body .b-sel").forEach(cb=>{ cb.checked=false; });
    document.getElementById("b-bulk-msg").textContent=""; bugBulkSync(); });
})();
msAuto();
["bq","b-owner","b-priority","b-component","b-family","b-evidence","b-origin"].forEach(id=>{
  const el=document.getElementById(id);
  el.addEventListener(id==="bq"?"input":"change",renderBugs);
});
document.getElementById("b-sort").addEventListener("change",e=>{
  bugSort.key=e.target.value; bugSort.dir=1; renderBugs(); });
["b-openonly","b-untriaged","b-flagged","b-hidemuted"].forEach(id=>{
  const cb=document.getElementById(id);
  cb.addEventListener("change",()=>{ cb.closest(".chip").classList.toggle("on",cb.checked); renderBugs(); });
});
document.getElementById("b-reset").addEventListener("click",()=>{
  document.getElementById("bq").value="";
  ["b-owner","b-priority","b-component","b-family","b-evidence","b-origin"].forEach(id=>{document.getElementById(id).value="";});
  document.querySelectorAll("#bug-signals input[data-sig]").forEach(cb=>{
    cb.checked=false; cb.closest(".chip").classList.remove("on"); });
  bugSigFilter.clear();
  [["b-untriaged",false],["b-flagged",false]].forEach(([id,on])=>{
    const cb=document.getElementById(id); cb.checked=on; cb.closest(".chip").classList.toggle("on",on); });
  applyBugTabPreset(bugTab);
  bugSort.key="signal"; bugSort.dir=1; document.getElementById("b-sort").value="signal";
  renderBugs();
});

// ============================================================================
// Overview — morning brief, live pulse and "what changed". The metrics are
// computed by assets/pulse.js from the section payloads already on the page.
// ============================================================================
const PBI = {blue:"#118DFF", navy:"#12239E", orange:"#E66C37", purple:"#6B007B",
             pink:"#E044A7", violet:"#744EC2", gold:"#D9B300", green:"#1AAB40",
             red:"#D64550", teal:"#197278", grey:"#9B9B9B"};

// Local-calendar YYYY-MM-DD. toISOString() would shift by the UTC offset and
// silently misplace "today" for anyone east of Greenwich.
function isoDay(d){
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")
         +"-"+String(d.getDate()).padStart(2,"0");
}

// ---- "what changed since your last visit" ----
// Every store already keeps a dated trail (bug change log, pr-monitor notes,
// task notes); this just merges them and hides what you have acknowledged.
// Dates are day-granular, so "seen" is a day watermark plus the ids of the
// entries already acknowledged on that day.
const CHG_KEY="teamPortal.changes";
function chgState(){
  try{ const v=JSON.parse(localStorage.getItem(CHG_KEY)||"null"); if(v&&v.since) return v; }catch(e){}
  return {since:isoDay(new Date(Date.now()-7*864e5)), seen:[]};
}
function chgEntries(){
  const out=[], clip=s=>String(s||"").replace(/\*\*|`/g,"").replace(/\s+/g," ").trim();
  bugList().forEach(b=>{
    (b.changes||[]).forEach(c=>out.push({d:c.at,k:"bug",id:b.key,tag:b.key,
      txt:(c.diff||[]).join(" \u00b7 "),ctx:b.summary}));
    if(b.first_seen) out.push({d:String(b.first_seen).slice(0,10),k:"bug",id:b.key,tag:b.key,
      txt:"new bug mirrored \u2014 "+(b.status||""),ctx:b.summary,isNew:true});
  });
  (PRS.features||[]).forEach(f=>(f.notes||[]).forEach(n=>out.push({d:n.date,k:"pr",id:String(f.id),
    tag:"F"+f.id,txt:(n.label?n.label+": ":"")+clip(n.text),ctx:f.name})));
  TASKS.forEach(t=>(t.notes||[]).forEach(n=>{
    const m=String(n).match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?:?\s*(.*)$/s);
    if(m) out.push({d:m[1],tm:m[2]||"",k:"task",id:t.id,tag:t.id,txt:clip(m[3]),ctx:t.title});
  }));
  out.forEach(e=>{ e.h=e.k+"|"+e.id+"|"+e.d+"|"+e.txt.slice(0,80); });
  return out.filter(e=>e.d).sort((a,b)=>(b.d+(b.tm||"")).localeCompare(a.d+(a.tm||"")));
}
// --- morning brief (pure renderer; tests cut from here) ---
const briefStaleHours=()=>
  ((((BOOT.settings||{}).settings||{}).routine||{}).brief_stale_hours)||26;
function localDmyHm(ms){
  const d=new Date(ms); if(isNaN(d)) return "unknown time";
  const p=n=>String(n).padStart(2,"0");
  return `${p(d.getDate())}/${p(d.getMonth()+1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function localDmyHms(ms){
  const d=new Date(ms); if(isNaN(d)) return "unknown time";
  return `${localDmyHm(ms)}:${String(d.getSeconds()).padStart(2,"0")}`;
}
function briefHtml(brief, nowMs, staleHours=26){
  const e=s=>(s==null?"":String(s)).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  if(!brief) return {cap:"No daily maintenance run has completed yet. The timer runs daily at the time set in Settings.",
    body:'<div class="empty">No brief yet.</div>'};
  if(brief.error) return {cap:"", body:'<div class="brief-error">'+e(brief.error)+'</div>'};
  const gen=Date.parse(brief.generated_at||"");
  const when=isNaN(gen)?"unknown time":localDmyHm(gen);
  const stale=isNaN(gen)||(nowMs-gen)>staleHours*3600*1000;
  const run=brief.run||{};
  const cap="Daily maintenance run of "+e(when)+" \u00b7 status <b>"+e(run.status||"unknown")+"</b>"
    +(run.journal_id?" \u00b7 journal #"+e(run.journal_id):"")
    +(stale?' \u00b7 <span class="brief-stale">stale: no run in the last '+e(staleHours)+' h</span>':"");
  const steps=(brief.steps||[]).map(s=>'<span class="brief-step '+e(s.status)+'" title="'
    +e((s.summary||"")+(s.duration_s!=null?" ("+s.duration_s+"s)":""))+'">'+e(s.label||s.id)+'</span>').join("");
  const link=(it)=>{
    const l=it.link||{};
    if(l.k&&l.id!=null) return '<button type="button" class="brief-link" data-k="'+e(l.k)+'" data-id="'+e(l.id)+'">'+e(it.text)+'</button>';
    if(l.href&&/^https?:\/\//.test(l.href)) return '<a class="brief-link" href="'+e(l.href)+'" target="_blank" rel="noopener">'+e(it.text)+'</a>';
    return e(it.text);
  };
  const secs=(brief.sections||[]).map(s=>'<div class="brief-sec '+e(s.tone||"")+'"><h4>'+e(s.title)+'</h4>'
    +(s.summary?'<div class="brief-sum">'+e(s.summary)+'</div>':"")
    +((s.items||[]).length?'<ul>'+s.items.map(it=>'<li>'+link(it)+'</li>').join("")+'</ul>':"")+'</div>').join("");
  const ai=brief.ai&&brief.ai.text?'<div class="brief-ai"><h4>\u2726 AI summary'
    +(brief.ai.model?' <small>'+e(brief.ai.model)+'</small>':"")+'</h4>'
    +e(brief.ai.text).split(/\n{2,}/).map(p=>'<p>'+p.replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>")+'</p>').join("")+'</div>':"";
  return {cap, body:(steps?'<div class="brief-steps">'+steps+'</div>':"")+ai
    +(secs?'<div class="brief-grid">'+secs+'</div>':'<div class="empty">Nothing to report.</div>')};
}
// --- end morning brief ---
function renderBrief(){
  const box=document.getElementById("ov-brief"); if(!box) return;
  const out=briefHtml(OVERVIEW&&OVERVIEW.brief, Date.now(), briefStaleHours());
  document.getElementById("ov-brief-cap").innerHTML=out.cap;
  box.innerHTML=out.body;
  box.querySelectorAll(".brief-link[data-k]").forEach(el=>el.addEventListener("click",()=>goItem(el.dataset.k,el.dataset.id)));
}

let chgShowAll=false;
function renderChanges(){
  const box=document.getElementById("ov-changes"); if(!box) return;
  const st=chgState(), seen=new Set(st.seen||[]);
  const all=chgEntries().filter(e=>e.d>=st.since&&!seen.has(e.h));
  document.getElementById("ov-chg-cap").innerHTML=
    "Bug field changes, pr-monitor notes and task notes dated on or after <b>"+esc(formatPortalDate(st.since))+"</b>"
    +" that you have not marked seen \u00b7 "+all.length+" new"
    +(all.length?' <button class="ci-btn" id="chg-seen" title="Acknowledge everything listed">\u2713 mark all seen</button>':"")
    +' <button class="ci-btn" id="chg-back" title="Show the last 7 days again">\u21ba last 7 days</button>';
  const icon={bug:"\u2691",pr:"\u2197",task:"\u25a4"};
  const rows=chgShowAll?all:all.slice(0,10);
  let day="";
  box.innerHTML=all.length?'<div class="chg-list">'+rows.map(e=>{
    const head=e.d!==day?'<div class="chg-day">'+esc(formatPortalDate(e.d))+'</div>':""; day=e.d;
    return head+'<div class="chg-it chg-'+e.k+(e.isNew?" chg-new":"")+'" data-k="'+e.k+'" data-id="'+esc(e.id)+'">'
      +'<span class="chg-ico">'+icon[e.k]+'</span><span class="chg-tag">'+esc(e.tag)+'</span>'
      +'<span class="chg-txt">'+esc(e.txt)+'</span><span class="chg-ctx">'+esc(e.ctx||"")+'</span></div>';
  }).join("")+'</div>'
    +(all.length>10?'<button class="ci-btn" id="chg-more">'+(chgShowAll?"show fewer":"+"+(all.length-10)+" more")+'</button>':"")
    :'<div class="empty">Nothing new since '+esc(formatPortalDate(st.since))+'.</div>';
  box.querySelectorAll(".chg-it").forEach(el=>el.addEventListener("click",()=>goItem(el.dataset.k,el.dataset.id)));
  const more=document.getElementById("chg-more");
  if(more) more.onclick=()=>{ chgShowAll=!chgShowAll; renderChanges(); };
  const ok=document.getElementById("chg-seen");
  if(ok) ok.onclick=()=>{
    const today=isoDay(new Date());
    localStorage.setItem(CHG_KEY,JSON.stringify({since:today,
      seen:chgEntries().filter(e=>e.d>=today).map(e=>e.h)}));
    chgShowAll=false; renderChanges();
  };
  document.getElementById("chg-back").onclick=()=>{ localStorage.removeItem(CHG_KEY); renderChanges(); };
}

// ---- live pulse: one card per section, computed by PortalPulse ----
// The team payload is the shared audience (no private records); the settings
// status is kept apart from SETTINGS so a background refresh never clobbers an
// open Settings form.
let TEAMDATA = BOOT.team || {};
let PULSE_STATUS = null;
let pulseLastFetch = 0;
function pulseData(){
  return {tasks:TASKS, workspaces:WORKSPACES, bugs:BUGS, triage:TRIAGE, prs:PRS, raid:RAID,
    vmlog:VMLOG, team:TEAMDATA, actions:ACTION_UI.jobs,
    settings:{status:PULSE_STATUS||(SETTINGS&&SETTINGS.status)||null}, brief:(OVERVIEW||{}).brief};
}
function pulseShown(now){ return pulseVisible(PortalPulse.cards(pulseData(), now==null?Date.now():now), prefs); }
function pulseBaseline(){ const b=(OVERVIEW||{}).brief; return (b&&b.pulse&&b.pulse.values)?b.pulse:null; }
function pulseDelta(base, key, v, better){
  const d=PortalPulse.delta(base, key, v);
  if(!d) return "";
  const cls=better==null?"flat":((better==="down")===(d<0)?"good":"worse");
  return '<span class="pd '+cls+'" title="Change since the morning brief snapshot ('
    +esc(localDmyHm(Date.parse(base.taken_at)))+')">'+(d>0?"▲":"▼")+Math.abs(d)+'</span>';
}
function pulseCardHtml(c, base){
  const toneTxt={ok:"healthy",warn:"needs a look",bad:"needs action"}[c.tone]||"";
  const stats=c.stats.map(st=>'<div class="ps'+(st.tone?" "+st.tone:"")+'"'+(st.title?' title="'+esc(st.title)+'"':"")+'>'
    +'<dt>'+esc(st.label)+'</dt><dd>'+esc(st.text!=null?st.text:(st.v==null?"—":st.v))
    +pulseDelta(base, c.id+"."+st.k, st.v, st.better)+'</dd></div>').join("");
  const members=c.members?'<div class="pulse-members">'+c.members.map(a=>
      '<div class="pm"><a href="#member/'+encodeURIComponent(a.key)+'" data-pulse-member="'+esc(a.key)+'">'+esc(a.name)+'</a>'
      +PortalPulse.memberSummaryHtml(a, Date.now())+'</div>').join("")+'</div>':"";
  return '<article class="pulse-card tone-'+c.tone+(c.wide?" wide":"")+'" data-card="'+c.id+'">'
    +'<button type="button" class="pulse-head" data-pulse-go="'+c.section+'" title="Open '+esc(c.label)+'">'
    +'<span class="pi" aria-hidden="true">'+c.icon+'</span><span class="pl">'+esc(c.label)+'</span>'
    +'<span class="pt" title="'+esc(toneTxt)+'"><span class="sr-only">'+esc(toneTxt)+'</span></span></button>'
    +'<div class="pulse-main"><b class="pv">'+esc(c.value)+'</b>'+(c.total!=null?'<span class="ptot">/ '+esc(c.total)+'</span>':"")
    +pulseDelta(base, c.id, c.value, c.id==="team"||c.id==="workspaces"?null:"down")
    +'<span class="psub">'+esc(c.sub||"")+'</span></div>'
    +(c.note?'<div class="pulse-note" title="'+esc(c.noteTitle||"")+'">'+esc(c.note)+'</div>':"")
    +'<dl class="pulse-stats">'+stats+'</dl>'+members+'</article>';
}
function renderPulse(){
  const box=document.getElementById("ov-pulse"); if(!box) return;
  const base=pulseBaseline(), list=pulseShown();
  const cap=document.getElementById("ov-pulse-cap");
  if(cap) cap.innerHTML="Live counts from every section"
    +(base?" · ▲▼ change since the morning brief ("+esc(localDmyHm(Date.parse(base.taken_at)))+")":" · changes appear after the next daily routine")
    +' · <a href="#settings" data-pulse-go="settings">customize cards</a>';
  box.innerHTML=list.length?list.map(c=>pulseCardHtml(c,base)).join("")
    :'<div class="empty">All cards are hidden. <a href="#settings" data-pulse-go="settings">Choose cards in Settings</a>.</div>';
  document.querySelectorAll("#sec-overview [data-pulse-go]").forEach(el=>el.onclick=e=>{ e.preventDefault(); selectSection(el.dataset.pulseGo); });
  box.querySelectorAll("[data-pulse-member]").forEach(el=>el.onclick=e=>{ e.preventDefault(); goItem("member",el.dataset.pulseMember); });
}
function renderFresh(){
  const box=document.getElementById("ov-fresh"); if(!box) return;
  box.innerHTML='<span class="fresh-l">Data age</span>'+PortalPulse.freshness(pulseData(), Date.now()).map(f=>
    '<button type="button" class="fresh-chip'+(f.stale?" stale":"")+'" data-pulse-go="'+f.section+'" title="'
    +esc(f.label+(f.at?" last updated "+localDmyHm(f.at):" has no recorded update")+(f.stale?" — older than "+PortalPulse.STALE_HOURS+" h":""))+'">'
    +esc(f.label)+' <b>'+esc(f.ago)+'</b></button>').join("");
}
function renderOverview(){
  renderBrief();
  renderFresh();
  renderPulse();
  renderChanges();
  const asof=document.getElementById("ov-asof");
  if(asof) asof.textContent=(SERVED?"Live":"Snapshot")+" · "+localDmyHm(pulseLastFetch||Date.now())
    +(SERVED&&prefs.pulsePollMs?" · refreshes every "+formatDuration(prefs.pulsePollMs)+" while open":"");
}
// Re-reads every saved payload the pulse needs. Pure reads: no Jira/GitHub
// scans, no workspace probes, no machine contact.
async function refreshOverviewData(){
  if(!SERVED) return false;
  const get=u=>fetch(u,{cache:"no-store"}).then(r=>r.ok?r.json():null).catch(()=>null);
  const [t,b,o,p,r,v,tr,tm,st,au]=await Promise.all(["/api/tasks","/api/bugs","/api/overview","/api/prs",
    "/api/raid","/api/vm-jobs","/api/triage","/api/team","/api/settings","/api/automations"].map(get));
  if(t){ TASKS=t.tasks||t; if(t.workspaces) WORKSPACES=t.workspaces; }
  if(b) BUGS=b; if(o) OVERVIEW=o; if(p) PRS=p; if(r) RAID=r; if(v) vmAdoptPayload(v);
  if(tr&&tr.phenomena) TRIAGE=tr;
  if(tm&&tm.members) TEAMDATA=tm;
  if(st&&st.status) PULSE_STATUS=st.status;
  if(au&&au.automations) AUTOMATIONS=au;
  pulseLastFetch=Date.now();
  return true;
}
let pulseTimer=null, pulseBusy=false;
async function pulseTick(force){
  if(!SERVED||activeSection!=="overview"||document.hidden||pulseBusy) return;
  if(!force&&Date.now()-pulseLastFetch<Math.max(1000,(prefs.pulsePollMs||60000)/2)) return;
  pulseBusy=true;
  try{ if(await refreshOverviewData()){ buildSections(); if(activeSection==="overview") renderOverview(); } }
  finally{ pulseBusy=false; }
}
function restartPulsePoll(){
  if(pulseTimer) clearInterval(pulseTimer);
  pulseTimer=SERVED&&prefs.pulsePollMs?setInterval(()=>pulseTick(true),prefs.pulsePollMs):null;
}
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden){ pulseTick(false); scheduleDomainRefresh(); }
});

// ============================================================================
// Portal section nav — Overview / Tasks / Workspaces / Bugs / PRs / Team
// ============================================================================
const SECTIONS=[
  {id:"overview", label:"Overview",   icon:"✦", group:"Overview", ready:true},
  {id:"work",     label:"Tasks",      icon:"▤", group:"Workspace", ready:true},
  {id:"reviews",  label:"Reviews",    icon:"✎", group:"Workspace", ready:true},
  {id:"ws",       label:"Workspaces", icon:"⌂", group:"Workspace", ready:true},
  {id:"bugs",     label:"Bugs",       icon:"⚑", group:"Live signals", ready:true},
  {id:"prs",      label:"PRs",        icon:"↗", group:"Live signals", ready:true},
  {id:"vm",       label:"Machines",   icon:"⌁", group:"Live signals", ready:true},
  {id:"automations", label:"Automations", icon:"⏱", group:"Live signals", ready:true},
  {id:"raid",     label:"RAID",       icon:"◇", group:"Planning", ready:true},
  {id:"team",     label:"Team",       icon:"✧", group:"Planning", ready:true},
  {id:"settings", label:"Settings",   icon:"⚙", group:"Portal", ready:true},
];
const PORTAL_LAYOUT_KEY="team-portal-layout-v1";
function readPortalLayout(){
  try{
    const saved=JSON.parse(localStorage.getItem(PORTAL_LAYOUT_KEY)||"{}");
    return {
      activeSection:typeof saved.activeSection==="string"?saved.activeSection:"overview",
      sidebarCollapsed:saved.sidebarCollapsed===true,
      collapsedTiles:Array.isArray(saved.collapsedTiles)
        ? saved.collapsedTiles.filter(id=>typeof id==="string") : [],
    };
  }catch(error){
    console.warn("Unable to read saved portal layout preferences.",error);
    return {activeSection:"overview",sidebarCollapsed:false,collapsedTiles:[]};
  }
}
const portalLayout=readPortalLayout();
function savePortalLayout(changes){
  Object.assign(portalLayout,changes);
  try{
    localStorage.setItem(PORTAL_LAYOUT_KEY,JSON.stringify(portalLayout));
  }catch(error){
    console.warn("Unable to save portal layout preferences.",error);
  }
}
// --- browser prefs (pure: readPrefs, navSections) ---
// Browser preferences (Settings section). Validated on read so a hand-edited
// or older value can never break the page.
const PREFS_KEY="team-portal-prefs-v1";
const PREF_CHOICES={clock:["auto","12","24"]};
// Refresh intervals are free-form: 0 (Off) or 1 s .. 24 h, stored as whole ms.
// The presets are only datalist suggestions in Settings.
const POLL_MIN_MS=1000, POLL_MAX_MS=24*3600*1000;
const POLL_KEYS=["actionPollMs","vmPollMs","pulsePollMs"];
const POLL_PRESETS={actionPollMs:[1000,1500,3000,5000,10000],
  vmPollMs:[5000,15000,30000,60000], pulsePollMs:[0,30000,60000,300000]};
function validPollMs(v){
  return typeof v==="number"&&Number.isInteger(v)&&(v===0||(v>=POLL_MIN_MS&&v<=POLL_MAX_MS));
}
// "90", "90s", "1.5s", "2m", "1m30s", "1h", "off" -> ms; 0 = Off; null = invalid.
// A bare number is seconds. Out-of-range values are invalid, not clamped.
function parseDuration(text){
  const s=String(text==null?"":text).trim().toLowerCase().replace(/\s+/g,"");
  if(!s) return null;
  if(s==="off"||s==="0") return 0;
  const units={h:3600000,m:60000,min:60000,mins:60000,s:1000,sec:1000,secs:1000};
  let ms=0;
  if(/^\d+(\.\d+)?$/.test(s)) ms=Number(s)*1000;
  else{
    const re=/(\d+(?:\.\d+)?)(h|mins?|m|secs?|s)/g;
    let m, used=0;
    while((m=re.exec(s))){ ms+=Number(m[1])*units[m[2]]; used+=m[0].length; }
    if(used!==s.length) return null;
  }
  ms=Math.round(ms);
  return validPollMs(ms)&&ms?ms:null;
}
// Inverse of parseDuration for display: 0 -> "Off", 1500 -> "1.5s", 90000 -> "1m30s".
function formatDuration(ms){
  if(!ms) return "Off";
  const h=Math.floor(ms/3600000), m=Math.floor(ms%3600000/60000), s=ms%60000/1000;
  const sec=s?String(Math.round(s*1000)/1000)+"s":"";
  return (h?h+"h":"")+(m?m+"m":"")+sec||"0s";
}
const PREF_DEFAULTS={landing:"last", hidden:[], order:[], clock:"auto", compact:false,
  actionPollMs:1500, vmPollMs:15000, pulseHidden:[], pulseOrder:[], pulsePollMs:60000,
  vmHidden:[], vmPanelsHidden:[], machineTarget:""};
function readPrefs(raw, ids, cardIds=[]){
  const out={...PREF_DEFAULTS, hidden:[], order:[], pulseHidden:[], pulseOrder:[],
    vmHidden:[], vmPanelsHidden:[]};
  let v; try{ v=JSON.parse(raw||"{}"); }catch(_){ return out; }
  if(!v||typeof v!=="object") return out;
  if(v.landing==="last"||ids.includes(v.landing)) out.landing=v.landing;
  if(Array.isArray(v.hidden)) out.hidden=v.hidden.filter(id=>ids.includes(id)&&id!=="settings");
  if(Array.isArray(v.order)) out.order=[...new Set(v.order.filter(id=>ids.includes(id)))];
  if(Array.isArray(v.pulseHidden)) out.pulseHidden=[...new Set(v.pulseHidden.filter(id=>cardIds.includes(id)))];
  if(Array.isArray(v.pulseOrder)) out.pulseOrder=[...new Set(v.pulseOrder.filter(id=>cardIds.includes(id)))];
  if(PREF_CHOICES.clock.includes(v.clock)) out.clock=v.clock;
  for(const k of POLL_KEYS) if(validPollMs(v[k])) out[k]=v[k];
  if(typeof v.compact==="boolean") out.compact=v.compact;
  if(Array.isArray(v.vmHidden)) out.vmHidden=[...new Set(v.vmHidden.filter(id=>
    typeof id==="string"&&/^i-[0-9a-f]{8,17}$/.test(id)))];
  if(Array.isArray(v.vmPanelsHidden)) out.vmPanelsHidden=[...new Set(v.vmPanelsHidden.filter(id=>
    ["vms","machines","machine-card","machine-sat"].includes(id)))];
  if(typeof v.machineTarget==="string") out.machineTarget=v.machineTarget;
  return out;
}
// Nav order: saved order first, then any section not yet placed, in default order.
function navSections(sections, p){
  const rank=id=>{ const i=p.order.indexOf(id); return i<0 ? p.order.length+sections.findIndex(s=>s.id===id) : i; };
  return sections.filter(s=>!p.hidden.includes(s.id)).sort((a,b)=>rank(a.id)-rank(b.id));
}
// Overview pulse cards: same rule — saved order first, unknown cards keep their default slot.
function pulseVisible(cards, p, all){
  const rank=id=>{ const i=p.pulseOrder.indexOf(id); return i<0 ? p.pulseOrder.length+cards.findIndex(c=>c.id===id) : i; };
  return cards.filter(c=>all||!p.pulseHidden.includes(c.id)).sort((a,b)=>rank(a.id)-rank(b.id));
}
// --- end browser prefs ---
const SECTION_IDS=SECTIONS.map(s=>s.id);
let prefs=(()=>{ try{ return readPrefs(localStorage.getItem(PREFS_KEY), SECTION_IDS, PortalPulse.CARD_IDS); }
  catch(_){ return readPrefs(null, SECTION_IDS, PortalPulse.CARD_IDS); } })();
function savePrefs(changes){
  prefs=readPrefs(JSON.stringify({...prefs,...changes}), SECTION_IDS, PortalPulse.CARD_IDS);
  try{ localStorage.setItem(PREFS_KEY,JSON.stringify(prefs)); }
  catch(error){ console.warn("Unable to save browser preferences.",error); }
}
const landingPick=prefs.landing==="last" ? portalLayout.activeSection : prefs.landing;
let activeSection=SECTIONS.some(s=>s.id===landingPick&&s.ready) ? landingPick : "overview";
const collapsedOverviewTiles=new Set(portalLayout.collapsedTiles);
function sectionCount(id){
  if(id==="automations") return (AUTOMATIONS.automations||[]).filter(a=>a.enabled).length;
  if(id==="overview") return pulseShown().filter(c=>c.tone==="bad").length;
  if(id==="work") return workTasks().filter(t=>!["done","cancelled"].includes(t.status)).length;
  if(id==="reviews") return reviewTasks().filter(reviewWaitsOnMe).length;
  if(id==="ws") return wsRoster().filter(s=>wsHolder(s.slot)||(s.status||{}).mirror).length;
  if(id==="bugs") return bugList().filter(b=>bugNeedsAttention(b)).length;
  if(id==="prs") return (PRS.features||[]).filter(f=>(f.blocked||[]).length).length;
  if(id==="vm") return (VMLOG.running||[]).length;
  if(id==="raid") return ((RAID.counts||{}).hot)||0;
  return 0;
}
function buildSections(){
  const box=document.getElementById("sections");
  const shown=navSections(SECTIONS, prefs);
  const groups=[...new Set(shown.map(s=>s.group))];
  box.innerHTML=groups.map(group=>{
    const items=shown.filter(s=>s.group===group).map(s=>{
      const n=sectionCount(s.id);
      const badge = s.id==="settings" ? ""
                  : s.ready ? `<span class="badge-count">${n}</span>`
                            : `<span class="badge-count">soon</span>`;
      const title = s.id==="bugs" ? "Bugs needing attention (stalled, untriaged, or unassigned)"
                  : s.id==="work" ? "Active tasks (reviews are listed under Reviews)"
                  : s.id==="reviews" ? "Open feature reviews that are waiting on me"
                  : s.id==="ws" ? "Tracked workspace slots that are currently occupied"
                  : s.id==="prs" ? "My outgoing feature PRs that are blocked (CI, review or rebase)"
                  : s.id==="vm" ? "Jobs delegated to a VM or lab machine that are still running"
                  : s.id==="raid" ? "Open RAID rows at Red or Orange"
                  : s.id==="overview" ? "Live pulse cards showing red (needs action); hidden cards are not counted"
                  : s.id==="settings" ? "Portal settings and browser preferences"
                  : "Team overview, planning and editable member records";
      return `<button class="section-btn${s.id===activeSection?" on":""}" data-section="${s.id}"
        title="${esc(title)}" aria-current="${s.id===activeSection?"page":"false"}"${s.ready?"":" disabled"}>
        <span class="section-icon" aria-hidden="true">${s.icon}</span>
        <span class="section-label">${esc(s.label)}</span>${badge}</button>`;
    }).join("");
    return `<div class="nav-group"><div class="nav-group-label">${esc(group)}</div>${items}</div>`;
  }).join("")+((PE_URL||GRAFANA.url||PLATFORM.url)?`<div class="nav-group"><div class="nav-group-label">Elsewhere</div>
    ${PE_URL?`<a class="section-btn pe-ext" href="${esc(PE_URL)}" target="_blank" rel="noopener"
       title="Oded's CI/CD pipeline explorer: queues, pipeline history, branch timeline, manifests">
      <span class="section-icon" aria-hidden="true">⇢</span>
      <span class="section-label">Pipelines</span><span class="pe-dot" title="checking…"></span></a>`:""}
    ${GRAFANA.url?`<a class="section-btn pe-ext" href="${esc(GRAFANA.url)}" target="_blank" rel="noopener"
       title="Grafana: CI runners, jobs, EC2 cost, DevOps dashboards">
      <span class="section-icon" aria-hidden="true">📈</span>
      <span class="section-label">Grafana</span><span class="gf-dot pe-dot" title="checking…"></span></a>`:""}
    ${PLATFORM.url?`<a class="section-btn pe-ext" href="${esc(PLATFORM.url)}" target="_blank" rel="noopener"
       title="Platform portal (SSO): machines, PLDM, DevOps self-service">
      <span class="section-icon" aria-hidden="true">⚙</span>
      <span class="section-label">Platform</span></a>`:""}</div>`:"");
  peProbe(); gfProbe();
  box.querySelectorAll(".section-btn[data-section]").forEach(b=>
    b.addEventListener("click",()=>selectSection(b.dataset.section)));
}
function initOverviewTiles(){
  document.querySelectorAll(".ov-canvas .tile[data-overview-tile]").forEach(tile=>{
    const heading=tile.querySelector("h3");
    if(!heading) return;
    const id=tile.dataset.overviewTile;
    const title=heading.textContent.trim();
    const toggle=document.createElement("button");
    toggle.type="button";
    toggle.className="tile-toggle";
    toggle.setAttribute("aria-expanded",String(!collapsedOverviewTiles.has(id)));
    toggle.setAttribute("aria-label",(collapsedOverviewTiles.has(id)?"Expand ":"Collapse ")+title);
    toggle.textContent=collapsedOverviewTiles.has(id)?"+":"−";
    tile.classList.toggle("is-collapsed",collapsedOverviewTiles.has(id));
    heading.append(toggle);
    toggle.addEventListener("click",()=>{
      const collapsed=tile.classList.toggle("is-collapsed");
      if(collapsed) collapsedOverviewTiles.add(id);
      else collapsedOverviewTiles.delete(id);
      toggle.setAttribute("aria-expanded",String(!collapsed));
      toggle.setAttribute("aria-label",(collapsed?"Expand ":"Collapse ")+title);
      toggle.textContent=collapsed?"+":"−";
      savePortalLayout({collapsedTiles:[...collapsedOverviewTiles]});
    });
  });
}
function selectSection(id){
  const sec=SECTIONS.find(s=>s.id===id);
  if(!sec || !sec.ready) return;
  if(id!=="team" && window.TeamUI) window.TeamUI.hidePrivate();
  activeSection=id;
  savePortalLayout({activeSection:id});
  setHash(id);
  document.querySelectorAll(".section-btn").forEach(b=>b.classList.toggle("on",b.dataset.section===id));
  document.querySelectorAll(".section-btn").forEach(b=>
    b.setAttribute("aria-current",b.dataset.section===id?"page":"false"));
  const section=SECTIONS.find(s=>s.id===id);
  const activeTitle=document.getElementById("active-section-title");
  const activeIcon=document.getElementById("active-section-icon");
  if(activeTitle) activeTitle.textContent=section.label;
  if(activeIcon) activeIcon.textContent=section.icon;
  aiSyncButton();
  const refresh=document.getElementById("refresh");
  if(refresh){
    refresh.innerHTML=`<span class="ico">↻</span> Refresh`;
    refresh.title="Reload saved portal data without checking live workspace status";
  }
  SECTIONS.forEach(s=>{
    const el=document.getElementById("sec-"+s.id);
    if(el) el.style.display = s.id===id ? "" : "none";
  });
  if(id==="bugs"){ buildBugFilters(); buildBugTabs(); selectBugTab(bugTab); }
  else if(id==="work"||id==="reviews"){ render(); }
  else if(id==="ws"){ renderWorkspaces(); }
  else if(id==="prs"){ renderPrs(); }
  else if(id==="vm"){ renderVmlog(); }
  else if(id==="raid"){ renderRaid(); }
  else if(id==="automations"){ renderAutomations(); }
  else if(id==="overview"){ renderOverview(); pulseTick(false); }
  else if(id==="team" && window.TeamUI){ window.TeamUI.render(); }
  else if(id==="settings"){ renderSettings(); }
  const secRoot = document.getElementById("sec-"+id);
  if(secRoot) applyTableStandards(secRoot);
  // Leaving the VM section stops its stopwatch and its poll; renderVmlog()
  // restarts both on the way back in.
  if(id!=="vm") vmTimersStop();
  if(id!=="automations") auPollSync(false);
  scheduleDomainRefresh();
}

// ---- refresh: reload entry values in place, keeping filters/tab/sort/columns ----
function captureFilterState(){
  const s={}; DD_GROUPS.forEach(g=>{ s[g]=checkedVals(g); }); return s;
}
function restoreFilterState(s){
  DD_GROUPS.forEach(g=>{
    document.querySelectorAll(`input[data-group="${g}"]`).forEach(cb=>{
      cb.checked = !!(s[g] && s[g].includes(cb.value));
    });
    updateDdLabel(g);
  });
}
// ============================================================================
// PRs section — outgoing feature PRs mirrored from pr-monitor
// ============================================================================
const PR_STATUS_COLOR={merged:"#1AAB40", "merge-queue":"#118DFF", approved:"#197278", pending:"#9B9B9B",
  "needs-rebase":"#D9B300", "changes-requested":"#E66C37", "ci-fail":"#D64550",
  closed:"#6B7280"};
const PR_STATUS_ORDER=["ci-fail","changes-requested","needs-rebase","pending","approved","merge-queue","merged","closed"];
const PLDM_COLOR={passed:"#1AAB40", failed:"#D64550", running:"#118DFF",
  queued:"#D9B300", cancelled:"#9B9B9B"};

// PLDM Job Queue live dashboard (Grafana). Deep-linked to the iridium project,
// last 2 days — enough to spot the run you just dispatched by user/display name.
const GRAFANA_PLDM="https://grafana.elmnt.local/d/pldm-job-queue-v1/pldm-job-queue"
  +"?orgId=1&from=now-2d&to=now&timezone=browser&var-project=iridium"
  +"&var-artifact=All&var-image_type=All&var-status=All&refresh=30s";
const PR_COLLAPSED=new Set();
let PR_COLLAPSE_INIT=false;
// Feature ids whose "Edit feature" editor is expanded; collapsed by default.
const PR_EDIT_OPEN=new Set();
const PR_DETAIL_OPEN=new Set();
// Ticked feature ids for "Scan selected PRs"; survives re-renders and filtering.
const PR_SELECTED=new Set();
// Each multi-select filter holds the ticked values; an empty set means "all".
const PR_FILTERS={ q:"", feature:new Set(), priority:new Set(), pldm:new Set(), repo:new Set(),
  prStatus:new Set(), openOnly:false, wired:false };
function installOpenOnlyControls(){
  const taskLabel=document.getElementById("o-hidedone").closest(".chip");
  taskLabel.lastChild.textContent=" Open only";

  const makeOpenOnly=id=>{
    const label=document.createElement("label");
    label.className="chip";
    const input=document.createElement("input");
    input.type="checkbox";
    input.id=id;
    label.append(input,document.createTextNode(" Open only"));
    return label;
  };
  document.querySelector(".pr-controls .row").append(makeOpenOnly("pr-openonly"));

  document.getElementById("vm-livefirst").closest("label").after(makeOpenOnly("vm-openonly"));
  const vmCount=document.createElement("div");
  vmCount.className="count";
  vmCount.id="vm-count";
  document.getElementById("vm-tbl").before(vmCount);

  const raidInput=document.getElementById("raid-showclosed");
  const raidLabel=raidInput.closest(".chip");
  raidInput.id="raid-openonly";
  raidInput.checked=true;
  raidLabel.classList.add("on");
  raidLabel.lastChild.textContent=" Open only";
}
installOpenOnlyControls();
// The submit flow stamps the dispatched GitHub Actions run URL into pldm_details;
// pull it back out so the badge can deep-link to that specific CI run, not a portal.
function pldmRunUrl(det){
  const m=(det||"").match(/https:\/\/github\.com\/\S+\/actions\/runs\/\d+/);
  return m?m[0]:"";
}
function pldmBadge(f){
  if(!f.pldm||f.pldm==="not-tested") return '<span class="pldm">PLDM untested</span>';
  const col=PLDM_COLOR[f.pldm]||PBI.grey;
  const badge='<span class="pldm" style="background:'+col+';color:#fff;" title="'
    +esc(f.pldm_details||"")+'">PLDM '+esc(f.pldm)+'</span>';
  const url=pldmRunUrl(f.pldm_details);
  const links=[];
  if(url) links.push('<a class="pldm-link" href="'+esc(url)
    +'" target="_blank" rel="noopener" title="'+esc(f.pldm_details||"")+'">\u2197 CI run</a>');
  links.push('<a class="pldm-link" href="'+GRAFANA_PLDM
    +'" target="_blank" rel="noopener" title="PLDM Job Queue live dashboard (Grafana)">\U0001F4CA Grafana</a>');
  return badge+links.join("");
}

function renderPrs(){ keepDrafts(drawPrs); }
function drawPrs(){
  const feats=PRS.features||[], counts=PRS.counts||{};
  ciTriageLoad(false);
  if(!PR_COLLAPSE_INIT){
    feats.forEach(f=>PR_COLLAPSED.add(String(f.id)));
    PR_COLLAPSE_INIT=true;
  }
  const n=s=>counts[s]||0;
  const totalPrs=feats.reduce((a,f)=>a+f.total,0);
  const blocked=feats.filter(f=>(f.blocked||[]).length);
  const done=feats.filter(f=>f.total&&f.merged===f.total);
  document.getElementById("pr-asof").innerHTML=
    feats.length+" active feature"+(feats.length===1?"":"s")+" \u00b7 "+totalPrs+" PRs \u00b7 "
    +(PRS.last_scan?"scanned <b>"+esc(PRS.last_scan)+"</b>":"<b>never scanned</b>")
    +(PRS.error?' \u00b7 <span style="color:'+PBI.red+'">'+esc(PRS.error)+'</span>':"");

  document.getElementById("pr-kpis").innerHTML=[
    kpi({c:blocked.length?PBI.red:PBI.green, label:"Blocked features", n:blocked.length,
         sub:"of "+feats.length+" tracked"}),
    kpi({c:n("ci-fail")?PBI.red:PBI.grey, label:"CI failing", n:n("ci-fail"), sub:"PRs"}),
    kpi({c:n("needs-rebase")?PBI.gold:PBI.grey, label:"Needs rebase", n:n("needs-rebase"), sub:"PRs"}),
    kpi({c:n("changes-requested")?PBI.orange:PBI.grey, label:"Changes req.",
         n:n("changes-requested"), sub:"PRs"}),
    kpi({c:PBI.teal, label:"Approved", n:n("approved"), sub:"waiting to land"}),
    kpi({c:n("merge-queue")?PBI.blue:PBI.grey, label:"Merge queue", n:n("merge-queue"),
         sub:"landing now"}),
    kpi({c:PBI.green, label:"Merged", n:n("merged"),
         sub:done.length?done.length+" feature"+(done.length===1?"":"s")+" complete":"of "+totalPrs+" PRs"}),
  ].join("");

  syncPrFilters(feats);
  const visible=feats.filter(prFeatureMatchesFilters);
  document.getElementById("pr-count").textContent=
    visible.length+" of "+feats.length+" feature"+(feats.length===1?"":"s")+" shown";
  document.getElementById("pr-body").innerHTML=visible.length
    ? visible.map(prFeatureRow).join("")
    : '<tr><td colspan="8" class="empty">No feature matches these filters.</td></tr>';
  wirePrCollapse();
  document.querySelectorAll("#pr-body details.pr-edit-wrap").forEach(d=>{
    d.addEventListener("toggle",()=>{
      if(d.open) PR_EDIT_OPEN.add(d.dataset.fid); else PR_EDIT_OPEN.delete(d.dataset.fid);
    });
    document.querySelectorAll("#pr-body details[data-pr-disclosure]").forEach(d=>{
      d.addEventListener("toggle",()=>{
        if(d.open) PR_DETAIL_OPEN.add(d.dataset.prDisclosure);
        else PR_DETAIL_OPEN.delete(d.dataset.prDisclosure);
      });
    });
  });
  const live=new Set(feats.map(f=>String(f.id)));
  [...PR_SELECTED].forEach(id=>{ if(!live.has(id)) PR_SELECTED.delete(id); });
  syncPrSelection();
  applyTableStandards(document.getElementById("sec-prs"));
}

function syncPrSelection(){
  const btn=document.getElementById("pr-scan-sel");
  const n=PR_SELECTED.size;
  if(btn){
    btn.hidden=!n;
    if(!btn.disabled) btn.textContent="\u21bb Scan selected PRs ("+n+")";
  }
  const boxes=[...document.querySelectorAll("#pr-body .prf-pick")];
  const all=document.getElementById("pr-sel-all");
  if(all){
    const on=boxes.filter(b=>b.checked).length;
    all.checked=!!boxes.length&&on===boxes.length;
    all.indeterminate=on>0&&on<boxes.length;
  }
}

// Collapsed features keep their PR table in the DOM (hidden) so the CI buttons
// stay wired; only the id set is state.

function prCollapsed(id){ return PR_COLLAPSED.has(String(id)); }

function setPrCollapsed(id, on){
  const key=String(id);
  if(on) PR_COLLAPSED.add(key); else PR_COLLAPSED.delete(key);
  const summary=document.querySelector('tr.prf-row[data-fid="'+CSS.escape(key)+'"]');
  const detail=document.querySelector('tr.prf-detail[data-fid="'+CSS.escape(key)+'"]');
  if(!summary || !detail) return;
  summary.classList.toggle("collapsed", on);
  detail.hidden=on;
  const btn=summary.querySelector(".prf-toggle");
  if(btn){
    btn.textContent=on?"\u25b8":"\u25be";
    btn.title=on?"Expand feature details":"Collapse feature details";
    btn.setAttribute("aria-expanded",String(!on));
  }
  syncPrCollapseAll();
}

function syncPrCollapseAll(){
  const btn=document.getElementById("pr-collapse");
  if(!btn) return;
  const feats=PRS.features||[];
  const allOn=feats.length>0 && feats.every(f=>prCollapsed(f.id));
  btn.textContent=allOn?"\u21f2 Expand all":"\u21f1 Collapse all";
  btn.dataset.expand=allOn?"1":"";
}

function wirePrCollapse(){
  syncPrCollapseAll();
}

function prFeatureState(f){
  if(f.total && f.merged===f.total) return "complete";
  if((f.blocked||[]).length) return "blocked";
  if(f.worst==="approved"||f.worst==="merge-queue") return "ready";
  return "active";
}

// Rebuilds one dropdown-with-tick-boxes. A ticked value that no longer occurs
// stays listed (count 0) so it can still be unticked.
function prDd(key, rows){
  const panel=document.getElementById("pf-"+key);
  if(!panel) return;
  const sel=PR_FILTERS[key];
  [...sel].forEach(v=>{ if(!rows.some(r=>r.v===v)) rows.push({v, l:v, n:0}); });
  panel.innerHTML=rows.map(r=>'<label class="dd-opt"><input type="checkbox" data-prf="'+key+'" value="'
      +esc(r.v)+'"'+(sel.has(r.v)?" checked":"")+'> '+esc(r.l)
      +' <span class="dd-n">'+r.n+'</span></label>').join("")
    +(sel.size?'<button type="button" class="dd-clear" data-prf-clear="'+key+'">Clear</button>':"");
  const btn=document.querySelector("#dd-pr-"+key+" .dd-btn");
  btn.classList.toggle("has-sel", sel.size>0);
  btn.querySelector(".dd-label").textContent = !sel.size ? "All"
    : sel.size===1 ? (rows.find(r=>sel.has(r.v))||{l:[...sel][0]}).l : sel.size+" selected";
}

function syncPrFilters(feats){
  const cnt=fn=>v=>feats.filter(f=>fn(f,v)).length;
  const ordered=(vals,order)=>vals.sort((a,b)=>{
    const ai=order.indexOf(a), bi=order.indexOf(b);
    return (ai<0?999:ai)-(bi<0?999:bi) || a.localeCompare(b);
  });
  const repos=[...new Set(feats.flatMap(f=>(f.prs||[]).map(p=>p.repo)).filter(Boolean))].sort();
  const prStates=ordered([...new Set(feats.flatMap(f=>(f.prs||[]).map(p=>p.status)).filter(Boolean))],
    PR_STATUS_ORDER);
  const pldm=[...new Set(feats.map(f=>f.pldm||"not-tested"))].sort();
  const n1=cnt((f,v)=>prFeatureState(f)===v);
  prDd("feature",["blocked","active","ready","complete"].map(v=>({v,l:v,n:n1(v)})));
  const n2=cnt((f,v)=>(f.priority||"medium")===v);
  prDd("priority",PRI_ORDER.map(v=>({v,l:v,n:n2(v)})));
  const n3=cnt((f,v)=>(f.pldm||"not-tested")===v);
  prDd("pldm",pldm.map(v=>({v,l:v,n:n3(v)})));
  const n4=cnt((f,v)=>(f.prs||[]).some(p=>p.repo===v));
  prDd("repo",repos.map(v=>({v,l:v,n:n4(v)})));
  const n5=cnt((f,v)=>(f.prs||[]).some(p=>p.status===v));
  prDd("prStatus",prStates.map(v=>({v,l:v,n:n5(v)})));
  wirePrFilters();
}

function wirePrFilters(){
  if(PR_FILTERS.wired) return;
  PR_FILTERS.wired=true;
  document.getElementById("pr-q").addEventListener("input",e=>{
    PR_FILTERS.q=(e.target.value||"").trim().toLowerCase();
    renderPrs();
  });
  const ctl=document.querySelector(".pr-controls");
  ctl.addEventListener("change",e=>{
    if(e.target.id==="pr-openonly"){
      PR_FILTERS.openOnly=e.target.checked;
      e.target.closest(".chip").classList.toggle("on",e.target.checked);
      renderPrs();
      return;
    }
    const key=e.target.dataset.prf;
    if(!key) return;
    e.target.checked?PR_FILTERS[key].add(e.target.value):PR_FILTERS[key].delete(e.target.value);
    renderPrs();
  });
  // Bound per panel: the shared .dd-panel handler stops click propagation.
  ctl.querySelectorAll(".dd-panel").forEach(panel=>panel.addEventListener("click",e=>{
    const key=e.target.dataset&&e.target.dataset.prfClear;
    if(!key) return;
    PR_FILTERS[key].clear();
    renderPrs();
  }));
}

function prFeatureMatchesFilters(f){
  const F=PR_FILTERS;
  const prs=prVisibleRows(f);
  if(F.feature.size && !F.feature.has(prFeatureState(f))) return false;
  if(F.priority.size && !F.priority.has(f.priority||"medium")) return false;
  if(F.pldm.size && !F.pldm.has(f.pldm||"not-tested")) return false;
  if(F.openOnly && !prs.length) return false;
  if(F.repo.size && !prs.some(p=>F.repo.has(p.repo))) return false;
  if(F.prStatus.size && !prs.some(p=>F.prStatus.has(p.status))) return false;
  if(PR_FILTERS.q){
    const hay=[f.name||"",f.summary||"",f.description||"",...(f.jira||[]),
      ...(f.notes||[]).map(n=>(n.label||"")+" "+(n.text||"")),
      ...prs.flatMap(p=>[p.repo||"",p.title||"",String(p.number||"")])]
      .join(" ").toLowerCase();
    if(!hay.includes(PR_FILTERS.q)) return false;
  }
  return true;
}

function prVisibleRows(f){
  const prs=f.prs||[];
  return PR_FILTERS.openOnly
    ? prs.filter(p=>p.status!=="merged"&&p.status!=="closed")
    : prs;
}

// CI never runs on its own here — it fires on a `/ci` comment — so "not run" is
// a real, actionable state rather than a gap in the data.
function ciCell(p){
  const f=p.checks_fail||0, r=p.checks_pending||0, s=p.checks_pass||0;
  let label,color,tip;
  if(f){ label="fail"; color=PBI.red;
         tip=f+" failing: "+((p.failed_checks||[]).join(", ")||"see PR"); }
  else if(r){ label="running"; color=PBI.gold; tip=r+" check"+(r===1?"":"s")+" still running"; }
  else if(s){ label="pass"; color=PBI.green; tip="all "+s+" checks green"; }
  else { return '<span class="ci none" title="No check runs on this commit '
           +'\u2014 comment /ci on the PR to trigger it">not run</span>'; }
  return '<span class="ci" style="--ck:'+color+'" title="'+esc(tip)+'">'+label+'</span>';
}

// Date cell of the PR tables: sorts by the ISO day, a dash when the day is unknown.
function prDateCell(day,title,sub){
  const iso=/^\d{4}-\d{2}-\d{2}/.test(String(day||""))?String(day).slice(0,10):"";
  return '<td class="pr-date" data-sort-value="'+iso+'"'+(title?' title="'+esc(title)+'"':'')+'>'
    +(iso?esc(formatPortalDate(iso)):"—")+(sub?'<div class="feature">'+esc(sub)+'</div>':'')+'</td>';
}
// When a feature last changed: the newest of its PRs' GitHub update days (as of the
// last scan) and its activity notes; the day it was logged when it has neither.
function prFeatureChanged(f){
  const cands=[];
  (f.prs||[]).forEach(p=>cands.push({day:p.updated,what:p.repo+" #"+p.number+" updated on GitHub"}));
  (f.notes||[]).forEach(n=>cands.push({day:n.date,what:"activity note"+(n.label?" ("+n.label+")":"")}));
  if(f.logged) cands.push({day:f.logged,what:"feature logged"});
  const dated=cands.map(c=>({...c,day:String(c.day||"").slice(0,10)})).filter(c=>/^\d{4}-\d{2}-\d{2}$/.test(c.day));
  if(!dated.length) return null;
  const day=dated.reduce((a,c)=>c.day>a?c.day:a,"");
  return {day, what:[...new Set(dated.filter(c=>c.day===day).map(c=>c.what))]};
}
function prChangedCell(f){
  const ch=prFeatureChanged(f);
  if(!ch) return prDateCell("");
  const age=daysSince(ch.day);
  const ago=age==null?"":age<=0?"today":age+"d ago";
  return prDateCell(ch.day,ch.what.join("\n"),ago);
}

function prRows(f){
  const unscanned="Not known yet — filled in by the next PR scan";
  return prVisibleRows(f).map(p=>{
    const sc=PR_STATUS_COLOR[p.status]||PBI.grey;
    let detail="\u2014";
    if(p.checks_fail) detail='<b>'+p.checks_fail+'F</b>/'+(p.checks_pass||0)+'P';
    else if(p.checks_pass) detail=p.checks_pass+'P'+(p.checks_pending?' \u00b7 '+p.checks_pending+' run':'');
    const ci=ciCell(p);
    const gate=p.status==="merged"?"\u2014"
      :p.status==="merge-queue"?"in queue"
      :p.auto_merge?"auto-merge"
      :(p.merge_state==="BEHIND"||p.merge_state==="DIRTY")?(p.merge_state||"").toLowerCase()
      :(p.review||"").toLowerCase().replace(/_/g," ")||"\u2014";
    const canCi=SERVED&&p.status!=="merged"&&p.status!=="closed";
    const ciBtn=canCi
      ? ' <button class="ci-btn" data-ci-one="'+f.id+'" data-ci-num="'+p.number+'" '
        +'title="Post a /ci comment to (re-)run CI on this PR">\u21bb ci</button>' : "";
    const rmBtn=SERVED
      ? ' <button class="pr-x" data-prx="'+f.id+'" data-prx-num="'+p.number+'" '
        +'data-prx-repo="'+esc(p.repo)+'" title="Stop tracking this PR \u2014 the PR itself is untouched">\u2715</button>' : "";
    const run=(p.failed_runs||[])[0];
    const why=(p.checks_fail&&run&&PE_URL)
      ? ' <a class="ci-btn why" href="'+esc(peRun(run))+'" target="_blank" rel="noopener" '
        +'title="Open the failing run in the pipeline explorer: jobs, logs and failure analysis">why red \u2192</a>' : "";
    const sher=(SERVED&&p.checks_fail&&run&&/\/actions\/runs\/\d+\/job\/\d+/.test(run))
      ? ' <button class="ci-btn" data-sherlock="'+esc(run)+'" '
        +'title="Classify this failing job with octl ci sherlock (read-only)">sherlock</button>' : "";
    const stage=(SERVED&&p.url)
      ? ' <button class="pr-x" data-prstage="'+esc(p.url)+'" '
        +'title="octl ci pr-status: is this PR in a version, did integration pass, is it in CD (read-only)">stage</button>' : "";
    const pipe=(PE_URL&&p.url)
      ? ' <a class="pr-x pe-pipe" href="'+esc(pePr(p.url))+'" target="_blank" rel="noopener" '
        +'title="Where this PR is in the pipeline: CI, merge queue, integration, CD, delivery (pipeline explorer)">\u21e2</a>' : "";
    return '<tr><td><a href="'+esc(p.url||"#")+'" target="_blank" rel="noopener" title="'+esc(p.title||"")+'">'
      +esc(p.repo)+' #'+p.number+'</a><span class="pr-row-tools">'+pipe+stage+ciBtn+rmBtn+'</span>'
      +'<div class="devops-out" hidden></div></td>'
      +'<td class="pr-title" title="'+esc(p.title||"")+'">'+esc(p.title||"")+'</td>'
      +'<td>'+ci+why+sher+'</td>'
      +'<td class="chk">'+detail+'</td>'
      +'<td class="chk">'+esc(gate)+'</td>'
      +'<td><span class="st" style="--sk:'+sc+'">'+esc(p.status||"?")+'</span></td>'
      +prDateCell(p.created,p.created?"":unscanned)+prDateCell(p.updated,p.updated?"":unscanned)+'</tr>';
  }).join("");
}

function prJiraSyncResults(results){
  return (results||[]).map(row=>'<div class="ro-note" role="status">Last Jira sync result · '+esc(row.key)
    +' · '+esc(row.state)+(row.target?' → '+esc(row.target):'')
    +': '+esc(row.message||"")+'</div>').join("");
}

function prJiraTickets(f){
  return (f.jira||[]).map(key=>{
    const confirmed=(f.jira_coverage||[]).includes(key);
    return '<span><a class="jira-chip" href="'+esc(JIRA_BASE+encodeURIComponent(key))
      +'" target="_blank" rel="noopener">'+esc(key)+'</a>'
      +(confirmed?' <span class="muted">Full PR coverage confirmed</span>':'')
      +(SERVED?'<button type="button" class="ci-btn" data-jira-coverage="'+esc(f.id)
        +'" data-jira-key="'+esc(key)+'">'
        +(confirmed?'Revoke coverage':'Confirm full PR coverage')+'</button>':'')+'</span>';
  }).join("")||'<span class="muted">no ticket</span>';
}

// ---- AI CI triage (pr-failure-analyzer): per feature, on click only ----
let CI_TRIAGES={}, CI_TRIAGE_AT=0;
async function ciTriageLoad(force){
  if(!SERVED||(!force&&Date.now()-CI_TRIAGE_AT<30000)) return;
  CI_TRIAGE_AT=Date.now();
  try{
    const r=await fetch("/api/ai/ci-triages",{cache:"no-store"});
    if(!r.ok) return;
    const next=(await r.json()).triages||{};
    if(JSON.stringify(next)!==JSON.stringify(CI_TRIAGES)){ CI_TRIAGES=next; renderPrs(); }
  }catch(e){}
}
function ciTriageHtml(f,failCi){
  if(!SERVED||AI_USAGE.enabled===false||!failCi) return "";
  const t=CI_TRIAGES[String(f.id)];
  const busy=t&&(t.status==="queued"||t.status==="running");
  const done=t&&t.status==="done";
  const badge=t&&(busy||t.verdict)
    ? '<button class="ci-triage-badge v-'+esc(busy?"busy":t.verdict)+(t.stale?" stale":"")+'" data-ci-triage-open="'+esc(t.run_id)+'" title="'
      +esc(busy?"AI triage in progress \u2014 open":(t.summary||t.verdict)+(t.stale?" (CI changed since \u2014 re-triage)":""))+'">\u2726 '
      +esc(busy?"triaging\u2026":t.verdict)+'</button>' : "";
  const btn=busy?"":'<button class="ci-btn ai" data-ci-triage="'+f.id+'"'+(done?' data-force="1"':'')
    +' title="Ask AI (pr-failure-analyzer) why the '+failCi+' failing PR(s) are red. Read-only; adds a verdict note.">'
    +'\u2726 '+(done?"Re-triage":"Triage CI")+' ('+failCi+')</button>';
  return '<span class="ci-triage">'+badge+btn+'</span>';
}
async function ciTriage(fid,force,btn){
  if(btn) btn.disabled=true;
  try{
    const r=await fetch("/api/ai/ci-triage",{method:"POST",headers:aiHeaders(),
      body:JSON.stringify({feature_id:fid,force:!!force})});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||("HTTP "+r.status));
    ciTriageLoad(true);
    if(j.cached&&!j.job){
      const run=await (await fetch("/api/ai/run/"+encodeURIComponent(j.run_id),{cache:"no-store",headers:aiHeaders()})).json();
      if(run.status!=="queued"&&run.status!=="running"){ aiShowRun(j.run_id); return; }
    }
    AI.devops=false; AI.section=activeSection; aiOpen();
    const turn={id:j.run_id,kind:"ci-triage",question:"Triage CI",status:"queued",progress:"queued"};
    AI.thread=[turn]; AI.busy=true; aiRenderThread();
    if(j.job) await aiWait(j.job,j.run_id,turn);
    else await aiWaitRun(j.run_id,turn);
    AI.busy=false; aiRenderThread(); ciTriageLoad(true);
  }catch(e){
    AI.busy=false;
    notifyCard({title:"AI CI triage",body:String(e.message||e),tone:"bad"});
  }finally{ if(btn) btn.disabled=false; }
}
async function aiWaitRun(runId,turn){
  for(;;){
    await new Promise(res=>setTimeout(res,2500));
    let run={};
    try{ run=await (await fetch("/api/ai/run/"+encodeURIComponent(runId),{cache:"no-store",headers:aiHeaders()})).json(); }catch(e){}
    if(run.status&&run.status!=="queued"&&run.status!=="running"){ Object.assign(turn,run); return; }
    turn.progress=run.status||"waiting\u2026"; aiRenderThread();
  }
}
document.addEventListener("click",e=>{
  const open=e.target.closest("[data-ci-triage-open]");
  if(open){ e.preventDefault(); aiShowRun(open.dataset.ciTriageOpen); return; }
  const t=e.target.closest("[data-ci-triage]");
  if(t){ e.preventDefault(); ciTriage(parseInt(t.dataset.ciTriage,10),t.dataset.force==="1",t); }
});
function prFeatureRow(f){
  const visiblePrs=prVisibleRows(f);
  const c=PR_STATUS_COLOR[f.worst]||PBI.grey;
  const complete=f.total&&f.merged===f.total;
  const pldm=pldmBadge(f);
  const testable=SERVED&&f.prs.some(p=>p.status!=="closed");
  const pldmBtn=testable
    ? '<button class="pldm-btn" data-pldm="'+f.id+'" title="Grab a free workspace slot, '
      +'check it out to this feature\'s PR branches, and dispatch a remote PLDM build">'
      +'\u25b6 PLDM test</button>' : "";
  // Feature-level CI re-runs: one for every open PR, one for only the failing.
  const openCi=f.prs.filter(p=>p.status!=="merged"&&p.status!=="closed").length;
  const failCi=f.prs.filter(p=>p.status==="ci-fail").length;
  const ciAll=SERVED&&openCi
    ? '<button class="ci-btn" data-ci-all="'+f.id+'" title="Post /ci on all '+openCi
      +' open PR(s) of this feature">\u21bb CI all ('+openCi+')</button>' : "";
  const ciFail=SERVED&&failCi
    ? '<button class="ci-btn bad" data-ci-fail="'+f.id+'" title="Post /ci only on the '+failCi
      +' failing PR(s)">\u21bb CI failed ('+failCi+')</button>' : "";
  const addBtn=SERVED
    ? '<button class="ci-btn" data-prtrack="'+f.id+'" title="Track another PR on this '
      +'feature">\uff0b PR</button>' : "";
  const dropBtn=SERVED
    ? '<button class="prf-untrack" data-prdrop="'+f.id+'" data-prdrop-name="'+esc(f.name)+'" '
      +'title="Drop this feature from active tracking">Stop tracking feature</button>' : "";
  const collapsed=prCollapsed(f.id);
  const state=complete?"complete":f.worst;
  const prio=f.priority||"medium";
  const prioPill='<span class="badge p-'+esc(prio)+'"'
    +(f.priority_derived?' title="Default \u2014 not set yet; pick one in the editor"':'')+'>'+esc(prio)+'</span>';
  const edit=SERVED
    ? '<details class="pr-edit-wrap" data-fid="'+esc(f.id)+'"'+(PR_EDIT_OPEN.has(String(f.id))?" open":"")+'>'
      +'<summary>Edit feature</summary>'
      +'<div class="editor pr-edit" data-fid="'+esc(f.id)+'"><div class="fields">'
      +'<label>Name<input type="text" class="pe-name" data-orig="'+esc(f.name)+'" value="'+esc(f.name)+'"></label>'
      +'<label>Priority<select class="pe-priority" data-orig="'+esc(prio)+'">'
      +PRI_ORDER.map(p=>'<option value="'+p+'"'+(p===prio?" selected":"")+'>'+p+'</option>').join("")
      +'</select></label>'
      +'<label>Jira<input type="text" class="pe-jira" data-orig="'+esc((f.jira||[]).join(", "))+'" '
      +'value="'+esc((f.jira||[]).join(", "))+'" placeholder="e.g. IPPCIESW-684, IPPCIESW-700"></label>'
      +'</div><div class="fields">'
      +'<label class="wide">Summary<input type="text" class="pe-summary" data-orig="'+esc(f.summary||"")+'" '
      +'value="'+esc(f.summary||"")+'" placeholder="One line: what the feature does"></label>'
      +'</div><div class="fields">'
      +'<label class="wide">Technical description<textarea class="pe-desc" rows="3" data-orig="'+esc(f.description||"")+'">'
      +esc(f.description||"")+'</textarea></label>'
      +'</div><div class="fields">'
      +'<label class="tag">Note tag<input type="text" class="pe-note-label" placeholder="e.g. rebase + /ci"></label>'
      +'<label class="wide">Add note<input type="text" class="pe-note" placeholder="Append to the activity history\u2026"></label>'
      +'</div><div class="actions"><button class="primary" data-prsave="'+f.id+'">Save</button>'
      +'<span class="msg" id="pr-edit-msg-'+f.id+'"></span></div></div></details>'
    : '<div class="ro-note">Serve the portal to edit the feature or add notes.</div>';
  const jiraHtml=prJiraTickets(f);
  const notes=f.notes||[];
  const lastAct=notes.length?notes[0].date:(f.logged||"\u2014");
  const fullDesc=f.description&&f.description!==f.summary
    ? '<details class="prf-desc"><summary>Technical description</summary><p>'+mdInline(f.description)+'</p></details>' : "";
  const summaryHtml='<div class="prf-context">'
    +(f.summary?'<p class="prf-summary">'+mdInline(f.summary)
      +(f.summary_derived?' <span class="muted" title="Derived from the description">(auto)</span>':'')+'</p>':'')
    +'<div class="prf-context-links">'+jiraHtml+pldm+'</div>'
    +prJiraSyncResults(f.jira_sync)+'</div>';
  const kvHtml='<div class="kv prf-kv">'
    +'<span><b>Logged:</b> '+esc(f.logged||"\u2014")+'</span>'
    +'<span><b>Last activity:</b> '+esc(lastAct)+'</span>'
    +(complete?'<span>All PRs merged \u2014 retires on the next scan</span>':'')
    +(f.pldm_details?'<span><b>PLDM:</b> '+mdInline(f.pldm_details)+'</span>':'')
    +'</div>';
  const prsHtml='<div class="prf-sec prf-prs"><div class="prf-toolbar"><h4>Pull requests <span class="prf-count">'+visiblePrs.length+'</span></h4>'
    +ciTriageHtml(f,failCi)
    +(SERVED?'<details class="prf-actions-menu"><summary>Actions</summary>'
      +'<div class="prf-actions">'+ciAll+ciFail+addBtn+pldmBtn+dropBtn+'</div></details>':'')
    +'</div><div class="ci-note" id="ci-note-'+f.id+'" role="status" aria-live="polite"></div>'
    +'<div class="pr-table-scroll" role="region" aria-label="Pull requests for '+esc(f.name)+'" tabindex="0">'
    +'<table class="pr-tbl" data-table-key="pr-list"><thead><tr><th style="width:18%" data-col-key="pr">Repo / PR</th><th style="width:30%" data-col-key="title">Title</th>'
    +'<th style="width:12%" data-col-key="ci">CI</th><th style="width:6%" data-col-key="checks">Checks</th>'
    +'<th style="width:9%" data-col-key="gate">Gate</th><th style="width:9%" data-col-key="status">Status</th>'
    +'<th style="width:8%" data-col-key="opened" data-sort-type="date" title="When the PR was opened on GitHub">Opened</th>'
    +'<th style="width:8%" data-col-key="updated" data-sort-type="date" title="Last update of the PR on GitHub, as of the last scan">Updated</th>'
    +'</tr></thead><tbody>'+(visiblePrs.length?prRows(f):'<tr><td colspan="8" class="empty">'
      +(f.prs.length?"No PRs match the current filters.":"No PRs tracked yet.")+'</td></tr>')+'</tbody></table></div>'
    +'<div class="pldm-box" id="pldm-box-'+f.id+'" hidden></div></div>';
  const notesHtml='<details class="prf-history" data-pr-disclosure="'+f.id+':history"'
    +(PR_DETAIL_OPEN.has(f.id+":history")?' open':'')+'><summary>Activity history <span class="muted">('+notes.length+')</span></summary>'
    +(notes.length
      ? '<ul class="notes prf-notes">'+notes.map(n=>'<li><b>'+esc(formatPortalDate(n.date))+'</b>'
          +(n.label?' <span class="note-tag">'+esc(n.label)+'</span>':'')
          +' \u2014 '+mdInline(n.text||"")+'</li>').join("")+'</ul>'
      : '<div class="ro-note">No activity recorded yet.</div>')
    +'</details>';
  const detailsHtml='<details class="prf-more" data-pr-disclosure="'+f.id+':context"'
    +(PR_DETAIL_OPEN.has(f.id+":context")?' open':'')+'><summary>Feature details</summary>'
    +kvHtml+fullDesc+'</details>';
  return '<tr class="prf-row'+(collapsed?" collapsed":"")+'" data-fid="'+esc(f.id)+'" style="--fk:'+c+'">'
    +'<td class="prf-sel"><input type="checkbox" class="prf-pick" data-fid="'+esc(f.id)+'"'
    +(PR_SELECTED.has(String(f.id))?" checked":"")+' title="Select for \u201cScan selected PRs\u201d"></td>'
    +'<td class="prf-main"><div class="prf-main-in"><button class="prf-toggle" title="'+(collapsed?"Expand":"Collapse")+' feature details" '
    +'aria-expanded="'+String(!collapsed)+'">'+(collapsed?"\u25b8":"\u25be")+'</button>'
    +'<span class="fid">['+f.id+']</span> <b>'+esc(f.name)+'</b></div></td>'
    +'<td>'+(SERVED
      ? '<select class="prf-prio badge p-'+esc(prio)+'" data-fid="'+esc(f.id)+'" data-orig="'+esc(prio)+'" '
        +'title="'+(f.priority_derived?"Default \u2014 not set yet. ":"")+'Change priority">'
        +PRI_ORDER.map(p=>'<option value="'+p+'"'+(p===prio?" selected":"")+'>'+p+'</option>').join("")
        +'</select>'
      : prioPill)+'</td>'
    +'<td><span class="st" style="--sk:'+c+'">'+esc(state)+'</span></td>'
    +'<td><span class="prf-count" title="PRs merged / total">'+f.merged+'/'+f.total+'</span></td>'
    +prDateCell(f.logged)+prChangedCell(f)
    +'<td><button class="ci-btn" data-prtoggle="'+f.id+'">'+(collapsed?"Show":"Hide")+' details</button></td>'
    +'</tr>'
    +'<tr class="prf-detail" data-fid="'+esc(f.id)+'"'+(collapsed?" hidden":"")+'>'
    +'<td colspan="8"><div class="prf-detail-box">'
    +prsHtml+summaryHtml+'<div class="prf-secondary">'+detailsHtml+notesHtml+edit+'</div></div></td></tr>';
}

document.addEventListener("click",e=>{
  document.querySelectorAll(".prf-actions-menu[open]").forEach(menu=>{
    if(!menu.contains(e.target)) menu.open=false;
    else if(e.target.closest("button")){
      menu.open=false;
      menu.querySelector("summary").focus();
    }
  });
});
document.addEventListener("keydown",e=>{
  if(e.key!=="Escape") return;
  document.querySelectorAll(".prf-actions-menu[open]").forEach(menu=>{
    menu.open=false;
    menu.querySelector("summary").focus();
  });
});

// Memoir notes carry light markdown; render only **bold** and `code`, after escaping.
function mdInline(s){
  return esc(s||"")
    .replace(/`([^`]+)`/g,"<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>");
}

// ---------------- PLDM submission ----------------
// Remote mode builds from a workspace manifest, so submitting is a checkout +
// preflight + dispatch chain rather than a single call — hence the progress log.
const PLDM_IMAGES=["1die_w_gmem","2die_w_gmem","1die_wo_gmem","4die_w_gmem"];

function allSlots(){
  // The server's local, non-pinned roster is authoritative, even when empty.
  return [...((WORKSPACES&&WORKSPACES.canonical)||[])].sort();
}

function freeSlots(){
  const slots=(WORKSPACES&&WORKSPACES.slots)||{};
  return allSlots().filter(s=>!(slots[s]&&slots[s].holder));
}

function pldmForm(f){
  const free=freeSlots();
  const jira=(f.name.match(/[A-Z]+-\d+/)||[])[0];
  const dn=(jira||f.name).toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,32);
  const slotOpts='<option value="">auto \u2014 first free slot</option>'
    +allSlots().map(s=>{const f=free.includes(s);
      return '<option value="'+esc(s)+'"'+(f?"":" disabled")+'>'+esc(s)
        +(f?" (free)":" (occupied)")+'</option>';}).join("");
  return '<div class="pldm-form">'
    +'<label>Display name<input id="pl-dn-'+f.id+'" value="'+esc(dn)+'"></label>'
    +'<label>Image type<select id="pl-img-'+f.id+'">'
      +PLDM_IMAGES.map(i=>'<option>'+i+'</option>').join("")+'</select></label>'
    +'<label>Group<input id="pl-grp-'+f.id+'" value="default" placeholder="empty = all groups"></label>'
    +'<label>Timeout (min)<input id="pl-to-'+f.id+'" type="number" min="1" max="120" value="20"></label>'
    +'<label>Args<input id="pl-args-'+f.id+'" placeholder="e.g. smoke"></label>'
    +'<label>Workspace<select id="pl-slot-'+f.id+'">'+slotOpts+'</select></label>'
    +'</div>'
    +'<div class="pldm-warn">Dispatches a real CI build and queues hardware. '
    +'The chosen slot is checked out to this feature\u2019s PR branches \u2014 all commits must be pushed.'
    +(free.length?"":' <b>No free slot right now.</b>')+'</div>'
    +'<div class="pldm-act"><button class="go" data-go="'+f.id+'">Submit to queue</button>'
    +'<button class="cancel" data-cancel="'+f.id+'">Cancel</button>'
    +'<span class="pldm-note" id="pl-note-'+f.id+'"></span></div>';
}

function togglePldm(id){
  const box=document.getElementById("pldm-box-"+id);
  if(!box) return;
  if(!box.hidden){ box.hidden=true; box.innerHTML=""; return; }
  const f=(PRS.features||[]).find(x=>x.id===id);
  if(!f) return;
  box.innerHTML=pldmForm(f); box.hidden=false;
}

async function submitPldm(id){
  const note=document.getElementById("pl-note-"+id);
  const go=document.querySelector('[data-go="'+id+'"]');
  const body={feature_id:id,
    display_name:document.getElementById("pl-dn-"+id).value.trim(),
    image_type:document.getElementById("pl-img-"+id).value,
    group:document.getElementById("pl-grp-"+id).value.trim(),
    timeout:parseInt(document.getElementById("pl-to-"+id).value,10)||20,
    args:document.getElementById("pl-args-"+id).value.trim(),
    slot:document.getElementById("pl-slot-"+id).value};
  go.disabled=true; note.textContent="dispatching\u2026";
  try{
    const r=await fetch("/api/pldm-test",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const j=await r.json();
    if(!r.ok||j.error) throw new Error(j.error||"submit failed");
    note.textContent=j.message||"";
    pollPldm(j.align_job,id);
  }catch(e){
    note.textContent="Failed: "+e.message; go.disabled=false;
  }
}

async function pollPldm(jobId,id){
  const box=document.getElementById("pldm-box-"+id);
  const PHASE={align:"checking out PR branches",preflight:"verifying pushed state",
               dispatch:"running octl \u2014 this takes a few minutes",done:"done"};
  for(;;){
    await new Promise(s=>setTimeout(s,2000));
    let j;
    try{ j=await (await fetch("/api/align/"+encodeURIComponent(jobId),{cache:"no-store"})).json(); }
    catch(e){ break; }
    if(!j||j.error) break;
    const log=(j.repos||[]).map(r=>'<div class="pl-row '+r.action+'">'+esc(r.name)
      +' <span>'+esc(r.detail||r.action)+'</span></div>').join("");
    const pending=["queued","running"].includes(j.status);
    const head=j.status==="queued" ? "<b>Waiting in action queue</b>" : j.status==="running"
      ? '<b>'+esc(PHASE[j.phase]||j.phase||"working")+'</b>'
        +(j.current?' \u00b7 '+esc(j.current):"")
      : (j.status==="done"?'<b class="ok">Queued.</b> '+esc(j.message||"")
          +(j.run_url?' \u00b7 <a href="'+esc(j.run_url)+'" target="_blank" rel="noopener">Actions run</a>':"")
        : j.status==="cancelled"?'<b>Cancelled.</b> '+esc(j.message||"")
        : '<b class="bad">Failed.</b> '+esc(j.message||""));
    box.innerHTML='<div class="pldm-prog">'+head+'</div>'+log
      +(pending?"":'<div class="pldm-act">'
        +'<button class="cancel" data-cancel="'+id+'">Close</button></div>');
    if(!pending){
      if(j.status==="done") scanPrs();
      break;
    }
  }
}

document.addEventListener("click",e=>{
  const t=e.target.closest("[data-pldm],[data-go],[data-cancel]");
  if(!t) return;
  if(t.dataset.pldm) togglePldm(parseInt(t.dataset.pldm,10));
  else if(t.dataset.go) submitPldm(parseInt(t.dataset.go,10));
  else if(t.dataset.cancel) togglePldm(parseInt(t.dataset.cancel,10));
});

// CI only ever fires on a `/ci` comment here, so these buttons post exactly that
// — for one PR, every open PR, or only the failing PRs of a feature.
async function rerunCi(id,scope,number,btn){
  const note=document.getElementById("ci-note-"+id);
  const label=scope==="one"?("PR #"+number):(scope==="failed"?"failed PRs":"all open PRs");
  if(!SERVED){ if(note) note.textContent="Serve the portal to re-run CI"; return; }
  const was=btn?btn.textContent:"";
  if(btn) btn.disabled=true;
  if(note) note.textContent="posting /ci to "+label+"\u2026";
  const body={feature_id:id,scope:scope};
  if(number!=null) body.number=number;
  try{
    const r=await fetch("/api/pr-ci",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const j=await r.json();
    if(!r.ok||j.error) throw new Error(j.error||"post failed");
    const fails=(j.results||[]).filter(x=>!x.ok);
    let msg="/ci posted to "+j.posted+" PR"+(j.posted===1?"":"s");
    if(j.failed) msg+=" \u00b7 "+j.failed+" failed: "
      +fails.map(x=>esc(x.repo)+" #"+x.number+" ("+esc(x.detail||"error")+")").join(", ");
    if(note) note.innerHTML=msg;
  }catch(err){
    if(note) note.textContent="Failed: "+err.message;
  }finally{
    if(btn){ btn.disabled=false; btn.textContent=was; }
  }
}
document.addEventListener("click",e=>{
  const t=e.target.closest("[data-ci-one],[data-ci-all],[data-ci-fail]");
  if(!t) return;
  if(t.dataset.ciOne!=null)
    rerunCi(parseInt(t.dataset.ciOne,10),"one",parseInt(t.dataset.ciNum,10),t);
  else if(t.dataset.ciAll!=null)
    rerunCi(parseInt(t.dataset.ciAll,10),"all",null,t);
  else if(t.dataset.ciFail!=null)
    rerunCi(parseInt(t.dataset.ciFail,10),"failed",null,t);
});

// Read-only DevOps lookups: octl PR stage + sherlock job classification.
function devopsKv(obj){
  return Object.entries(obj||{}).filter(([,v])=>v!=null&&v!=="")
    .map(([k,v])=>`<span class="dv-k">${esc(k)}</span> ${esc(typeof v==="object"?JSON.stringify(v):String(v))}`)
    .join("<br>");
}
async function devopsLookup(t){
  const tr=t.closest("tr"), out=tr&&tr.querySelector(".devops-out");
  if(!out) return;
  const stage=t.dataset.prstage!=null;
  const url=stage?"/api/pr-stage?url="+encodeURIComponent(t.dataset.prstage)
                 :"/api/sherlock?job="+encodeURIComponent(t.dataset.sherlock);
  t.disabled=true; out.hidden=false; out.innerHTML=`<span class="muted">${stage?"Querying octl…":"Running sherlock…"}</span>`;
  try{
    const r=await fetch(url,{cache:"no-store"});
    const j=await r.json().catch(()=>({ok:false,error:"HTTP "+r.status}));
    if(!r.ok||!j.ok){
      out.innerHTML=`<span class="bad">${esc(j.error||("HTTP "+r.status))}</span>`+
        (j.raw?`<pre class="dv-raw">${esc(String(j.raw).slice(0,2000))}</pre>`:"");
      return;
    }
    if(stage){
      const vs=(j.versions||[]).map(v=>`<li>${esc(v.version)} — ${esc(v.status||"?")}`+
        (v.cd_manifests&&v.cd_manifests.length?` · CD: ${esc(v.cd_manifests.join(", "))}`:"")+"</li>").join("");
      out.innerHTML=`<b>Stage:</b> <span class="dv-stage dv-${esc(j.stage)}">${esc(j.stage)}</span>`+
        ` <span class="muted">(${esc(j.project)}/${esc(j.manifest)})</span>`+(vs?`<ul>${vs}</ul>`:"");
    }else{
      const l=j.links||{};
      out.innerHTML=devopsKv(j.classification)+
        `<div class="dv-links">`+
        (l.runner_details?`<a href="${esc(l.runner_details)}" target="_blank" rel="noopener">Runner details ↗</a> `:"")+
        (l.job_lookup?`<a href="${esc(l.job_lookup)}" target="_blank" rel="noopener">Job lookup ↗</a>`:"")+`</div>`;
    }
  }catch(err){
    out.innerHTML=`<span class="bad">${esc(String(err))}</span>`;
  }finally{ t.disabled=false; }
}
document.addEventListener("click",e=>{
  const t=e.target.closest("[data-sherlock],[data-prstage]");
  if(t){ e.preventDefault(); devopsLookup(t); }
});

// Explicit scans probe GitHub and may update opted-in Jira tickets server-side.
// ``ids`` limits it to the ticked features; omitted = every tracked feature.
async function scanPrs(ids){
  const sel=Array.isArray(ids);
  const btn=document.getElementById(sel?"pr-scan-sel":"pr-scan"), note=document.getElementById("pr-scan-note");
  const other=document.getElementById(sel?"pr-scan":"pr-scan-sel");
  if(!SERVED){ note.textContent="Serve the portal to scan"; return; }
  btn.disabled=true; if(other) other.disabled=true;
  btn.innerHTML='<span class="spin">\u21bb</span> Scanning\u2026';
  note.textContent="probing GitHub and syncing opted-in Jira tickets\u2026";
  try{
    const r=await fetch("/api/pr-scan",sel
      ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({feature_ids:ids})}
      : {method:"POST"});
    const j=await r.json();
    if(!r.ok||j.error) throw new Error(j.error||"scan failed");
    const job=await pollAlign(j.job,"Scanning PRs…");
    if(!job) throw new Error("scan failed");
    const res=job.result||{};
    if(job.result){ PRS=res; renderPrs(); buildSections(); }
    if(job.status==="error") throw new Error(job.message||"scan failed");
    const gone=res.purged||[];
    note.innerHTML="probed "+(res.scanned||0)+" PRs"+(sel?" in "+ids.length+" selected feature"+(ids.length===1?"":"s"):"")
      +(gone.length?' \u00b7 <b>retired '+gone.length+'</b>: '
        +gone.map(f=>esc(f.name)+" ("+f.total+"/"+f.total+")").join(", "):"")
      +(job.message?' \u00b7 '+esc(job.message):"");
  }catch(e){
    note.textContent="Scan failed: "+e.message;
  }finally{
    btn.disabled=false; if(other) other.disabled=false;
    document.getElementById("pr-scan").textContent="\u21bb Scan PRs";
    syncPrSelection();
  }
}
document.getElementById("pr-scan").addEventListener("click",()=>scanPrs());
(function fillPeMenu(){
  const panel=document.getElementById("pe-menu"); if(!panel) return;
  if(!PE_URL){ panel.closest(".dd").hidden=true; return; }
  panel.innerHTML=PE_VIEWS.map(([p,l])=>
    `<a class="dd-opt pe-opt" href="${esc(peLink(p))}" target="_blank" rel="noopener">${esc(l)} \u2197</a>`).join("");
})();
document.getElementById("pr-scan-sel").addEventListener("click",()=>
  scanPrs([...PR_SELECTED].map(Number)));
document.getElementById("pr-feature-tbl").addEventListener("change",e=>{
  const t=e.target;
  if(t.classList.contains("prf-prio")){
    saveFeaturePriority(t);
    return;
  }
  if(t.classList.contains("prf-pick")){
    t.checked?PR_SELECTED.add(t.dataset.fid):PR_SELECTED.delete(t.dataset.fid);
  }else if(t.id==="pr-sel-all"){
    document.querySelectorAll("#pr-body .prf-pick").forEach(b=>{
      b.checked=t.checked;
      t.checked?PR_SELECTED.add(b.dataset.fid):PR_SELECTED.delete(b.dataset.fid);
    });
  }else return;
  syncPrSelection();
});
document.getElementById("pr-collapse").addEventListener("click",e=>{
  const expand=!!e.currentTarget.dataset.expand;
  (PRS.features||[]).forEach(f=>setPrCollapsed(f.id, !expand));
});
document.addEventListener("click",e=>{
  const quick=e.target.closest("[data-prtoggle]");
  if(quick){
    const id=quick.dataset.prtoggle;
    setPrCollapsed(id, !prCollapsed(id));
    return;
  }
  const tri=e.target.closest(".prf-toggle");
  if(tri){
    const id=tri.closest(".prf-row").dataset.fid;
    setPrCollapsed(id, !prCollapsed(id));
    return;
  }
  const main=e.target.closest(".prf-main");
  if(main){
    const id=main.closest(".prf-row").dataset.fid;
    setPrCollapsed(id, !prCollapsed(id));
  }
});

// ---------------- feature / PR tracking ----------------
// Every mutation returns the whole refreshed payload, so the section re-renders
// from the server instead of from a guess about what changed.
async function prPost(path, body, editor=null){
  if(!SERVED) throw new Error("Read-only \u2014 run portal.py serve to edit tracking");
  if(body && body.feature_id!==undefined) body.feature_id=Number(body.feature_id);
  if(path==="/api/feature-edit" && body && body.feature_id!==undefined){
    const feature=(PRS.features||[]).find(f=>String(f.id)===String(body.feature_id));
    if(feature) body.expected_revision=feature.revision;
  }
  const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(body||{})});
  const j=await r.json();
  if(!r.ok||j.error) throw new Error(j.error||("Error "+r.status));
  settleDraft(editor);
  if(j.prs){ PRS=j.prs; renderPrs(); buildSections(); }
  return j;
}

function prJiraCoverageDialog(fid, key){
  if(!SERVED) return;
  const feature=(PRS.features||[]).find(f=>String(f.id)===String(fid));
  if(!feature||!(feature.jira||[]).includes(key)) return;
  const confirmed=!(feature.jira_coverage||[]).includes(key);
  const revision=feature.revision;
  prModal('<h3>'+esc(confirmed?'Confirm full PR coverage':'Revoke Jira coverage')+'</h3>'
    +'<p>'+esc(feature.name)+' · '+esc(key)+'</p>'
    +(confirmed?'<p>I confirm that this feature’s entire current PR set fully implements '
      +esc(key)+'. This grants automatic In Review / Done updates on CLI or Portal scans, '
      +'only if the ticket is assigned to the authenticated Jira user. Changing the PR set '
      +'invalidates this confirmation.</p>'
      :'<p>Revoke approval for automatic Jira updates for this ticket and PR set. '
        +'This does not undo Jira transitions already made.</p>')
    +'<ul>'+(feature.prs||[]).map(pr=>'<li>'+esc(pr.repo)+' #'+esc(pr.number)+'</li>').join("")+'</ul>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>'
    +'<button class="ws-modal-cancel">Cancel</button><button class="ws-modal-ok primary">'
    +(confirmed?'Confirm full coverage':'Revoke coverage')+'</button></div>',
    async (ov,close)=>{
      const button=ov.querySelector(".ws-modal-ok");
      button.disabled=true;
      try{
        const result=await prPost("/api/feature-jira-coverage",{
          feature_id:fid, key, confirmed, expected_revision:revision});
        close(); prNote(result.message||"Jira coverage saved.");
      }catch(error){
        ov.querySelector(".ws-modal-msg").textContent=error.message;
        button.disabled=false;
      }
    });
}
document.addEventListener("click",event=>{
  const button=event.target.closest("[data-jira-coverage]");
  if(button) prJiraCoverageDialog(button.dataset.jiraCoverage,button.dataset.jiraKey);
});

async function saveFeaturePriority(sel){
  const fid=sel.dataset.fid, v=sel.value;
  if(v===sel.dataset.orig) return;
  sel.disabled=true;
  sel.className="prf-prio badge p-"+v;
  try{
    await prPost("/api/feature-edit",{feature_id:fid, priority:v});
  }catch(e){
    sel.value=sel.dataset.orig; sel.className="prf-prio badge p-"+sel.dataset.orig;
    sel.disabled=false;
    prNote("Priority not saved: "+e.message);
  }
}

async function saveFeatureMeta(fid){
  const ed=document.querySelector('.pr-edit[data-fid="'+fid+'"]');
  const say=t=>{ const m=document.getElementById("pr-edit-msg-"+fid); if(m) m.textContent=t; };
  if(!ed) return;
  // Only changed fields go out: the summary/jira shown may be *derived*, and
  // posting them back unchanged would freeze a derived value in storage.
  const body={feature_id:fid};
  [["name",".pe-name"],["priority",".pe-priority"],["jira",".pe-jira"],["summary",".pe-summary"],["description",".pe-desc"]]
    .forEach(([k,sel])=>{
      const el=ed.querySelector(sel);
      if(el && el.value.trim()!==(el.dataset.orig||"").trim()) body[k]=el.value.trim();
    });
  if(body.name==="") { say("Name is required."); return; }
  const note=ed.querySelector(".pe-note").value.trim();
  if(note){ body.note=note; body.note_label=ed.querySelector(".pe-note-label").value.trim(); }
  if(Object.keys(body).length===1){ say("Nothing changed."); return; }
  say("Saving\u2026");
  try{
    const j=await prPost("/api/feature-edit",body,ed);
    say(j.message||"Saved.");
  }catch(e){
    say(e.message);
  }
}

// One per line or comma-separated; each is a PR URL or owner/repo#123.
const prRefs=s=>(s||"").split(/[\s,]+/).map(x=>x.trim()).filter(Boolean);

function prNote(msg){
  const n=document.getElementById("pr-scan-note");
  if(n) n.textContent=msg||"";
}

function prModal(html, onOk){
  const ov=document.createElement("div");
  ov.className="ws-modal-ov";
  ov.innerHTML='<div class="ws-modal">'+html+'</div>';
  const close=dialogShell(ov);
  ov.querySelector(".ws-modal-cancel").addEventListener("click",close);
  ov.querySelector(".ws-modal-ok").addEventListener("click",()=>onOk(ov,close));
  return ov;
}

const PR_REF_HINT='<span class="opt">one per line \u2014 URL or owner/repo#123</span>';
const PR_REF_EG="https://github.com/Elmnt-Internal/ip.pcie.sw.fw.ep/pull/286";

function prTrackDialog(){
  const ov=prModal('<h3>Track a feature</h3>'
    +'<label>Name<input type="text" id="prtk-name" autocomplete="off" '
    +'placeholder="Inactive PPW power-down (IPPCIESW-516)"></label>'
    +'<label>Description <span class="opt">optional</span>'
    +'<input type="text" id="prtk-desc" placeholder="what this feature delivers"></label>'
    +'<label>PRs '+PR_REF_HINT+'<textarea id="prtk-refs" placeholder="'+PR_REF_EG+'"></textarea></label>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg"></span>'
    +'<button class="ws-modal-cancel">Cancel</button>'
    +'<button class="primary ws-modal-ok">Track</button></div>',
    async (ov,close)=>{
      const msg=ov.querySelector(".ws-modal-msg");
      const name=ov.querySelector("#prtk-name").value.trim();
      if(!name){ msg.textContent="A name is required."; return; }
      msg.textContent="Resolving the PRs through gh\u2026";
      try{
        const j=await prPost("/api/feature-track",{name:name,
          description:ov.querySelector("#prtk-desc").value.trim(),
          refs:prRefs(ov.querySelector("#prtk-refs").value)});
        close(); prNote(j.message||"");
      }catch(e){ msg.textContent=e.message; }
    });
  ov.querySelector("#prtk-name").focus();
}

function prAddDialog(fid){
  const f=(PRS.features||[]).find(x=>x.id===fid);
  const ov=prModal('<h3>Track PRs on ['+fid+'] '+esc(f?f.name:"")+'</h3>'
    +'<label>PRs '+PR_REF_HINT+'<textarea id="pradd-refs" placeholder="'+PR_REF_EG+'"></textarea></label>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg"></span>'
    +'<button class="ws-modal-cancel">Cancel</button>'
    +'<button class="primary ws-modal-ok">Add</button></div>',
    async (ov,close)=>{
      const msg=ov.querySelector(".ws-modal-msg");
      const refs=prRefs(ov.querySelector("#pradd-refs").value);
      if(!refs.length){ msg.textContent="Paste at least one PR."; return; }
      msg.textContent="Resolving the PRs through gh\u2026";
      try{
        const j=await prPost("/api/pr-track",{feature_id:fid,refs:refs});
        close(); prNote(j.message||"");
      }catch(e){ msg.textContent=e.message; }
    });
  ov.querySelector("#pradd-refs").focus();
}

async function untrackPr(fid,number,repo){
  if(!confirm("Stop tracking "+repo+" #"+number+"?\n\nThe row leaves the feature; "
    +"the PR itself is untouched.")) return;
  try{ prNote((await prPost("/api/pr-untrack",
    {feature_id:fid,number:number,repo:repo})).message||""); }
  catch(e){ prNote("Failed: "+e.message); }
}

async function dropFeature(fid,name){
  if(!confirm("Drop ["+fid+"] "+name+" from active tracking?\n\nThe historical entry is kept "
    +"and annotated DROPPED \u2014 nothing is deleted.")) return;
  try{ prNote((await prPost("/api/feature-untrack",{feature_id:fid})).message||""); }
  catch(e){ prNote("Failed: "+e.message); }
}

document.addEventListener("click",e=>{
  const t=e.target.closest("[data-prtrack],[data-prdrop],[data-prx],[data-prsave]");
  if(!t) return;
  if(t.dataset.prsave!=null) saveFeatureMeta(parseInt(t.dataset.prsave,10));
  else if(t.dataset.prtrack!=null) prAddDialog(parseInt(t.dataset.prtrack,10));
  else if(t.dataset.prdrop!=null)
    dropFeature(parseInt(t.dataset.prdrop,10), t.dataset.prdropName||"");
  else if(t.dataset.prx!=null)
    untrackPr(parseInt(t.dataset.prx,10), parseInt(t.dataset.prxNum,10), t.dataset.prxRepo);
});
document.getElementById("pr-track").addEventListener("click",()=>{
  if(!SERVED){ prNote("Serve the portal to edit tracking"); return; }
  prTrackDialog();
});

// ---------------- RAID ----------------
const kpi=o=>'<div class="kpi" style="--k:'+o.c+'"><div class="l">'+esc(o.label)+'</div>'
  +'<div class="n">'+o.n+'</div><div class="s">'+(o.sub||"")+'</div></div>';

// ============================================================================
// Machine activity — every job `mctl` dispatched to a VM / lab machine.
// The remote keeps only the latest log per (workspace, kind), so the history
// lives in ~/.mctl/joblog.jsonl and the status comes from one ssh probe.
// ============================================================================
const VM_STATUS_COLOR={running:PBI.blue, passed:PBI.green, failed:PBI.red, died:PBI.orange,
                       cancelled:PBI.orange, superseded:PBI.grey, gone:PBI.grey, unknown:PBI.grey};
const VM_STATUS_TITLE={
  running:"still executing on the target",
  passed:"finished with rc=0",
  failed:"finished with a non-zero rc",
  died:"the process vanished without writing a completion marker",
  cancelled:"stopped from the portal (mctl cancel)",
  superseded:"a newer run overwrote this log on the target",
  gone:"no log left on the target (cleaned, or it never started)",
  unknown:"not confirmed by the target \u2014 never probed, or the last reading "
         +"aged out. Hit Refresh status",
};
// A status is only true as of the moment the target confirmed it. Anything the
// server marked `stale` has not been reconfirmed since, so it is shown as a
// READING WITH AN AGE, never as current fact -- an unreachable target used to
// leave day-old "running" rows looking live.
function vmVerified(j){
  if(!j.checked) return '<span class="vm-unver">never verified</span>';
  const txt=(j.verified_age_h||"")+" ago";
  return j.stale
    ? '<span class="vm-unver">\u26a0 unverified '+esc(txt)+'</span>'
    : '<span class="vm-ver">verified '+esc(txt)+'</span>';
}
function vmStaleTitle(j){
  if(!j.stale) return "";
  const was=j.demoted_from
    ? "last seen "+j.demoted_from+", but nothing has confirmed that since "
      +formatPortalDate(j.checked||"?")+" \u2014 it has most likely finished or died while the "
      +"target was unreachable"
    : "not reconfirmed since "+formatPortalDate(j.checked||"?");
  return was+(j.note?" \u2014 "+j.note:"");
}
let vmTarget="", vmTargets=[], vmSources=[];   // vmTarget = the single picked target (scopes refresh)
function vmJobs(){
  let js=(VMLOG.jobs||[]).slice();
  if(vmTargets.length) js=js.filter(j=>vmTargets.includes(j.target));
  if(vmSources.length) js=js.filter(j=>vmSources.includes(j.source||"delegated"));
  if(document.getElementById("vm-openonly").checked) js=js.filter(j=>j.status==="running");
  const live=document.getElementById("vm-livefirst");
  if(!live||live.checked){
    const rank=j=>j.status==="running"?0:1;
    js.sort((a,b)=>rank(a)-rank(b)||String(b.started).localeCompare(String(a.started)));
  }
  return js;
}
// The elapsed figure on a live card ticks in the browser, so it must be anchored
// to an ABSOLUTE start and corrected for any clock skew against the server --
// and it may only tick while the server still reports the job as confirmed
// running. vmLivePoll() below is what guarantees the second half.
function vmSkew(){
  return vmSkewSec;
}
function vmElapsedText(secs){
  const s=Math.max(0, Math.floor(secs));
  const h=Math.floor(s/3600), m=Math.floor((s%3600)/60), ss=s%60;
  return h ? h+"h "+String(m).padStart(2,"0")+"m "+String(ss).padStart(2,"0")+"s"
           : (m ? m+"m "+String(ss).padStart(2,"0")+"s" : ss+"s");
}
function vmLiveCard(j){
  const el=j.started_ts
    ? vmElapsedText(Date.now()/1000 - vmSkew() - j.started_ts)
    : vmElapsedText(j.duration||0);
  return '<div class="vm-live"><div class="vm-live-l">'
    +'<div class="vm-live-t"><span class="spin">\u21bb</span> Running now \u00b7 '+esc(j.target)
    +' \u00b7 '+esc(j.kind)+(vmIsPilot(j)?' \u00b7 machine-pilot':"")+'</div>'
    +'<h4'+(j.name_derived?' class="vm-derived" title="'+esc(VM_DERIVED_TIP)+'"':"")+'>'+esc(j.ws_label||j.tag)+'</h4>'
    +(vmIsPilot(j)&&j.tag&&j.tag!==j.ws_label?'<div class="vm-live-m vm-jid">'+esc(j.tag)+'</div>':"")
    +(j.cmd?'<code>'+esc(j.cmd)+'</code>':"")
    +'<div class="vm-live-m">started '+esc(formatPortalDate(j.started))
    +(j.pid?' \u00b7 pid '+j.pid:"")
    +(j.lines?' \u00b7 '+j.lines+' log lines':"")
    +(j.errors?' \u00b7 <b style="color:'+PBI.red+'">'+j.errors+' error line(s)</b>':"")+'</div>'
    +(j.last_line?'<span class="vm-tail">'+esc(j.last_line)+'</span>':"")
    +'<button class="vm-log live" data-target="'+esc(j.target)+'" data-tag="'+esc(j.tag)+'"'
    +' data-kind="'+esc(j.kind)+'" data-live="1" data-id="'+esc(j.id)+'"'
    +' title="Open a terminal window tailing this job\u2019s log on the machine">'
    +'<span class="spin">\u21bb</span> Tail the live log</button>'
    +'</div><div class="vm-live-r"><b class="vm-el" data-start="'+(j.started_ts||0)+'">'
    +esc(el)+'</b>elapsed</div></div>';
}
function renderVmlog(){
  const all=VMLOG.jobs||[], counts=VMLOG.counts||{}, n=s=>counts[s]||0;
  const running=VMLOG.running||[];

  const sel=document.getElementById("vm-target");
  // Every REGISTERED target, not just the ones with history: picking one is how
  // you scope the refresh, and a target you have never run anything on is
  // exactly the one whose reachability you want to test.
  const tgts=[...new Set([...(VMLOG.targets||[]), ...all.map(j=>j.target)])].sort();
  sel.innerHTML='<option value="">All targets</option>'
    +tgts.map(t=>'<option value="'+esc(t)+'"'+(vmTargets.includes(t)?" selected":"")+'>'+esc(t)
      +' ('+all.filter(j=>j.target===t).length+')</option>').join("");
  const rbtn=document.getElementById("vm-refresh");
  rbtn.innerHTML=vmTarget?"\u21bb Refresh "+esc(vmTarget):"\u21bb Refresh status";
  rbtn.title=vmTarget
    ? "Probe "+vmTarget+" only \u2014 one ssh round trip. Clear the target filter to ask every machine."
    : "Ask every target for the state of its job dirs, mirror its logs, and re-read the EC2 power "
      +"state. One ssh round trip per machine plus an octl call. Pick a target above to scope it.";

  // "probed" must mean VERIFIED. When a probe is attempted but every target
  // refuses, the view is NOT fresh -- saying so is the whole fix: the portal
  // used to report a failed sweep as a successful one and present untouched
  // day-old verdicts as current.
  const stale=VMLOG.stale_n||0, unreach=VMLOG.unreachable||[];
  const attemptLate=VMLOG.last_attempt&&VMLOG.last_attempt>VMLOG.last_refresh;
  const pil=VMLOG.pilot||{}, nPilot=all.filter(vmIsPilot).length;
  const bmcBad=Object.entries(pil.bmc||{}).filter(([,b])=>b&&b.error).map(([t])=>t);
  document.getElementById("vm-asof").innerHTML=
    all.length+" machine job"+(all.length===1?"":"s")
    +(nPilot?' <span title="machine-pilot jobs (and leftover bmcjob runs) in the last '
      +esc(String(pil.days||""))+' day(s)">('+nPilot+" pilot)</span>":"")
    +" \u00b7 "+running.length+" running \u00b7 "
    +(VMLOG.last_refresh
      ? "verified <b>"+esc(VMLOG.last_refresh)+"</b>"
        +(VMLOG.refresh_age_h?' <span class="vm-age'+(vmStale(VMLOG.refresh_age_h)?" old":"")
          +'">'+esc(VMLOG.refresh_age_h)+" ago</span>":"")
      : "<b>never verified</b>")
    +(attemptLate?' \u00b7 <span class="vm-unver">last probe attempt '+esc(VMLOG.attempt_age_h||"")
      +" ago got no answer</span>":"")
    +(stale?' \u00b7 <span class="vm-unver">\u26a0 '+stale+" unverified reading"
      +(stale===1?"":"s")+'</span>':"")
    +(unreach.length?' \u00b7 <span class="vm-unver">unreachable: '+esc(unreach.join(", "))
      +'</span>':"")
    +" \u00b7 "+(VMLOG.logs_held||0)+" log(s) held locally"
    +(VMLOG.error?' \u00b7 <span style="color:'+PBI.red+'">'+esc(VMLOG.error)+'</span>':"")
    +(pil.error?' \u00b7 <span class="vm-unver">'+esc(pil.error)+'</span>':"")
    +(bmcBad.length?' \u00b7 <span class="vm-unver" title="'+esc(bmcBad.map(t=>t+": "+pil.bmc[t].error).join("\n"))
      +'">bmcjob read failed: '+esc(bmcBad.join(", "))+'</span>':"");

  renderVmMachines();

  document.getElementById("vm-now").innerHTML=running.length
    ? '<div class="vm-now">'+running.map(vmLiveCard).join("")+'</div>'
    : '<div class="vm-idle">Nothing running on any target right now. '
      +'Delegate with <code>mctl build</code> or <code>mctl test</code>, then hit '
      +'<b>Refresh status</b>.</div>';

  document.getElementById("vm-kpis").innerHTML=[
    kpi({c:running.length?PBI.blue:PBI.grey, label:"Running", n:running.length,
         sub:"of "+all.length+" jobs"}),
    kpi({c:PBI.green, label:"Passed", n:n("passed"), sub:"rc=0"}),
    kpi({c:n("failed")?PBI.red:PBI.grey, label:"Failed", n:n("failed"), sub:"non-zero rc"}),
    kpi({c:n("died")?PBI.orange:PBI.grey, label:"Died", n:n("died"),
         sub:"no completion marker"+(n("cancelled")?" \u00b7 "+n("cancelled")+" cancelled":"")}),
    kpi({c:PBI.grey, label:"Targets", n:tgts.length,
         sub:(VMLOG.targets||[]).length+" registered"}),
  ].join("");

  const js=vmJobs();
  document.getElementById("vm-count").textContent=
    js.length+" of "+all.length+" machine job"+(all.length===1?"":"s")+" shown";
  document.getElementById("vm-body").innerHTML=js.length
    ? js.map(vmRow).join("")
    : '<tr><td colspan="8"><div class="empty">No machine jobs recorded yet. '
      +'Every <code>mctl build</code> / <code>mctl test</code> and machine-pilot '
      +'<code>job run -T &lt;target&gt; --label &lt;what&gt;</code> lands here.</div></td></tr>';
  vmBindLogs();
  vmTimersSync();
  applyTableStandards(document.getElementById("sec-vm"));
}
// --- browser-local elapsed and power countdowns -------------------------
// Two timers, with different jobs:
//   vmTickTimer  repaints elapsed figures and lease countdowns every second
//                (pure arithmetic, no network);
//   vmLiveTimer  re-reads /api/vm-jobs so the ticking STOPS when the job does.
// Job polling never probes a target; an idle VM countdown doesn't enable it.
let vmTickTimer=null, vmLiveTimer=null;
const VM_LIVE_POLL_MS=()=>prefs.vmPollMs;

function vmTick(){
  if(document.hidden||activeSection!=="vm"){ vmTimersStop(); return; }
  const els=document.querySelectorAll(".vm-el[data-start]");
  const skew=vmSkew(), now=Date.now()/1000;
  els.forEach(e=>{
    const t0=parseFloat(e.dataset.start||"0");
    if(t0>0) e.textContent=vmElapsedText(now-skew-t0);
  });
  document.querySelectorAll(".vm-stop[data-stop]").forEach(e=>{
    const left=Number(e.dataset.stop)-now+skew;
    e.textContent=vmStopText(left);
    e.classList.toggle("warn",left>0&&left<3600);
    e.classList.toggle("bad",left<=0);
  });
  vmTimersSync();
}
function vmTimersStop(){
  if(vmTickTimer){ clearInterval(vmTickTimer); vmTickTimer=null; }
  if(vmLiveTimer){ clearInterval(vmLiveTimer); vmLiveTimer=null; }
}
// Cheap change detector, so a poll that learned nothing does not blow away the
// section (and with it any selection the user is holding).
function vmSignature(d){
  return (d&&d.jobs?d.jobs:[]).map(j=>j.id+":"+j.status+":"+j.checked+":"+j.lines
    +":"+j.stale).join("|")+"#"+((d&&d.last_refresh)||"")
    +"#"+Object.entries((d&&d.live)||{}).map(([k,v])=>k+":"+v.state).join(",")
    +"#"+JSON.stringify((d&&d.machines||[]).map(m=>[m.id,m.state,m.stop_ts,m.started_ts,m.main]))
    +"#"+JSON.stringify((d&&d.target_state||[]).map(t=>[t.name,(t.provision||{}).recipes]))
    +"#"+(d&&d.machines_checked||"")+"#"+(d&&d.error||"")
    +"#"+JSON.stringify(d&&d.power_schedule||{});
}
let vmLiveBusy=false;
async function vmLivePoll(){
  if(!SERVED||activeSection!=="vm"||vmLiveBusy){ return; }
  vmLiveBusy=true;
  try{
    const r=await fetch("/api/vm-jobs",{cache:"no-store"});
    if(!r.ok) return;
    const j=await r.json();
    const changed=vmSignature(j)!==vmSignature(VMLOG);
    vmAdoptPayload(j);
    if(changed){ renderVmlog(); buildSections(); }
    else vmTimersSync();
  }catch(e){ /* a failed poll must not kill the view; the next tick retries */ }
  finally{ vmLiveBusy=false; }
}
// A changed interval (or Off) applies at once instead of after the timer stops.
function restartVmLivePoll(){
  if(vmLiveTimer){ clearInterval(vmLiveTimer); vmLiveTimer=null; }
  vmTimersSync();
}
// Started only when the server says something is CONFIRMED running -- the
// payload's `running` already excludes readings that have gone unverified.
function vmTimersSync(){
  // Only while the VM section is actually on screen: a stopwatch nobody can see
  // is just a timer that keeps the laptop awake.
  if(document.hidden||activeSection!=="vm"){ vmTimersStop(); return; }
  const live=(VMLOG.running||[]).length>0;
  const now=Date.now()/1000-vmSkew();
  const countdown=SERVED&&Array.from(document.querySelectorAll(".vm-stop[data-stop]"))
    .some(e=>Number(e.dataset.stop)>now);
  const tick=countdown||(live&&document.querySelectorAll(".vm-el[data-start]").length>0);
  if(tick&&!vmTickTimer) vmTickTimer=setInterval(vmTick,1000);
  if(!tick&&vmTickTimer){ clearInterval(vmTickTimer); vmTickTimer=null; }
  if(live&&!vmLiveTimer&&VM_LIVE_POLL_MS()) vmLiveTimer=setInterval(vmLivePoll,VM_LIVE_POLL_MS());
  if(!live&&vmLiveTimer){ clearInterval(vmLiveTimer); vmLiveTimer=null; }
}
// A hidden tab need not tick or poll. Coming back recomputes from the absolute
// start, so the figure is correct immediately rather than resuming where it
// was paused.
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){ vmTimersStop(); return; }
  if(activeSection==="vm"){ vmTick(); vmTimersSync(); vmLivePoll(); }
});
// Every "open / tail" control, in the table and on the live cards alike.
function vmBindLogs(){
  document.querySelectorAll(".vm-log").forEach(b=>b.addEventListener("click",()=>
    vmLogOpen(b.dataset.target, b.dataset.tag, b.dataset.kind, b.dataset.live==="1",
              b.dataset.id||"")));
  document.querySelectorAll(".vm-cancel").forEach(b=>b.addEventListener("click",()=>
    vmCancel(b.dataset.id,b.dataset.label,b.dataset.pilot==="1")));
  vmBindFlashOpen(document);
}
// A reading older than an hour is history, not status. Saying so is the whole
// point: a day-old "stopped" that looked live is why the VM seemed unusable.
function vmStale(h){ return /\d+\s*h/.test(h||""); }
function vmActions(target,id="",main=false,up=true){
  const off=SERVED?"":" disabled";
  return '<select class="vm-actions" title="More actions" aria-label="Actions for '+esc(target||id)+'"'
    +' data-target="'+esc(target)+'" data-id="'+esc(id)+'"'+off+'>'
    +'<option value="">\u22ef</option>'
    +(target?'<option value="provision"'+off+'>Provision</option>'
      :'<option value="add"'+off+'>Add tracking</option>')
    +(target?'<option value="sso"'+(SERVED&&up?"":" disabled")+'>SSO login'+(up?"":" (VM stopped)")+'</option>':"")
    +(target?'<option value="edit"'+off+'>Edit details\u2026</option>':"")
    +(id&&!main?'<option value="main"'+off+'>Set as main</option>':"")
    +'</select>';
}
function vmBindActions(box){
  box.querySelectorAll(".vm-actions").forEach(select=>select.addEventListener("change",()=>{
    const action=select.value;
    select.value="";
    if(!SERVED) return;
    if(action==="provision") vmProvision(select.dataset.target);
    else if(action==="main") vmSetMain(select.dataset.id,select);
    else if(action==="add") vmAddDialog(select.dataset.id);
    else if(action==="sso") vmSsoStart(select.dataset.target);
    else if(action==="edit") vmEditDialog(select.dataset.target);
  }));
  vmSsoBind(box);
}
// Folding: EC2 ids fold single VM cards (prefs.vmHidden); "vms"/"machines" fold
// a whole panel, "machine-card" the machine card and "machine-sat" its SAT
// column (prefs.vmPanelsHidden).
function vmFoldList(key){ return /^i-/.test(key)?"vmHidden":"vmPanelsHidden"; }
function vmFolded(key){ return prefs[vmFoldList(key)].includes(key); }
function vmFoldToggle(key){
  const list=vmFoldList(key), cur=prefs[list];
  savePrefs({[list]:cur.includes(key)?cur.filter(x=>x!==key):[...cur,key]});
}
function vmChev(open){ return '<span class="vm-chev" aria-hidden="true">'+(open?"\u25be":"\u25b8")+'</span>'; }
function vmPanelHead(key,title,count){
  const open=!vmFolded(key);
  return '<h3 class="vm-panel-h"><button type="button" class="vm-panel-fold" data-vm-fold="'+key+'"'
    +' aria-expanded="'+open+'" title="'+(open?"Collapse ":"Expand ")+title+'">'+vmChev(open)+title
    +'<span class="vm-count">'+count+'</span></button></h3>';
}
// One card layout for VMs and lab machines: title + compact tool row on one
// line, key/value body below, and a fold arrow on the left edge.
function vmCard(o){
  const open=!vmFolded(o.key);
  return '<article class="vm-card'+(o.cls?" "+o.cls:"")+(open?"":" folded")+'">'
    +'<button type="button" class="vm-fold" data-vm-fold="'+esc(o.key)+'" aria-expanded="'+open+'"'
    +' aria-label="'+(open?"Collapse ":"Expand ")+esc(o.label)+'" title="'+(open?"Collapse":"Expand")+'">'
    +vmChev(open)+'</button>'
    +'<header class="vm-card-h"><div class="vm-card-title">'+o.title+'</div>'
    +(open?'<div class="vm-tools">'+o.tools+'</div>':"")+'</header>'
    +(open?o.body||"":"")+'</article>';
}
function vmKv(rows){
  rows=rows.filter(r=>r&&r[1]);
  return rows.length?'<dl class="vm-kv">'+rows.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+v+'</dd>').join("")+'</dl>':"";
}
function vmJobsLine(t){
  if(!t) return "";
  return '<span class="vm-t-age'+(vmStale(t.age_h)?" old":"")+'">'
    +(t.checked?"probed "+esc(t.age_h)+" ago":"never probed")+'</span>'
    +(t.running?' \u00b7 <b>'+t.running+' running</b>':"");
}
function vmOtherTargets(){
  const ids=new Set((VMLOG.machines||[]).map(m=>m.id));
  return (VMLOG.target_state||[]).filter(t=>!t.instance||!ids.has(t.instance));
}
// EC2 power state for each delegation target, straight from `octl vm list`.
function renderVmMachines(){
  const ms=VMLOG.machines||[];
  const box=document.getElementById("vm-machines");
  const stale=vmStale(VMLOG.machines_age_h);
  box.innerHTML='<section class="vm-panel" id="vm-ec2-panel" aria-label="VM cards">'
    +vmPanelHead("vms","VMs",ms.length)
    +(vmFolded("vms")?"":ms.length?'<div class="vm-mach">'+ms.map(vmMachine).join("")+'</div>'
      +'<div class="vm-foot"><span class="vm-mage'+(stale?" old":"")+'">'
      +(stale?"\u26a0 ":"")+"Power state read "+esc(VMLOG.machines_checked||"?")
      +(VMLOG.machines_age_h?" \u00b7 "+esc(VMLOG.machines_age_h)+" ago":"")
      +(stale?" \u2014 hit <b>Check VM status</b>, this is history":"")+'</span> \u00b7 '+vmBudgetNote()+'</div>'
      :'<div class="vm-idle">No EC2 instance visible. Hit <b>Check VM status</b> to query '
        +'<code>octl vm list</code> \u2014 it revalidates SSO, so it takes a moment.</div>')
    +'</section><section class="vm-panel" id="vm-machine-panel" aria-label="Machine card">'
    +vmPanelHead("machines","Machine",vmOtherTargets().length)
    +(vmFolded("machines")?"":vmTargetStrip())+'</section>';
  if(VMLOG.power_schedule&&VMLOG.power_schedule.error)
    box.insertAdjacentHTML("beforeend",'<p class="vm-t-err">'+esc(VMLOG.power_schedule.error)+'</p>');
  box.querySelectorAll("[data-vm-fold]").forEach(b=>b.addEventListener("click",()=>{
    const key=b.dataset.vmFold;
    vmFoldToggle(key);
    renderVmMachines();
    const again=box.querySelector('[data-vm-fold="'+key+'"]');
    if(again) again.focus();
  }));
  const pick=box.querySelector("#vm-machine-pick");
  if(pick) pick.addEventListener("change",e=>{
    savePrefs({machineTarget:e.target.value});
    renderVmMachines();
    box.querySelector("#vm-machine-pick").focus();
  });
  box.querySelectorAll(".vm-pw").forEach(b=>b.addEventListener("click",()=>
    vmPower(b.dataset.action, b.dataset.id, b)));
  vmBindTargetRefresh(box);
  vmBindTerms(box);
  vmBindActions(box);
  vmSatBind(box);
  vmTimersSync();
  if(SERVED&&!VMSSO.loaded) vmSsoPoll();
}
// Platform EC2 policy (devops-expert skill, references/vms-and-runners.md).
function vmBudgetNote(){
  const href=gfDash("ec2_cost");
  return '<span class="vm-budget">Budget $50/month per user \u00b7 mctl starts VMs on a 30m lease,'
    +' renews it before work and while a job runs, and auto-starts a stopped VM on the next mctl action'
    +' \u00b7 lease max 72h'
    +' \u00b7 instances stopped 60 days are terminated'
    +(href?' \u00b7 <a href="'+esc(href)+'" target="_blank" rel="noopener">EC2 cost in Grafana \u2197</a>':"")
    +'</span>';
}
// Unlisted VM targets remain selectable alongside lab machines.
function vmTargetStrip(){
  const ts=vmOtherTargets();
  if(!ts.length) return '<div class="vm-idle">No other machines tracked. Use <b>Add machine</b> to register one.</div>';
  const t=ts.find(t=>t.name===prefs.machineTarget)||ts[0];
  const pick=ts.length>1
    ?'<select id="vm-machine-pick" class="vm-pick" aria-label="Select machine" title="Switch machine">'
      +ts.map(x=>'<option value="'+esc(x.name)+'"'+(x.name===t.name?" selected":"")+'>'
        +esc(x.name)+(x.instance?" (VM target)":"")+'</option>').join("")+'</select>'
    :'<h4>'+esc(t.name)+'</h4>';
  const title='<span class="vm-dot '+(t.error?"bad":t.checked?"ok":"")+'"></span>'+pick+vmLiveBadge(t.name);
  const main=vmKv([
    ["Jobs",vmJobsLine(t)],
    ["Flash",vmFlashLine(t)],
    ["Instance",t.instance?esc(t.instance):""],
    ["BMC",t.bmc?esc(t.bmc):""],
    ["Error",t.error?'<span class="vm-t-err">\u26a0 '+esc(t.error)+'</span>':""],
    ["Setup",vmProvBadge(t)],
  ])+vmSsoSlot(t.name);
  const body=!t.instance&&t.kind!=="vm"
    ?'<div class="vm-mc-split'+(vmFolded("machine-sat")?" sat-folded":"")+'">'
      +'<div class="vm-mc-main">'+main+'</div>'+vmSatMarkup(t.name)+'</div>'
    :main;
  return vmCard({key:"machine-card",label:t.name,cls:t.error?"bad":"",title,body,
    tools:vmTermBtn(t.name,true)+vmBmcBtn(t)+vmFlashBtn(t)+vmTargetBtn(t.name)+vmActions(t.name,"",false,true)});
}
const VM_SAT=new Map();
function vmSatText(value){
  return typeof value==="string"||typeof value==="number" ? String(value) : JSON.stringify(value);
}
function vmSatError(text){
  return '<span class="vm-t-err">'+esc(text)+'</span>';
}
function vmSatOwner(section){
  if(!section.ok) return vmSatError("Unknown: "+section.error);
  const d=section.data;
  if(!d||typeof d!=="object"||!Object.prototype.hasOwnProperty.call(d,"current"))
    return vmSatError("Unknown: SAT did not report the current allocation");
  const state=d.state?' \u00b7 SAT state: '+esc(d.state):"";
  if(d.current===null) return 'No current allocation reported'+state+' \u00b7 availability unverified';
  const c=d.current;
  if(!c||typeof c!=="object"||!Array.isArray(c.assignee)||!c.assignee.length
      ||c.assignee.some(x=>typeof x!=="string"||!x.trim()))
    return vmSatError("Unknown: SAT allocation has no valid assignees")+state;
  let when="";
  if(typeof c.end==="number"&&Number.isFinite(c.end)&&c.end>0){
    const end=new Date(c.end*1000);
    if(!isNaN(end)){
      when=' \u00b7 until '+esc(localDmyHm(end.getTime()));
      if(c.end<=Date.now()/1000) when+=' \u00b7 allocation ended; ownership unverified';
    }
  }
  if(!when) when=' \u00b7 end time unknown';
  if(typeof c.start==="number"&&c.start>Date.now()/1000)
    when+=' \u00b7 allocation has not started; ownership unverified';
  return esc(c.assignee.join(", "))+when+state;
}
function vmSatRaw(label, data){
  return '<details class="vm-sat-raw"><summary>'+esc(label)+'</summary><pre>'
    +esc(JSON.stringify(data,null,2))+'</pre></details>';
}
function vmSatCards(section, device){
  if(!section.ok) return vmSatError("Unavailable: "+section.error);
  const cards=section.data;
  if(!Array.isArray(cards)) return vmSatError("Unavailable: unrecognized SAT card list");
  const count=cards.length, inventory=device.ok&&device.data&&device.data.cards_count;
  let out=count+" card detail"+(count===1?"":"s")+" reported";
  if(Number.isInteger(inventory)&&inventory>=0&&inventory!==count)
    out+=' \u00b7 host inventory reports '+inventory+'; details may be incomplete';
  if(count){
    out+='<ul class="vm-sat-list">'+cards.map((card,i)=>{
      if(!card||typeof card!=="object"||Array.isArray(card))
        return '<li>Card '+(i+1)+': '+esc(vmSatText(card))+'</li>';
      const label=card.name||card.serial||("Card "+(i+1));
      const fields=[["serial",card.serial&&card.serial!==label?card.serial:null],
        ["bay",card.bay],["type",card.type],["chip",card.chip_status],
        ["corner",card.corner],["UUID",card.uuid]]
        .filter(([,v])=>v!==null&&v!==undefined&&v!=="")
        .map(([k,v])=>esc(k)+": "+esc(vmSatText(v)));
      return '<li>'+esc(vmSatText(label))+(fields.length?' \u00b7 '+fields.join(" \u00b7 "):"")+'</li>';
    }).join("")+'</ul>'+vmSatRaw("All reported card fields",cards);
  }
  return out;
}
function vmSatFirmware(section){
  if(!section.ok) return vmSatError("Unavailable: "+section.error);
  const data=section.data;
  if(data===null||data===undefined) return "No firmware telemetry reported for this setup";
  const rows=[];
  let recognized=false;
  const componentNames={
    bmc:"BMC",oam_a1:"OAM A1",oam_cpld:"OAM CPLD",pcie_rt:"PCIe Retimer",
    pcie_sw:"PCIe Switch",ubb_pri_cpld:"UBB Primary CPLD",ubb_sec_cpld:"UBB Secondary CPLD"
  };
  function field(name,value){
    if(value===null||value===undefined||value==="") return "";
    return '<div><dt>'+esc(name)+'</dt><dd>'+esc(vmSatText(value))+'</dd></div>';
  }
  function partFields(parts){
    if(!Array.isArray(parts)) return {labels:[],boards:[]};
    const labels=[],boards=[];
    parts.forEach(part=>{
      if(part&&typeof part==="object"&&!Array.isArray(part)){
        if(part.label!==null&&part.label!==undefined&&part.label!=="") labels.push(vmSatText(part.label));
        if(part.board!==null&&part.board!==undefined&&part.board!=="") boards.push(vmSatText(part.board));
      }else if(part!==null&&part!==undefined&&part!=="") labels.push(vmSatText(part));
    });
    return {labels:[...new Set(labels)],boards:[...new Set(boards)]};
  }
  function walk(node,path,depth){
    if(depth>8||!node||typeof node!=="object") return;
    if(Array.isArray(node)){
      node.forEach((value,i)=>walk(value,path.concat(String(i+1)),depth+1));
      return;
    }
    const component=path.map(key=>componentNames[key]||key.replaceAll("_"," "))
      .join(" / ")||"Firmware";
    if(Array.isArray(node.versions)){
      recognized=true;
      if(!node.versions.length){
        rows.push('<section class="vm-sat-fw-item"><h4>'+esc(component)
          +'</h4><p>No firmware versions reported</p></section>');
      }
      node.versions.forEach(entry=>{
        if(!entry||typeof entry!=="object"||Array.isArray(entry)){
          rows.push('<section class="vm-sat-fw-item"><h4>'+esc(component)+'</h4>'
            +'<p>'+esc("Unrecognized version entry: "+vmSatText(entry))+'</p></section>');
          return;
        }
        const parts=partFields(entry.parts);
        const details=field("Version",entry.version||entry.label)
          +field("Build",entry.build)
          +field("Parts",parts.labels.length?parts.labels.join(", "):null)
          +field("Board",parts.boards.length?parts.boards.join(", "):null);
        rows.push('<section class="vm-sat-fw-item"><h4>'+esc(component)+'</h4>'
          +(details?'<dl class="vm-sat-fw-fields">'+details+'</dl>'
            :'<p>Version not reported</p>')+'</section>');
      });
    }
    for(const key of ["not_available","error","errors","failure","failures"]){
      const v=node[key];
      if(v&&(!Array.isArray(v)||v.length)&&
          (typeof v!=="object"||Array.isArray(v)||Object.keys(v).length)){
        recognized=true;
        const value=Array.isArray(v)?v.map(vmSatText).join(", "):vmSatText(v);
        rows.push('<section class="vm-sat-fw-item vm-sat-fw-notice"><h4>'+esc(component)
          +' \u00b7 '+esc(key.replaceAll("_"," "))+'</h4><p>'+esc(value)+'</p></section>');
      }
    }
    Object.entries(node).forEach(([key,value])=>{
      if(!["versions","not_available","error","errors","failure","failures"].includes(key))
        walk(value,path.concat(key),depth+1);
    });
  }
  walk(data,[],0);
  const summary=recognized?rows.join("")
    :vmSatError("SAT firmware format is unrecognized; inspect the reported data");
  return summary+vmSatRaw("All reported firmware fields",data);
}
function vmSatContent(target){
  const state=VM_SAT.get(target), open=!vmFolded("machine-sat");
  const fold='<button type="button" class="vm-sat-fold" aria-expanded="'+open+'"'
    +' title="'+(open?"Collapse":"Expand")+' SAT details"'
    +' aria-label="'+(open?"Collapse":"Expand")+' SAT details">'+vmChev(open)+'</button>';
  const refresh=SERVED?'<button type="button" class="vm-sat-refresh"'
    +(state&&state.status==="loading"?' disabled':"")
    +' title="Refresh read-only SAT data for '+esc(target)+'">\u21bb'+(open?" Refresh":"")+'</button>':"";
  let head='<div class="vm-sat-head">'+fold+'<strong>SAT</strong>'+refresh+'</div>';
  if(!open) return head;
  if(!SERVED) return head+'<p class="vm-sat-note">Live SAT details require the served portal.</p>';
  if(!state||state.status==="loading")
    return head+'<p class="vm-sat-note" role="status">Loading SAT details\u2026</p>';
  if(state.status==="error")
    return head+'<p class="vm-sat-note" role="status">'+vmSatError("SAT unavailable: "+state.error)
      +' \u00b7 ownership unverified</p>';
  const d=state.data;
  const when=localDmyHm(Date.parse(d.requested_at));
  head+='<p class="vm-sat-note">Setup '+esc(d.setup)+' \u00b7 requested '+esc(when)
    +' \u00b7 snapshot only; refresh before use. Firmware is telemetry, not a hardware read.</p>';
  return head+vmKv([["Owner",vmSatOwner(d.device)],["Cards",vmSatCards(d.cards,d.device)],
                    ["Firmware",vmSatFirmware(d.firmware)]]);
}
function vmSatMarkup(target){
  return '<section id="vm-sat" class="vm-sat" data-target="'+esc(target)
    +'" aria-live="polite" aria-label="SAT inventory for '+esc(target)+'">'+vmSatContent(target)+'</section>';
}
function vmSatBindSlot(slot){
  const button=slot.querySelector(".vm-sat-refresh");
  if(button) button.addEventListener("click",()=>vmSatLoad(slot.dataset.target));
  const fold=slot.querySelector(".vm-sat-fold");
  if(fold) fold.addEventListener("click",()=>{
    vmFoldToggle("machine-sat");
    const split=slot.parentElement;
    if(split&&split.classList) split.classList.toggle("sat-folded",vmFolded("machine-sat"));
    vmSatPaint(slot.dataset.target);
    const again=slot.querySelector(".vm-sat-fold");
    if(again) again.focus();
  });
}
function vmSatPaint(target){
  const slot=document.getElementById("vm-sat");
  if(!slot||slot.dataset.target!==target) return;
  slot.innerHTML=vmSatContent(target);
  vmSatBindSlot(slot);
}
async function vmSatLoad(target){
  if(!SERVED||(VM_SAT.get(target)||{}).status==="loading") return;
  const request={status:"loading"};
  VM_SAT.set(target,request);
  vmSatPaint(target);
  try{
    const response=await fetch("/api/vm-sat?target="+encodeURIComponent(target),{cache:"no-store"});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error||"HTTP "+response.status);
    if(data.target!==target||!data.device||!data.cards||!data.firmware)
      throw new Error("SAT returned an invalid machine snapshot");
    if(VM_SAT.get(target)!==request) return;
    VM_SAT.set(target,{status:"ready",data});
  }catch(error){
    if(VM_SAT.get(target)!==request) return;
    VM_SAT.set(target,{status:"error",error:String(error.message||error)});
  }
  vmSatPaint(target);
}
function vmSatBind(box){
  const slot=box.querySelector("#vm-sat");
  if(!slot||!slot.dataset||!slot.dataset.target) return;
  vmSatBindSlot(slot);
  if(SERVED&&activeSection==="vm"&&!VM_SAT.has(slot.dataset.target))
    vmSatLoad(slot.dataset.target);
}
// Result of the last `mctl provision` on a target (latest per recipe).
function vmProvBadge(t){
  const p=(t&&t.provision)||{};
  if(!p.recipes||!p.recipes.length)
    return '<span class="vm-prov none" title="Never provisioned with mctl provision">unprovisioned</span>';
  const lines=p.recipes.map(r=>r.recipe+": "+r.status+(r.note?" \u2014 "+r.note:"")).join("\n");
  const cls=p.ok?(p.todo&&p.todo.length?"todo":"ok"):"bad";
  const txt=p.ok?(p.todo&&p.todo.length?"provisioned \u00b7 "+p.todo.length+" manual":"provisioned")
                :"provision \u26a0 "+p.failed.join(", ");
  return '<span class="vm-prov '+cls+'" title="'+esc("Last run "+(p.last_age_h||"?")+" ago\n"+lines)+'">'
    +esc(txt)+'</span>';
}
// Runs `mctl -t <target> provision` (the target's default recipe list) live in
// a terminal window; finished recipes are skipped, so re-running is cheap.
function vmProvision(target){
  if(!SERVED){ document.getElementById("vm-refresh-note").textContent="Serve the portal to provision"; return; }
  if(!confirm("Run mctl provision on "+target+"?\n\nInstalls the missing prerequisites from its default list"
    +" (a stopped VM is started first). Output streams into a terminal window.")) return;
  termOpen({kind:"provision",target},"prov-"+target);
}
// The deadline is a prediction, never a replacement for observed power state.
function vmStopText(left){
  return left>0?"expected stop in "+vmElapsedText(Math.ceil(left))
    :"expected stop time passed \u2014 status unconfirmed";
}
function vmPowerLine(m){
  const bits=[];
  if(m.started_ago_h) bits.push("started "+esc(m.started_ago_h)+" ago"+(m.started_by?" ("+esc(m.started_by)+")":""));
  if(["running","pending"].includes(m.state)){
    const stop=m.stop_ts, date=new Date(stop*1000);
    if(typeof stop==="number"&&Number.isFinite(stop)&&stop>0&&!isNaN(date)){
      const when=localDmyHm(stop*1000).split(" ")[0]+" "
        +date.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",
          ...(prefs.clock==="auto"||!prefs.clock?{}:{hour12:prefs.clock==="12"})});
      const left=stop-(Date.now()/1000-vmSkew());
      bits.push(SERVED?'<span class="vm-stop'+(left<=0?" bad":left<3600?" warn":"")+'" data-stop="'+stop+'">'
        +esc(vmStopText(left))+'</span> \u00b7 '+esc(when)
        :esc("expected stop "+when+" (snapshot)"));
    }else bits.push("expected stop unavailable");
  }
  return bits.length?'<span class="vm-lease">'+bits.join(" \u00b7 ")+'</span>':"";
}
// A shell on the machine, in its own window: attaches to the persistent tmux
// session "portal" (so work survives closing the window), bash otherwise.
// The \u25be next to a terminal button: choose Windows Terminal or the pop-up.
function termMoreBtn(params,name,label){
  return '<button type="button" class="term-more" aria-haspopup="menu" data-term="'
    +esc(JSON.stringify(params))+'" data-name="'+esc(name||"")+'"'
    +' title="Open '+esc(label||"this terminal")+' in\u2026" aria-label="Open '+esc(label||"terminal")+' in\u2026">\u25be</button>';
}
function vmTermBtn(name,on){
  if(!(VMLOG.terminal_targets||[]).includes(name)) return "";
  return '<span class="term-split"><button class="vm-term" data-target="'+esc(name)+'"'+(on?"":" disabled")
    +' title="'+(on?"Open a terminal on "+esc(name)+" (tmux session \u201cportal\u201d)"
      :esc(name)+" is not running")+'">&gt;_ Terminal</button>'
    +(on&&SERVED?termMoreBtn({kind:"shell",target:name},"term-"+name,"the terminal on "+name):"")+'</span>';
}
// State of the persistent ssh status link (Settings \u203a Machines \u203a live).
function vmLiveBadge(name){
  const l=(VMLOG.live||{})[name];
  if(!l) return "";
  const age=l.last_block?Math.max(0,Math.round(Date.now()/1000-l.last_block)):null;
  const title=l.state==="connected"?"Live ssh link \u2014 last update "+age+"s ago"
    :l.state==="down"?"Live link down: "+(l.error||"")+" \u2014 retrying"
    :"Connecting the live ssh link\u2026";
  return '<span class="vm-livebadge '+esc(l.state)+'" title="'+esc(title)+'">'
    +(l.state==="connected"?"live":l.state)+'</span>';
}
// Lab machines only (EC2 VMs have no BMC); the server resolves the BMC host.
function vmBmcBtn(t){
  if(t.instance) return "";
  return '<span class="term-split"><button class="vm-bmc" data-target="'+esc(t.name)+'"'+(t.bmc&&SERVED?"":" disabled")
    +' title="'+(t.bmc?"Open an ssh terminal on "+esc(t.name)+"\u2019s BMC ("+esc(t.bmc)+")"
      :"No BMC set \u2014 use \u22ef \u203a Edit details\u2026")+'">&gt;_ BMC</button>'
    +(t.bmc&&SERVED?termMoreBtn({kind:"bmc",target:t.name},"bmc-"+t.name,t.name+"\u2019s BMC"):"")+'</span>';
}
function vmBindTerms(box){
  box.querySelectorAll(".vm-term").forEach(b=>b.addEventListener("click",()=>
    vmTermOpen(b.dataset.target)));
  box.querySelectorAll(".vm-bmc").forEach(b=>b.addEventListener("click",()=>
    termOpen({kind:"bmc",target:b.dataset.target},"bmc-"+b.dataset.target)));
  box.querySelectorAll(".vm-flash").forEach(b=>b.addEventListener("click",()=>
    vmFlashDialog(b.dataset.target)));
  vmBindFlashOpen(box);
}
function vmBindFlashOpen(root){
  root.querySelectorAll(".vm-flash-open:not([data-bound])").forEach(b=>{
    b.dataset.bound="1";
    b.addEventListener("click",()=>flashWindow(b.dataset.id));
  });
}
// --- Flash FW -------------------------------------------------------------
// Images come from the fw-deploy store, the flash runs fw-flasher's fw_flash.py
// as a local machine job (kind "flash"), so it lands in the Jobs list with its
// log and survives a portal restart. The progress window is /flash?id=.
function vmFlashRunning(name){
  return (VMLOG.jobs||[]).find(j=>j.kind==="flash"&&j.target===name&&j.status==="running");
}
function vmFlashBtn(t){
  if(t.instance) return "";
  const run=vmFlashRunning(t.name);
  if(run) return '<button class="vm-flash-open live" data-id="'+esc(run.id)+'"'
    +' title="A flash is running on '+esc(t.name)+' — open its progress window">'
    +'<span class="spin">\u21bb</span> Flashing\u2026</button>';
  return '<button class="vm-flash" data-target="'+esc(t.name)+'"'+(SERVED?"":" disabled")
    +' title="Flash a firmware image from the fw-deploy store onto '+esc(t.name)+'\u2019s OAMs">'
    +'\u26a1 Flash FW</button>';
}
function vmFlashLine(t){
  const last=(VMLOG.jobs||[]).filter(j=>j.kind==="flash"&&j.target===t.name)
    .sort((a,b)=>(b.started||"").localeCompare(a.started||""))[0];
  if(!last) return "";
  return '<button class="linklike vm-flash-open" data-id="'+esc(last.id)+'" title="Open the flash progress window">'
    +esc((last.method||"")+" "+(last.image||"")+" \u2192 OAM "+(last.oams||[]).join(","))+'</button>'
    +' <span class="vm-st '+esc(last.status)+'">'+esc(last.status==="failed"&&last.rc===2?"not verified":last.status)+'</span>';
}
function flashWindow(id){
  if(!SERVED||!id) return null;
  const w=window.open("/flash?"+new URLSearchParams({id}).toString(),"flash-"+id,"popup=yes,width=980,height=760");
  if(!w) alert("The browser blocked the flash window \u2014 allow pop-ups for this page.");
  return w;
}
function flashSize(n){ return n>=1048576?(n/1048576).toFixed(1)+" MB":n>=1024?Math.round(n/1024)+" KB":(n||0)+" B"; }
function vmFlashDialog(target){
  if(!SERVED) return;
  const previousFocus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="ws-modal vm-flash-dialog";
  dialog.setAttribute("aria-labelledby","vm-flash-title");
  dialog.innerHTML='<form><h3 id="vm-flash-title">Flash FW \u00b7 '+esc(target)+'</h3>'
    +'<div class="flash-body"><p class="ro-note">Reading the image store and probing '+esc(target)
    +' (read-only: BMC device list, flash versions, host tools)\u2026</p></div>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>'
    +'<button type="button" class="ws-modal-cancel">Cancel</button>'
    +'<button type="button" class="flash-back" hidden>\u2190 Back</button>'
    +'<button type="submit" class="primary" disabled>Review\u2026</button></div></form>';
  document.body.appendChild(dialog);
  const form=dialog.querySelector("form"), body=dialog.querySelector(".flash-body"),
        msg=dialog.querySelector(".ws-modal-msg"), submit=form.querySelector('[type="submit"]'),
        back=dialog.querySelector(".flash-back");
  const st={images:[],disc:null,step:"pick",busy:false,sel:{}};
  const close=()=>{ if(!st.busy) dialog.close(); };
  dialog.addEventListener("close",()=>{ dialog.remove(); previousFocus?.focus(); });
  dialog.addEventListener("cancel",e=>{ if(st.busy) e.preventDefault(); });
  dialog.addEventListener("keydown",e=>{ e.stopPropagation(); if(e.key==="Escape"){ e.preventDefault(); close(); } });
  dialog.querySelector(".ws-modal-cancel").addEventListener("click",close);
  back.addEventListener("click",()=>{ st.step="pick"; draw(); });
  dialog.showModal();

  const imgs=()=>st.images.filter(i=>i.valid&&(!st.sel.project||i.project===st.sel.project));
  const method=()=>st.disc&&st.disc.methods[st.sel.method];
  function collect(){
    const f=form.elements, v=n=>f.namedItem(n);
    if(v("project")) st.sel.project=v("project").value;
    if(v("image")) st.sel.image=v("image").value;
    const m=form.querySelector('input[name="method"]:checked'); if(m) st.sel.method=m.value;
    st.sel.oams=[...form.querySelectorAll('input[name="oam"]:checked')].map(x=>parseInt(x.value,10));
    if(v("force")) st.sel.force=v("force").checked;
    if(v("reset_verify")) st.sel.reset_verify=v("reset_verify").checked;
  }
  function pickHtml(){
    const projects=[...new Set(st.images.filter(i=>i.valid).map(i=>i.project))].sort();
    if(!st.sel.project||!projects.includes(st.sel.project)) st.sel.project=projects[0]||"";
    const list=imgs();
    if(!list.some(i=>i.directory===st.sel.image)) st.sel.image=(list[0]||{}).directory||"";
    const bad=st.images.filter(i=>!i.valid).length;
    const img=list.find(i=>i.directory===st.sel.image);
    const ms=Object.entries(st.disc.methods);
    if(!st.sel.method||!(st.disc.methods[st.sel.method]||{}).available) st.sel.method=st.disc.default||"";
    const m=method(), oams=(m&&m.oams)||[];
    if(!st.sel.oams) st.sel.oams=[];
    const one=st.sel.method==="spi-bmc";
    return '<fieldset><legend>Image</legend>'
      +(st.images.length?"":'<p class="vm-t-err">The fw-deploy store is empty. Import an image first: '
        +'<code>fw-deploy import &lt;image&gt; --project \u2026 --topic \u2026 --notes \u2026 --platform \u2026</code></p>')
      +'<label>Project<select name="project">'+projects.map(p=>'<option'+(p===st.sel.project?" selected":"")+'>'+esc(p)+'</option>').join("")+'</select></label>'
      +'<label>Image<select name="image">'+list.map(i=>'<option value="'+esc(i.directory)+'"'+(i.directory===st.sel.image?" selected":"")+'>'
        +esc([i.deployment,i.platform,i.variant].filter(Boolean).join(" / ")+" \u00b7 "+(i.created_utc||"").slice(0,16))+'</option>').join("")+'</select></label>'
      +(img?'<p class="flash-imgmeta"><code>'+esc(img.image)+'</code> \u00b7 '+flashSize(img.size)+' \u00b7 sha256 <code title="'+esc(img.sha256)+'">'+esc((img.sha256||"").slice(0,16))+'\u2026</code>'
        +(img.notes?'<br><span class="muted">'+esc(String(img.notes).split("\n").find(l=>l.trim())||"")+'</span>':"")+'</p>':"")
      +(bad?'<p class="ro-note">'+bad+' store entr'+(bad>1?"ies":"y")+' failed verification and are hidden.</p>':"")
      +'</fieldset><fieldset><legend>Method</legend>'
      +ms.map(([k,v])=>'<label class="flash-radio'+(v.available?"":" off")+'" title="'+esc(v.reason||"")+'">'
        +'<input type="radio" name="method" value="'+esc(k)+'"'+(k===st.sel.method?" checked":"")+(v.available?"":" disabled")+'> '
        +esc(v.label||k)+(v.available?"":' <span class="muted">\u2014 '+esc(v.reason||"unavailable")+'</span>')+'</label>').join("")
      +'</fieldset><fieldset><legend>OAMs'+(oams.length&&!one?' <button type="button" class="linklike flash-all">all</button> \u00b7 <button type="button" class="linklike flash-none">none</button>':"")+'</legend>'
      +(oams.length?'<div class="flash-oams">'+oams.map(o=>{
          const ready=!o.state||/^ready$/i.test(o.state);
          return '<label class="flash-oam'+(ready?"":" warn")+'"><input type="'+(one?"radio":"checkbox")+'" name="oam" value="'+o.index+'"'
            +(st.sel.oams.includes(o.index)?" checked":"")+'> <b>'+esc(o.label||("OAM "+o.index))+'</b>'
            +(o.state?' <span class="vm-st '+(ready?"passed":"failed")+'">'+esc(o.state)+'</span>':"")
            +(o.build||o.version?'<br><span class="muted">'+esc(o.build||o.version)+'</span>':"")+'</label>';
        }).join("")+'</div>':'<p class="muted">'+(m?"No OAMs reported for this method.":"No usable flash method on this machine.")+'</p>')
      +'</fieldset><fieldset><legend>Options</legend>'
      +'<label class="flash-radio"><input type="checkbox" name="reset_verify"'+(st.sel.reset_verify?" checked":"")+'> Reset &amp; verify boot after writing'
      +' <span class="muted">(intrusive: resets each OAM and checks the booted build)</span></label>'
      +'<label class="flash-radio"><input type="checkbox" name="force"'+(st.sel.force?" checked":"")+'> Flash OAMs that are not READY'
      +' <span class="muted">(skips the readiness gate)</span></label></fieldset>';
  }
  function reviewHtml(){
    const img=st.images.find(i=>i.directory===st.sel.image)||{}, m=method()||{};
    const rows=(m.oams||[]).filter(o=>st.sel.oams.includes(o.index));
    return '<p>Review before writing. Read-back verification runs after every write'
      +(st.sel.reset_verify?", then each OAM is reset and its booted build checked":"")+'.</p>'
      +'<dl class="vm-kv flash-review"><dt>Machine</dt><dd>'+esc(target)+'</dd>'
      +'<dt>Method</dt><dd>'+esc(m.label||st.sel.method)+'</dd>'
      +'<dt>Image</dt><dd>'+esc([img.project,img.deployment,img.platform,img.variant].filter(Boolean).join(" / "))+'<br><code>'+esc(img.path||"")+'</code></dd>'
      +'<dt>SHA-256</dt><dd><code>'+esc(img.sha256||"")+'</code></dd>'
      +'<dt>Size</dt><dd>'+flashSize(img.size)+'</dd>'
      +'<dt>OAMs</dt><dd>'+rows.map(o=>esc(o.label||("OAM "+o.index))+(o.build?' <span class="muted">(now '+esc(o.build)+')</span>':"")).join("<br>")+'</dd>'
      +(st.sel.force?'<dt>Force</dt><dd class="vm-t-err">readiness gate skipped</dd>':"")+'</dl>'
      +'<p class="ro-note">A write in progress cannot be stopped; the job can be cancelled only before the write phase starts.</p>';
  }
  function validate(){
    collect();
    const n=st.sel.oams.length, ok=!!(st.sel.image&&st.sel.method&&n);
    submit.disabled=!ok||st.busy;
    submit.textContent=st.step==="pick"?"Review\u2026":"\u26a1 Flash "+n+" OAM"+(n===1?"":"s");
    msg.textContent=st.step==="pick"&&!ok?(!st.sel.image?"Pick an image":!st.sel.method?"No usable method":"Select at least one OAM"):"";
  }
  function draw(){
    back.hidden=st.step!=="review";
    body.innerHTML=st.step==="pick"?pickHtml():reviewHtml();
    body.querySelectorAll("select,input").forEach(x=>x.addEventListener("change",()=>{
      collect();
      if(["project","method"].includes(x.name)||x.name==="image"){ if(x.name==="method") st.sel.oams=[]; draw(); }
      else validate();
    }));
    const all=body.querySelector(".flash-all"), none=body.querySelector(".flash-none");
    if(all) all.addEventListener("click",()=>{ body.querySelectorAll('input[name="oam"]').forEach(x=>x.checked=true); validate(); });
    if(none) none.addEventListener("click",()=>{ body.querySelectorAll('input[name="oam"]').forEach(x=>x.checked=false); validate(); });
    validate();
  }
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(st.busy||submit.disabled) return;
    if(st.step==="pick"){ collect(); st.step="review"; draw(); submit.focus(); return; }
    st.busy=true; submit.disabled=true; back.disabled=true; msg.textContent="Starting\u2026";
    const win=window.open("about:blank","flash-pending","popup=yes,width=980,height=760");
    try{
      const r=await fetch("/api/flash/start",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({target,method:st.sel.method,image:st.sel.image,oams:st.sel.oams,
          force:!!st.sel.force,reset_verify:!!st.sel.reset_verify})});
      const j=await r.json();
      if(!r.ok) throw new Error(j.error||"flash failed to start");
      if(win){ win.location.href="/flash?"+new URLSearchParams({id:j.job}).toString(); win.name="flash-"+j.job; }
      else flashWindow(j.job);
      st.busy=false; dialog.close();
      vmLivePoll(); vmTimersSync();
    }catch(err){
      if(win) win.close();
      msg.textContent=err.message; st.busy=false; back.disabled=false; validate();
    }
  });
  (async()=>{
    try{
      const [ri,rd]=await Promise.all([fetch("/api/flash/images",{cache:"no-store"}),
        fetch("/api/flash/discover",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({target})})]);
      const ji=await ri.json(), jd=await rd.json();
      if(!ri.ok) throw new Error("image store: "+(ji.error||ri.status));
      if(!rd.ok) throw new Error("probe "+target+": "+(jd.error||rd.status));
      st.images=ji.images||[]; st.disc=jd; draw();
    }catch(err){
      body.innerHTML='<p class="vm-t-err">\u26a0 '+esc(err.message)+'</p>';
    }
  })();
}
// One ↻ per target. Scoping matters because an unreachable host costs a 90 s
// ssh timeout, so "just the VM" returns in seconds where the fleet takes minutes.
function vmTargetBtn(name){
  return '<button class="vm-trf" data-target="'+esc(name)+'"'
    +' title="Probe '+esc(name)+' only \u2014 one ssh round trip, no octl, no other target">'
    +'\u21bb</button>';
}
function vmBindTargetRefresh(box){
  box.querySelectorAll(".vm-trf").forEach(b=>b.addEventListener("click",()=>
    refreshVmlog(b.dataset.target)));
}
function vmMachine(m){
  const on=m.state==="running", busy=["pending","stopping","shutting-down"].includes(m.state);
  const act=on?"stop":"start";
  const powerCheck=((VMLOG.power_schedule||{}).instances||{})[m.id];
  const t=(VMLOG.target_state||[]).find(x=>x.name===m.target);
  const main=m.main
    ? '<span class="vm-main" title="Main VM: target vm \u2014 neo-ask and default delegation run here">Main</span>'
    : "";
  const title='<span class="vm-dot '+esc(m.state)+'"></span><h4>'+esc(m.name)+'</h4>'
    +'<span class="vm-m-st">'+esc(m.state)+'</span>'+main+(m.target?vmLiveBadge(m.target):"");
  const tools=(m.target?vmTermBtn(m.target,on):"")
    +'<button class="vm-pw '+act+'" data-action="'+act+'" data-id="'+esc(m.id)+'"'
    +(busy?" disabled":"")+' title="octl vm '+act+' '+esc(m.id)+'">'
    +(busy?esc(m.state):(on?"\u25a0 Stop":"\u25b6 Start"))+'</button>'
    +(m.target?vmTargetBtn(m.target):"")
    +vmActions(m.target||"",m.id,!!m.main,on);
  const body=vmKv([
    ["Instance",esc(m.id)+' \u00b7 '+esc(m.type)+(m.ip?' \u00b7 '+esc(m.ip):"")],
    ["Target",m.target?'<b>'+esc(m.target)+'</b>':'<span class="vm-t-age">not tracked</span>'],
    ["Note",m.desc?esc(m.desc):""],
    ["Power",vmPowerLine(m)],
    ["Power check",powerCheck&&powerCheck.error?'<span class="vm-t-err">'+esc(powerCheck.error)+'</span>':""],
    ["Jobs",vmJobsLine(t)],
    ["Error",t&&t.error?'<span class="vm-t-err">\u26a0 '+esc(t.error)+'</span>':""],
    ["Setup",t?vmProvBadge(t):""],
  ])+(m.target?vmSsoSlot(m.target):"");
  return vmCard({key:m.id,label:m.name,cls:m.main?"main":"",title,tools,body});
}
async function vmPower(action,id,btn){
  const note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to control the VM"; return; }
  if(action==="stop" && !confirm("Stop "+id+"? Any running job on it dies with the machine."))
    return;
  document.querySelectorAll(".vm-pw").forEach(b=>b.disabled=true);
  btn.textContent="\u2026"; note.textContent="octl vm "+action+" "+id+"\u2026";
  try{
    const r=await fetch("/api/vm-power",{method:"POST",
      headers:{"Content-Type":"application/json"}, body:JSON.stringify({action,id})});
    const j=await r.json();
    if(!r.ok||(j.error&&!j.machines)) throw new Error(j.error||(action+" failed"));
    vmAdoptPayload(j); renderVmlog(); buildSections();
    note.textContent=action+" requested \u00b7 state follows in a minute";
  }catch(e){
    note.textContent=action+" failed: "+e.message;
    document.querySelectorAll(".vm-pw").forEach(b=>b.disabled=false);
  }
}
// SSO login: `octl login` runs on the target (never starting a stopped VM); the
// device link it prints is opened here. The window is opened on the click,
// because a pop-up opened after an await is blocked, then pointed at the link.
// Only an AWS SSO https link is ever opened (the server filters it as well).
const VMSSO={logins:{},wins:{},timer:null,loaded:false};
function vmSsoOk(url){
  try{ const u=new URL(url);
    return u.protocol==="https:"&&!u.port&&!u.username&&!u.password
      &&(/^(?:[a-z0-9-]+\.awsapps\.com|device\.sso\.[a-z0-9-]+\.amazonaws\.com)$/.test(u.hostname)
        ||(/^[a-z]{2}(?:-[a-z]+)+-\d+\.signin\.aws$/.test(u.hostname)&&u.pathname==="/platform/authorize"));
  }catch(e){ return false; }
}
function vmSsoActive(l){ return !!l&&(l.state==="starting"||l.state==="waiting"); }
function vmSsoSlot(target){
  return '<div class="vm-sso-slot" data-target="'+esc(target)+'">'+vmSsoHtml(target)+'</div>';
}
function vmSsoHtml(target){
  const l=VMSSO.logins[target];
  if(!l) return "";
  const t=(VMLOG.target_state||[]).find(x=>x.name===target);
  const shared=t&&!t.instance&&target!=="vm"?" \u00b7 lab machines share one home, so this covers them all":"";
  let body='<b>SSO login:</b> '+esc(l.message||l.state);
  if(vmSsoActive(l)){
    if(l.code) body+=' \u00b7 code <code class="vm-sso-code">'+esc(l.code)+'</code>';
    if(l.url&&vmSsoOk(l.url)) body+=' \u00b7 <a href="'+esc(l.url)+'" target="_blank" rel="noopener noreferrer">Open link \u2197</a>';
    body+=' <button class="vm-sso-cancel btn" data-target="'+esc(target)+'">Cancel</button>';
  }else if(l.state==="done") body+=shared;
  return '<div class="vm-sso '+esc(l.state)+'" role="status">'+body+'</div>';
}
function vmSsoPaint(){
  document.querySelectorAll(".vm-sso-slot").forEach(slot=>{
    const html=vmSsoHtml(slot.dataset.target);
    if(slot.innerHTML!==html){ slot.innerHTML=html; vmSsoBind(slot); }
  });
}
function vmSsoBind(box){
  box.querySelectorAll(".vm-sso-cancel").forEach(b=>b.addEventListener("click",()=>
    vmSsoPost(b.dataset.target,"cancel")));
}
function vmSsoWin(target,l){
  const w=VMSSO.wins[target];
  if(!w) return;
  if(w.closed){ delete VMSSO.wins[target]; return; }
  if(l&&l.url&&vmSsoOk(l.url)){
    try{ w.opener=null; w.location.replace(l.url); }catch(e){}
    delete VMSSO.wins[target];
  }else if(!vmSsoActive(l)){ w.close(); delete VMSSO.wins[target]; }
}
function vmSsoAdopt(logins){
  VMSSO.logins=logins||{};
  Object.keys(VMSSO.wins).forEach(t=>vmSsoWin(t,VMSSO.logins[t]));
  vmSsoPaint();
  const busy=Object.values(VMSSO.logins).some(vmSsoActive)||Object.keys(VMSSO.wins).length;
  clearTimeout(VMSSO.timer);
  if(busy) VMSSO.timer=setTimeout(vmSsoPoll,2000);
}
async function vmSsoPoll(){
  if(!SERVED) return;
  VMSSO.loaded=true;
  try{
    const r=await fetch("/api/sso-login");
    const j=await r.json();
    if(r.ok) vmSsoAdopt(j.logins);
  }catch(e){ clearTimeout(VMSSO.timer); VMSSO.timer=setTimeout(vmSsoPoll,5000); }
}
async function vmSsoPost(target,action){
  const j=await postJson("/api/sso-login",{target,action});
  VMSSO.logins[target]=j.login;
  vmSsoAdopt(VMSSO.logins);
  return j.login;
}
async function vmSsoStart(target){
  const note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to run SSO login"; return; }
  const w=window.open("","_blank");
  if(w){
    try{ w.document.title="SSO login \u2014 "+target;
      w.document.body.textContent="Waiting for the AWS SSO link from "+target+"\u2026"; }catch(e){}
    VMSSO.wins[target]=w;
  }
  try{
    await vmSsoPost(target,"start");
    note.textContent="SSO login started on "+target+(w?"":" \u2014 pop-up blocked, use Open link on the card");
  }catch(e){
    if(w) w.close();
    delete VMSSO.wins[target];
    note.textContent="SSO login failed: "+e.message;
  }
}
async function vmSetMain(id){
  const note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to change the Main VM"; return; }
  if(!confirm("Make "+id+" the Main VM?\n\nTarget \u201cvm\u201d (neo-ask, default delegation) will point at it; "
    +"the current Main stays registered as vm-<id>. Workspaces mirrored on the old VM are not moved."))
    return;
  document.querySelectorAll(".vm-actions").forEach(b=>b.disabled=true);
  note.textContent="mctl vm main "+id+"\u2026";
  try{
    const r=await fetch("/api/vm-main",{method:"POST",
      headers:{"Content-Type":"application/json"}, body:JSON.stringify({id})});
    const j=await r.json();
    if(!r.ok||(j.error&&!j.machines)) throw new Error(j.error||"switch failed");
    vmAdoptPayload(j); renderVmlog(); buildSections();
    note.textContent="Main VM is now "+id;
  }catch(e){
    note.textContent="Set main failed: "+e.message;
    document.querySelectorAll(".vm-actions").forEach(b=>b.disabled=false);
  }
}
async function vmTargetPost(body){
  const r=await fetch("/api/vm-target",{method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const j=await r.json();
  if(!r.ok||!Array.isArray(j.targets)) throw new Error(j.error||"Machine tracking failed");
  if(body.name) VM_SAT.delete(body.name);
  vmAdoptPayload(j); renderVmlog(); buildSections();
  document.getElementById("vm-refresh-note").textContent=j.message;
  return j;
}
async function vmRemoveTarget(name){
  if(!SERVED) return false;
  if(!confirm("Remove tracking for "+name+"?\n\nThis unregisters the shared mctl target and disables its portal controls."
    +" The machine is not stopped or deleted; job and workspace history is kept."
    +" EC2 instances remain visible as untracked inventory.")) return false;
  await vmTargetPost({action:"remove",name});
  return true;
}
// One form per registry row. Name and kind are keys elsewhere (job history,
// cached $HOME, provision state), so they are shown but never editable.
function vmEditDialog(name){
  if(!SERVED) return;
  const t=(VMLOG.target_state||[]).find(x=>x.name===name);
  if(!t) return;
  const isVm=t.kind==="vm"||!!t.instance, mainVm=name==="vm";
  const loginPat=isVm?"([A-Za-z_][A-Za-z0-9._-]{0,63})?":"[A-Za-z_][A-Za-z0-9._-]{0,63}";
  const previousFocus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="ws-modal vm-add-dialog vm-edit-dialog";
  dialog.setAttribute("aria-labelledby","vm-edit-title");
  dialog.innerHTML='<form><h3 id="vm-edit-title">Machine details \u00b7 '+esc(name)+'</h3>'
    +'<p class="ro-note">Edits the shared mctl target. Does not connect to, start or provision the machine.</p>'
    +'<label>Target name<input name="name" value="'+esc(name)+'" readonly'
      +' title="The name keys job history and workspace bindings; remove and re-add to rename"></label>'
    +'<label>Machine type<input name="kind" value="'+(isVm?"EC2 VM":"SSH machine")+'" readonly></label>'
    +'<label>'+(isVm?"EC2 instance ID":"SSH hostname / IPv4 address")+'<input name="address" required'
      +' value="'+esc(t.host||t.instance||"")+'" pattern="'+(isVm?"i-[0-9a-f]{8,17}":"[A-Za-z0-9][A-Za-z0-9.-]{0,252}")+'"></label>'
    +'<label>SSH login<input name="login"'+(isVm?"":" required")+' pattern="'+loginPat+'"'
      +' value="'+esc(t.login||"")+'" autocomplete="username"></label>'
    +(isVm?"":'<label>BMC host (empty = none)<input name="bmc" value="'+esc(t.bmc||"")+'" placeholder="bmc-sa-els23-csr"'
      +' pattern="([A-Za-z_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}"></label>')
    +'<p class="ro-note">A login or host change drops mctl\u2019s cached home/IP for this target.</p>'
    +'<div class="ws-modal-act">'
    +'<button type="button" class="btn danger vm-edit-delete"'+(mainVm?' disabled title="Switch the Main VM before removing its target"':
      ' title="Unregister this target (machine and history are kept)"')+'>Delete tracking</button>'
    +'<span class="ws-modal-msg" role="status"></span>'
    +'<button type="button" class="ws-modal-cancel">Cancel</button>'
    +'<button type="submit" class="primary">Save</button></div></form>';
  document.body.appendChild(dialog);
  let saving=false;
  const msg=dialog.querySelector(".ws-modal-msg");
  const close=()=>{ if(!saving) dialog.close(); };
  dialog.addEventListener("close",()=>{ dialog.remove(); previousFocus?.focus(); });
  dialog.addEventListener("cancel",e=>{ if(saving) e.preventDefault(); });
  dialog.addEventListener("keydown",e=>{
    e.stopPropagation();
    if(e.key==="Escape"){ e.preventDefault(); close(); }
  });
  dialog.querySelector(".ws-modal-cancel").addEventListener("click",close);
  dialog.querySelector(".vm-edit-delete").addEventListener("click",async()=>{
    if(saving) return;
    saving=true;
    try{ if(await vmRemoveTarget(name)){ saving=false; close(); } }
    catch(error){ msg.textContent="Remove tracking failed: "+error.message; }
    finally{ saving=false; }
  });
  dialog.querySelector("form").addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving) return;
    const form=e.target, button=form.querySelector('[type="submit"]');
    const get=n=>form.elements.namedItem(n).value.trim();
    const req={action:"edit",name,login:get("login"),address:get("address")};
    if(!isVm) req.bmc=get("bmc");
    if(req.login===(t.login||"")&&req.address===(t.host||t.instance||"")&&(isVm||req.bmc===(t.bmc||""))){
      close(); return;
    }
    saving=true; button.disabled=true;
    try{ await vmTargetPost(req); saving=false; close(); }
    catch(error){ msg.textContent=error.message; }
    finally{ saving=false; button.disabled=false; }
  });
  dialog.showModal();
}
function vmAddDialog(instance=""){
  if(!SERVED){ document.getElementById("vm-refresh-note").textContent="Serve the portal to add machines"; return; }
  const previousFocus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="ws-modal vm-add-dialog";
  dialog.setAttribute("aria-labelledby","vm-add-title");
  dialog.innerHTML='<form><h3 id="vm-add-title">Add tracked machine</h3>'
    +'<p class="ro-note">Registers a shared mctl target. Does not connect, start or provision the machine.</p>'
    +'<label>Target name<input name="name" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,62}" maxlength="63" placeholder="build-desktop"></label>'
    +'<label>Machine type<select name="kind"><option value="remote">SSH machine</option>'
    +'<option value="vm"'+(instance?" selected":"")+'>EC2 VM</option></select></label>'
    +'<label>SSH hostname / IPv4 address, or EC2 instance ID<input name="address" required value="'+esc(instance)+'"></label>'
    +'<label>SSH login<input name="login" required pattern="[A-Za-z_][A-Za-z0-9._-]{0,63}" autocomplete="username"></label>'
    +'<label>BMC host (optional, SSH machines only)<input name="bmc" placeholder="bmc-sa-els23-csr"'
    +' pattern="([A-Za-z_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}"></label>'
    +'<p class="ro-note">Enable live status separately in Settings &gt; Machines.</p>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg" role="status"></span>'
    +'<button type="button" class="ws-modal-cancel">Cancel</button>'
    +'<button type="submit" class="primary">Add machine</button></div></form>';
  document.body.appendChild(dialog);
  let saving=false;
  const close=()=>{ if(!saving) dialog.close(); };
  dialog.addEventListener("close",()=>{ dialog.remove(); previousFocus?.focus(); });
  dialog.addEventListener("cancel",e=>{ if(saving) e.preventDefault(); });
  dialog.addEventListener("keydown",e=>{
    e.stopPropagation();
    if(e.key==="Escape"){ e.preventDefault(); close(); }
  });
  dialog.querySelector(".ws-modal-cancel").addEventListener("click",close);
  dialog.querySelector("form").addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving) return;
    const form=e.target, button=form.querySelector('[type="submit"]');
    const get=name=>form.elements.namedItem(name).value.trim();
    saving=true; button.disabled=true;
    try{
      const req={action:"add",name:get("name"),kind:get("kind"),address:get("address"),login:get("login")};
      if(req.kind==="remote"&&get("bmc")) req.bmc=get("bmc");
      await vmTargetPost(req);
      saving=false; close();
    }catch(error){ form.querySelector(".ws-modal-msg").textContent=error.message; }
    finally{ saving=false; button.disabled=false; }
  });
  dialog.showModal();
}
const VM_DERIVED_TIP="Name derived from the command \u2014 launch with job run --label '<what it does>' to name it";
// Pilot rows: the functional name (label, custom id or derived), with the job id under it.
function vmJobName(j){
  const name=j.ws_label||j.tag;
  return '<b'+(j.name_derived?' class="vm-derived" title="'+esc(VM_DERIVED_TIP)+'"':"")+'>'+esc(name)+'</b>'
    +(vmIsPilot(j)&&j.tag&&j.tag!==name?'<span class="vm-jid">'+esc(j.tag)+'</span>':"");
}
function vmRow(j){
  const c=VM_STATUS_COLOR[j.status]||PBI.grey;
  const rc=(j.rc===null||j.rc===undefined)?"":" rc="+j.rc;
  const tail=j.last_line&&j.status!=="running"
    ? '<span class="vm-tail" title="'+esc(j.last_line)+'">'+esc(j.last_line)+'</span>':"";
  const title=(VM_STATUS_TITLE[j.status]||"")+(j.note?" \u2014 "+j.note:"")
    +(j.stale?" \u2014 "+vmStaleTitle(j):"");
  return '<tr class="task'+(j.status==="running"?" on":"")+(j.stale?" vm-stale":"")+'">'
    +'<td title="'+esc([j.dest,j.instance,j.attributed===false?"no machine recorded for this job; launch with job run -T <target>":""].filter(Boolean).join(" \u00b7 "))+'"'
      +(j.attributed===false?' class="muted"':"")+'>'+esc(j.target)+'</td>'
    +'<td>'+esc(j.kind)+(vmIsPilot(j)?'<span class="vm-src" title="'
      +(j.source==="pilot-bmc"?"machine-pilot bmcjob on the BMC (read on Refresh)"
        :"job runner on this workstation"+(j.job_id?" \u00b7 record "+esc(j.job_id):""))+'">'
      +esc(j.runner_name||"pilot")+'</span>':"")+'</td>'
    +'<td class="vm-ws">'+vmJobName(j)
      +(j.adopted?'<span>found on target \u00b7 not dispatched from here</span>':"")+'</td>'
    +'<td class="vm-cmd">'+(j.cmd?'<code>'+esc(j.cmd)+'</code>'
      :'<span class="muted" title="This job predates the dispatch log, so the command was '
       +'never recorded. Jobs delegated from now on carry it.">not recorded</span>')+'</td>'
    +'<td>'+esc(formatPortalDate(j.started))+'</td>'
    // A confirmed-running row ticks with the live card, so the two cannot
    // disagree; anything else shows its settled (or last-verified) duration.
    +'<td>'+((j.status==="running"&&!j.stale&&j.started_ts)
      ? '<span class="vm-el" data-start="'+j.started_ts+'">'
        +esc(vmElapsedText(Date.now()/1000-vmSkew()-j.started_ts))+'</span>'
      : esc(j.duration_h||"\u2014"))+'</td>'
    +'<td title="'+esc(title)+'">'
      +'<span class="vm-st '+esc(j.status)+'" style="--sk:'+c+'">'+esc(j.status)+esc(rc)+'</span>'
      +'<span class="vm-verline">'+vmVerified(j)+'</span>'+tail+'</td>'
    +'<td class="vm-logcell">'+vmLogLink(j)+vmFlashProgressBtn(j)+vmCancelButton(j)+'</td></tr>';
}
// Only a run that still owns its workspace slot can be stopped: mctl kills the
// pid recorded in that slot and refuses when a newer run has taken it over.
function vmIsPilot(j){ return j.source==="pilot-local"||j.source==="pilot-bmc"; }
function vmCancelButton(j){
  if(vmIsPilot(j)){
    if(j.status!=="running") return "";
    const why=j.stop_refusal||(j.stale?"The BMC reading is unverified \u2014 refresh this machine before stopping":"");
    if(why||!j.cancellable)
      return '<button class="vm-cancel" disabled title="'+esc(why||"Cannot be stopped from here")+'">\u25a0 stop</button>';
    return '<button class="vm-cancel" data-pilot="1" data-id="'+esc(j.id)+'" data-label="'
      +esc(j.kind+" "+j.tag+" ("+j.target+")")+'"'
      +' title="TERM this job\u2019s process group (queued as a portal action)">\u25a0 stop</button>';
  }
  if(j.kind==="flash"&&j.status==="running"&&!j.cancellable)
    return '<button class="vm-cancel" disabled title="Writing flash ('+esc(j.phase||"")+') \u2014 cannot be stopped safely">\u25a0 stop</button>';
  if(j.status!=="running"||j.owns_slot===false||!j.pid||!["build","test","run","flash"].includes(j.kind))
    return "";
  return '<button class="vm-cancel" data-id="'+esc(j.id)+'" data-label="'
    +esc(j.kind+" "+(j.ws_label||j.tag)+" on "+j.target)+'"'
    +' title="Stop this job on '+esc(j.target)+' (queued as a portal action)">\u25a0 stop</button>';
}
function vmFlashProgressBtn(j){
  if(j.kind!=="flash") return "";
  return '<button class="vm-flash-open" data-id="'+esc(j.id)+'" title="Open the flash progress window (per-OAM state, phases, result)">'
    +'\u26a1 progress</button>';
}
async function vmCancel(id,label,pilot){
  const note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to stop a job"; return; }
  if(!confirm(pilot
    ? "Stop "+label+"? Its whole process group gets SIGTERM"
      +(id.startsWith("pj:B:")?" on the BMC":" on this workstation")
      +"; the pid is verified to still be this job first. Anything it was doing to a machine stops mid-way."
    : "Stop "+label+"? The process group is terminated on the machine; "
      +"containers it started may need manual cleanup.")) return;
  note.textContent="stopping "+label+"\u2026";
  try{
    const r=await fetch("/api/vm-cancel",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({id})});
    const j=await r.json();
    if(!r.ok||!j.job) throw new Error(j.error||"cancel failed");
    const done=await pollAlign(j.job,"Stopping "+label+"\u2026");
    const rv=await fetch("/api/vm-jobs",{cache:"no-store"});
    if(rv.ok){ vmAdoptPayload(await rv.json()); renderVmlog(); buildSections(); }
    note.textContent=(done&&done.message)||"cancel finished";
  }catch(e){
    note.textContent="Stop failed: "+e.message;
  }
}
// The Log cell. The remote keeps ONE log per (workspace, kind), so "a log
// exists" never implies "this run's log exists": `has_log` is now server-side
// provenance (the stored copy's pid matches this dispatch). A job that still
// owns its slot is tailed live; an older run can only be opened if its output
// was mirrored before a successor overwrote it.
function vmLogLink(j){
  const live=j.status==="running"&&j.owns_slot!==false;
  // Openable when this run's output is still reachable: mirrored here with
  // matching provenance, or still the slot's current log on the target.
  // Runs dispatched since mctl archives each log (runs/<kind>-<stamp>-<pid>.log)
  // can still be found on the target after a successor took the slot.
  const canOpen=j.has_log||j.owns_slot!==false||!!j.pid;
  const meta=(j.lines?j.lines+" ln":"")
    +(j.errors?' <b style="color:'+PBI.red+'">'+j.errors+'\u2715</b>':"");
  if(!live&&!canOpen){
    const lost=j.owns_slot===false
      ? "A later run in the same workspace overwrote "+j.kind+".log on the target, and "
        +"this run's output was never mirrored here"
        +(j.log_pid?" (the stored copy belongs to pid "+j.log_pid+")":"")+"."
      : "No copy of this run held. Hit Sync logs \u2014 the target keeps only the newest "
        +"log per workspace and overwrites it on the next run.";
    return '<span class="muted" title="'+esc(lost)+'">'+(meta||"\u2014")+'</span>';
  }
  // Not yet probed but still the slot's owner: the remote log IS this run's.
  const what=vmIsPilot(j)
    ? (j.source==="pilot-bmc"
        ? (live?"Tail this bmcjob\u2019s log live on the BMC of ":"Open this bmcjob\u2019s log on the BMC of ")+j.target+" (mctl bmc)"
        : (live?"Tail this job\u2019s log live":"Open this job\u2019s log")+" from ~/.jobs on this workstation")
    : live?"Open a terminal tailing this log live on "+j.target
    :(j.has_log?"Open this run\u2019s stored log in a terminal pager ("+Math.round((j.log_bytes||0)/1024)+" KB"
        +(j.log_at?", mirrored "+j.log_at:"")+")"
      :(j.owns_slot===false?"Look up this run\u2019s archived log on "+j.target
        :"Open this run\u2019s log on "+j.target+" in a terminal pager"));
  return '<button class="vm-log'+(live?" live":"")+'" data-target="'+esc(j.target)+'"'
    +' data-tag="'+esc(j.tag)+'" data-kind="'+esc(j.kind)+'" data-live="'+(live?1:0)+'"'
    +' data-id="'+esc(j.id)+'"'
    +' title="'+esc(what)+'">'
    +(live?'<span class="spin">\u21bb</span> tail':'\u2317 open')+'</button>'
    +(j.id&&SERVED?termMoreBtn({kind:"log",job:j.id},"log-"+j.id,"this log"):"")
    +(meta?'<span class="vm-logmeta">'+meta+'</span>':"");
}

// --- log + terminal windows ----------------------------------------------
// Logs open in a terminal window that runs `tail` on the machine itself
// (tail -F while the run is live, the last lines of a finished or archived
// run), streamed over the portal's websocket.
// Nothing is downloaded or polled; closing the window ends the ssh session.
function termUrl(params){
  return "/term?"+new URLSearchParams(params).toString();
}
// Where a terminal opens: "wt" = a real Windows Terminal window on this PC
// (POST /api/term/launch), "popup" = the browser pop-up. No `how` follows
// Settings \u203a Terminals \u203a Default launcher; every button's \u25be offers both.
function termSettings(){ return ((SETTINGS||{}).settings||{}).terminals||{}; }
function termDefaultHow(){ return termSettings().launcher==="browser"?"popup":"wt"; }
function termPopup(params,name){
  const w=window.open(termUrl(params),name||"","popup=yes,width=1100,height=700");
  if(!w) alert("The browser blocked the terminal window \u2014 allow pop-ups for this page.");
  return w;
}
async function termLaunchWt(panes,layout){
  const r=await fetch("/api/term/launch",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({panes,layout:layout||"grid"})});
  const data=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(data.error||("HTTP "+r.status));
  return data;
}
function termOpen(params,name,how){
  if(!SERVED){ alert("Serve the portal to open a terminal"); return null; }
  if(params.kind==="workspace"){
    const workspace=wsRoster().find(s=>s.id===params.workspace);
    if(!workspace){ alert("Workspace is no longer tracked; refresh the roster."); return null; }
    if(workspace.purpose==="read-only"){
      if(!confirm("This is a Read-only reference workspace. The terminal is not sandboxed.\n\n"
        +"Do not modify files, push, build, test, or mirror from it.")) return null;
      params={...params,read_only_confirmed:true};
    }
  }
  how=how||termDefaultHow();
  if(how!=="wt") return termPopup(params,name);
  termLaunchWt([params]).catch(error=>{
    notifyCard({seq:Date.now(),title:"Windows Terminal did not open",
      body:error.message+" \u2014 opening the browser pop-up instead.",tone:"bad"});
    termPopup(params,name);
  });
  return null;
}
function termMenu(anchor){
  let params; try{ params=JSON.parse(anchor.dataset.term); }catch(_){ return; }
  const name=anchor.dataset.name, def=termDefaultHow();
  menuOpen(anchor,[["wt","\u29c9 Windows Terminal window"],["popup","\u2610 Browser pop-up"]]
    .map(([how,lbl])=>'<button type="button" role="menuitem" data-how="'+how+'">'+lbl
      +(how===def?' <small>(default)</small>':"")+'</button>').join(""),
    b=>{ anchor.focus(); termOpen(params,name,b.dataset.how); });
}
document.addEventListener("click",e=>{
  const b=e.target.closest&&e.target.closest(".term-more");
  if(b&&!b.disabled){ e.preventDefault(); e.stopPropagation(); termMenu(b); }
});
// A pop-up menu under ``anchor`` (above it when there is no room below). It lives in
// <body> so no table or card clips it. ``html`` holds the items: buttons, handed to
// ``pick`` when chosen, and links. Closes on a choice, Escape, Tab, a click outside
// or a second click on the anchor.
let menuClose=null;
function menuOpen(anchor,html,pick,cls=""){
  if(menuClose) menuClose();
  const menu=document.createElement("div");
  menu.className="term-menu"+(cls?" "+cls:""); menu.setAttribute("role","menu");
  menu.innerHTML=html;
  document.body.appendChild(menu);
  const r=anchor.getBoundingClientRect(), h=menu.offsetHeight;
  menu.style.left=(Math.max(8,Math.min(window.innerWidth-menu.offsetWidth-8,r.left))+window.scrollX)+"px";
  menu.style.top=((r.bottom+2+h>window.innerHeight&&r.top-2-h>0?r.top-2-h:r.bottom+2)+window.scrollY)+"px";
  anchor.setAttribute("aria-expanded","true");
  const close=refocus=>{
    menu.remove(); document.removeEventListener("click",outside,true);
    anchor.setAttribute("aria-expanded","false");
    if(menuClose===close) menuClose=null;
    if(refocus) anchor.focus();
  };
  const outside=e=>{
    if(menu.contains(e.target)) return;
    if(anchor.contains(e.target)){ e.preventDefault(); e.stopPropagation(); }
    close();
  };
  menuClose=close;
  setTimeout(()=>document.addEventListener("click",outside,true),0);
  const items=()=>[...menu.querySelectorAll("button:not(:disabled),a")];
  menu.addEventListener("keydown",e=>{
    const list=items(), i=list.indexOf(document.activeElement);
    if(e.key==="Escape"){ e.preventDefault(); close(true); }
    else if(e.key==="Tab") close();
    else if((e.key==="ArrowDown"||e.key==="ArrowUp")&&list.length){ e.preventDefault();
      list[(i+(e.key==="ArrowDown"?1:list.length-1)+(i<0&&e.key==="ArrowUp"?1:0))%list.length].focus(); }
  });
  menu.addEventListener("click",e=>{
    const item=e.target.closest("button,a");
    if(!item||!menu.contains(item)) return;
    close();
    if(item.tagName==="BUTTON") pick(item);
  });
  (items()[0]||anchor).focus();
}
// ---- Multi-pane console (Machines › ⊞ Console) ---------------------------
// Panes: {kind:"shell",target,session} | {kind:"bmc",target} | {kind:"uart",target,console}.
// Opens as Windows Terminal split panes (POST /api/term/launch; broadcast with
// WT's own Ctrl+Shift+B) or as the browser grid at /console with Shared input.
const TERM_MAX_PANES=16;
function termPaneLabel(p){
  if(p.kind==="shell") return p.target+(p.session&&p.session!=="portal"?" #"+p.session.replace(/^portal-/,""):"");
  if(p.kind==="bmc") return p.target+" BMC";
  return p.target+" "+(p.label||p.console);
}
function termPresets(){ const p=termSettings().presets; return Array.isArray(p)?p:[]; }
async function termSavePresets(presets){
  const r=await fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({revision:SETTINGS.revision,settings:{terminals:{presets}}})});
  const data=await r.json().catch(()=>({}));
  if(!r.ok){ if(r.status===409) await loadSettings(); throw new Error(data.error||("HTTP "+r.status)); }
  SETTINGS={settings:data.settings,defaults:data.defaults,revision:data.revision,limits:data.limits,
    group_limits:data.group_limits,status:data.status};
  BOOT.settings=SETTINGS;
}
function consoleBrowserOpen(panes,layout,title){
  const q=encodeURIComponent(JSON.stringify({panes,layout,title:title||""}));
  const w=window.open("/console?c="+q,"","popup=yes,width=1500,height=950");
  if(!w) alert("The browser blocked the console window \u2014 allow pop-ups for this page.");
  return w;
}
async function consoleOpen(panes,layout,how,title){
  if(how!=="wt") return consoleBrowserOpen(panes,layout,title);
  try{ await termLaunchWt(panes,layout); }
  catch(error){
    notifyCard({seq:Date.now(),title:"Windows Terminal did not open",
      body:error.message+" \u2014 opening the browser console instead.",tone:"bad"});
    consoleBrowserOpen(panes,layout,title);
  }
}
async function consoleSettingsReady(){ if(!(SETTINGS&&SETTINGS.settings&&SETTINGS.settings.terminals)) await loadSettings(); }
async function consoleDialog(){
  if(!SERVED){ alert("Serve the portal to open a console"); return; }
  await consoleSettingsReady();
  const targets=(VMLOG.terminal_targets||[]).slice().sort();
  const bmcs={}; (VMLOG.target_state||[]).forEach(t=>{ if(t.bmc) bmcs[t.name]=t.bmc; });
  const previousFocus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="ws-modal con-dialog";
  dialog.setAttribute("aria-labelledby","con-title");
  const uart={};          // target -> {consoles, hint, error, loading}
  const sel={};           // target -> {shells:n, bmc:bool, uart:Set(id)}
  targets.forEach(t=>sel[t]={shells:0,bmc:false,uart:new Set()});
  let layout="grid", how=termDefaultHow(), busy=false;
  dialog.innerHTML='<form><h3 id="con-title">\u229e Multi-pane console</h3>'
    +'<div class="con-body"></div>'
    +'<div class="ws-modal-act"><span class="ws-modal-msg" role="status" aria-live="polite"></span>'
    +'<button type="button" class="ws-modal-cancel">Cancel</button>'
    +'<button type="submit" class="primary">Open</button></div></form>';
  document.body.appendChild(dialog);
  const form=dialog.querySelector("form"), body=dialog.querySelector(".con-body"),
        msg=dialog.querySelector(".ws-modal-msg"), submit=form.querySelector('[type="submit"]');
  const close=()=>{ if(!busy) dialog.close(); };
  dialog.addEventListener("close",()=>{ dialog.remove(); previousFocus?.focus(); });
  dialog.addEventListener("keydown",e=>{ e.stopPropagation(); if(e.key==="Escape"){ e.preventDefault(); close(); } });
  dialog.querySelector(".ws-modal-cancel").addEventListener("click",close);
  const panes=()=>{
    const out=[];
    targets.forEach(t=>{ const s=sel[t];
      for(let i=1;i<=s.shells;i++) out.push({kind:"shell",target:t,session:i===1?"portal":"portal-"+i});
      if(s.bmc) out.push({kind:"bmc",target:t});
      ((uart[t]||{}).consoles||[]).forEach(c=>{ if(s.uart.has(c.id)) out.push({kind:"uart",target:t,console:c.id,label:c.label}); });
    });
    return out;
  };
  function draw(){
    const ps=termPresets(), list=panes();
    body.innerHTML=(ps.length?'<label class="con-row"><span class="set-lbl">Preset</span><select name="preset">'
        +'<option value="">\u2014 choose \u2014</option>'+ps.map(p=>'<option>'+esc(p.name)+'</option>').join("")
        +'</select><small>fills in the panes, layout below</small></label>':"")
      +'<table class="con-tbl" data-table-key="console-machines"><thead><tr><th scope="col">Machine</th><th scope="col" title="tmux sessions portal, portal-2\u2026">Shells</th>'
      +'<th scope="col">BMC</th><th scope="col">UART consoles</th></tr></thead><tbody>'
      +targets.map(t=>{ const s=sel[t], u=uart[t];
        const ucell=!u?'<button type="button" class="btn" data-uart="'+esc(t)+'">List\u2026</button>'
          :u.loading?'<span class="ro-note">reading\u2026</span>'
          :u.error?'<span class="vm-t-err" title="'+esc(u.error)+'">\u26a0 '+esc(u.error.slice(0,60))+'</span>'
          :!u.consoles.length?'<span class="ro-note" title="'+esc(u.hint)+'">none registered</span>'
          :u.consoles.map(c=>'<label class="chip"><input type="checkbox" data-uc="'+esc(t)+'" value="'+esc(c.id)+'"'
            +(s.uart.has(c.id)?" checked":"")+'> '+esc(c.label)+'</label>').join(" ");
        return '<tr><th scope="row">'+esc(t)+'</th>'
          +'<td><input type="number" min="0" max="4" step="1" value="'+s.shells+'" data-sh="'+esc(t)+'" aria-label="Shell panes on '+esc(t)+'"></td>'
          +'<td>'+(bmcs[t]?'<input type="checkbox" data-bmc="'+esc(t)+'"'+(s.bmc?" checked":"")+' aria-label="BMC of '+esc(t)+'" title="'+esc(bmcs[t])+'">':'\u2014')+'</td>'
          +'<td>'+ucell+'</td></tr>';
      }).join("")+'</tbody></table>'
      +'<div class="con-row"><span class="set-lbl">Layout</span>'
      +["grid","rows","columns"].map(l=>'<label class="chip"><input type="radio" name="layout" value="'+l+'"'+(l===layout?" checked":"")+'> '+l+'</label>').join(" ")+'</div>'
      +'<div class="con-row"><span class="set-lbl">Open in</span>'
      +'<label class="chip"><input type="radio" name="how" value="wt"'+(how==="wt"?" checked":"")+'> \u29c9 Windows Terminal (split panes; Ctrl+Shift+B broadcasts)</label> '
      +'<label class="chip"><input type="radio" name="how" value="popup"'+(how!=="wt"?" checked":"")+'> \u2610 Browser grid (Shared input)</label></div>'
      +'<div class="con-row"><span class="set-lbl">Save as preset</span><input type="text" name="pname" maxlength="40" placeholder="e.g. srv12 OAMs">'
      +'<button type="button" class="btn" data-psave>Save preset</button></div>'
      +'<p class="ro-note">'+list.length+' pane(s)'+(list.length>TERM_MAX_PANES?' \u2014 at most '+TERM_MAX_PANES:"")
      +(list.some(p=>p.kind==="uart")?' \u00b7 UART input reaches the device; shared input starts off for UART panes':"")+'</p>';
    submit.disabled=!list.length||list.length>TERM_MAX_PANES;
    body.querySelectorAll("[data-sh]").forEach(i=>i.addEventListener("change",()=>{
      sel[i.dataset.sh].shells=Math.max(0,Math.min(4,parseInt(i.value,10)||0)); draw(); }));
    body.querySelectorAll("[data-bmc]").forEach(i=>i.addEventListener("change",()=>{ sel[i.dataset.bmc].bmc=i.checked; draw(); }));
    body.querySelectorAll("[data-uc]").forEach(i=>i.addEventListener("change",()=>{
      const u=sel[i.dataset.uc].uart; i.checked?u.add(i.value):u.delete(i.value); draw(); }));
    body.querySelectorAll('[name="layout"]').forEach(i=>i.addEventListener("change",()=>{ layout=i.value; }));
    body.querySelectorAll('[name="how"]').forEach(i=>i.addEventListener("change",()=>{ how=i.value; }));
    body.querySelectorAll("[data-uart]").forEach(b=>b.addEventListener("click",()=>loadUart(b.dataset.uart)));
    const pre=body.querySelector('[name="preset"]');
    if(pre) pre.addEventListener("change",()=>applyPreset(ps.find(p=>p.name===pre.value)));
    body.querySelector("[data-psave]").addEventListener("click",savePreset);
  }
  async function loadUart(t,keep){
    uart[t]={loading:true}; draw();
    try{
      const r=await fetch("/api/term/uart?target="+encodeURIComponent(t));
      const data=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(data.error||("HTTP "+r.status));
      uart[t]={consoles:data.consoles||[],hint:data.hint||""};
    }catch(error){ uart[t]={error:error.message,consoles:[]}; }
    if(keep) keep.forEach(id=>{ if(uart[t].consoles.some(c=>c.id===id)) sel[t].uart.add(id); });
    draw();
  }
  function applyPreset(p){
    if(!p) return;
    targets.forEach(t=>sel[t]={shells:0,bmc:false,uart:new Set()});
    const want={}, missing=[];
    p.panes.forEach(x=>{
      if(!sel[x.target]){ missing.push(x.target); return; }
      if(x.kind==="shell") sel[x.target].shells=Math.min(4,sel[x.target].shells+1);
      else if(x.kind==="bmc") sel[x.target].bmc=!!bmcs[x.target];
      else (want[x.target]=want[x.target]||[]).push(x.console);
    });
    layout=p.layout||"grid";
    msg.textContent=missing.length?"Not registered any more: "+[...new Set(missing)].join(", "):"";
    draw();
    Object.entries(want).forEach(([t,ids])=>loadUart(t,ids));
  }
  async function savePreset(){
    const name=(body.querySelector('[name="pname"]').value||"").trim(), list=panes();
    if(!name||!list.length){ msg.textContent="Choose panes and a name first."; return; }
    const clean=list.map(({label,...p})=>p);
    try{
      await termSavePresets(termPresets().filter(p=>p.name!==name).concat([{name,layout,panes:clean}]));
      msg.textContent="Saved preset \u201c"+name+"\u201d."; draw();
    }catch(error){ msg.textContent="Save failed: "+error.message; }
  }
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    const list=panes(); if(!list.length) return;
    busy=true; submit.disabled=true; msg.textContent=how==="wt"?"Opening Windows Terminal\u2026":"";
    await consoleOpen(list,layout,how,"");
    busy=false; dialog.close();
  });
  draw();
  dialog.showModal();
}
function vmLogOpen(target,tag,kind,live,id){
  if(!id) return;
  termOpen({kind:"log",job:id},"log-"+id);
}
function vmTermOpen(target){
  termOpen({kind:"shell",target},"term-"+target);
}
// One ssh round trip per target plus an `octl vm list`. Dispatched as a
// background job and polled through the align banner: an unreachable target
// costs a 90 s ssh timeout, which used to outlive the browser's patience and
// leave the section frozen on stale data.
async function refreshVmlog(only){
  const btn=only?null:document.getElementById("vm-refresh");
  const note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to refresh"; return; }
  if(btn){ btn.disabled=true; btn.innerHTML='<span class="spin">\u21bb</span> Probing\u2026'; }
  document.querySelectorAll(".vm-trf").forEach(b=>{
    b.disabled=true; if(b.dataset.target===only) b.innerHTML='<span class="spin">\u21bb</span>';
  });
  note.textContent=only?("asking "+only+" for its job dirs\u2026")
                       :"asking VM and lab-machine targets for their job dirs\u2026";
  try{
    const r=await fetch("/api/vm-refresh",{method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(only?{target:only}:{})});
    const j=await r.json();
    if(!r.ok||!j.job) throw new Error(j.error||"refresh failed");
    const done=await pollAlign(j.job, only?("Probing "+only+"\u2026"):"Probing machine targets\u2026");
    if(done&&done.result){ vmAdoptPayload(done.result); renderVmlog(); buildSections(); }
    note.textContent=(done&&done.message)||"probe finished";
  }catch(e){
    note.textContent="Refresh failed: "+e.message;
  }finally{
    if(btn){ btn.disabled=false; btn.innerHTML="\u21bb Refresh status"; }
    document.querySelectorAll(".vm-trf").forEach(b=>{ b.disabled=false; b.innerHTML="\u21bb"; });
  }
}
// The toolbar button honours the target filter: picking a target in the
// dropdown and hitting Refresh asks only that machine, which is seconds rather
// than the minutes a fleet probe costs with an unreachable host in it.
document.getElementById("vm-refresh").addEventListener("click",()=>refreshVmlog(vmTarget||null));
// Mirror the remote job logs locally so an old one stays openable. The target
// keeps exactly one log per (workspace, kind) and clobbers it on the next run.
async function syncVmLogs(){
  const btn=document.getElementById("vm-sync"), note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to sync logs"; return; }
  const only=vmTarget||null;
  btn.disabled=true; btn.innerHTML='<span class="spin">\u21bb</span> Syncing\u2026';
  note.textContent="rsyncing job logs from "+(only||"every VM and lab-machine target")+"\u2026";
  try{
    const r=await fetch("/api/vm-sync",{method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(only?{target:only}:{})});
    const j=await r.json();
    if(!r.ok||(j.error&&!j.jobs)) throw new Error(j.error||"sync failed");
    vmAdoptPayload(j); renderVmlog();
    note.textContent=(j.logs_held||0)+" log(s) held locally"
      +(j.sync_error?" \u00b7 \u26a0 "+j.sync_error:"");
  }catch(e){
    note.textContent="Log sync failed: "+e.message;
  }finally{
    btn.disabled=false; btn.innerHTML="\u2193 Sync logs";
  }
}
document.getElementById("vm-sync").addEventListener("click",syncVmLogs);
// Power state only — `octl vm list`, without the per-target ssh probe.
async function checkVms(){
  const btn=document.getElementById("vm-vms"), note=document.getElementById("vm-refresh-note");
  if(!SERVED){ note.textContent="Serve the portal to query octl"; return; }
  btn.disabled=true; btn.innerHTML='<span class="spin">\u21bb</span> Checking\u2026';
  note.textContent="octl vm list\u2026 (revalidates SSO, takes a moment)";
  try{
    const r=await fetch("/api/vm-machines",{method:"POST"});
    const j=await r.json();
    if(!r.ok||(j.error&&!j.machines)) throw new Error(j.error||"check failed");
    vmAdoptPayload(j); renderVmlog();
    const ms=j.machines||[], up=ms.filter(m=>m.state==="running").length;
    note.textContent=ms.length+" instance(s) \u00b7 "+up+" running \u00b7 "+esc(j.machines_checked||"");
  }catch(e){
    note.textContent="VM check failed: "+e.message;
  }finally{
    btn.disabled=false; btn.innerHTML="\u260d Check VM status";
  }
}
document.getElementById("vm-vms").addEventListener("click",checkVms);
document.getElementById("vm-console")?.addEventListener("click",()=>consoleDialog());
document.getElementById("vm-add")?.addEventListener("click",()=>vmAddDialog());
document.getElementById("vm-target").addEventListener("change",e=>{
  vmTargets=msVals(e.target);
  // Only a registered target scopes Refresh; "(unattributed)" pilot jobs are not one.
  vmTarget=vmTargets.length===1&&(VMLOG.targets||[]).includes(vmTargets[0])?vmTargets[0]:"";
  renderVmlog();
});
document.getElementById("vm-source").addEventListener("change",e=>{
  vmSources=msVals(e.target); renderVmlog();
});
document.getElementById("vm-livefirst").addEventListener("change",renderVmlog);
document.getElementById("vm-openonly").addEventListener("change",renderVmlog);

const RAG_COLOR={red:PBI.red, orange:PBI.orange, yellow:PBI.gold, green:PBI.green};
const RAID_TYPES=[["risk","Risk"],["assumption","Assumption"],["issue","Issue"],["dependency","Dependency"]];
let raidOpenRow=null;

function raidRows(){
  const openOnly=document.getElementById("raid-openonly").checked;
  return (RAID.rows||[]).filter(r=>!openOnly||!r.closed);
}

// ============================================================================
// Automations — portal-owned scheduled jobs (AI prompts via ai-run, shell
// commands) and their run history. Definitions and runs come from
// /api/automations; the host's cron tick launches due runs, so the page only
// polls while a run is live. Everything here is read-only over file://.
// ============================================================================
let auWired=false, auPollTimer=null, auOpenRun=null;
const AU_STATUS_TITLE={running:"still executing (detached on this host)",
  passed:"finished with rc=0", failed:"finished with a non-zero rc",
  cancelled:"stopped from the portal or timed out (rc=130)",
  died:"process vanished without an exit code"};
function auElapsed(s){
  s=Math.max(0,Math.round(s||0));
  if(s<60) return s+"s";
  if(s<3600) return Math.floor(s/60)+"m "+(s%60)+"s";
  return Math.floor(s/3600)+"h "+Math.floor(s%3600/60)+"m";
}
function auRow(a){
  const last=a.last_run, c=last?(VM_STATUS_COLOR[last.status]||PBI.grey):PBI.grey;
  const what=a.kind==="ai"?("ai-run · "+a.mode+(a.model?" · "+a.model:"")):a.command;
  return '<tr class="task'+(a.running?" on":"")+(a.enabled?"":" au-off")+'" data-id="'+esc(a.id)+'">'
    +'<td><b>'+esc(a.name)+'</b><span class="au-sub" title="'+esc(a.prompt_preview||"")+'">'+esc(what)+'</span>'
      +'<span class="au-sub" title="working directory">'+esc(a.workdir)+'</span></td>'
    +'<td>'+esc(a.kind)+'</td>'
    +'<td title="'+esc(a.schedule)+'">'+esc(a.schedule_text)
      +(a.enabled?"":' <span class="vm-st unknown">off</span>')+'</td>'
    +'<td>'+(a.enabled&&a.next_run?esc(formatPortalDate(a.next_run)):'<span class="muted">—</span>')+'</td>'
    +'<td>'+(last?'<span class="vm-st '+esc(last.status)+'" style="--sk:'+c+'" title="'+esc(AU_STATUS_TITLE[last.status]||"")+'">'
        +esc(last.status)+(last.rc===null||last.rc===undefined?"":" rc="+last.rc)+'</span>'
        +'<span class="au-sub">'+esc(formatPortalDate(last.started))+'</span>'
      :'<span class="muted">never</span>')+'</td>'
    +'<td class="au-act">'
      +'<button class="ci-btn au-run" data-id="'+esc(a.id)+'"'+(a.running||!SERVED?" disabled":"")
        +' title="Start a run now, outside the schedule">&#9654; Run now</button>'
      +'<button class="ci-btn au-toggle" data-id="'+esc(a.id)+'"'+(SERVED?"":" disabled")+'>'+(a.enabled?"Disable":"Enable")+'</button>'
      +'<button class="ci-btn au-edit" data-id="'+esc(a.id)+'"'+(SERVED?"":" disabled")+'>Edit</button>'
      +(a.running&&last?'<button class="ci-btn au-stop" data-run="'+esc(last.id)+'" title="Stop the running run">&#9632; Stop</button>':"")
    +'</td></tr>';
}
function auRunRow(r){
  const c=VM_STATUS_COLOR[r.status]||PBI.grey, open=auOpenRun===r.id;
  return '<tr class="task'+(r.status==="running"?" on":"")+'" data-run="'+esc(r.id)+'">'
    +'<td><b>'+esc(r.name)+'</b><span class="au-sub">'+esc(r.id)+'</span></td>'
    +'<td>'+esc(r.trigger)+'</td>'
    +'<td>'+esc(formatPortalDate(r.started))+'</td>'
    +'<td>'+esc(auElapsed(r.duration_s))+'</td>'
    +'<td><span class="vm-st '+esc(r.status)+'" style="--sk:'+c+'" title="'+esc((AU_STATUS_TITLE[r.status]||"")+(r.note?" — "+r.note:""))+'">'
      +esc(r.status)+(r.rc===null||r.rc===undefined?"":" rc="+r.rc)+'</span></td>'
    +'<td><button class="ci-btn au-log" data-run="'+esc(r.id)+'"'+(SERVED?"":" disabled")+'>'+(open?"Hide":"Output")+'</button>'
      +(r.status==="running"&&SERVED?' <button class="ci-btn au-stop" data-run="'+esc(r.id)+'">&#9632; Stop</button>':"")
      +(r.kind==="ai"&&r.record?'<span class="au-sub" title="ai-run record under ~/.ai-run">ai-run '+esc(r.record)+'</span>':"")
    +'</td></tr>'
    +(open?'<tr class="detail au-detail" data-for="'+esc(r.id)+'"><td colspan="6"><div class="au-out" id="au-out-'+esc(r.id)+'">loading…</div></td></tr>':"");
}
function renderAutomations(){
  const sec=document.getElementById("sec-automations");
  if(!sec) return;
  auWire();
  const autos=AUTOMATIONS.automations||[], runs=AUTOMATIONS.runs||[];
  const running=runs.filter(r=>r.status==="running").length;
  const notes=[];
  if(AUTOMATIONS.error) notes.push(esc(AUTOMATIONS.error));
  if(AUTOMATIONS.enabled===false) notes.push("scheduling is off in Settings &gt; Automations; Run now still works");
  if(SERVED&&AUTOMATIONS.cron_installed===false) notes.push("cron tick not installed on the host: python3 team-portal/automations.py install-cron");
  if(SERVED&&AUTOMATIONS.ai_run===false) notes.push("ai-run is missing on the host: AI automations cannot start");
  document.getElementById("automations-asof").innerHTML=
    (AUTOMATIONS.now?"as of "+esc(formatPortalDate(AUTOMATIONS.now))+(AUTOMATIONS.tz?" "+esc(AUTOMATIONS.tz):""):"")
    +(autos.length?" · "+autos.filter(a=>a.enabled).length+" of "+autos.length+" enabled":"")
    +(SERVED?"":" · serve the portal to edit")
    +notes.map(n=>' <span class="stale-note">'+n+'</span>').join("");
  const kind=document.getElementById("au-kind").value, enOnly=document.getElementById("au-enabled-only").checked;
  const dayAgo=Date.now()/1000-86400;
  const last24=runs.filter(r=>r.started_ts>dayAgo), failed24=last24.filter(r=>r.status==="failed"||r.status==="died").length;
  const next=autos.filter(a=>a.enabled&&a.next_run).map(a=>a.next_run).sort()[0];
  const nextOf=next?(autos.find(a=>a.next_run===next)||{}).name||"":"";
  document.getElementById("au-kpis").innerHTML=[
    kpi({c:PBI.blue,label:"Automations",n:autos.length,sub:autos.filter(a=>a.enabled).length+" enabled"}),
    kpi({c:running?PBI.green:PBI.grey,label:"Running now",n:running,sub:running?"polling every 8 s":"idle"}),
    kpi({c:failed24?PBI.red:PBI.grey,label:"Failed (24h)",n:failed24,sub:last24.length+" runs in 24h"}),
    kpi({c:PBI.orange,label:"Next run",n:next?esc(formatPortalDate(next)):"—",sub:esc(nextOf||"nothing scheduled")})
  ].join("");
  const rows=autos.filter(a=>(!kind||a.kind===kind)&&(!enOnly||a.enabled));
  document.getElementById("au-body").innerHTML=rows.length?rows.map(auRow).join("")
    :'<tr><td colspan="6"><div class="empty">'+(autos.length?"No automation matches the filter."
      :"No automations yet. Add one to schedule an AI prompt or a shell command on this host.")+'</div></td></tr>';
  const rrows=runs.filter(r=>!kind||r.kind===kind);
  document.getElementById("au-runs-body").innerHTML=rrows.length?rrows.map(auRunRow).join("")
    :'<tr><td colspan="6"><div class="empty">No runs yet.</div></td></tr>';
  applyTableStandards(sec);
  auPollSync(running>0);
}
function auWire(){
  if(auWired) return;
  auWired=true;
  document.getElementById("au-kind").addEventListener("change",renderAutomations);
  document.getElementById("au-enabled-only").addEventListener("change",renderAutomations);
  document.getElementById("au-new").addEventListener("click",()=>auDialog(null));
  document.getElementById("au-refresh").addEventListener("click",()=>auReload());
  document.getElementById("sec-automations").addEventListener("click",async e=>{
    const b=e.target.closest("button");
    if(!b||b.disabled) return;
    const autos=AUTOMATIONS.automations||[];
    try{
      if(b.classList.contains("au-run")) await auPost({action:"run",id:b.dataset.id});
      else if(b.classList.contains("au-toggle")){
        const a=autos.find(x=>x.id===b.dataset.id);
        await auPost({action:a&&a.enabled?"disable":"enable",id:b.dataset.id});
      }
      else if(b.classList.contains("au-edit")) auDialog(autos.find(x=>x.id===b.dataset.id)||null);
      else if(b.classList.contains("au-stop")){
        if(confirm("Stop this run? The agent or command is interrupted and the run is marked cancelled.")) await auPost({action:"stop",run_id:b.dataset.run});
      }
      else if(b.classList.contains("au-log")){
        auOpenRun=auOpenRun===b.dataset.run?null:b.dataset.run;
        renderAutomations();
        if(auOpenRun) auLoadOutput(auOpenRun);
      }
    }catch(err){ document.getElementById("au-note").textContent=err.message; }
  });
}
async function auPost(body){
  const j=await postJson("/api/automations",body);
  if(j.payload){ AUTOMATIONS=j.payload; renderAutomations(); buildSections(); }
  document.getElementById("au-note").textContent=j.message||"";
  if(auOpenRun) auLoadOutput(auOpenRun);
  return j;
}
async function auReload(){
  if(!SERVED) return;
  try{
    AUTOMATIONS=await portalJson("/api/automations");
    renderAutomations(); buildSections();
    if(auOpenRun) auLoadOutput(auOpenRun);
  }catch(e){ document.getElementById("au-note").textContent=e.message; }
}
async function auLoadOutput(id){
  const box=document.getElementById("au-out-"+id);
  if(!box) return;
  try{
    const r=await fetch("/api/automations/log",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({run_id:id,lines:200})});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||"no output");
    box.innerHTML=(j.report?'<h4>report.md</h4><pre class="au-pre">'+esc(j.report)+'</pre>':"")
      +(j.blocked?'<h4>BLOCKED.md</h4><pre class="au-pre au-blocked">'+esc(j.blocked)+'</pre>':"")
      +'<h4>log <span class="muted">'+esc(j.log_path||"")+'</span></h4><pre class="au-pre">'+esc(j.log||"(empty)")+'</pre>';
  }catch(e){ box.textContent=e.message; }
}
function auPollSync(active){
  const sec=document.getElementById("sec-automations");
  const want=active&&SERVED&&sec&&sec.style.display!=="none";
  if(want&&!auPollTimer) auPollTimer=setInterval(auReload,8000);
  if(!want&&auPollTimer){ clearInterval(auPollTimer); auPollTimer=null; }
}
// One dialog for create and edit. Kind switches which fields are shown; the
// server validates everything again (cron syntax, workdir, modes, timeouts).
function auDialog(a){
  if(!SERVED){ document.getElementById("au-note").textContent="Serve the portal to edit automations"; return; }
  const edit=!!a;
  a=a||{name:"",kind:"ai",schedule:"0 9 * * *",workdir:"~",prompt:"",command:"",mode:"dontAsk",
        model:"",timeout_s:3600,notes:"",enabled:true};
  const previousFocus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="ws-modal au-dialog";
  dialog.setAttribute("aria-labelledby","au-dlg-title");
  const opt=(v,cur,l)=>'<option value="'+esc(v)+'"'+(v===cur?" selected":"")+'>'+esc(l||v)+'</option>';
  dialog.innerHTML='<form><h3 id="au-dlg-title">'+(edit?"Edit automation · "+esc(a.name):"New automation")+'</h3>'
    +'<p class="ro-note">Runs detached on this host when the cron tick finds it due (five-field cron, host local time; "manual" = Run now only).'
    +' AI runs go through ai-run: headless Claude Code with a scrubbed environment and a mandatory report.md. Shell runs log under the portal state directory.</p>'
    +'<div class="ws-modal-row"><label>Name<input name="name" required maxlength="64" value="'+esc(a.name)+'" pattern="[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,63}"></label>'
    +'<label>Kind<select name="kind">'+opt("ai",a.kind,"AI prompt (Claude via ai-run)")+opt("shell",a.kind,"Shell command")+'</select></label></div>'
    +'<div class="ws-modal-row"><label>Schedule <span class="opt">cron, local time, or manual</span><input name="schedule" required value="'+esc(a.schedule)+'" placeholder="0 9 * * *"></label>'
    +'<label>Timeout (seconds)<input name="timeout_s" type="number" min="60" max="86400" value="'+esc(String(a.timeout_s))+'"></label></div>'
    +'<label>Working directory<input name="workdir" required value="'+esc(a.workdir)+'" placeholder="~/projects/iridium/main/fw"></label>'
    +'<label class="au-f-ai">Prompt<textarea name="prompt" rows="9" placeholder="What the agent should do, acceptance criteria, and what it must NOT do (push, flash, delete)">'+esc(a.prompt)+'</textarea></label>'
    +'<div class="ws-modal-row au-f-ai"><label>Permission mode<select name="mode">'
      +["dontAsk","acceptEdits","auto","bypassPermissions","plan"].map(m=>opt(m,a.mode)).join("")+'</select></label>'
    +'<label>Model <span class="opt">empty = default</span><input name="model" value="'+esc(a.model)+'" pattern="[a-z0-9][a-z0-9._-]{0,63}" placeholder="sonnet"></label></div>'
    +'<label class="au-f-shell">Command <span class="opt">run with bash -lc</span><textarea name="command" rows="4" placeholder="git -C ~/.copilot status --short">'+esc(a.command)+'</textarea></label>'
    +'<label>Notes<input name="notes" value="'+esc(a.notes||"")+'" maxlength="200"></label>'
    +'<div class="ws-modal-act">'+(edit?'<button type="button" class="btn danger au-delete" title="Remove the definition; run history stays until retention prunes it">Delete</button>':"")
    +'<span class="ws-modal-msg" role="status"></span><button type="button" class="ws-modal-cancel">Cancel</button>'
    +'<button type="submit" class="primary">'+(edit?"Save":"Create")+'</button></div></form>';
  document.body.appendChild(dialog);
  const form=dialog.querySelector("form"), msg=dialog.querySelector(".ws-modal-msg");
  const syncKind=()=>{
    const k=form.elements.namedItem("kind").value;
    dialog.querySelectorAll(".au-f-ai").forEach(x=>{ x.style.display=k==="ai"?"":"none"; });
    dialog.querySelectorAll(".au-f-shell").forEach(x=>{ x.style.display=k==="shell"?"":"none"; });
  };
  form.elements.namedItem("kind").addEventListener("change",syncKind);
  syncKind();
  let saving=false;
  const close=()=>{ if(!saving) dialog.close(); };
  dialog.addEventListener("close",()=>{ dialog.remove(); previousFocus?.focus(); });
  dialog.addEventListener("cancel",e=>{ if(saving) e.preventDefault(); });
  dialog.addEventListener("keydown",e=>{
    e.stopPropagation();
    if(e.key==="Escape"){ e.preventDefault(); close(); }
  });
  dialog.querySelector(".ws-modal-cancel").addEventListener("click",close);
  const del=dialog.querySelector(".au-delete");
  if(del) del.addEventListener("click",async()=>{
    if(saving||!confirm("Delete automation "+a.name+"? Its run history is kept until retention prunes it.")) return;
    saving=true;
    try{ await auPost({action:"delete",id:a.id}); saving=false; close(); }
    catch(err){ msg.textContent=err.message; }
    finally{ saving=false; }
  });
  form.addEventListener("submit",async e=>{
    e.preventDefault();
    if(saving) return;
    const get=n=>form.elements.namedItem(n).value;
    const data={name:get("name").trim(),kind:get("kind"),schedule:get("schedule").trim()||"manual",
      workdir:get("workdir").trim(),prompt:get("prompt"),command:get("command"),mode:get("mode"),
      model:get("model").trim(),timeout_s:Number(get("timeout_s")),notes:get("notes").trim()};
    const button=form.querySelector('[type="submit"]');
    saving=true; button.disabled=true;
    try{ await auPost(edit?{action:"update",id:a.id,data}:{action:"create",data}); saving=false; close(); }
    catch(err){ msg.textContent=err.message; }
    finally{ saving=false; button.disabled=false; }
  });
  dialog.showModal();
}

function renderRaid(){ keepDrafts(drawRaid); }
function drawRaid(){
  const c=RAID.counts||{}, rows=raidRows(), today=isoDay(new Date());
  document.getElementById("raid-asof").innerHTML=
    "<b>"+(c.open||0)+"</b> open \u00b7 <b>"+(c.hot||0)+"</b> red / orange \u00b7 <b>"
    +(c.overdue||0)+"</b> overdue \u00b7 "+(c.closed||0)+" closed"
    +(RAID.error?' \u00b7 <span class="stale-note">'+esc(RAID.error)+"</span>":"")
    +(SERVED?"":' \u00b7 <span class="ro-note">serve the portal to edit</span>');

  const open=(RAID.rows||[]).filter(r=>!r.closed);
  const byRag=g=>open.filter(r=>r.rag===g).length;
  document.getElementById("raid-kpis").innerHTML=[
    kpi({c:PBI.red,    label:"Red",      n:byRag("red"),      sub:"act now"}),
    kpi({c:PBI.orange, label:"Orange",   n:byRag("orange"),   sub:"needs a plan"}),
    kpi({c:PBI.gold,   label:"Yellow",   n:byRag("yellow"),   sub:"watch"}),
    kpi({c:PBI.green,  label:"Green",    n:byRag("green"),    sub:"under control"}),
    kpi({c:PBI.violet, label:"Overdue",  n:c.overdue||0,      sub:"trigger date passed"}),
    kpi({c:PBI.grey,   label:"Closed",   n:c.closed||0,       sub:"resolved to date"}),
  ].join("");

  document.getElementById("raid-body").innerHTML = rows.length
    ? rows.map(r=>{
        const overdue=!r.closed && r.due && r.due<today;
        return '<tr class="raid-row" data-id="'+esc(r.id)+'">'
          +'<td><span class="rid">'+esc(r.id)+'</span></td>'
          +'<td class="ttl">'+esc(r.title||"\u2014")+'</td>'
          +'<td><span class="ragp" style="--rk:'+(RAG_COLOR[r.rag]||PBI.grey)+'">'+esc(r.rag||"\u2014")+'</span></td>'
          +'<td>'+r.score+'</td><td>'+esc(r.owner||"\u2014")+'</td>'
          +'<td'+(overdue?' class="od"':'')+'>'+esc(formatPortalDate(r.due))+'</td>'
          +'<td class="stt">'+esc(r.closed?"closed":(r.status||"open"))+'</td></tr>'
          +'<tr class="detail" data-for="'+esc(r.id)+'" style="display:none;"><td colspan="7"></td></tr>';
      }).join("")
    : '<tr><td colspan="7"><div class="empty">No RAID rows.</div></td></tr>';

  document.querySelectorAll("#raid-body tr.raid-row").forEach(tr=>
    tr.addEventListener("click",()=>toggleRaid(tr.dataset.id)));
  if(raidOpenRow && rows.some(r=>r.id===raidOpenRow)){ const id=raidOpenRow; raidOpenRow=null; toggleRaid(id); }
  applyTableStandards(document.getElementById("sec-raid"));
}

function toggleRaid(id){
  const det=document.querySelector('#raid-body tr.detail[data-for="'+id+'"]');
  if(!det) return;
  if(det.style.display!=="none"){ det.style.display="none"; raidOpenRow=null; return; }
  document.querySelectorAll("#raid-body tr.detail").forEach(d=>d.style.display="none");
  const r=(RAID.rows||[]).find(x=>x.id===id);
  det.firstElementChild.innerHTML=raidDetail(r);
  det.style.display="";
  raidOpenRow=id;
  wireRaidEditor(id);
}

function raidField(label,val){
  return val ? '<div class="rf"><span>'+esc(label)+'</span><p>'+esc(val)+'</p></div>' : "";
}

function raidDetail(r){
  const ro=!SERVED;
  // data-orig lets Save submit only what actually changed, so untouched fields
  // keep their original Markdown in the RAID domain store.
  const inp=(name,val,extra)=>'<input data-f="'+name+'" data-orig="'+esc(val||"")+'" value="'
    +esc(val||"")+'"'+(extra||"")+(ro?" disabled":"")+'>';
  const sel=(name,opts,cur)=>{
    const vals=opts.map(o=>Array.isArray(o)?o[0]:o);
    const hit=vals.find(v=>String(v).toLowerCase()===String(cur).toLowerCase());
    return '<select data-f="'+name+'" data-orig="'+esc(hit==null?"":hit)+'"'+(ro?" disabled":"")+'>'
      +opts.map(o=>{const[v,l]=Array.isArray(o)?o:[o,o];
        return '<option value="'+esc(v)+'"'+(String(cur).toLowerCase()===String(v).toLowerCase()?" selected":"")+'>'+esc(l)+'</option>';}).join("")+'</select>';
  };
  const num=n=>[1,2,3,4,5].map(v=>[v,String(v)]);
  return '<div class="raid-det">'
    +'<div class="rf-grid">'
      +raidField("Description",r.description)+raidField("Trigger",r.trigger)
      +raidField("Mitigation",r.mitigation)+raidField("Contingency",r.contingency)
      +raidField("External owner",r.external)+raidField("Link",r.link)
      +raidField("Status",r.status)
    +'</div>'
    +'<div class="raid-edit">'
      +'<div class="re-row">'
        +'<label>Title'+inp("title",r.title_raw!=null?r.title_raw:r.title)+'</label>'
      +'</div>'
      +'<div class="re-row">'
        +'<label>Type'+sel("type",RAID_TYPES,r.type)+'</label>'
        +'<label>Owner'+inp("fw_owner",r.owner)+'</label>'
        +'<label>P'+sel("p",num(),r.p)+'</label>'
        +'<label>I'+sel("i",num(),r.i)+'</label>'
        +'<label>RAG'+sel("rag",["green","yellow","orange","red"],r.rag)+'</label>'
        +'<label>Due<input data-f="due" data-orig="'+esc(r.due_raw!=null?r.due_raw:r.due||"")+'" value="'
          +esc(formatPortalDateInput(r.due_raw!=null?r.due_raw:r.due))+'" type="text" inputmode="numeric" autocomplete="off"'
          +' placeholder="dd/mm/yyyy" pattern="[0-9]{2}/[0-9]{2}/[0-9]{4}" title="Enter date as dd/mm/yyyy"'+(ro?" disabled":"")+'></label>'
      +'</div>'
      +'<div class="re-row">'
        +'<label>Mitigation<input data-f="mitigation" placeholder="leave blank to keep" '+(ro?"disabled":"")+'></label>'
        +'<label>Status<input data-f="status" placeholder="leave blank to keep" '+(ro?"disabled":"")+'></label>'
      +'</div>'
      +'<div class="re-act">'
        +'<button class="btn primary" data-a="save"'+(ro?" disabled":"")+'>Save</button>'
        +(r.closed?"":'<button class="btn" data-a="close"'+(ro?" disabled":"")+'>Close row\u2026</button>')
        +'<span class="ro-note" data-a="msg"></span>'
      +'</div>'
      // Inline, not prompt(): VS Code's integrated browser throws on prompt().
      +(r.closed||ro?"":'<div class="re-act re-close" data-a="close-box" hidden>'
        +'<input data-a="resolution" placeholder="Resolution \u2014 why is this row closed?">'
        +'<button class="btn primary" data-a="close-ok">Confirm close</button>'
        +'<button class="btn" data-a="close-cancel">Cancel</button>'
      +'</div>')
    +'</div></div>';
}

function wireRaidEditor(id){
  const root=document.querySelector('#raid-body tr.detail[data-for="'+id+'"] .raid-edit');
  if(!root) return;
  const msg=root.querySelector('[data-a="msg"]');
  const post=async body=>{
    msg.textContent="saving\u2026";
    try{
      body.expected_revision=RAID.revision;
      const res=await fetch("/api/raid/"+encodeURIComponent(id),
        {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      const j=await res.json();
      if(!res.ok||j.error) throw new Error(j.error||"save failed");
      settleDraft(root);
      RAID=j.payload; raidOpenRow=id; renderRaid(); buildSections(); renderOverview();
    }catch(e){ msg.textContent="Failed: "+e.message; }
  };
  root.querySelector('[data-a="save"]').addEventListener("click",()=>{
    const body={};
    let invalidDue=false;
    root.querySelectorAll("[data-f]").forEach(el=>{
      let v=(el.value||"").trim();
      if(el.dataset.f==="due"){
        const iso=parsePortalDateInput(v);
        if(v&&!iso){
          el.setCustomValidity("Enter a valid date as dd/mm/yyyy.");
          el.reportValidity();
          invalidDue=true;
          return;
        }
        el.setCustomValidity("");
        v=iso;
      }
      if(!draftDirty(el)) return;                       // untouched
      // A field that shows its value can be emptied; "leave blank to keep" ones cannot.
      if(!v&&(el.dataset.orig===undefined||["title","type","p","i"].includes(el.dataset.f))) return;
      body[el.dataset.f]=v||"";
    });
    if(invalidDue){ msg.textContent="Enter a valid due date as dd/mm/yyyy."; return; }
    msg.textContent="";
    if(!Object.keys(body).length){ msg.textContent="Nothing changed"; return; }
    post(body);
  });
  const cb=root.querySelector('[data-a="close"]');
  const box=root.querySelector('[data-a="close-box"]');
  if(cb && box){
    const inp=box.querySelector('[data-a="resolution"]');
    const submit=()=>{
      const res=inp.value.trim();
      if(!res){ msg.textContent="Resolution is required"; inp.focus(); return; }
      post({close:res});
    };
    cb.addEventListener("click",()=>{ box.hidden=false; msg.textContent=""; inp.focus(); });
    box.querySelector('[data-a="close-ok"]').addEventListener("click",submit);
    box.querySelector('[data-a="close-cancel"]').addEventListener("click",()=>{ box.hidden=true; inp.value=""; });
    inp.addEventListener("keydown",e=>{
      if(e.key==="Enter") submit();
      else if(e.key==="Escape") box.querySelector('[data-a="close-cancel"]').click();
    });
  }
}

function raidNewForm(){
  const box=document.getElementById("raid-form");
  if(box.style.display!=="none"){ box.style.display="none"; return; }
  box.innerHTML='<div class="re-row">'
    +'<label>Type<select id="nr-type">'+RAID_TYPES.map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join("")+'</select></label>'
    +'<label style="flex:1 1 320px;">Title<input id="nr-title" placeholder="What is the risk / issue?"></label>'
    +'<label>Owner<input id="nr-owner" value="Team lead"></label>'
    +'<label>P<select id="nr-p">'+[1,2,3,4,5].map(v=>'<option'+(v===3?" selected":"")+'>'+v+'</option>').join("")+'</select></label>'
    +'<label>I<select id="nr-i">'+[1,2,3,4,5].map(v=>'<option'+(v===3?" selected":"")+'>'+v+'</option>').join("")+'</select></label>'
    +'<label>Due<input id="nr-due" type="text" inputmode="numeric" autocomplete="off" placeholder="dd/mm/yyyy"'
      +' pattern="[0-9]{2}/[0-9]{2}/[0-9]{4}" title="Enter date as dd/mm/yyyy"></label>'
    +'</div>'
    +'<div class="re-row"><label style="flex:1 1 100%;">Description<input id="nr-desc" placeholder="Context, blast radius, who is affected"></label></div>'
    +'<div class="re-act"><button class="btn primary" id="nr-save">Create</button><span class="ro-note" id="nr-msg"></span></div>';
  box.style.display="";
  document.getElementById("nr-save").addEventListener("click",async()=>{
    const m=document.getElementById("nr-msg");
    const title=document.getElementById("nr-title").value.trim();
    const dueInput=document.getElementById("nr-due");
    const due=parsePortalDateInput(dueInput.value);
    if(!title){ m.textContent="Title is required"; return; }
    if(dueInput.value.trim()&&!due){
      dueInput.setCustomValidity("Enter a valid date as dd/mm/yyyy.");
      dueInput.reportValidity();
      m.textContent="Enter a valid due date as dd/mm/yyyy.";
      return;
    }
    dueInput.setCustomValidity("");
    m.textContent="creating\u2026";
    try{
      const res=await fetch("/api/raid-new",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({type:document.getElementById("nr-type").value, title:title,
          fw_owner:document.getElementById("nr-owner").value.trim(),
          p:document.getElementById("nr-p").value, i:document.getElementById("nr-i").value,
          due:due,
          description:document.getElementById("nr-desc").value.trim()})});
      const j=await res.json();
      if(!res.ok||j.error) throw new Error(j.error||"create failed");
      RAID=j.payload; box.style.display="none"; raidOpenRow=j.id;
      renderRaid(); buildSections(); renderOverview();
    }catch(e){ m.textContent="Failed: "+e.message; }
  });
}
document.getElementById("raid-new").addEventListener("click",raidNewForm);
document.getElementById("raid-openonly").addEventListener("change",e=>{
  e.target.closest(".chip").classList.toggle("on",e.target.checked);
  renderRaid();
});

async function refreshData(){
  const btn=document.getElementById("refresh");
  const note=document.getElementById("refresh-note");
  selectedTaskIds.clear();
  taskSelectionMessage="";
  if(btn){ btn.disabled=true; btn.classList.add("spinning"); }
  try{
    if(activeSection==="team" && window.TeamUI){
      const refreshed=await window.TeamUI.refresh();
      if(refreshed) clearDomainStaleForSection("team");
      if(note) note.textContent="Saved team data refreshed; no external scans";
      return;
    }
    if(activeSection==="settings"){
      await loadSettings(); renderSettings();
      if(note) note.textContent="Settings and timer status reloaded";
      return;
    }
    if(SERVED && activeSection==="ws"){
      const response=await fetch("/api/tasks",{cache:"no-store"});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error||"Could not reload saved workspace data");
      TASKS=data.tasks;
      WORKSPACES=data.workspaces;
      clearDomainStaleForSection("ws");
      buildSections(); renderWorkspaces();
      if(note) note.textContent="Saved workspace data refreshed; live status not checked";
      return;
    }
    if(SERVED&&activeSection==="overview") await refreshOverviewData();
    else if(SERVED){
      const r=await fetch("/api/tasks",{cache:"no-store"});
      if(r.ok){ const j=await r.json(); TASKS=j.tasks||j; if(j.workspaces) WORKSPACES=j.workspaces; }
      const rb=await fetch("/api/bugs",{cache:"no-store"});
      if(rb.ok) BUGS=await rb.json();
      const ro=await fetch("/api/overview",{cache:"no-store"});
      if(ro.ok) OVERVIEW=await ro.json();
      const rp=await fetch("/api/prs",{cache:"no-store"});
      if(rp.ok) PRS=await rp.json();
      const rr=await fetch("/api/raid",{cache:"no-store"});
      if(rr.ok) RAID=await rr.json();
      const ra=await fetch("/api/automations",{cache:"no-store"});
      if(ra.ok) AUTOMATIONS=await ra.json();
      // Read-only re-read of the delegation log + jobstate. It never probes a
      // target, so it is as cheap as the others -- but without it the VM
      // section kept rendering whatever was in the page's boot payload, which
      // is why a finished job never stopped looking "running".
      const rv=await fetch("/api/vm-jobs",{cache:"no-store"});
      if(rv.ok) vmAdoptPayload(await rv.json());
    }
    const fstate=captureFilterState();   // preserve active filter selections
    buildFilters();                       // rebuild options (may include new values)
    restoreFilterState(fstate);           // re-apply selections that still exist
    buildBugFilters(); buildBugTabs(); buildSections();
    document.getElementById("total").textContent=
      `${TASKS.length} tasks · ${bugList().filter(b=>b.open).length} open bugs`;
    if(activeSection==="bugs") renderBugs();
    else if(activeSection==="overview") renderOverview();
    else if(activeSection==="ws") renderWorkspaces();
    else if(activeSection==="prs") renderPrs();
    else if(activeSection==="vm") renderVmlog();
    else if(activeSection==="raid") renderRaid();
    else render();
    clearDomainStaleForSection(activeSection);
    if(note){
      const now=new Date();
      const hh=String(now.getHours()).padStart(2,"0"), mm=String(now.getMinutes()).padStart(2,"0"), ss=String(now.getSeconds()).padStart(2,"0");
      note.textContent = (SERVED ? "Updated " : "Re-rendered ") + `${hh}:${mm}:${ss}`;
    }
  }catch(e){
    if(note){ note.textContent="Refresh failed: "+e.message; }
  }finally{
    if(btn){ btn.disabled=false; btn.classList.remove("spinning"); }
  }
}
document.getElementById("refresh").addEventListener("click",refreshData);

// ---- notifications ------------------------------------------------------
// One poll of /api/events every few seconds: new events become an in-page card
// (and a desktop notification when the tab is hidden and permission is
// granted). The poll doubles as the "a tab is open" heartbeat; with no tab the
// server raises a Windows toast instead. The live ssh link reports a change
// stamp here too, which re-reads the Machines section without a manual refresh.
const NOTIFY={seq:null,instance:null,source:null,fallbackTimer:null,liveChanged:0,max:4,
  transport:"",pollMs:0};
const NOTIFY_POLL_MS=()=>liveCfg().poll_interval_s*1000;
const DOMAIN_SECTION={tasks:"work",workspaces:"ws",bugs:"bugs",prs:"prs",raid:"raid",
  team:"team",delegation:"vm",pr_failures:"overview"};
const DOMAIN_NAMES=Object.keys(DOMAIN_SECTION);
const DOMAIN_STALE=new Set();
const DOMAIN_GENERATION=new Map();
let domainRefreshTimer=null, domainRefreshBusy=false, domainModalObserver=null;
// ---- update summaries (pure projections; exclude private Team content) ----
// Settings > Automatic updates; server-side keys are applied by portal.py.
const LIVE_DEFAULTS={enabled:true,push_stream:true,poll_interval_s:5,auto_reload:true,
  popups:true,history_limit:50,detail_limit:50,refresh_delay_ms:250};
function liveCfg(){
  let saved=null;
  try{ saved=SETTINGS&&SETTINGS.settings&&SETTINGS.settings.live_updates; }catch(e){ /* not loaded yet */ }
  return {...LIVE_DEFAULTS,...(saved||{})};
}
const UPDATE_LABELS={tasks:"Tasks",workspaces:"Workspaces",bugs:"Bugs",prs:"PRs",
  raid:"RAID",team:"Team",delegation:"Machines",pr_failures:"Triage"};
function updateProjection(domain, payload){
  const records={};
  const add=(id,label,fields)=>{
    if(id===undefined||id===null||id==="") return;
    records[String(id)]={label:String(label||id).slice(0,180),fields};
  };
  const fields=(row,names)=>Object.fromEntries(names.map(name=>[name,row[name]??null]));
  if(domain==="tasks"){
    for(const row of payload.tasks||payload||[])
      add(row.id,`${row.id} ${row.title||""}`.trim(),
        fields(row,["title","status","priority","category","cost_hours","jira","workspace"]));
  }else if(domain==="prs"){
    for(const row of payload.features||[]){
      add(row.id,row.name||row.id,fields(row,["name","priority","pldm","complete"]));
      for(const pr of row.prs||[])
        add(`${row.id}/${pr.repo}#${pr.number}`,`${pr.repo}#${pr.number} ${pr.title||""}`.trim(),
          fields(pr,["status","review","checks_pass","checks_fail","checks_pending","mergeable","draft"]));
    }
  }else if(domain==="bugs"){
    for(const row of payload.bugs||[])
      add(row.key,`${row.key} ${row.summary||""}`.trim(),
        fields(row,["summary","status","priority","resolution","open"]));
  }else if(domain==="raid"){
    for(const row of payload.rows||[])
      add(row.id,`${row.id} ${row.title||""}`.trim(),fields(row,["title","status","p","i","rag","due","closed"]));
  }else if(domain==="delegation"){
    for(const row of payload.jobs||[])
      add(row.id,`${row.kind||"Job"} on ${row.target||""} (${row.id})`,
        fields(row,["status","rc","phase","finished","stale"]));
  }else if(domain==="workspaces"){
    for(const row of payload.roster||[])
      add(row.id||row.slot,row.label||row.slot||row.id,
        {...fields(row,["label","purpose"]),
          status:row.status&&typeof row.status==="object"
            ?fields(row.status,["exists","clean","safe","mirror"]):row.status??null,
          holder:payload.slots?.[row.slot]?.holder??null});
  }else if(domain==="pr_failures"){
    for(const row of payload.phenomena||[])
      add(row.id,row.id,fields(row,["status","verdict","severity"]));
  }else if(domain==="team"){
    // Even in private mode, only collection counts enter the public update feed.
    for(const name of ["members","assignments","items","meetings"])
      add(name,name,{count:(payload[name]||[]).length});
  }
  return records;
}
function updateDiff(domain, before, after){
  const details=[];
  let added=0,changed=0,removed=0;
  for(const [id,row] of Object.entries(after)){
    if(!before[id]){ added++; details.push(`${row.label}: added`); continue; }
    const changes=Object.keys(row.fields).filter(key=>
      JSON.stringify(row.fields[key])!==JSON.stringify(before[id].fields[key]));
    if(changes.length){
      changed++;
      details.push(`${row.label}: `+changes.map(key=>{
        const display=value=>{
          const text=value===null||value===undefined?"none":
            typeof value==="object"?JSON.stringify(value):String(value);
          return text.length>100?text.slice(0,97)+"...":text;
        };
        return `${key.replaceAll("_"," ")}: ${display(before[id].fields[key])} → ${display(row.fields[key])}`;
      }).join("; "));
    }
  }
  for(const [id,row] of Object.entries(before)){
    if(!after[id]){ removed++; details.push(`${row.label}: removed`); }
  }
  const counts=[added?`${added} added`:"",changed?`${changed} changed`:"",removed?`${removed} removed`:""].filter(Boolean);
  return {summary:`${UPDATE_LABELS[domain]}: ${counts.join(", ")||"saved data reloaded"}`,
    details:details.length?details.slice(0,liveCfg().detail_limit):[domain==="team"
      ?"Team records reloaded. Private content is not included in update messages."
      :"No changes in the displayed fields; saved data was reloaded."],
    omitted:Math.max(0,details.length-liveCfg().detail_limit),changed:added+changed+removed>0};
}
// ---- update history -----------------------------------------------------
const UPDATES={rows:[],selected:null,open:false,next:0,baseline:new Map()};
function setUpdatesOpen(open){
  UPDATES.open=!!open;
  if(UPDATES.open) setActionsOpen(false);
  const panel=document.getElementById("updates-panel");
  if(panel) panel.hidden=!UPDATES.open;
  document.getElementById("updates-open")?.setAttribute("aria-expanded",String(UPDATES.open));
}
function renderUpdates(){
  const opener=document.getElementById("updates-open");
  if(!opener) return;
  opener.hidden=!SERVED;
  document.getElementById("updates-summary").textContent=UPDATES.rows[0]?.summary
    ||(liveCfg().enabled?"No updates yet":"Automatic updates off");
  if(!UPDATES.rows.some(row=>row.id===UPDATES.selected)) UPDATES.selected=UPDATES.rows[0]?.id||null;
  document.getElementById("updates-list").innerHTML=
    (UPDATES.rows.length?UPDATES.rows.map(row=>`<button type="button"
      class="ab-queue-item${row.id===UPDATES.selected?" selected":""}" data-update-id="${row.id}"
      aria-pressed="${row.id===UPDATES.selected}"><span>${esc(row.summary)}
      <small class="muted">${esc(localDmyHms(row.at))}</small></span>
      <b>${esc(row.state)}</b></button>`).join(""):'<div class="ab-queue-empty">No updates in this tab yet.</div>');
  const selected=UPDATES.rows.find(row=>row.id===UPDATES.selected);
  document.getElementById("updates-detail").innerHTML=selected?
    `<b>${esc(selected.summary)}</b><div class="muted">${esc(localDmyHms(selected.at))}</div>
     <ul>${selected.details.map(detail=>`<li>${esc(detail)}</li>`).join("")}</ul>
     ${selected.omitted?`<div class="muted">${selected.omitted} more changes not listed.</div>`:""}
     <button type="button" class="ab-link" data-update-section="${esc(DOMAIN_SECTION[selected.domain])}">Open ${esc(UPDATE_LABELS[selected.domain])}</button>`:"";
}
function observeDomainUpdate(domain){
  const pending=UPDATES.rows.find(row=>row.domain===domain&&row.state==="Pending");
  if(pending){ pending.at=Date.now(); return; }
  UPDATES.rows.unshift({id:++UPDATES.next,domain,at:Date.now(),state:"Pending",
    summary:`${UPDATE_LABELS[domain]}: update detected`,
    details:[liveCfg().auto_reload?"Saved data changed. Details will be available when this section reloads."
      :"Saved data changed. Use Refresh to load it (automatic reload is off in Settings)."],omitted:0});
  UPDATES.rows.length=Math.min(liveCfg().history_limit,UPDATES.rows.length);
}
function finishDomainUpdate(domain,payload){
  const projection=updateProjection(domain,payload);
  const before=UPDATES.baseline.get(domain);
  UPDATES.baseline.set(domain,projection);
  const row=UPDATES.rows.find(row=>row.domain===domain&&["Pending","Failed"].includes(row.state));
  if(!row) return;
  const diff=before?updateDiff(domain,before,projection):
    {summary:`${UPDATE_LABELS[domain]}: saved data loaded`,details:["No earlier snapshot available for comparison."],omitted:0,changed:false};
  Object.assign(row,diff,{state:"Updated",at:Date.now()});
  renderUpdates();
  if(diff.changed&&liveCfg().popups) notifyShow({seq:row.id,title:diff.summary,body:diff.details.slice(0,2).join("\n"),
    tone:"ok",link:"#"+DOMAIN_SECTION[domain]});
}
document.addEventListener("click",event=>{
  if(event.target.closest("#updates-open")){ setUpdatesOpen(!UPDATES.open); return; }
  if(event.target.closest("#updates-close")){ setUpdatesOpen(false); return; }
  if(event.target.closest("#updates-clear")){
    UPDATES.rows=[]; UPDATES.selected=null; renderUpdates(); return;
  }
  const row=event.target.closest("[data-update-id]");
  if(row){ UPDATES.selected=Number(row.dataset.updateId); renderUpdates(); return; }
  const link=event.target.closest("[data-update-section]");
  if(link){ setUpdatesOpen(false); selectSection(link.dataset.updateSection); return; }
  if(UPDATES.open&&!event.target.closest("#updates-anchor")) setUpdatesOpen(false);
});
document.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&UPDATES.open){
    setUpdatesOpen(false); document.getElementById("updates-open")?.focus();
  }
});
function notifyCard(ev){
  let stack=document.getElementById("notify-stack");
  if(!stack){
    stack=document.createElement("div"); stack.id="notify-stack";
    stack.setAttribute("role","status"); stack.setAttribute("aria-live","polite");
    document.body.appendChild(stack);
  }
  // A failure with the cause of a card still shown counts there instead of adding one.
  const cause=ev.tone==="bad"?actionCause({status:"error",message:ev.body||ev.title}):"";
  const same=cause&&[...stack.children].find(c=>c.dataset.cause===cause);
  if(same){
    same.dataset.count=Number(same.dataset.count||1)+1;
    same.querySelector("b").textContent=`${same.dataset.count} failures, 1 cause`;
    return;
  }
  const card=document.createElement("div");
  card.className="nt "+(ev.tone||"");
  if(cause) card.dataset.cause=cause;
  card.innerHTML="<b>"+esc(ev.title)+"</b>"+(ev.body?"<span>"+esc(ev.body)+"</span>":"");
  card.title="Click to open \u00b7 dismisses in 12 s";
  card.addEventListener("click",()=>{ if(ev.link) location.hash=ev.link; card.remove(); });
  stack.appendChild(card);
  while(stack.children.length>NOTIFY.max) stack.firstChild.remove();
  setTimeout(()=>card.remove(),12000);
}
function notifyDesktop(ev){
  if(!("Notification" in window)||Notification.permission!=="granted") return false;
  try{
    const n=new Notification(ev.title,{body:ev.body||"",tag:"portal-"+ev.seq});
    n.onclick=()=>{ window.focus(); if(ev.link) location.hash=ev.link; n.close(); };
    return true;
  }catch(e){ return false; }
}
function notifyShow(ev){
  if(document.hidden&&notifyDesktop(ev)) return;
  notifyCard(ev);
}
function parseEventSeq(event){
  const id=event.lastEventId||"";
  if(id.includes(":")) NOTIFY.instance=id.slice(0,id.lastIndexOf(":"));
  const raw=id.split(":").pop();
  const seq=Number(raw);
  return Number.isSafeInteger(seq)&&seq>=0?seq:null;
}
function streamState(state){
  if(state.ai){ AI_USAGE=state.ai; aiSyncButton(); }
  const changed=(state.live&&state.live.changed)||0;
  if(changed>NOTIFY.liveChanged){
    const first=!NOTIFY.liveChanged;
    NOTIFY.liveChanged=changed;
    if(!first&&activeSection==="vm") vmLivePoll();
  }
}
function queueDomainRefresh(domains){
  for(const domain of domains||[]){
    if(!DOMAIN_SECTION[domain]) continue;
    DOMAIN_STALE.add(domain);
    DOMAIN_GENERATION.set(domain,(DOMAIN_GENERATION.get(domain)||0)+1);
  }
  scheduleDomainRefresh();
}
function notifyEvent(ev){
  if(ev.kind==="settings"){ syncLiveSettings(); return; }
  if(ev.kind==="domain"){
    if(!liveCfg().enabled) return;
    for(const domain of ev.domains||[]) if(UPDATE_LABELS[domain]) observeDomainUpdate(domain);
    renderUpdates();
    queueDomainRefresh(ev.domains||[]);
    return;
  }
  notifyShow(ev);
}
function processStreamEvent(event){
  const seq=parseEventSeq(event);
  if(seq!==null&&NOTIFY.seq!==null&&seq<=NOTIFY.seq) return;
  const ev=JSON.parse(event.data);
  if(seq!==null) NOTIFY.seq=seq;
  notifyEvent(ev);
  if(ev.ai) streamState({ai:ev.ai});
}
function processReset(event){
  const seq=parseEventSeq(event);
  if(seq!==null) NOTIFY.seq=seq;
  streamState(JSON.parse(event.data));
  queueDomainRefresh(DOMAIN_NAMES);
}
async function notifyPoll(){
  if(!SERVED) return;
  try{
    const r=await fetch("/api/events?since="+(NOTIFY.seq??0),{cache:"no-store"});
    if(!r.ok) return;
    const j=await r.json();
    // First poll only learns the cursor: no replay of events from before load.
    if(NOTIFY.seq!==null) (j.events||[]).forEach(ev=>{
      if((ev.seq||0)>NOTIFY.seq){ NOTIFY.seq=ev.seq; notifyEvent(ev); }
    });
    else{
      NOTIFY.seq=j.seq||0;
      if(!window.PORTAL_EVENT_CURSOR) queueDomainRefresh(DOMAIN_NAMES);
    }
    streamState({live:j.live,ai:j.ai});
  }catch(e){ /* the next tick retries */ }
}
function notifyStart(){
  if(!SERVED) return;
  for(const [domain,payload] of Object.entries({tasks:TASKS,workspaces:WORKSPACES,
    bugs:BUGS,prs:PRS,raid:RAID,delegation:VMLOG,team:TEAMDATA,pr_failures:TRIAGE}))
    UPDATES.baseline.set(domain,updateProjection(domain,payload));
  renderUpdates();
  const initial=window.PORTAL_EVENT_CURSOR;
  if(initial&&typeof initial.instance==="string"&&Number.isSafeInteger(initial.seq)){
    NOTIFY.seq=initial.seq; NOTIFY.instance=initial.instance;
  }
  if(!domainModalObserver&&typeof MutationObserver!=="undefined"){
    domainModalObserver=new MutationObserver(records=>{
      const selector=".ws-modal-ov,.team-dialog-overlay,.task-bulk-overlay,[role='dialog'][aria-modal='true']";
      if(records.some(record=>[...record.removedNodes].some(node=>
        node.nodeType===1&&(node.matches(selector)||node.querySelector(selector)))))
        scheduleDomainRefresh();
    });
    domainModalObserver.observe(document.body,{childList:true,subtree:true});
  }
  notifyConnect();
}
function notifyStartPolling(){
  if(NOTIFY.fallbackTimer) clearInterval(NOTIFY.fallbackTimer);
  NOTIFY.pollMs=NOTIFY_POLL_MS();
  notifyPoll();
  NOTIFY.fallbackTimer=setInterval(notifyPoll,NOTIFY.pollMs);
}
// (Re)open the event transport chosen in Settings: push stream or polling.
function notifyConnect(){
  if(NOTIFY.source){ NOTIFY.source.close(); NOTIFY.source=null; }
  if(NOTIFY.fallbackTimer){ clearInterval(NOTIFY.fallbackTimer); NOTIFY.fallbackTimer=null; }
  const push=liveCfg().push_stream&&typeof EventSource!=="undefined";
  NOTIFY.transport=push?"stream":"poll";
  if(!push){ notifyStartPolling(); return; }
  const cursor=NOTIFY.instance&&NOTIFY.seq!==null
    ? `?since=${encodeURIComponent(NOTIFY.instance+":"+NOTIFY.seq)}` : "";
  const source=new EventSource("/api/stream"+cursor);
  NOTIFY.source=source;
  source.onopen=()=>{
    if(NOTIFY.fallbackTimer){ clearInterval(NOTIFY.fallbackTimer); NOTIFY.fallbackTimer=null; }
  };
  source.onmessage=event=>processStreamEvent(event);
  source.addEventListener("hello",event=>{ parseEventSeq(event); streamState(JSON.parse(event.data)); });
  source.addEventListener("state",event=>streamState(JSON.parse(event.data)));
  source.addEventListener("reset",processReset);
  source.onerror=()=>{ if(!NOTIFY.fallbackTimer) notifyStartPolling(); };
}
// Another tab saved settings: adopt only the live-update values. The revision
// is left alone so an open Settings form here still gets a 409 on save.
async function syncLiveSettings(){
  try{
    const r=await fetch("/api/settings",{cache:"no-store"});
    if(!r.ok) return;
    const data=await r.json();
    if(SETTINGS&&SETTINGS.settings&&data.settings){
      SETTINGS.settings.live_updates=data.settings.live_updates;
      SETTINGS.settings.machines=data.settings.machines;
    }
    applyLiveSettings();
  }catch(e){ /* next settings change retries */ }
}
function applyLiveSettings(){
  if(!SERVED||!NOTIFY.transport) return;
  const cfg=liveCfg();
  const want=cfg.push_stream&&typeof EventSource!=="undefined"?"stream":"poll";
  if(want!==NOTIFY.transport) notifyConnect();
  else if(NOTIFY.fallbackTimer&&NOTIFY.pollMs!==NOTIFY_POLL_MS()) notifyStartPolling();
  UPDATES.rows.length=Math.min(cfg.history_limit,UPDATES.rows.length);
  if(!cfg.enabled){
    for(const row of UPDATES.rows) if(row.state==="Pending")
      Object.assign(row,{state:"Stopped",details:["Automatic updates were turned off. Use Refresh to load saved data."]});
    DOMAIN_STALE.clear();
  }
  renderUpdates();
  scheduleDomainRefresh();
}
function domainAffectsSection(domain, section){
  return section==="overview"||DOMAIN_SECTION[domain]===section||(domain==="tasks"&&section==="reviews");
}
function clearDomainStaleForSection(section){
  for(const domain of DOMAIN_STALE){
    if(domainAffectsSection(domain,section)){
      const payloads={tasks:TASKS,workspaces:WORKSPACES,bugs:BUGS,prs:PRS,raid:RAID,
        delegation:VMLOG,team:section==="team"&&window.TeamUI?window.TeamUI.updateSummary():TEAMDATA,
        pr_failures:TRIAGE};
      finishDomainUpdate(domain,payloads[domain]);
      DOMAIN_STALE.delete(domain);
    }
  }
}
// ---- unsaved edits ----
// The inline editors live inside rows that every render rebuilds. An automatic update
// waits while one holds unsaved input; any other redraw puts the input back.
const DRAFT_EDITORS=".editor,.raid-edit,.ws-occupy-box,.team-inline-editor";
const DRAFT_FIELDS="input,textarea,select";
function draftDirty(el){
  if(el.disabled||["button","submit","file","hidden"].includes(el.type)) return false;
  if(el.type==="checkbox"||el.type==="radio") return el.checked!==el.defaultChecked;
  if(el.tagName==="SELECT"){
    const options=[...el.options], preset=options.findIndex(o=>o.defaultSelected);
    return el.selectedIndex!==(preset<0?(options.length?0:-1):preset);
  }
  return el.value!==el.defaultValue;
}
function draftFields(editor){ return [...editor.querySelectorAll(DRAFT_FIELDS)]; }
function draftEditorKey(editor){
  const at=editor.closest("[data-id],[data-key],[data-fid],[data-for],[data-slot]"), d=at?at.dataset:{};
  return editor.className+"|"+(d.id||d.key||d.fid||d.for||d.slot||editor.closest("tr")?.previousElementSibling?.dataset.ph||"");
}
function hasUnsavedEdit(){
  return [...document.querySelectorAll(DRAFT_EDITORS)]
    .some(editor=>editor.offsetParent!==null&&draftFields(editor).some(draftDirty));
}
// After a save: what the fields hold now is the stored value, not a draft to put back.
function settleDraft(editor){
  if(editor) draftFields(editor).forEach(el=>{
    if(el.type==="checkbox"||el.type==="radio") el.defaultChecked=el.checked;
    else if(el.tagName==="SELECT") [...el.options].forEach(o=>{ o.defaultSelected=o.selected; });
    else el.defaultValue=el.value;
  });
}
function keepDrafts(draw){
  const kept=[...document.querySelectorAll(DRAFT_EDITORS)].map(editor=>({key:draftEditorKey(editor),
    fields:draftFields(editor).map((el,i)=>draftDirty(el)?{i,value:el.value,checked:el.checked}:null).filter(Boolean)}))
    .filter(editor=>editor.fields.length);
  const out=draw();
  if(kept.length) document.querySelectorAll(DRAFT_EDITORS).forEach(editor=>{
    const draft=kept.find(k=>k.key===draftEditorKey(editor));
    if(draft){ const fields=draftFields(editor);
      draft.fields.forEach(f=>{ const el=fields[f.i]; if(!el||el.disabled) return;
        if(el.type==="checkbox"||el.type==="radio") el.checked=f.checked; else el.value=f.value; }); }
  });
  return out;
}
function hasOpenEditor(){
  // An open 1:1 notepad or loop form counts too: an automatic reload would re-render it mid-typing.
  return !!document.querySelector(".ws-modal-ov,.team-dialog-overlay,.task-bulk-overlay,[role='dialog'][aria-modal='true']")
    ||(activeSection==="team"&&!!document.querySelector("#team-root .oo-focus-mode,#team-root .oo-add,#team-root .oo-editing,#team-root .team-inline-editor"))
    ||hasUnsavedEdit();
}
// An update held back by an open editor is retried until the editor is done.
let domainWaitTimer=null;
function waitForEditor(){
  const note=document.getElementById("refresh-note");
  if(note) note.textContent="Update waiting: finish or save your edit";
  if(domainWaitTimer) return;
  domainWaitTimer=setTimeout(()=>{ domainWaitTimer=null; refreshVisibleDomains(); },3000);
}
function scheduleDomainRefresh(){
  if(domainRefreshTimer) clearTimeout(domainRefreshTimer);
  if(!liveCfg().auto_reload) return;
  domainRefreshTimer=setTimeout(()=>{ domainRefreshTimer=null; refreshVisibleDomains(); },liveCfg().refresh_delay_ms);
}
async function portalJson(url){
  const response=await fetch(url,{cache:"no-store"});
  const data=await response.json();
  if(!response.ok) throw new Error(data.error||`Could not reload ${url}`);
  return data;
}
async function updateDomain(domain, section){
  if(domain==="tasks"||domain==="workspaces"){
    const data=await portalJson("/api/tasks");
    if(domain==="tasks") finishDomainUpdate(domain,data);
    else finishDomainUpdate(domain,data.workspaces||{});
    TASKS=data.tasks||data;
    if(data.workspaces) WORKSPACES=data.workspaces;
  }else if(domain==="bugs"){
    const [bugs,triage]=await Promise.all([portalJson("/api/bugs"),portalJson("/api/triage")]);
    finishDomainUpdate(domain,bugs);
    BUGS=bugs; TRIAGE=triage;
  }else if(domain==="pr_failures"){
    TRIAGE=await portalJson("/api/triage");
    finishDomainUpdate(domain,TRIAGE);
  }else if(domain==="prs"){
    PRS=await portalJson("/api/prs");
    finishDomainUpdate(domain,PRS);
  }else if(domain==="raid"){
    RAID=await portalJson("/api/raid");
    finishDomainUpdate(domain,RAID);
  }else if(domain==="delegation"){
    const data=await portalJson("/api/vm-jobs");
    finishDomainUpdate(domain,data);
    vmAdoptPayload(data);
  }else if(domain==="team"){
    if(section==="team"&&window.TeamUI){
      if(!await window.TeamUI.refresh()) throw new Error("Could not reload Team data");
      finishDomainUpdate(domain,window.TeamUI.updateSummary());
    }else{
      const data=await portalJson("/api/team?audience=shared");
      finishDomainUpdate(domain,data);
      if(data.members) TEAMDATA=data;
    }
  }
}
function renderDomainUpdate(section){
  if(section==="team") return;
  if(section==="overview"){
    pulseLastFetch=Date.now();
    buildSections();
    renderOverview();
    return;
  }
  const filters=captureFilterState();
  buildFilters();
  restoreFilterState(filters);
  buildBugFilters();
  buildBugTabs();
  buildSections();
  document.getElementById("total").textContent=
    `${TASKS.length} tasks · ${bugList().filter(b=>b.open).length} open bugs`;
  if(section==="bugs") renderBugs();
  else if(section==="work"||section==="reviews") render();
  else if(section==="ws") renderWorkspaces();
  else if(section==="prs") renderPrs();
  else if(section==="vm") renderVmlog();
  else if(section==="raid") renderRaid();
}
async function refreshVisibleDomains(){
  if(!SERVED||document.hidden||domainRefreshBusy||!liveCfg().auto_reload) return;
  const section=activeSection;
  const domains=[...DOMAIN_STALE].filter(domain=>domainAffectsSection(domain,section));
  if(!domains.length) return;
  if(hasOpenEditor()){ waitForEditor(); return; }
  const generations=new Map(domains.map(domain=>[domain,DOMAIN_GENERATION.get(domain)||0]));
  domainRefreshBusy=true;
  let reschedule=false;
  let succeeded=false;
  try{
    await Promise.all(domains.map(domain=>updateDomain(domain,section)));
    succeeded=true;
    for(const domain of domains){
      if(DOMAIN_GENERATION.get(domain)===generations.get(domain)) DOMAIN_STALE.delete(domain);
      else reschedule=true;
    }
    // An edit begun while the data loaded waits too; the data is in, the redraw is not.
    if(activeSection===section&&hasOpenEditor()) domains.forEach(domain=>DOMAIN_STALE.add(domain));
    else if(activeSection===section) renderDomainUpdate(section);
    const note=document.getElementById("refresh-note");
    if(note) note.textContent="Updated automatically";
  }catch(error){
    const note=document.getElementById("refresh-note");
    if(note) note.textContent=`Automatic update failed: ${error.message}`;
    for(const domain of domains){
      const row=UPDATES.rows.find(row=>row.domain===domain&&row.state==="Pending");
      if(row) Object.assign(row,{state:"Failed",summary:`${UPDATE_LABELS[domain]}: reload failed`,
        details:[error.message,"Use Refresh to retry loading saved data."]});
    }
    renderUpdates();
  }finally{
    domainRefreshBusy=false;
    if((reschedule||succeeded)
       &&[...DOMAIN_STALE].some(domain=>domainAffectsSection(domain,activeSection))
       &&!hasOpenEditor()&&!document.hidden) scheduleDomainRefresh();
  }
}
let AI_USAGE={};

/* ---- AI drawer: Explain this view / Ask / follow-ups -----------------------
   Every call is a queued server action (copilot -p); the drawer only posts the
   request and polls the action + run record. Answers arrive as HTML rendered
   server-side by markdown-it with raw HTML disabled. */
const AI_SECTION_IDS=["overview","work","ws","bugs","prs","vm","raid","team"];
const AI={open:false, thread:[], busy:false, history:[], section:null, devops:false};
function aiSec(){ return AI.devops?"devops":activeSection; }
function aiHeaders(){
  const h={"Content-Type":"application/json"};
  if(activeSection==="team"&&window.TeamUI&&window.TeamUI.isPrivate&&window.TeamUI.isPrivate()) h["X-Team-Private"]="1";
  return h;
}
function aiUsageLabel(){
  const u=AI_USAGE||{};
  if(u.enabled===false) return "AI is off (Settings → AI)";
  if(u.cap==null) return "";
  return `${u.used||0}/${u.cap} runs today${u.premium?` · ${u.premium} premium req.`:""} · ${u.model||""}`;
}
function aiFocus(){
  const sec=document.getElementById("sec-"+activeSection);
  if(!sec) return "";
  const bits=[];
  sec.querySelectorAll(".tab.on,[role=tab][aria-selected=true]").forEach(el=>bits.push("tab: "+el.textContent.trim()));
  sec.querySelectorAll("input[type=search]").forEach(el=>{ if(el.value) bits.push("search: "+el.value); });
  return bits.join("; ").slice(0,500);
}
function aiEnsureDrawer(){
  let d=document.getElementById("ai-drawer");
  if(d) return d;
  d=document.createElement("aside");
  d.id="ai-drawer"; d.className="ai-drawer"; d.hidden=true;
  d.setAttribute("role","dialog"); d.setAttribute("aria-label","AI assistant");
  d.innerHTML=`<div class="ai-head"><b>✦ AI · <span id="ai-sec"></span></b>
      <small id="ai-usage"></small>
      <button type="button" class="ab-close" id="ai-pop" title="Pop out this conversation into a window" aria-label="Pop out into a window">⧉</button>
      <button type="button" class="ab-close" id="ai-close" aria-label="Close AI panel">&times;</button></div>
    <div class="ai-actions"><button type="button" class="btn primary" id="ai-explain">Explain this view</button>
      <button type="button" class="btn" id="ai-new">New conversation</button>
      <label class="ai-devops" title="Answer CI/CD, octl, Grafana and DevOps questions using the devops-expert knowledge"><input type="checkbox" id="ai-devops"> DevOps mode</label></div>
    <div class="ai-thread" id="ai-thread" aria-live="polite"></div>
    <form class="ai-ask" id="ai-ask"><textarea id="ai-q" rows="3" placeholder="Ask about this view… (Ctrl+Enter to send)"></textarea>
      <button type="submit" class="btn primary" id="ai-send">Ask</button></form>
    <details class="ai-history"><summary>Recent in this section</summary><ul id="ai-hist"></ul></details>
    <p class="ai-foot">Read-only: the assistant sees a snapshot of this view and may read Jira/GitHub if allowed in Settings. It cannot change anything.</p>`;
  document.body.appendChild(d);
  d.querySelector("#ai-close").addEventListener("click",aiClose);
  d.querySelector("#ai-pop").addEventListener("click",()=>{
    const last=[...AI.thread].reverse().find(r=>r.id);
    if(!last) return;
    const priv=aiHeaders()["X-Team-Private"]==="1"?"&private=1":"";
    if(PortalAIChat.popOut("run="+encodeURIComponent(last.id)+priv,"aithread-"+last.id)) aiClose();
  });
  d.querySelector("#ai-explain").addEventListener("click",()=>aiSubmit("explain"));
  d.querySelector("#ai-new").addEventListener("click",()=>{ AI.thread=[]; aiRenderThread(); });
  d.querySelector("#ai-devops").addEventListener("change",e=>{ AI.devops=e.target.checked; aiOpen(); });
  d.querySelector("#ai-ask").addEventListener("submit",e=>{ e.preventDefault(); aiSubmit("ask"); });
  d.querySelector("#ai-q").addEventListener("keydown",e=>{
    if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){ e.preventDefault(); aiSubmit("ask"); } });
  d.addEventListener("keydown",e=>{ if(e.key==="Escape") aiClose(); });
  d.querySelector("#ai-hist").addEventListener("click",e=>{
    const a=e.target.closest("[data-run]"); if(!a) return;
    e.preventDefault(); aiLoadRun(a.dataset.run);
  });
  return d;
}
function aiSyncButton(){
  const b=document.getElementById("ai-open");
  if(!b) return;
  b.hidden=!SERVED||!AI_SECTION_IDS.includes(activeSection);
  b.disabled=AI_USAGE.enabled===false;
  b.title=AI_USAGE.enabled===false?"AI is turned off in Settings":"Explain this view or ask a question (AI)";
  if(AI.open&&AI.section!==aiSec()) aiOpen();
}
function aiOpen(){
  const d=aiEnsureDrawer();
  if(AI.section!==aiSec()){ AI.thread=[]; AI.section=aiSec(); }
  AI.open=true; d.hidden=false;
  d.querySelector("#ai-devops").checked=AI.devops;
  const label=AI.devops?"DevOps":((SECTIONS.find(s=>s.id===activeSection)||{}).label||activeSection);
  d.querySelector("#ai-sec").textContent=label;
  d.querySelector("#ai-usage").textContent=aiUsageLabel();
  aiRenderThread(); aiLoadHistory();
  d.querySelector("#ai-explain").focus();
}
function aiClose(){
  AI.open=false;
  const d=document.getElementById("ai-drawer"); if(d) d.hidden=true;
  const b=document.getElementById("ai-open"); if(b&&!b.hidden) b.focus();
}
function aiRunHtml(r){
  const q=r.kind==="explain"?`Explain this view`:r.question;
  const meta=[r.model, r.premium?`${r.premium} premium`:"", r.truncated?"partial data":"",
              r.finished?formatPortalDate(r.finished):""].filter(Boolean).join(" · ");
  const body=r.status==="done"?`<div class="ai-answer">${r.answer_html||esc(r.answer||"")}</div>`
    :r.status==="error"?`<div class="ai-err">${esc(r.error||"failed")}</div>`
    :`<div class="ai-wait"><span class="aq-spin" aria-hidden="true"></span> ${esc(r.progress||"thinking…")}</div>`;
  return `<div class="ai-turn"><div class="ai-q">${esc(q||"")}</div>${body}${meta?`<small class="ai-meta">${esc(meta)}</small>`:""}</div>`;
}
function aiRenderThread(){
  const el=document.getElementById("ai-thread"); if(!el) return;
  el.innerHTML=AI.thread.length?AI.thread.map(aiRunHtml).join("")
    :`<p class="muted">Ask a question about this view, or let the AI explain what stands out.</p>`;
  el.scrollTop=el.scrollHeight;
  const busy=AI.busy||AI_USAGE.enabled===false;
  ["ai-explain","ai-send"].forEach(id=>{ const b=document.getElementById(id); if(b) b.disabled=busy; });
  const pop=document.getElementById("ai-pop");
  if(pop) pop.disabled=!AI.thread.some(r=>r.id);
}
async function aiLoadHistory(){
  const ul=document.getElementById("ai-hist"); if(!ul) return;
  try{
    const r=await fetch("/api/ai/runs?section="+encodeURIComponent(aiSec()),{cache:"no-store",headers:aiHeaders()});
    const j=await r.json();
    if(j.usage){ AI_USAGE=j.usage; const u=document.getElementById("ai-usage"); if(u) u.textContent=aiUsageLabel(); }
    ul.innerHTML=(j.runs||[]).filter(x=>!["auto-review","review-turn"].includes(x.kind)).map(x=>
      `<li><a href="#" data-run="${esc(x.id)}">${esc(x.kind==="explain"?"Explain":x.question||x.kind)}</a> <small>${esc(formatPortalDate(x.started||""))} · ${esc(x.status)}</small></li>`).join("")
      ||"<li class='muted'>No AI runs yet.</li>";
  }catch(e){ ul.innerHTML=`<li class="muted">History unavailable</li>`; }
}
async function aiShowRun(id){
  try{
    const r=await fetch("/api/ai/run/"+encodeURIComponent(id),{cache:"no-store",headers:aiHeaders()});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||r.status);
    AI.devops=j.section==="devops";
    if(j.section&&j.section!==activeSection&&AI_SECTION_IDS.includes(j.section)) selectSection(j.section);
    AI.section=aiSec(); aiOpen(); AI.thread=[j]; aiRenderThread();
  }catch(e){ notifyCard({title:"AI",body:String(e.message||e),tone:"bad"}); }
}
async function aiLoadRun(id){
  try{
    const r=await fetch("/api/ai/run/"+encodeURIComponent(id),{cache:"no-store",headers:aiHeaders()});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||r.status);
    AI.thread=[j]; aiRenderThread();
  }catch(e){ notifyCard({title:"AI",body:String(e.message||e),tone:"bad"}); }
}
async function aiSubmit(kind){
  if(AI.busy) return;
  const q=document.getElementById("ai-q");
  const question=kind==="ask"?q.value.trim():"";
  if(kind==="ask"&&!question){ q.focus(); return; }
  const last=AI.thread[AI.thread.length-1];
  const body={kind, section:aiSec(), question, focus:aiFocus()};
  if(kind==="ask"&&last&&last.status==="done"&&last.session_id) body.parent=last.id;
  AI.busy=true;
  const turn={id:null,kind,question,status:"queued",progress:"queued"};
  AI.thread.push(turn); aiRenderThread();
  try{
    const r=await fetch("/api/ai/run",{method:"POST",headers:aiHeaders(),body:JSON.stringify(body)});
    const j=await r.json();
    if(!r.ok) throw new Error(j.error||("HTTP "+r.status));
    if(kind==="ask") q.value="";
    turn.id=j.run_id;
    await aiWait(j.job,j.run_id,turn);
  }catch(e){
    Object.assign(turn,{status:"error",error:String(e.message||e)});
  }
  AI.busy=false; aiRenderThread(); aiLoadHistory();
}
async function aiWait(jobId,runId,turn){
  for(;;){
    await new Promise(res=>setTimeout(res,2000));
    let job={};
    try{ job=await (await fetch("/api/align/"+encodeURIComponent(jobId),{cache:"no-store"})).json(); }catch(e){}
    if(job.current){ turn.progress=job.current; aiRenderThread(); }
    if(["done","error","cancelled","approval_required"].includes(job.status)||job.error==="unknown job") break;
  }
  const r=await fetch("/api/ai/run/"+encodeURIComponent(runId),{cache:"no-store",headers:aiHeaders()});
  const run=await r.json();
  Object.assign(turn,r.ok?run:{status:"error",error:run.error||"answer unavailable"});
}
// ---- automatic review: Review now / Find HSI reviews ----
// Review now / Re-review now: say what will happen and take optional instructions for
// this pass (what to focus on, guidelines, what to leave out). Nothing starts before
// Start review; instructions left by a pass that did not finish are offered again.
function reviewNow(tid,btn){
  if(!SERVED) return;
  const task=(typeof TASKS!=="undefined"?TASKS:[]).find(x=>x.id===tid);
  const again=!!(task&&taskHasDraft(task)), waiting=reviewInstructionsWaiting(task);
  const overlay=document.createElement("div");
  overlay.className="task-bulk-overlay";
  overlay.innerHTML=`<form class="task-bulk-dialog rv-now-dialog" role="dialog" aria-modal="true" aria-labelledby="rv-now-title">
    <h3 id="rv-now-title">${again?"Re-review":"Review"} ${esc(tid)} now</h3>
    <p>${esc((task&&task.title)||"")}</p>
    <p>The portal syncs a free review workspace to latest main, checks the PRs out at their current heads and runs pr-review on them as one feature${again?" (only what changed since the reviewed heads)":""}. The review and its findings are registered on this row and the workspace is released. Nothing is posted unless automatic posting is on in Settings › Reviews.</p>
    <label for="rv-now-text"><b>Instructions for this pass</b> <small class="muted">optional</small></label>
    <textarea id="rv-now-text" class="rv-now-text" rows="6" maxlength="4000" aria-describedby="rv-now-note" placeholder="What to focus on, guidelines to follow, what to ignore. e.g. focus on the error paths of the new IRQ handler · ignore the generated headers · treat the locking as the main risk"></textarea>
    <p id="rv-now-note">${waiting?"These instructions were left by a pass that did not register a report; edit or clear them. ":""}For this pass only: they steer what the review looks at and are kept on the pass. They do not teach the reviewer; feedback on the report does.</p>
    <div class="task-bulk-actions"><button type="button" class="btn" data-rv-cancel>Cancel</button>
      <span class="task-bulk-error" role="status"></span>
      <button type="submit" class="primary" data-rv-submit>Start ${again?"re-review":"review"}</button></div></form>`;
  const previousFocus=document.activeElement;
  document.body.appendChild(overlay);
  const form=overlay.querySelector("form"), area=overlay.querySelector(".rv-now-text");
  const error=overlay.querySelector(".task-bulk-error"), submit=overlay.querySelector("[data-rv-submit]");
  area.value=RV_NOW_TEXT.has(tid)?RV_NOW_TEXT.get(tid):waiting;
  let saving=false;
  // Closing keeps what was typed for the next time the dialog opens.
  const close=()=>{ if(saving) return; overlay.remove(); if(previousFocus&&previousFocus.isConnected) previousFocus.focus(); };
  overlay.querySelector("[data-rv-cancel]").addEventListener("click",close);
  // A text selection dragged out of the box ends on the backdrop: only a click that began there closes.
  let pressed=null;
  overlay.addEventListener("mousedown",event=>{ pressed=event.target; });
  overlay.addEventListener("click",event=>{ if(event.target===overlay&&pressed===overlay) close(); });
  area.addEventListener("input",()=>RV_NOW_TEXT.set(tid,area.value));
  overlay.addEventListener("keydown",event=>{
    if(event.key==="Escape"){ event.preventDefault(); close(); }
    else if(event.key==="Enter"&&(event.ctrlKey||event.metaKey)){ event.preventDefault(); form.requestSubmit(); }
    else if(event.key==="Tab"){
      const controls=[...form.querySelectorAll("textarea, button")];
      const first=controls[0], last=controls[controls.length-1];
      if(event.shiftKey&&document.activeElement===first){ event.preventDefault(); last.focus(); }
      else if(!event.shiftKey&&document.activeElement===last){ event.preventDefault(); first.focus(); }
    }
  });
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(saving) return;
    saving=true; submit.disabled=true; error.textContent="";
    try{
      const j=await reviewPostCall("/api/reviews/auto-review",{task_id:tid,instructions:area.value});
      RV_NOW_TEXT.delete(tid);
      saving=false; close();
      if(btn) btn.disabled=true;
      notifyCard({title:`Review of ${tid} queued`,body:`Workspace ${j.workspace||"?"}${j.manifest?` (${j.manifest})`:""}${area.value.trim()?", with your instructions":""}. You'll be notified when it is done.`,tone:"ok"});
      await reviewTasksReload();
      if(typeof refreshActionQueue==="function") refreshActionQueue();
      if(typeof pollAlign==="function"&&j.job) pollAlign(j.job);
    }catch(e){
      saving=false;
      if(overlay.isConnected){ error.textContent=String(e.message||e); submit.disabled=false; }
      else notifyCard({title:`Review of ${tid}`,body:String(e.message||e),tone:"bad"});
    }
  });
  area.focus();
}
// The task owner's record changed (instructions kept or withdrawn): show it.
async function reviewTasksReload(){
  const tr=await fetch("/api/tasks",{cache:"no-store"});
  if(!tr.ok) return;
  const d=await tr.json(); TASKS=d.tasks||d; if(d.workspaces) WORKSPACES=d.workspaces;
  render();
}
document.addEventListener("click",e=>{
  const b=e.target.closest("[data-review-now]"); if(!b) return;
  e.preventDefault(); e.stopPropagation();
  reviewNow(b.dataset.reviewNow,b);
},true);  // capture: the button sits inside a clickable review row
// Withdraw the instructions that wait for the next pass.
document.addEventListener("click",async e=>{
  const line=e.target.closest&&e.target.closest(".rv-told"); if(!line) return;
  e.stopPropagation();   // the line sits inside a clickable review row
  const drop=e.target.closest("[data-told-drop]"); if(!drop) return;
  e.preventDefault();
  drop.disabled=true;
  try{
    await reviewPostCall("/api/reviews/instructions",{task_id:line.dataset.reviewTold,text:""});
    RV_NOW_TEXT.delete(line.dataset.reviewTold);
    await reviewTasksReload();
  }catch(error){
    const msg=line.querySelector(".rv-fb-msg");
    if(msg) msg.textContent=String(error.message||error);
    drop.disabled=false;
  }
},true);

// ---- manual review: Take on by hand / Free workspace ----
async function reviewTake(tid,line,btn){
  const slot=(line.querySelector(".rv-ws-pick")||{}).value, msg=line.querySelector(".rv-ws-msg");
  const sync=!!(line.querySelector(".rv-ws-sync-box")||{}).checked;
  if(!slot){ if(msg) msg.textContent="Pick a workspace first."; return; }
  const label=(wsRoster().find(s=>s.slot===slot)||{}).label||slot;
  if(!confirm(`Take ${tid} on by hand in ${label}?\n\nThe portal ${sync?"syncs the workspace to the latest revision of its manifest, ":""}occupies it with this review and checks the PR branches out there. `
    +`No AI runs and nothing is posted. Automatic reviews of this feature wait until you free the workspace.`)) return;
  btn.disabled=true;
  const job=await wsSlotPost(slot,{action:"occupy",type:"task",task_id:tid,sync},msg);
  if(!job){ btn.disabled=false; return; }
  const ok=job.status==="done";
  notifyCard({title:ok?`${tid} is in ${label}`:`${tid} was not taken on`,body:job.message||"",tone:ok?"ok":"bad"});
  render();
}
async function reviewFree(slot,line,btn){
  const s=wsRoster().find(x=>x.slot===slot)||{};
  if(!confirm(`Free ${s.label||slot}?\n\nEvery repository returns to its manifest revision and the workspace is synced. `
    +(s.purpose==="review"?"Local changes in a review workspace are discarded."
      :"You will be asked before stashing changes or returning an unexpected branch."))) return;
  btn.disabled=true;
  const job=await wsSlotPost(slot,{action:"free"},line.querySelector(".rv-ws-msg"));
  if(!job){ btn.disabled=false; return; }
  if(job.status==="approval_required") wsReturnApprovalDialog(slot,job);
  render();
}
document.addEventListener("click",e=>{
  const line=e.target.closest&&e.target.closest(".rv-ws-line"); if(!line) return;
  e.stopPropagation();   // the line sits inside a clickable review row
  const take=e.target.closest("[data-review-take]"), free=e.target.closest("[data-review-free]");
  if(take){ e.preventDefault(); reviewTake(take.dataset.reviewTake,line,take); }
  else if(free){ e.preventDefault(); reviewFree(free.dataset.reviewFree,line,free); }
},true);

// ---- feedback on the report: Revise with feedback / withdraw ----
async function reviewFeedbackPost(body){
  const r=await fetch("/api/reviews/feedback",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok||j.error) throw new Error(j.error||("HTTP "+r.status));
  const tr=await fetch("/api/tasks",{cache:"no-store"});
  if(tr.ok){ const d=await tr.json(); TASKS=d.tasks||d; if(d.workspaces) WORKSPACES=d.workspaces; }
  return j;
}
async function reviewFeedbackSend(box,btn){
  const tid=box.dataset.reviewFb, area=box.querySelector(".rv-fb-text"), msg=box.querySelector(".rv-fb-msg");
  const text=((area&&area.value)||"").trim();
  const task=TASKS.find(x=>x.id===tid), waiting=task?reviewFeedbackWaiting(task).length:0;
  if(!text&&!waiting){ if(msg) msg.textContent="Write the feedback first."; if(area) area.focus(); return; }
  btn.disabled=true;
  try{
    const j=await reviewFeedbackPost({task_id:tid,action:text?"add":"apply",text});
    RV_FEEDBACK_TEXT.delete(tid);
    notifyCard(j.queued
      ?{title:`Revising ${tid} with your feedback`,body:`Workspace ${j.workspace||"?"}. The revised report replaces the current one; you'll be notified when it is done.`,tone:"ok",link:`review/${tid}`}
      :{title:`Feedback on ${tid} saved`,body:`The revision did not start: ${j.reason||"unknown reason"}. The next review of ${tid} applies it.`,tone:"warn",link:`review/${tid}`});
    render();
    if(typeof refreshActionQueue==="function") refreshActionQueue();
    if(typeof pollAlign==="function"&&j.job) pollAlign(j.job);
  }catch(e){
    if(msg) msg.textContent=String(e.message||e);
    btn.disabled=false;
  }
}
async function reviewFeedbackDrop(box,btn){
  const msg=box.querySelector(".rv-fb-msg");
  btn.disabled=true;
  try{
    await reviewFeedbackPost({task_id:box.dataset.reviewFb,action:"drop",feedback_id:btn.dataset.fbDrop});
    render();
  }catch(e){
    if(msg) msg.textContent=String(e.message||e);
    btn.disabled=false;
  }
}
document.addEventListener("click",e=>{
  const box=e.target.closest&&e.target.closest(".rv-fb"); if(!box) return;
  e.stopPropagation();   // the box sits inside a clickable review row
  const send=e.target.closest("[data-fb-send]"), drop=e.target.closest("[data-fb-drop]");
  if(send){ e.preventDefault(); reviewFeedbackSend(box,send); }
  else if(drop){ e.preventDefault(); reviewFeedbackDrop(box,drop); }
},true);
document.addEventListener("input",e=>{
  const area=e.target.closest&&e.target.closest(".rv-fb-text"); if(!area) return;
  RV_FEEDBACK_TEXT.set(area.closest(".rv-fb").dataset.reviewFb,area.value);
},true);
// A re-render rebuilds the rows: put the caret back in the feedback being typed.
function reviewFeedbackFocus(root){
  const area=document.activeElement;
  if(!area||!area.classList||!area.classList.contains("rv-fb-text")||!root.contains(area)) return null;
  const tid=area.closest(".rv-fb").dataset.reviewFb, at=[area.selectionStart,area.selectionEnd];
  return ()=>{
    const next=root.querySelector(`.rv-fb[data-review-fb="${CSS.escape(tid)}"] .rv-fb-text`);
    if(next){ next.focus(); next.setSelectionRange(at[0],at[1]); }
  };
}

// ---- served-mode detection: enables editing + live data ----
async function init(){
  try{
    const h=await fetch("/health",{cache:"no-store"});
    if(h.ok){
      SERVED=true;
      const badge=document.getElementById("modebadge");
      badge.textContent="editable"; badge.className="mode edit";
      // The page was rendered for this request with every section's data in it
      // (never cached); only the settings status is not part of it.
      pulseLastFetch=Date.now();
      fetch("/api/settings",{cache:"no-store"}).then(r=>r.ok?r.json():null)
        .then(j=>{ if(j&&j.status){ PULSE_STATUS=j.status; if(activeSection==="overview") renderPulse(); } })
        .catch(()=>{});
      notifyStart();
      const aiBtn=document.getElementById("ai-open");
      if(aiBtn){ aiBtn.addEventListener("click",()=>AI.open?aiClose():aiOpen()); aiSyncButton(); }
    }
  }catch(e){ /* file:// — stay read-only with embedded data */ }
  document.getElementById("total").textContent=
    `${TASKS.length} tasks · ${bugList().filter(b=>b.open).length} open bugs`;
  buildFilters();
  buildColumns();
  render();
  buildBugFilters();
  buildBugTabs();
  buildSections();
  initOverviewTiles();
  const shell=document.getElementById("portal-shell");
  const collapse=document.getElementById("nav-collapse");
  if(shell && collapse){
    shell.classList.toggle("sidebar-collapsed",portalLayout.sidebarCollapsed);
    collapse.setAttribute("aria-label",portalLayout.sidebarCollapsed?"Expand navigation":"Collapse navigation");
    const lbl=collapse.querySelector(".collapse-label");
    if(lbl) lbl.textContent=portalLayout.sidebarCollapsed?"Expand navigation":"Collapse navigation";
    collapse.addEventListener("click",()=>{
      const collapsed=shell.classList.toggle("sidebar-collapsed");
      collapse.setAttribute("aria-label",collapsed?"Expand navigation":"Collapse navigation");
      const nextLbl=collapse.querySelector(".collapse-label");
      if(nextLbl) nextLbl.textContent=collapsed?"Expand navigation":"Collapse navigation";
      savePortalLayout({sidebarCollapsed:collapsed});
    });
  }
  const updateClock=()=>{
    const clock=document.getElementById("local-clock");
    if(clock){
      clock.textContent=
        new Intl.DateTimeFormat(undefined,{hour:"2-digit",minute:"2-digit",
          ...(prefs.clock==="auto"?{}:{hour12:prefs.clock==="12"})}).format(new Date());
    }
  };
  updateClock();
  window.__updateClock=updateClock;
  document.body.classList.toggle("compact-tables",prefs.compact);
  setInterval(updateClock,30000);
  renderOverview();
  renderPrs();
  renderRaid();
  if(!applyHash()) selectSection(activeSection);
  const ck=document.getElementById("cmdk-open"); if(ck) ck.addEventListener("click",openCmdk);
  if(SERVED){
    refreshActionQueue();
    restartActionPoll();
    restartPulsePoll();
  }
}

// --- routine days (pure: scheduleDaysLabel; tests cut from here) ---
const WEEK_DAYS=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const DAY_PRESETS=[["Every day",WEEK_DAYS],["Sun–Thu",["Sun","Mon","Tue","Wed","Thu"]],
  ["Mon–Fri",["Mon","Tue","Wed","Thu","Fri"]]];
function scheduleDaysLabel(days){
  const set=WEEK_DAYS.filter(d=>(days||[]).includes(d));
  const preset=DAY_PRESETS.find(([,ds])=>ds.length===set.length&&ds.every(d=>set.includes(d)));
  if(preset) return preset[0]==="Every day"?"daily":preset[0];
  return set.length?set.join(", "):"no days";
}
// --- end routine days ---

// ---- Settings section ----
// Portal settings (server, journaled, revision-checked) + browser preferences.
let actionPollTimer=null;
function restartActionPoll(){
  if(!SERVED) return;
  if(actionPollTimer){ clearInterval(actionPollTimer); actionPollTimer=null; }
  if(prefs.actionPollMs) actionPollTimer=setInterval(refreshActionQueue,prefs.actionPollMs);
}
let SETTINGS=BOOT.settings||null;
let settingsMsg={text:"",tone:""};
const ROUTINE_STEP_LABELS={reviews:"Reviews",prs:"PRs (no Jira sync)",bugs:"Bugs",
  ref_sync:"Sync read-only reference workspaces",workspaces:"Workspaces",team:"Team activity",
  review_learn:"Review learning (pr-review learns from colleague reviews)",ai:"AI summary in the brief"};
// Generic forms for the flat setting groups. [key, label, hint]; the type
// comes from the default value (bool / int / list of machine names / text).
const SETTING_GROUPS=[
  ["ai","AI assistance",[
    ["enabled","Allow AI runs","Explain/Ask, the brief paragraph and CI triage (Copilot CLI). Off blocks these; automatic reviews have their own switch under Reviews."],
    ["model","Model","Copilot CLI --model; \u201cfusion\u201d lets Copilot pick per request."],
    ["daily_cap","Runs per day","hard cap for Explain/Ask, the brief and CI triage; 0 disables"],
    ["timeout_s","Run timeout","seconds, Explain/Ask/brief"],
    ["allow_jira_github_reads","Allow Jira / GitHub reads","read-only lookups during AI runs; these runs never write to GitHub"]]],
  ["reviews","Reviews",[
    ["post_blocker","Post blockers","finding severities that Post comments / Post verdict send to GitHub; a severity switched off stays in the review draft only"],
    ["post_suggestion","Post suggestions",""],
    ["post_nit","Post nits",""],
    ["post_question","Post questions",""],
    ["post_praise","Post praise","positive remarks; off by default"],
    ["impact_full_from","Review every line from impact","a review's impact score (1-5, assessed by the review) from which Reviews suggests reading every line"],
    ["impact_skim_from","Skim from impact","impact score from which Reviews suggests skimming; below it the review is marked Post as is"],
    ["auto_review","Automatic HSI reviews","on schedule (Automations), find open, ready PRs in the repos below and have pr-review review each feature in a review workspace; \u201cFind HSI reviews\u201d in Reviews works even when off"],
    ["auto_repos","HSI repos","comma-separated owner/repo; a PR here starts a review, bundled with the PRs delivered with it"],
    ["auto_max_per_run","Reviews per run","most reviews one scheduled run may start"],
    ["auto_max_per_day","Reviews per day","most automatic reviews started in a day; 0 disables"],
    ["auto_concurrency","Reviews at once","reviews running at the same time, one review workspace each"],
    ["auto_max_age_days","Ignore PRs older than","days since a PR was opened; older PRs that are not tracked yet are left out of automatic reviews; 0 = no limit"],
    ["auto_skip_bases","Ignore target branches","comma-separated branch names; PRs that target one are left out of automatic reviews"],
    ["auto_quiet_min","Quiet period after a push","minutes a PR\u2019s head must be unchanged (and its last comment this old) before it is reviewed"],
    ["auto_rereview","Re-review on new commits","review again when a reviewed PR gets new commits"],
    ["auto_rereview_author","Re-review on author comments","review again when the author commented or replied since the review"],
    ["auto_rereview_others","Re-review on reviews by others","review again when someone else reviewed or commented since the review"],
    ["auto_timeout_s","Review timeout","seconds per review run; a run over it is stopped and counts as failed"],
    ["auto_model","Review model","Claude model for the review; empty = the default model"],
    ["auto_max_attempts","Attempts per head","failed attempts on the same head before the review is left to you"],
    ["auto_required_checks","Required checks","knowledge sources a review of new code must consult, read from the run's Claude transcript; a review that skipped one fails and its report is not accepted. Out of: kb (pr-review KB brief), threads (existing review threads), ip (an IP skill), neo (RTL, neo-ask), morpheus (firmware readers), hw-arch, sw-arch (fw-arch or a sw-arch skill). Empty = nothing is checked"],
    ["auto_check_waivers","Allow \u201cnot applicable\u201d","let the review run declare a required source not applicable to its PRs, with a reason (shown on the review); the KB brief and the existing threads can never be waived"],
    ["auto_budget_feature_ktok","Token budget per feature","thousand tokens (input + output + cache) all automatic review runs of one feature may use; once reached no further run starts and a running one is stopped. 0 = no limit"],
    ["auto_budget_day_ktok","Token budget per day","thousand tokens the automatic review runs of one day may use; once reached no further run starts that day. 0 = no limit"],
    ["auto_feedback_teach","Learn from feedback","when you send feedback on a report, the revising run also records its reusable lessons in the pr-review knowledge base (memoir)"],
    ["auto_post_comments","Post comments automatically","post the findings of an automatic review without a click, when its impact allows (below)"],
    ["auto_post_verdict","Post verdict automatically","also post a non-approval verdict (comment / request changes); approvals are always yours"],
    ["auto_post_max_impact","Post automatically up to impact","only reviews whose impact score is at most this are posted without a click"],
    ["handled_back_code","Handled: back on new commits","a handled review (your review is posted, or you marked it handled) needs you again when one of its PRs gets new commits"],
    ["handled_back_author","Handled: back on author comments","a handled review needs you again when the author commented or replied after it"],
    ["handled_back_others","Handled: back on reviews by others","a handled review needs you again when someone else reviewed or commented after it"]]],
  ["machines","Machines",[
    ["live_targets","Live-status machines","comma-separated targets kept on a persistent ssh status link"],
    ["live_interval_s","Live update interval","seconds between probes on the live link"],
    ["power_checks","Check power at expected transitions","EC2 read only at lease end or during a pending transition; no SSH probes or power actions"],
    ["power_grace_s","Lease-end grace","seconds after expected lease end before checking power"],
    ["power_retry_s","Power-check retry spacing","seconds between bounded follow-up checks"],
    ["power_retry_limit","Power-check retries","additional attempts after the first check; 0 disables retries"],
    ["pilot_jobs","Show machine-pilot jobs","list local job runs (and leftover jobs of the retired BMC bmcjob) in the Machines job view"],
    ["pilot_jobs_days","Machine-pilot history","days of finished pilot jobs to list; running ones always show"],
    ["job_retention_days","Job record retention","days to keep finished ~/.jobs records of every runner (pilot, flash, mctl copies); 0 keeps all"],
    ["pilot_bmc_on_refresh","Read leftover bmcjobs on Refresh","Refresh status also lists jobs left on BMCs by the retired bmcjob, on targets with an mctl BMC (read-only; a rejected login is not retried for 6 h)"],
    ["pilot_poll_s","Pilot job poll interval","seconds between reads of the local job dirs for start/finish notices"]]],
  ["terminals","Terminals",[
    ["launcher","Default launcher","where \u201c>_ Terminal\u201d, BMC and log buttons open; every button\u2019s \u25be offers the other",
      [["windows_terminal","Windows Terminal window"],["browser","Browser pop-up"]]],
    ["wt_window","Windows Terminal window name","wt -w <name>: launches add tabs to this window; \u201cnew\u201d always opens a new window"],
    ["wt_distro","WSL distro","empty = the distro the portal runs in"],
    ["max_sessions","Max open sessions","browser panes plus pending launches"],
    ["idle_close_min","Console idle close","minutes without output or input before a browser console disconnects; 0 = never"],
    ["uart_shared_confirm","Confirm shared input to UART","ask before Shared input types into a UART console"],
    ["presets","Console presets","saved multi-pane layouts; create them in Machines \u203a \u229e Console"]]],
  ["automations","Automations",[
    ["enabled","Scheduling","master switch for the cron tick; Run now still works"],
    ["max_concurrent","Concurrent runs","runs the tick may have live at once"],
    ["retention_days","Run history retention","days of finished runs kept; 0 keeps forever"],
    ["history_limit","Runs listed","recent runs shown in the section"]]],
  ["maintenance","Maintenance",[
    ["lock_lease_min","Edit lock lease","minutes without a heartbeat after which a maintenance session\u2019s edit lock is stale and the next session takes it over"],
    ["lock_dead_grace_min","Edit lock grace, holder gone","minutes without a heartbeat when the holding session\u2019s process no longer exists; not above the lease"]]],
  ["one_on_one","1:1s",[
    ["cadence_days","Cadence target","days between 1:1s with a member; the 1:1 tab marks a later one as overdue"],
    ["stale_carry","Stale after carried","an open loop still open after this many 1:1s is flagged to keep or drop"],
    ["ai_pass","AI pass on Finish","Finish asks the AI for more loops, loop updates and recap lines; off = marked lines only. The AI gets no tools and private lines never reach the recap"],
    ["ai_model","1:1 AI model","model of the 1:1 AI pass and prep digest; empty = the AI model above"],
    ["prep_digest","Prep digest","offer an AI digest of open loops, last recap and prep text in the 1:1 tab"],
    ["confluence_fetch","Read prep page from Confluence","offer the read-only fetch of the member\u2019s prep page; pasting the text stays available"]]],
  ["notify","Notifications",[
    ["enabled","Pop-up notifications","master switch"],
    ["queue","Action queue","an action changes status, finishes, fails, is cancelled or needs approval"],
    ["machine_jobs","Machine jobs","a machine job starts, changes status, finishes, fails or is cancelled"],
    ["ai","AI runs","an AI answer or an automatic review finishing"],
    ["status_updates","Nonterminal status updates","queued, running, cancelling and unconfirmed status; outcomes and approval prompts remain enabled when off"],
    ["reachability","Machine reachability","a live-status machine went down or came back"],
    ["windows_toast","Windows toast when no tab is open","via powershell.exe from WSL"]]],
  ["live_updates","Automatic updates",[
    ["enabled","Automatic updates","master switch: watch resource databases and update open tabs"],
    ["tasks","Watch Tasks",""],["workspaces","Watch Workspaces",""],["bugs","Watch Bugs",""],
    ["prs","Watch PRs",""],["raid","Watch RAID",""],["team","Watch Team",""],
    ["delegation","Watch Machines","machine job log"],["pr_failures","Watch CI triage","Overview triage panel"],
    ["scan_interval_s","Scan interval","seconds between database metadata checks (server)"],
    ["quiet_ms","Quiet period","ms a database must stay unchanged before tabs are told (server)"],
    ["replay_events","Replay buffer","events kept for tabs that reconnect; older gaps trigger a full resync (server)"],
    ["push_stream","Push updates (stream)","off: tabs poll instead of keeping a stream open"],
    ["keepalive_s","Stream keepalive","seconds of idle between stream keepalives"],
    ["state_interval_s","Status refresh on stream","seconds between machine/AI status pushes on an idle stream"],
    ["poll_interval_s","Poll interval","seconds; used when push is off or the stream fails"],
    ["auto_reload","Reload sections automatically","off: changes are listed as Pending until you press Refresh"],
    ["popups","Change pop-ups","show a pop-up for each detected change"],
    ["history_limit","Updates history size","entries kept per tab"],
    ["detail_limit","Details per update","record changes listed per entry"],
    ["refresh_delay_ms","Reload delay","ms to batch bursts of changes before reloading"]]]];
function settingField(group,[key,label,hint,options],values,dis){
  const v=values[key], def=((SETTINGS.defaults||{})[group]||{})[key];
  const id=`sg-${group}-${key}`;
  if(options)
    return `<label class="set-row"><span class="set-lbl">${esc(label)}</span>
      <select id="${id}" data-g="${group}" data-k="${key}"${dis}>${options.map(([o,t])=>
        `<option value="${esc(o)}"${o===v?" selected":""}>${esc(t)}</option>`).join("")}</select>
      <small>${esc(hint)}</small></label>`;
  if(group==="terminals"&&key==="presets"){
    const ps=Array.isArray(v)?v:[];
    return `<div class="set-row"><span class="set-lbl">${esc(label)}</span>
      ${ps.length?`<ul class="term-presets">${ps.map(pr=>`<li><b>${esc(pr.name)}</b>
        <small>${esc(pr.layout)} \u00b7 ${pr.panes.length} pane(s): ${esc(pr.panes.map(termPaneLabel).join(", "))}</small>
        <button type="button" class="btn" data-preset-del="${esc(pr.name)}"${dis}>Delete</button></li>`).join("")}</ul>`
        :`<small>None saved.</small>`}
      <small>${esc(hint)}</small></div>`;
  }
  if(typeof def==="boolean")
    return `<label class="set-row"><input type="checkbox" id="${id}" data-g="${group}" data-k="${key}"${v?" checked":""}${dis}>
      <span>${esc(label)}${hint?`<small>${esc(hint)}</small>`:""}</span></label>`;
  if(typeof def==="number"){
    const [lo,hi]=((SETTINGS.group_limits||{})[group]||{})[key]||[0,9999];
    return `<label class="set-row"><span class="set-lbl">${esc(label)}</span>
      <input type="number" id="${id}" data-g="${group}" data-k="${key}" min="${lo}" max="${hi}" step="1" value="${esc(v)}" required${dis}>
      <small>${esc(hint)} (${lo}\u2013${hi})</small></label>`;
  }
  const list=Array.isArray(def);
  return `<label class="set-row"><span class="set-lbl">${esc(label)}</span>
    <input type="text" id="${id}" data-g="${group}" data-k="${key}"${list?' data-list="1"':""}
      value="${esc(list?(v||[]).join(", "):v==null?"":v)}"${list||def===""?"":" required"}${dis}>
    <small>${esc(hint)}</small></label>`;
}
// Options most people never change: folded under "Advanced" in their group.
const SETTING_ADVANCED={
  ai:["timeout_s"],
  reviews:["auto_max_age_days","auto_skip_bases","auto_quiet_min","auto_timeout_s","auto_model","auto_max_attempts",
    "auto_required_checks","auto_check_waivers","auto_budget_feature_ktok","auto_budget_day_ktok",
    "handled_back_code","handled_back_author","handled_back_others"],
  machines:["live_interval_s","power_grace_s","power_retry_s","power_retry_limit","job_retention_days",
    "pilot_bmc_on_refresh","pilot_poll_s"],
  terminals:["wt_window","wt_distro","max_sessions","idle_close_min"],
  automations:["max_concurrent","retention_days","history_limit"],
  maintenance:["lock_lease_min","lock_dead_grace_min"],
  live_updates:["scan_interval_s","quiet_ms","replay_events","push_stream","keepalive_s","state_interval_s",
    "poll_interval_s","history_limit","detail_limit"]};
function settingGroupHtml([group,title,fields],values,dis){
  const late=new Set(SETTING_ADVANCED[group]||[]), defs=(SETTINGS.defaults||{})[group]||{};
  const html=list=>list.map(f=>settingField(group,f,values,dis)).join("");
  const main=fields.filter(([k])=>!late.has(k)), rest=fields.filter(([k])=>late.has(k));
  const changed=rest.filter(([k])=>JSON.stringify(values[k])!==JSON.stringify(defs[k])).length;
  return `<fieldset class="set-steps"><legend>${esc(title)}</legend>${html(main)}`
    +(rest.length?`<details class="set-advanced"><summary>Advanced (${rest.length}${changed?`, ${changed} changed from default`:""})</summary>${html(rest)}</details>`:"")
    +`</fieldset>`;
}
let groupsMsg={text:"",tone:""};
function renderGroupSettings(values){
  const box=document.getElementById("set-groups"); if(!box) return;
  if(!SETTINGS||!SETTINGS.settings||!SETTINGS.settings.ai){ box.innerHTML='<div class="empty">Loading\u2026</div>'; return; }
  const dis=SERVED?"":" disabled", src=values||SETTINGS.settings;
  const perm=("Notification" in window)?Notification.permission:"unsupported";
  box.innerHTML=`<form id="set-groups-form" class="set-form">
    <div class="set-groups">${SETTING_GROUPS.map(row=>settingGroupHtml(row,src[row[0]]||{},dis)).join("")}</div>
    <div class="set-row"><span class="set-lbl">Desktop notifications in this browser</span>
      <button type="button" class="btn" id="notify-perm"${perm==="granted"||perm==="unsupported"?" disabled":""}>${
        perm==="granted"?"\u2713 Allowed":perm==="denied"?"Blocked \u2014 allow in the browser\u2019s site settings":perm==="unsupported"?"Not supported":"Allow desktop notifications"}</button>
      <button type="button" class="btn" id="notify-test">Show a test notification</button>
      <small>Without permission, notifications appear as cards in the corner of the portal.</small></div>
    <div class="set-actions">
      <button type="submit" class="primary"${dis}>Save</button>
      <button type="button" class="btn" data-groups-defaults${dis}>Fill in defaults</button>
      <span class="set-msg ${esc(groupsMsg.tone)}" role="status" aria-live="polite">${esc(groupsMsg.text)}</span>
    </div></form>`;
  const form=document.getElementById("set-groups-form");
  form.addEventListener("submit",ev=>{ ev.preventDefault(); saveGroupSettings(form); });
  form.querySelectorAll("[data-preset-del]").forEach(b=>b.addEventListener("click",async()=>{
    if(!confirm("Delete console preset \u201c"+b.dataset.presetDel+"\u201d?")) return;
    try{ await termSavePresets(termPresets().filter(p=>p.name!==b.dataset.presetDel));
      groupsMsg={text:"Preset deleted",tone:"ok"}; }
    catch(error){ groupsMsg={text:error.message,tone:"bad"}; }
    renderGroupSettings();
  }));
  form.querySelector("[data-groups-defaults]").addEventListener("click",()=>{
    groupsMsg={text:"Defaults filled in \u2014 Save to apply.",tone:""};
    renderGroupSettings(SETTINGS.defaults);
  });
  document.getElementById("notify-perm").addEventListener("click",async()=>{
    try{ await Notification.requestPermission(); }catch(e){ /* older API */ }
    renderGroupSettings();
  });
  document.getElementById("notify-test").addEventListener("click",()=>{
    const ev={seq:Date.now(),title:"Team Portal notification test",body:"This is how a finished job is announced.",tone:"ok",link:"#settings"};
    if(!notifyDesktop(ev)) notifyCard(ev);
  });
}
function groupFormValues(form){
  const out={};
  form.querySelectorAll("[data-g]").forEach(el=>{
    const g=el.dataset.g, k=el.dataset.k; out[g]=out[g]||{};
    out[g][k]=el.type==="checkbox"?el.checked:el.type==="number"?Number(el.value)
      :el.dataset.list?el.value.split(/[\s,]+/).filter(Boolean):el.value.trim();
  });
  return out;
}
async function saveGroupSettings(form){
  // An invalid field in a folded section cannot show its message: open that section first.
  form.querySelectorAll?.("details:not([open])").forEach(d=>{ if(d.querySelector(":invalid")) d.open=true; });
  if(!form.reportValidity()) return;
  const btn=form.querySelector("button[type=submit]"); btn.disabled=true;
  form.querySelector(".set-msg").textContent="Saving\u2026";
  let saved=false;
  try{
    const r=await fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({revision:SETTINGS.revision,settings:groupFormValues(form)})});
    const data=await r.json().catch(()=>({}));
    if(!r.ok){
      groupsMsg={text:(r.status===409?"Someone else changed settings meanwhile; Save again to apply yours. ":"")+(data.error||"HTTP "+r.status),tone:"bad"};
      if(r.status===409) await reloadSettingsValues();
    }else{
      saved=true;
      SETTINGS={settings:data.settings,defaults:data.defaults,revision:data.revision,limits:data.limits,
        group_limits:data.group_limits,status:data.status};
      BOOT.settings=SETTINGS;
      groupsMsg={text:data.changed.length?`Saved ${data.changed.length} change(s)`:"No changes",tone:data.changed.length?"ok":""};
      applyLiveSettings();
    }
  }catch(error){ groupsMsg={text:"Save failed: "+error.message,tone:"bad"}; }
  // Only a saved form is drawn again; a failed one keeps what was typed, the other is untouched.
  if(saved) renderGroupSettings(); else settingsFormMessage(form,groupsMsg);
}
function settingsFormMessage(form,message){
  const box=form.querySelector(".set-msg");
  box.textContent=message.text; box.className="set-msg "+message.tone;
  form.querySelector("button[type=submit]").disabled=false;
}
// Someone else saved first: take their values and revision, so a second Save applies this
// form on purpose, without redrawing the forms being edited.
async function reloadSettingsValues(){
  const r=await fetch("/api/settings",{cache:"no-store"});
  if(!r.ok) throw new Error("HTTP "+r.status);
  SETTINGS=await r.json(); BOOT.settings=SETTINGS;
}
const ROUTINE_NUMBERS=[
  ["snapshot_keep","Daily DB snapshots kept","days"],
  ["queue_retention_days","Keep finished queue actions","days"],
  ["activity_window_hours","Team activity window","hours"],
  ["brief_stale_hours","Mark the brief stale after","hours"],
  ["review_learn_batches","Review learning: model runs per day","runs"]];
async function loadSettings(){
  if(!SERVED) return;
  try{
    const r=await fetch("/api/settings",{cache:"no-store"});
    if(!r.ok) throw new Error("HTTP "+r.status);
    SETTINGS=await r.json();
  }catch(error){ settingsMsg={text:"Could not load settings: "+error.message,tone:"bad"}; }
}
function renderSettings(){
  renderRoutineSettings(); renderGroupSettings(); renderSettingsStatus(); renderPrefs();
  if(SERVED&&!(SETTINGS&&SETTINGS.status)){
    loadSettings().then(()=>{ renderRoutineSettings(); renderGroupSettings(); renderSettingsStatus(); });
  }
}
function renderRoutineSettings(values){
  const box=document.getElementById("set-routine"); if(!box) return;
  if(!SETTINGS){ box.innerHTML='<div class="empty">Loading…</div>'; return; }
  const r=values||SETTINGS.settings.routine, lim=SETTINGS.limits||{}, dis=SERVED?"":" disabled";
  const chk=(k,label,hint)=>`<label class="set-row"><input type="checkbox" data-r="${k}"${r[k]?" checked":""}${dis}>
    <span>${esc(label)}${hint?`<small>${esc(hint)}</small>`:""}</span></label>`;
  box.innerHTML=(SERVED?"":`<div class="ro-note">Read-only. Open the served portal to change portal settings.</div>`)
    +`<form id="set-routine-form" class="set-form">
    ${chk("enabled","Run the daily routine","Off disables the systemd timer; you can still run it by hand.")}
    <label class="set-row"><span class="set-lbl">Run time</span>
      <input type="time" step="60" data-r="time" value="${esc(r.time)}" required${dis}>
      <small>local time · the timer may add up to 2 min random delay</small></label>
    <fieldset class="set-steps set-days"><legend>Run on</legend>
      ${WEEK_DAYS.map(d=>`<label><input type="checkbox" data-day="${d}"${(r.days||[]).includes(d)?" checked":""}${dis}> ${d}</label>`).join("")}
      <span class="set-presets">${DAY_PRESETS.map(([l,ds])=>`<button type="button" class="btn" data-days="${ds.join(",")}"${dis}>${esc(l)}</button>`).join("")}</span>
      <small>Unchecked days (e.g. Fri–Sat) are skipped; check them to run on weekends too.</small></fieldset>
    ${chk("auto_restart","Restart the portal automatically if unhealthy","only when no action is queued or running")}
    <fieldset class="set-steps"><legend>Refresh steps</legend>
      ${Object.entries(ROUTINE_STEP_LABELS).map(([k,l])=>`<label><input type="checkbox" data-step="${k}"${r.steps[k]?" checked":""}${dis}> ${esc(l)}</label>`).join("")}
      <small>Health, queue, integrity, housekeeping and self-test always run.</small></fieldset>
    <div class="set-nums">${ROUTINE_NUMBERS.map(([k,l,u])=>{ const [lo,hi]=lim[k]||[1,999];
      return `<label class="set-row"><span class="set-lbl">${esc(l)}</span>
        <input type="number" data-r="${k}" min="${lo}" max="${hi}" step="1" value="${esc(r[k])}" required${dis}>
        <small>${esc(u)} (${lo}–${hi})</small></label>`; }).join("")}</div>
    <div class="set-actions">
      <button type="submit" class="primary"${dis}>Save portal settings</button>
      <button type="button" class="btn" data-set-defaults${dis}>Fill in defaults</button>
      <span class="set-msg ${esc(settingsMsg.tone)}" role="status" aria-live="polite">${esc(settingsMsg.text)}</span>
    </div></form>`;
  const form=document.getElementById("set-routine-form");
  form.addEventListener("submit",ev=>{ ev.preventDefault(); saveRoutineSettings(form); });
  form.querySelectorAll("[data-days]").forEach(b=>b.addEventListener("click",()=>{
    const want=b.dataset.days.split(",");
    form.querySelectorAll("[data-day]").forEach(el=>{ el.checked=want.includes(el.dataset.day); });
  }));
  form.querySelector("[data-set-defaults]").addEventListener("click",()=>{
    settingsMsg={text:"Defaults filled in — Save to apply.",tone:""};
    renderRoutineSettings(SETTINGS.defaults.routine);
  });
}
function routineFormValues(form){
  const out={steps:{},days:[]};
  form.querySelectorAll("[data-r]").forEach(el=>{
    out[el.dataset.r]=el.type==="checkbox"?el.checked:el.type==="number"?Number(el.value):el.value;
  });
  form.querySelectorAll("[data-step]").forEach(el=>{ out.steps[el.dataset.step]=el.checked; });
  form.querySelectorAll("[data-day]").forEach(el=>{ if(el.checked) out.days.push(el.dataset.day); });
  return out;
}
async function saveRoutineSettings(form){
  if(!form.reportValidity()) return;
  if(!form.querySelector("[data-day]:checked")){
    settingsMsg={text:"Pick at least one run day, or turn the routine off.",tone:"bad"};
    form.querySelector(".set-msg").textContent=settingsMsg.text;
    form.querySelector(".set-msg").className="set-msg bad";
    return;
  }
  const btn=form.querySelector("button[type=submit]"); btn.disabled=true;
  settingsMsg={text:"Saving…",tone:""};
  form.querySelector(".set-msg").textContent=settingsMsg.text;
  let saved=false;
  try{
    const r=await fetch("/api/settings",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({revision:SETTINGS.revision,settings:{routine:routineFormValues(form)}})});
    const data=await r.json().catch(()=>({}));
    if(!r.ok){
      settingsMsg={text:(r.status===409?"Someone else changed settings meanwhile; Save again to apply yours. ":"")+(data.error||"HTTP "+r.status),tone:"bad"};
      if(r.status===409) await reloadSettingsValues();
    }else{
      saved=true;
      SETTINGS={settings:data.settings,defaults:data.defaults,revision:data.revision,limits:data.limits,
        group_limits:data.group_limits,status:data.status};
      BOOT.settings=SETTINGS;
      settingsMsg={text:data.changed.length?`Saved ${data.changed.length} change(s) · ${data.applied}`:"No changes",tone:data.changed.length?"ok":""};
      if(typeof renderBrief==="function") renderBrief();
    }
  }catch(error){ settingsMsg={text:"Save failed: "+error.message,tone:"bad"}; }
  if(saved) renderRoutineSettings(); else settingsFormMessage(form,settingsMsg);
  renderSettingsStatus();
}
function renderSettingsStatus(){
  const box=document.getElementById("set-status"); if(!box) return;
  if(!SERVED){ box.innerHTML='<div class="empty">Available on the served portal.</div>'; return; }
  const st=SETTINGS&&SETTINGS.status;
  if(!st){ box.innerHTML='<div class="empty">Loading…</div>'; return; }
  const t=st.timer||{}, last=st.last_run, cfg=SETTINGS.settings.routine;
  const row=(k,v,tone)=>`<div class="set-kv"><span>${esc(k)}</span><b class="${tone||""}">${v}</b></div>`;
  const when=last&&last.generated_at?localDmyHm(Date.parse(last.generated_at)):"";
  box.innerHTML=
    (st.problem?`<div class="brief-error">${esc(st.problem)}</div>`:"")
    +(t.error?row("Timer",esc(t.error),"bad")
      :row("Timer",esc(t.active)+" · "+esc(t.enabled),t.active==="active"?"ok":"warn")
       +row("Next run",esc(t.next||"—"))
       +row("Last trigger",esc(t.last&&t.last!=="n/a"?t.last:"—")))
    +row("Schedule",esc(scheduleDaysLabel(cfg.days)+" "+cfg.time)+(st.managed_schedule?"":" <small>(unit default)</small>"))
    +row("Last brief",last?esc(when+" · "+(last.status||"?"))+(last.journal_id?" · journal #"+esc(last.journal_id):""):"none yet",
         last&&last.status==="ok"?"ok":last?"warn":"")
    +row("Linger",esc(st.linger),st.linger==="yes"?"ok":"warn")
    +(st.linger==="yes"?"":`<p class="cap">With linger off the timer fires only while you are logged in; a missed run catches up at next login. Enable with <code>sudo loginctl enable-linger $USER</code>.</p>`)
    +`<div class="set-actions"><button type="button" class="btn" id="set-status-refresh">↻ Refresh status</button></div>`;
  document.getElementById("set-status-refresh").addEventListener("click",async()=>{
    await loadSettings(); renderSettingsStatus();
  });
}
function renderPrefs(){
  const box=document.getElementById("set-prefs"); if(!box) return;
  const order=navSections(SECTIONS,{...prefs,hidden:[]});
  const cards=pulseVisible(PortalPulse.cards({},Date.now()),prefs,true);
  const opt=(v,l,cur)=>`<option value="${esc(v)}"${String(v)===String(cur)?" selected":""}>${esc(l)}</option>`;
  const durInput=k=>`<input type="text" class="set-dur" data-dur="${k}" value="${esc(formatDuration(prefs[k]))}"
      list="set-dur-${k}" inputmode="text" spellcheck="false" autocomplete="off" size="8" aria-describedby="set-dur-hint">
    <datalist id="set-dur-${k}">${["off",...POLL_PRESETS[k].filter(Boolean).map(formatDuration)]
      .map(v=>`<option value="${esc(v)}"></option>`).join("")}</datalist>`;
  box.innerHTML=`<div class="set-prefs">
    <div class="set-col">
      <label class="set-row"><span class="set-lbl">Landing section</span>
        <select data-pref="landing">${opt("last","Last visited",prefs.landing)}${SECTIONS.map(s=>opt(s.id,s.label,prefs.landing)).join("")}</select></label>
      <label class="set-row"><span class="set-lbl">Clock</span>
        <select data-pref="clock">${opt("auto","Browser default",prefs.clock)}${opt("24","24-hour",prefs.clock)}${opt("12","12-hour",prefs.clock)}</select></label>
      <label class="set-row"><input type="checkbox" data-pref="compact"${prefs.compact?" checked":""}> <span>Compact tables</span></label>
      <label class="set-row"><span class="set-lbl">Action queue refresh</span>${durInput("actionPollMs")}</label>
      <label class="set-row"><span class="set-lbl">Machines live refresh</span>${durInput("vmPollMs")}</label>
      <label class="set-row"><span class="set-lbl">Overview live refresh</span>${durInput("pulsePollMs")}</label>
      <small id="set-dur-hint">Intervals: 1s to 24h, or off. Examples: 1.5s, 90s, 2m, 1m30s. Short Overview intervals re-fetch every section.</small>
      <div class="set-actions">
        <button type="button" class="btn" data-reset-layout>Reset layout (tiles, sidebar, column widths)</button>
        <button type="button" class="btn" data-reset-widths>Reset table column widths</button>
        <button type="button" class="btn" data-reset-prefs>Reset preferences</button>
      </div>
    </div>
    <div class="set-col"><span class="set-lbl">Navigation — show, hide and reorder sections</span>
      <ol class="set-nav">${order.map((s,i)=>`<li><label><input type="checkbox" data-nav-show="${s.id}"${prefs.hidden.includes(s.id)?"":" checked"}${s.id==="settings"?" disabled title=\"Settings is always shown\"":""}>
        <span aria-hidden="true">${s.icon}</span> ${esc(s.label)}</label>
        <span class="set-move"><button type="button" class="btn" data-nav-move="${s.id}" data-dir="-1" aria-label="Move ${esc(s.label)} up"${i?"":" disabled"}>↑</button>
        <button type="button" class="btn" data-nav-move="${s.id}" data-dir="1" aria-label="Move ${esc(s.label)} down"${i<order.length-1?"":" disabled"}>↓</button></span></li>`).join("")}</ol>
      <small>Hidden sections stay reachable from ⌘K and links.</small></div>
    <div class="set-col"><span class="set-lbl">Overview live pulse — show, hide and reorder cards</span>
      <ol class="set-nav">${cards.map((c,i)=>`<li><label><input type="checkbox" data-card-show="${c.id}"${prefs.pulseHidden.includes(c.id)?"":" checked"}>
        <span aria-hidden="true">${c.icon}</span> ${esc(c.label)}</label>
        <span class="set-move"><button type="button" class="btn" data-card-move="${c.id}" data-dir="-1" aria-label="Move ${esc(c.label)} card up"${i?"":" disabled"}>↑</button>
        <button type="button" class="btn" data-card-move="${c.id}" data-dir="1" aria-label="Move ${esc(c.label)} card down"${i<cards.length-1?"":" disabled"}>↓</button></span></li>`).join("")}</ol>
      <small>The Overview badge counts red cards among the ones shown.</small></div>
  </div>`;
  box.querySelectorAll("[data-pref]").forEach(el=>el.addEventListener("change",()=>{
    const k=el.dataset.pref;
    const v=el.type==="checkbox"?el.checked:/Ms$/.test(k)?Number(el.value):el.value;
    savePrefs({[k]:v});
    if(k==="compact") document.body.classList.toggle("compact-tables",prefs.compact);
    if(k==="clock"&&window.__updateClock) window.__updateClock();
  }));
  box.querySelectorAll("[data-dur]").forEach(el=>{
    const k=el.dataset.dur;
    const commit=()=>{
      const ms=parseDuration(el.value);
      if(ms===null){
        el.setAttribute("aria-invalid","true");
        el.title="Enter 1s to 24h (e.g. 1.5s, 90s, 2m, 1m30s) or off. Kept "+formatDuration(prefs[k])+".";
        return;
      }
      el.removeAttribute("aria-invalid"); el.title="";
      el.value=formatDuration(ms);
      if(ms===prefs[k]) return;
      savePrefs({[k]:ms});
      if(k==="actionPollMs") restartActionPoll();
      if(k==="vmPollMs") restartVmLivePoll();
      if(k==="pulsePollMs"){ restartPulsePoll(); if(activeSection==="overview") renderOverview(); }
    };
    el.addEventListener("change",commit);
    el.addEventListener("keydown",e=>{ if(e.key==="Enter"){ e.preventDefault(); commit(); } });
    el.addEventListener("input",()=>{
      if(parseDuration(el.value)!==null){ el.removeAttribute("aria-invalid"); el.title=""; }
    });
  });
  box.querySelectorAll("[data-card-show]").forEach(el=>el.addEventListener("change",()=>{
    const id=el.dataset.cardShow;
    savePrefs({pulseHidden:el.checked?prefs.pulseHidden.filter(x=>x!==id):[...prefs.pulseHidden,id]});
    buildSections(); renderPrefs();
  }));
  box.querySelectorAll("[data-card-move]").forEach(el=>el.addEventListener("click",()=>{
    const ids=cards.map(c=>c.id), i=ids.indexOf(el.dataset.cardMove), j=i+Number(el.dataset.dir);
    if(j<0||j>=ids.length) return;
    [ids[i],ids[j]]=[ids[j],ids[i]];
    savePrefs({pulseOrder:ids}); renderPrefs();
    const again=document.querySelector(`[data-card-move="${el.dataset.cardMove}"][data-dir="${el.dataset.dir}"]`);
    if(again&&!again.disabled) again.focus();
  }));
  box.querySelectorAll("[data-nav-show]").forEach(el=>el.addEventListener("change",()=>{
    const id=el.dataset.navShow;
    savePrefs({hidden:el.checked?prefs.hidden.filter(x=>x!==id):[...prefs.hidden,id]});
    buildSections(); renderPrefs();
  }));
  box.querySelectorAll("[data-nav-move]").forEach(el=>el.addEventListener("click",()=>{
    const ids=order.map(s=>s.id), i=ids.indexOf(el.dataset.navMove), j=i+Number(el.dataset.dir);
    if(j<0||j>=ids.length) return;
    [ids[i],ids[j]]=[ids[j],ids[i]];
    savePrefs({order:ids}); buildSections(); renderPrefs();
    const again=document.querySelector(`[data-nav-move="${el.dataset.navMove}"][data-dir="${el.dataset.dir}"]`);
    if(again&&!again.disabled) again.focus();
  }));
  box.querySelector("[data-reset-layout]").addEventListener("click",()=>{
    try{ localStorage.removeItem(PORTAL_LAYOUT_KEY); }catch(_){}
    resetTableWidths();
    location.hash="settings"; location.reload();
  });
  box.querySelector("[data-reset-widths]").addEventListener("click",event=>{
    resetTableWidths();
    event.currentTarget.textContent="Column widths reset";
  });
  box.querySelector("[data-reset-prefs]").addEventListener("click",()=>{
    try{ localStorage.removeItem(PREFS_KEY); }catch(_){}
    location.hash="settings"; location.reload();
  });
}

// ---- ⌘K command palette + deep-link URL state ----
// One fuzzy jump box over every store, and a URL hash that names the current
// view (#prs, #bug/KEY, #ph/PH-004, #task/T-101, #pr/17, #raid/I-007) so any
// view can be bookmarked or pasted to someone else on their own portal.
let navFromHash=false;
function setHash(h){
  if(navFromHash) return;
  const want="#"+h;
  if(location.hash!==want) history.replaceState(null,"",want);
}
function goItem(kind,id){
  if(kind==="member" && window.TeamUI){ selectSection("team"); window.TeamUI.navigate("member/"+id); return; }
  if(kind==="section"){ selectSection(id); return; }
  if(kind==="bug"){ selectSection("bugs"); goBug(id); setHash("bug/"+id); return; }
  if(kind==="ph"){ selectSection("bugs"); goPhenomenon(id); setHash("ph/"+id); return; }
  if(kind==="task"||kind==="review"){
    const review=TASKS.find(t=>t.id===id);
    if(review && isReviewTask(review)){ goReview(review); return; }
    selectSection("work");
    document.getElementById("reset").click();
    const task=TASKS.find(t=>t.id===id);
    if(task && ["done","cancelled"].includes(task.status)){
      const hideDone=document.getElementById("o-hidedone");
      hideDone.checked=false; hideDone.closest(".chip").classList.remove("on");
    }
    document.getElementById("q").value=id; render();
    const tr=document.querySelector(`#body tr.task[data-id="${CSS.escape(id)}"]`);
    if(tr){ if(!taskOpenRows.has(id)) tr.click(); tr.scrollIntoView({block:"center"}); }
    setHash("task/"+id); return;
  }
  if(kind==="pr"){
    const feature=(PRS.features||[]).find(f=>String(f.id)===String(id));
    if(PR_FILTERS.openOnly && feature
      && !(feature.prs||[]).some(p=>p.status!=="merged"&&p.status!=="closed")){
      PR_FILTERS.openOnly=false;
      const openOnly=document.getElementById("pr-openonly");
      openOnly.checked=false; openOnly.closest(".chip").classList.remove("on");
    }
    // No other filter may hide the linked feature.
    PR_FILTERS.q=""; document.getElementById("pr-q").value="";
    ["feature","priority","pldm","repo","prStatus"].forEach(k=>PR_FILTERS[k].clear());
    selectSection("prs");
    setPrCollapsed(id,false);
    const tr=document.querySelector('tr.prf-row[data-fid="'+CSS.escape(String(id))+'"]');
    if(tr) tr.scrollIntoView({block:"center"});
    setHash("pr/"+id); return;
  }
  if(kind==="raid"){
    const row=(RAID.rows||[]).find(r=>r.id===id);
    if(row?.closed){
      const openOnly=document.getElementById("raid-openonly");
      openOnly.checked=false; openOnly.closest(".chip").classList.remove("on");
    }
    raidOpenRow=id; selectSection("raid"); setHash("raid/"+id); return;
  }
}
function applyHash(){
  const h=decodeURIComponent(location.hash.slice(1)); if(!h) return false;
  const [kind,...rest]=h.split("/"), id=rest.join("/");
  navFromHash=true;
  try{
    if(window.TeamUI && (kind==="member" || (kind==="team" && id))){
      selectSection("team"); window.TeamUI.navigate(h); return true;
    }
    if(!id){ if(SECTIONS.some(s=>s.id===kind&&s.ready)){ selectSection(kind); return true; } return false; }
    if(["bug","ph","task","review","pr","raid"].includes(kind)){ goItem(kind,id); return true; }
    if(kind==="ai"&&SERVED){ aiShowRun(id); return true; }
  }finally{ navFromHash=false; }
  return false;
}
window.addEventListener("hashchange",applyHash);

function cmdkIndex(){
  const out=[];
  if(window.TeamUI) out.push(...window.TeamUI.index());
  SECTIONS.filter(s=>s.ready).forEach(s=>out.push({k:"section",id:s.id,tag:"Go to",label:s.label,icon:s.icon}));
  TASKS.forEach(t=>out.push({k:"task",id:t.id,tag:t.id,label:t.title,sub:t.status,icon:"\u25a4",dim:["done","cancelled"].includes(t.status)}));
  bugList().forEach(b=>out.push({k:"bug",id:b.key,tag:b.key,label:b.summary,sub:b.status,icon:"\u2691",dim:b.closed||/^(done|closed|resolved)$/i.test(b.status||"")}));
  phList().forEach(p=>out.push({k:"ph",id:p.id,tag:p.id,label:p.title,sub:p.status,icon:"\u2b21"}));
  (PRS.features||[]).forEach(f=>{
    out.push({k:"pr",id:String(f.id),tag:"F"+f.id,label:f.name,sub:f.worst,icon:"\u2197",extra:(f.jira||[]).join?(f.jira||[]).join(" "):(f.jira||"")});
    (f.prs||[]).forEach(p=>out.push({k:"pr",id:String(f.id),tag:p.repo+"#"+p.number,label:p.title||f.name,sub:p.status,icon:"\u2197",url:p.url}));
  });
  (RAID.rows||[]).forEach(r=>out.push({k:"raid",id:r.id,tag:r.id,label:r.title,sub:r.rag,icon:"\u25c7",dim:!!r.closed}));
  if(PE_URL) PE_VIEWS.forEach(([p,l])=>out.push({k:"href",href:peLink(p),tag:"Pipelines",label:l,icon:"\u21e2"}));
  return out;
}
// Things typed that are not in any store still go somewhere useful.
function cmdkExternal(q){
  const v=q.trim(), out=[];
  if(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(v)&&PE_URL)
    out.push({k:"href",href:pePr(v),tag:"Pipelines",label:"PR pipeline status for "+v.replace("https://github.com/",""),icon:"\u21e2"});
  const run=v.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)/);
  if(run&&PE_URL) out.push({k:"href",href:peRun(run[1]),tag:"Pipelines",label:"Analyse workflow run",icon:"\u21e2"});
  const rid=v.match(/^run:(\d+)$/i);
  if(rid&&PE_URL) out.push({k:"href",href:peLink("/search?q="+encodeURIComponent(v)),tag:"Pipelines",label:"Find run "+rid[1],icon:"\u21e2"});
  const rp=v.match(/^([\w.-]+)#(\d+)$/);
  if(rp&&PE_URL) out.push({k:"href",href:pePr("https://github.com/Elmnt-Internal/"+rp[1]+"/pull/"+rp[2]),tag:"Pipelines",label:"Pipeline status for "+v,icon:"\u21e2"});
  if(/^[A-Z][A-Z0-9]+-\d+$/i.test(v)) out.push({k:"href",href:JIRA_BASE+v.toUpperCase(),tag:"Jira",label:"Open "+v.toUpperCase()+" in Jira",icon:"\u2197"});
  return out;
}
function cmdkScore(it,q){
  const tag=(it.tag||"").toLowerCase(), lab=(it.label||"").toLowerCase();
  if(tag===q) return 100;
  if(tag.startsWith(q)) return 80;
  if(lab.startsWith(q)) return 60;
  if(tag.includes(q)) return 50;
  const words=q.split(/\s+/).filter(Boolean);
  const hay=tag+" "+lab+" "+(it.sub||"").toLowerCase()+" "+(it.extra||"").toLowerCase();
  if(words.every(w=>hay.includes(w))) return 30-(it.dim?10:0);
  return 0;
}
function openCmdk(){
  if(document.querySelector(".cmdk")) return;
  const idx=cmdkIndex();
  const ov=document.createElement("div"); ov.className="cmdk";
  ov.innerHTML=`<div class="cmdk-box" role="dialog" aria-label="Jump to">
    <input class="cmdk-q" placeholder="Jump to a task, bug, PH-…, PR, RAID row, section — or paste a GitHub PR/run URL, repo#123, a Jira key" autocomplete="off">
    <div class="cmdk-list" role="listbox"></div>
    <div class="cmdk-foot"><kbd>\u2191</kbd><kbd>\u2193</kbd> move <kbd>\u21b5</kbd> open <kbd>esc</kbd> close</div></div>`;
  document.body.append(ov);
  const inp=ov.querySelector(".cmdk-q"), list=ov.querySelector(".cmdk-list");
  let hits=[], cur=0;
  const close=()=>{ ov.remove(); document.removeEventListener("keydown",onKey,true); };
  const pick=it=>{ if(!it) return; close();
    if(it.k==="href") window.open(it.href,"_blank","noopener"); else goItem(it.k,it.id); };
  const draw=()=>{
    const q=inp.value.trim().toLowerCase();
    let local=q?idx.map(it=>[cmdkScore(it,q),it]).filter(x=>x[0]>0).sort((a,b)=>b[0]-a[0]).map(x=>x[1]):[];
    // A store hit on the exact tag beats any "open elsewhere" fallback for it.
    const exact=local.some(it=>(it.tag||"").toLowerCase()===q);
    hits = q ? local.slice(0,12).concat(exact?[]:cmdkExternal(inp.value)).slice(0,14)
             : idx.filter(it=>it.k==="section");
    cur=Math.min(cur,Math.max(0,hits.length-1));
    list.innerHTML=hits.length?hits.map((it,i)=>`<div class="cmdk-it${i===cur?" on":""}${it.dim?" dim":""}" data-i="${i}" role="option">
      <span class="cmdk-ico">${esc(it.icon||"")}</span><span class="cmdk-tag">${esc(it.tag||"")}</span>
      <span class="cmdk-lab">${esc(it.label||"")}</span>${it.sub?`<span class="cmdk-sub">${esc(it.sub)}</span>`:""}</div>`).join("")
      :'<div class="cmdk-empty">No match</div>';
    const on=list.querySelector(".cmdk-it.on"); if(on) on.scrollIntoView({block:"nearest"});
  };
  const onKey=e=>{
    if(e.key==="Escape"){ e.preventDefault(); close(); }
    else if(e.key==="ArrowDown"){ e.preventDefault(); cur=Math.min(cur+1,hits.length-1); draw(); }
    else if(e.key==="ArrowUp"){ e.preventDefault(); cur=Math.max(cur-1,0); draw(); }
    else if(e.key==="Enter"){ e.preventDefault(); pick(hits[cur]); }
  };
  document.addEventListener("keydown",onKey,true);
  inp.addEventListener("input",()=>{ cur=0; draw(); });
  list.addEventListener("click",e=>{ const el=e.target.closest(".cmdk-it"); if(el) pick(hits[+el.dataset.i]); });
  ov.addEventListener("click",e=>{ if(e.target===ov) close(); });
  draw(); inp.focus();
}
document.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==="k"){ e.preventDefault(); openCmdk(); }
});

// ---- keyboard: j/k move, Enter/e open, x tick, / search, g+letter section, ? help ----
const KB_ROWS={work:"#body tr.task", bugs:"#bug-body tr.task", prs:"#pr-body tr.prf-row", raid:"#raid-body tr.raid-row"};
const KB_SEARCH={work:"q", bugs:"bq", prs:"pr-q"};
const KB_GO={o:"overview",w:"work",s:"ws",b:"bugs",p:"prs",v:"vm",r:"raid"};
let kbIdx=-1, kbPending="", kbKey="";
const kbId=r=>r?(r.dataset.key||r.dataset.fid||r.dataset.id||""):"";
function kbRows(){
  const sel=KB_ROWS[activeSection]; if(!sel) return [];
  return [...document.querySelectorAll(sel)].filter(r=>r.offsetParent!==null);
}
function kbMark(rows){
  document.querySelectorAll(".kb-cur").forEach(r=>r.classList.remove("kb-cur"));
  const r=rows[kbIdx]; if(r){ r.classList.add("kb-cur"); kbKey=kbId(r); r.scrollIntoView({block:"nearest"}); }
}
function kbOpen(r){
  if(activeSection==="prs"){ const id=r.dataset.fid; setPrCollapsed(id,!prCollapsed(id)); }
  else r.click();
}
function kbHelp(){
  if(document.querySelector(".cmdk")) return;
  const ov=document.createElement("div"); ov.className="cmdk";
  const row=(k,d)=>'<div class="kb-row"><span>'+k.map(x=>"<kbd>"+x+"</kbd>").join(" ")+'</span>'+d+'</div>';
  ov.innerHTML='<div class="cmdk-box kb-help" role="dialog" aria-label="Keyboard shortcuts"><h3>Keyboard shortcuts</h3>'
    +row(["Ctrl/\u2318","K"],"Jump to anything")+row(["j"],"Next row")+row(["k"],"Previous row")
    +row(["Enter"],"Expand / collapse row")+row(["e"],"Expand / collapse row")+row(["x"],"Tick row (Bugs, PRs)")
    +row(["/"],"Search this section")+row(["g","o/w/s/b/p/l/v/r"],"Go to Overview / Work / Workspaces / Bugs / PRs / PLDM / VM / RAID")
    +row(["Esc"],"Close / leave search")+row(["?"],"This help")+'</div>';
  document.body.append(ov);
  const close=()=>{ ov.remove(); document.removeEventListener("keydown",esc1,true); };
  const esc1=e=>{ if(e.key==="Escape"||e.key==="?"){ e.preventDefault(); e.stopPropagation(); close(); } };
  document.addEventListener("keydown",esc1,true);
  ov.addEventListener("click",e=>{ if(e.target===ov) close(); });
}
document.addEventListener("keydown",e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||document.querySelector(".cmdk")) return;
  const t=e.target, typing=t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  if(typing){ if(e.key==="Escape"&&t.blur) t.blur(); return; }
  if(kbPending==="g"){ kbPending=""; const id=KB_GO[e.key]; if(id){ e.preventDefault(); selectSection(id); kbIdx=-1; kbKey=""; } return; }
  if(e.key==="g"){ kbPending="g"; setTimeout(()=>{ kbPending=""; },1200); return; }
  if(e.key==="?"){ e.preventDefault(); kbHelp(); return; }
  if(e.key==="/"){ const el=document.getElementById(KB_SEARCH[activeSection]||""); if(el){ e.preventDefault(); el.focus(); el.select(); } return; }
  const rows=kbRows(); if(!rows.length) return;
  // A re-render drops the class, so fall back to the remembered row identity.
  const cur=document.querySelector(".kb-cur")||(kbKey&&rows.find(r=>kbId(r)===kbKey));
  kbIdx=cur?rows.indexOf(cur):-1; if(cur&&!cur.classList.contains("kb-cur")) kbMark(rows);
  if(e.key==="j"||e.key==="ArrowDown"&&e.shiftKey){ e.preventDefault(); kbIdx=Math.min(kbIdx+1,rows.length-1); kbMark(rows); }
  else if(e.key==="k"){ e.preventDefault(); kbIdx=Math.max(kbIdx-1,0); kbMark(rows); }
  else if((e.key==="Enter"||e.key==="e")&&kbIdx>=0){ e.preventDefault(); kbOpen(rows[kbIdx]); kbMark(kbRows()); }
  else if(e.key==="x"&&kbIdx>=0){
    const cb=rows[kbIdx].querySelector("input.b-sel, input.prf-pick"); if(cb){ e.preventDefault(); cb.click(); }
  }
});
init();