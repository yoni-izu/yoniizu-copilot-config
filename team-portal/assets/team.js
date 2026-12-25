(function(){
  const BOOT = window.__PORTAL__ || {};
  const TEAM0 = BOOT.team || {};
  const JIRA_BASE = BOOT.jira_base || "";
  const TEAM_UI_KEY = "team-ui-v1";
  let TEAM = TEAM0;
  let sharedTeam = TEAM0;
  let requestVersion = 0;
  let mode = "presentation"; // presentation | private
  let view = {tab:"overview", member:null, subtab:"tasks", logTypes:[]};
  const state = readState();
  const filters = {
    tasks:{query:"",category:[],priority:[],status:[],openOnly:false},
    items:{query:"",item_type:[],priority:[],status:[],follow_up:[],openOnly:false},
    activity:{query:"",source:[],kind:[],from:"",to:""},
    log:{query:"",items:[],from:"",to:""},
  };
  const selected = {tasks:new Set(), items:new Set(), activity:new Set(), log:new Set()};
  const visibleRows = {tasks:[], items:[], activity:[], log:[]};
  let inlineEdit = null;
  const taskStatuses = ["todo","backlog","in-progress","blocked","done","cancelled","assigned","open","deferred"];
  const DAY_MS = 24*60*60*1000;
  const bulkFields = {
    tasks:{category:"Category",priority:"Priority",status:"Status",target_date:"Due date"},
    items:{priority:"Priority",status:"Status",target_date:"Due date",follow_up:"Follow up"},
    log:{session_type:"Type",meeting_date:"Date",title_visibility:"Topic visibility"},
  };

  function esc(s){ return String(s??"").replace(/[&<>"]/g, m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[m])); }
  function fmtDate(s){ return window.PortalDates.display(s); }
  // A stored ISO date is shown as dd/mm/yyyy; text still being typed is kept as it is, so a
  // redraw never blanks a field whose value would then be read back as "no date".
  function dateInput(name,value,attributes=""){
    const text=String(value??"").trim(), shown=window.PortalDates.input(text)||(/^\d{4}-\d{2}-\d{2}/.test(text)?"":text);
    return `<input type="text" ${name?`name="${esc(name)}"`:""} data-date-field inputmode="numeric" autocomplete="off" placeholder="dd/mm/yyyy" pattern="[0-9]{2}/[0-9]{2}/[0-9]{4}" title="Enter date as dd/mm/yyyy" value="${esc(shown)}" ${attributes}>`;
  }
  function normalizedDateFormData(form){
    const data=new FormData(form);
    form.querySelectorAll("[data-date-field]").forEach(input=>{
      const iso=window.PortalDates.parse(input.value);
      if(input.value.trim()&&!iso){
        input.setCustomValidity("Enter a valid date as dd/mm/yyyy.");
        input.reportValidity();
        throw new Error("Enter valid dates as dd/mm/yyyy.");
      }
      input.setCustomValidity("");
      data.set(input.name,iso);
    });
    return data;
  }
  function ageDays(s){
    if(!s) return null;
    const ts = Date.parse(s);
    if(Number.isNaN(ts)) return null;
    return Math.max(0, Math.floor((Date.now()-ts)/DAY_MS));
  }
  function saveState(){ try{ localStorage.setItem(TEAM_UI_KEY, JSON.stringify({view})); }catch(_){} }
  function readState(){ try{ return JSON.parse(localStorage.getItem(TEAM_UI_KEY)||"{}"); }catch{ return {}; } }
  function isPrivate(){ return mode==="private"; }
  function root(){ return document.getElementById("team-root"); }
  function mv(v){ return Number.isFinite(v)?v:"—"; }
  function memberByKey(k){ return (TEAM.members||[]).find(m=>m.member_key===k) || null; }
  function memberAssignments(k){ return (TEAM.assignments||[]).filter(a=>a.member_key===k); }
  function matchesText(value, query){
    const text=JSON.stringify(value).toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).filter(Boolean).every(word=>text.includes(word));
  }
  function matchesChoices(value, choices){ return !choices.length || choices.includes(value); }
  function matchesDates(value, filter){
    if(!filter.from && !filter.to) return true;
    const day=String(value||"").slice(0,10);
    return !!day && (!filter.from || day>=filter.from) && (!filter.to || day<=filter.to);
  }
  function filterToolbar(tab, groups, count, total, dates=false, openOnly=false){
    const filter=filters[tab];
    return `<div class="team-filterbar" data-filter-tab="${tab}">
      <label class="team-filter-search">Search ${tab==="log"?"log":tab}<input type="search" data-team-search="${tab}" value="${esc(filter.query)}" placeholder="Search visible records…"></label>
      ${groups.map(([field,label,options,labels])=>{
        const values=[...new Set([...options,...(filter[field]||[])])].filter(Boolean).sort();
        const logTypes=tab==="log" && field==="types";
        const selected=logTypes?view.logTypes:filter[field];
        return `<details class="team-filter-dropdown" data-filter-group="${field}"><summary>${esc(label)}${selected.length?` (${selected.length})`:""}</summary><div class="team-filter-options">
          ${values.map(value=>`<label><input type="checkbox" ${logTypes?`data-log-type="${esc(value)}"`:`data-team-filter="${field}" data-value="${esc(value)}"`} ${selected.includes(value)?"checked":""}> ${esc(labels?.[value]||value)}</label>`).join("")||"<span>No values</span>"}
        </div></details>`;
      }).join("")}
      ${dates?`<label>From${dateInput("",filter.from,`data-team-date="from"`)}</label><label>Through${dateInput("",filter.to,`data-team-date="to"`)}</label>`:""}
      ${openOnly?`<div><label class="chip${filter.openOnly?" on":""}"><input type="checkbox" data-team-open-only ${filter.openOnly?"checked":""}> Open only</label></div>`:""}
      <button class="btn" data-team-clear="${tab}">Clear filters</button>
      <span class="cap team-filter-count" role="status">${count} / ${total} matching</span>
      ${dates&&filter.from&&filter.to&&filter.from>filter.to?'<span role="alert">From date must not be after Through date.</span>':""}
    </div>`;
  }
  function rowId(tab, row){
    return tab==="items"?row.item_id:tab==="tasks"?row.assignment_id:tab==="log"?row.meeting_id:
      JSON.stringify([row.source,row.kind,row.at,row.url,row.label]);
  }
  function applyTableStandards(){
    if(window.PortalTableUI && typeof window.PortalTableUI.apply==="function"){
      window.PortalTableUI.apply(root());
    }
  }
  function resetSelection(){
    Object.values(selected).forEach(set=>set.clear());
    inlineEdit=null;
  }
  function selectionBar(tab, rows){
    visibleRows[tab]=rows;
    const ids=new Set(rows.map(row=>rowId(tab,row)));
    selected[tab]=new Set([...selected[tab]].filter(id=>ids.has(id)));
    const count=selected[tab].size;
    return `<div class="team-selectionbar">
      <label><input type="checkbox" data-team-select-all="${tab}" aria-label="Select all visible ${tab}" ${count&&count===ids.size?"checked":""} ${rows.length?"":"disabled"}> Select visible</label>
      <span role="status">${count} selected</span>
      <button class="btn" data-team-deselect="${tab}" ${count?"":"disabled"}>Deselect</button>
      ${tab==="activity"?`<button class="btn" data-team-copy-links ${count?"":"disabled"}>Copy selected links</button>`:
        isPrivate()?`<button class="btn" data-team-bulk="${tab}" ${count?"":"disabled"}>Edit selected field…</button>`:""}
      <span class="team-selection-message" role="status"></span>
    </div>`;
  }
  function rowCheckbox(tab,row){
    const id=rowId(tab,row);
    return `<input type="checkbox" data-team-row="${tab}" data-row-id="${esc(id)}" aria-label="Select ${esc(row.title||row.label||id)}" ${selected[tab].has(id)?"checked":""}>`;
  }
  function fieldValue(tab,row,field){
    if(field.startsWith("entry:")) return row.entries.find(e=>e.entry_id===field.slice(6)).body;
    if(field==="new-notes") return "";
    return row[field]??(field==="category"?"misc":field==="priority"?"medium":"");
  }
  function valueControl(tab,field,value){
    const choices=field==="follow_up"?{true:"Follow up next 1:1",false:"No follow-up"}:
      field==="category"?(TEAM.task_categories||["development","debug","research","planning","testing","code-review","track","misc"]):
      field==="priority"?["critical","high","medium","low"]:field==="status"?
        (tab==="items"?[...new Set([...(TEAM.item_statuses||[]),...taskStatuses])]:taskStatuses):
      field==="session_type"?(TEAM.log_types||{one_on_one:"1:1",conversation:"Conversation",meeting:"Meeting",note:"Note"}):
      field==="title_visibility"?{private:"Private",shared:"Presentation"}:null;
    if(choices){
      const entries=Array.isArray(choices)?choices.map(v=>[v,v]):Object.entries(choices);
      return `<select name="value" data-team-edit-value>${entries.map(([v,label])=>`<option value="${esc(v)}" ${v===value?"selected":""}>${esc(label)}</option>`).join("")}</select>`;
    }
    if(field==="description"||field==="new-notes"||field.startsWith("entry:")){
      return `<textarea name="value" data-team-edit-value>${esc(value)}</textarea>`;
    }
    if(field.endsWith("_date")) return dateInput("value",value,`data-team-edit-value ${field==="meeting_date"?"required":""}`);
    return `<input name="value" data-team-edit-value type="text" value="${esc(value)}">`;
  }
  function inlineEditor(tab,row){
    const id=rowId(tab,row);
    if(!isPrivate()||inlineEdit?.tab!==tab||inlineEdit.id!==id) return "";
    const fields={title:"Title",...bulkFields[tab],...Object.fromEntries((row.entries||[]).map((e,i)=>[`entry:${e.entry_id}`,`Notes ${i+1}: ${e.tag} (${e.visibility})`]))};
    if(tab==="log"&&!(row.entries||[]).length) fields["new-notes"]="Notes (private)";
    return `<form class="team-inline-editor" data-team-inline-form="${tab}">
      <label>Field<select data-team-inline-field>${Object.entries(fields).map(([key,label])=>`<option value="${esc(key)}" ${key===inlineEdit.field?"selected":""}>${esc(label)}</option>`).join("")}</select></label>
      <label>Value${valueControl(tab,inlineEdit.field,inlineEdit.value)}</label>
      <div><button class="btn primary" type="submit">Save</button> <button class="btn" type="button" data-team-inline-cancel>Cancel</button></div>
      <span class="team-inline-message" role="alert"></span>
    </form>`;
  }
  function bulkDialog(tab){
    const rows=visibleRows[tab].filter(row=>selected[tab].has(rowId(tab,row)));
    const items=rows.map(row=>({id:rowId(tab,row),revision:row.revision}));
    const fields=bulkFields[tab];
    const first=Object.keys(fields)[0];
    formDialog(`Edit ${rows.length} selected ${tab==="log"?"log entries":tab==="items"?"items":"tasks"}`,`
      <p>Apply one field to all ${rows.length} selected records for ${esc(memberByKey(view.member)?.display_name||view.member)}. No hidden rows will change.</p>
      <ul class="team-bulk-preview">${rows.map(row=>`<li>${esc(row.title||rowId(tab,row))}</li>`).join("")}</ul>
      <label>Field<select name="field">${Object.entries(fields).map(([key,label])=>`<option value="${key}">${label}</option>`).join("")}</select></label>
      <label class="team-bulk-value">New value${valueControl(tab,first,fieldValue(tab,rows[0],first))}</label>
      <p class="cap">Save confirms this change. A stale record cancels the entire batch; reload and reselect after a conflict.</p>`,
      async data=>{
        const field=data.get("field");
        await mutate("bulk-set",{entity_type:tab==="items"?"item":tab==="tasks"?"assignment":"meeting",member_key:view.member,
          items,field,value:field==="follow_up"?data.get("value")==="true":
            data.get("value")||(field==="target_date"?null:"")});
      },{setup:form=>{
        form.querySelector('[name="field"]').onchange=event=>{
          const field=event.target.value;
          form.querySelector(".team-bulk-value").innerHTML=`New value${valueControl(tab,field,fieldValue(tab,rows[0],field))}`;
        };
      }});
  }

  function buildTopTabs(){
    const tabs = [
      ["overview","Overview"],["plan","Plan"],["members","Members"],
    ];
    return `<div class="tabs team-tabs">` + tabs.map(([id,label])=>
      `<button class="tab ${view.tab===id?"on":""}" data-team-tab="${id}">${esc(label)}</button>`
    ).join("") + `</div>`;
  }

  function modeBar(){
    return `<div class="team-mode ${isPrivate()?"private":"presentation"}">
      <button class="btn" id="team-refresh">Refresh</button>
      ${isPrivate()&&TEAM.onboarding_spec?'<button class="btn primary" id="team-onboard">Add member</button>':""}
      <button class="btn team-mode-toggle" id="team-toggle-private" aria-pressed="${isPrivate()}">${isPrivate()?"Private":"Presentation"}</button>
    </div>`;
  }

  function onboarding(memberKey){
    const progress=TEAM.onboarding?.[memberKey];
    return progress&&progress.total?progress:null;
  }
  function onboardingBadge(memberKey){
    const p=onboarding(memberKey);
    if(!p||p.complete) return "";
    return ` <span class="badge team-onboarding-badge" title="Onboarding checklist">Onboarding ${p.done}/${p.total}${p.overdue?` · ${p.overdue} overdue`:""}</span>`;
  }
  function onboardingSummary(memberKey){
    const p=onboarding(memberKey), gaps=TEAM.onboarding?.[memberKey]?.gaps||[];
    if(!p&&!gaps.length) return "";
    const progress=p?`<p class="cap">Onboarding: ${p.complete?"complete":`${p.done}/${p.total} done${p.overdue?` · <b>${p.overdue} overdue</b>`:""}${p.next?` · next: ${esc(p.next)}`:""}`}</p>`:"";
    const missing=gaps.length?`<p class="cap team-onboarding-gaps">Missing for readiness: ${gaps.map(g=>`<span title="${esc(g.impact)}">${esc(g.label)}</span>`).join(", ")}</p>`:"";
    return `<div class="team-onboarding">${progress}${missing}</div>`;
  }

  // Same summary as the Overview Team card (assets/pulse.js).
  function activityHtml(key){
    const P = window.PortalPulse;
    if(!P) return "";
    const now = Date.now();
    return P.memberSummaryHtml(P.memberActivity(TEAM, key, now), now);
  }
  function card(m){
    const leave = m.leave || {};
    const next = leave.next_approved_leave ? `${fmtDate(leave.next_approved_leave.start_date)}→${fmtDate(leave.next_approved_leave.end_date)}` : "—";
    const reviews = (TEAM.evidence?.per_member?.[m.member_key]?.reviews || []).length;
    return `<tr>
      <td><a href="#member/${encodeURIComponent(m.member_key)}">${esc(m.display_name||m.member_key)}</a>${m.roster_role==="lead"?' <span class="badge">Lead</span>':""}${onboardingBadge(m.member_key)}</td>
      <td>${esc(m.main_ip_ownership||"—")}</td>
      <td>${esc(m.base_country||"—")}</td>
      <td>${esc(m.focus||"—")}</td>
      <td>${esc(next)}</td>
      <td>${reviews}</td>
      <td>${activityHtml(m.member_key)}</td>
      <td>${fmtDate(TEAM.evidence?.per_member?.[m.member_key]?.last_activity_at)}</td>
    </tr>`;
  }

  function renderOverview(){
    return `<div class="tile"><h3>Team overview</h3>
      <table data-table-key="team-overview"><thead><tr><th>Member</th><th>Main IP</th><th>Country</th><th>Current focus</th><th>Next leave</th><th>Pending reviews</th><th title="Last 7 days from the Jira/GitHub activity scan, plus open tasks and items">Activity (7 days)</th><th data-sort-type="date">Last activity</th></tr></thead>
      <tbody>${(TEAM.members||[]).map(card).join("")}</tbody></table>
    </div>`;
  }

  function renderPlan(){
    const milestones = TEAM.calendar?.milestones || [];
    const sprints = TEAM.calendar?.sprints || [];
    const metric = TEAM.metrics || {};
    const rows = (TEAM.members||[]).map(m=>{
      const mm = metric[m.member_key]?.total?.metrics || {};
      return `<tr><td>${esc(m.display_name||m.member_key)}</td><td>${mv(mm.features_delivered)}</td><td>${mv(mm.bugs_closed)}</td><td>${mv(mm.attributes_completed)}</td><td>${mv(mm.stories_completed)}</td></tr>`;
    }).join("");
    return `<div class="tile"><h3>Planning status</h3>
      <p class="cap">Milestones may overlap calendar quarters; windows are start-inclusive/end-exclusive.</p>
      <div class="team-grid">
        <div><h4>Milestones</h4><ul>${milestones.map(x=>`<li><b>${esc(x.name)}</b> ${fmtDate(x.started_at)} → ${fmtDate(x.ended_at)}</li>`).join("")}</ul>${milestones.length?"":"<p>No milestone calendar has been recorded.</p>"}</div>
        <div><h4>Sprints</h4><ul>${sprints.map(x=>`<li>${esc(x.name)} ${fmtDate(x.started_at)} → ${fmtDate(x.ended_at)}</li>`).join("")}</ul>${sprints.length?"":"<p>No sprint calendar has been recorded.</p>"}</div>
      </div>
      <h4>Delivery metrics (recorded evidence)</h4>
      <table data-table-key="team-plan"><thead><tr><th>Member</th><th data-sort-type="number">Features</th><th data-sort-type="number">Bugs</th><th data-sort-type="number">Attributes</th><th data-sort-type="number">Stories</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;
  }

  function memberTabs(m){
    const tabs = [["tasks",TEAM.items?"Items":"Tasks"],[OO_TAB,"1:1"],["activity","Activity"],["oneonone","Log"],["reviews","Reviews"]];
    return `<div class="tabs">${tabs.map(([id,label])=>`<button class="tab ${view.subtab===id?"on":""}" data-member-tab="${id}">${esc(label)}</button>`).join("")}</div>`;
  }
  // Latest dated 1:1 in the loaded payload, so Presentation never points at a private session.
  function lastOneOnOne(key){
    const order=mt=>`${mt.meeting_date}|${mt.created_at||""}`;
    const logged=(TEAM.meetings||[]).filter(mt=>mt.member_key===key && mt.meeting_date &&
      (mt.session_type||"one_on_one")==="one_on_one");
    const notepads=ooData(key).meetings.filter(mt=>!mt.legacy && mt.state==="done" && mt.meeting_date)
      .map(mt=>({...mt, notepad:true}));
    return [...logged,...notepads].reduce((last,mt)=>!last||order(mt)>order(last)?mt:last,null);
  }
  function lastOneOnOneLink(key){
    const mt=lastOneOnOne(key);
    if(!mt) return isPrivate()?"none recorded":"none shared";
    if(mt.notepad) return `<a class="team-oo-link" href="#member/${encodeURIComponent(key)}/1on1/${encodeURIComponent(mt.meeting_id)}" data-oo-link-member="${esc(key)}" data-oo-meeting="${esc(mt.meeting_id)}">${fmtDate(mt.meeting_date)}</a>`;
    return `<a class="team-log-link" href="#member/${encodeURIComponent(key)}/log/${encodeURIComponent(mt.meeting_id)}" data-log-member="${esc(key)}" data-log-meeting="${esc(mt.meeting_id)}">${fmtDate(mt.meeting_date)}</a>`;
  }
  function openLog(memberKey, meetingId){
    resetSelection();
    view.tab="members"; view.member=memberKey; view.subtab="oneonone"; view.logTypes=[];
    Object.assign(filters.log,{query:meetingId,items:[],from:"",to:""});
    render();
  }
  function memberHeader(m){
    const leave = m.leave || {};
    const current = leave.current_leave ? `${fmtDate(leave.current_leave.start_date)}→${fmtDate(leave.current_leave.end_date)}` : "—";
    const next = leave.next_approved_leave ? `${fmtDate(leave.next_approved_leave.start_date)}→${fmtDate(leave.next_approved_leave.end_date)}` : "—";
    return `<div class="tile"><h3>${esc(m.display_name||m.member_key)} ${m.roster_role==="lead"?"<span class='badge'>Lead</span>":""}</h3>
      <p class="cap">IP: ${esc(m.main_ip_ownership||"—")} · Country: ${esc(m.base_country||"—")} · Joined: ${fmtDate(m.onboarding_date)}</p>
      <p class="cap">Leave — current: ${esc(current)} · next: ${esc(next)}</p>
      <p class="cap team-last-1on1">Last 1:1: ${lastOneOnOneLink(m.member_key)}</p>
      <div class="team-activity"><b>Activity — last 7 days</b> ${activityHtml(m.member_key)}</div>
      <div class="team-focus"><b>Current focus</b><p>${esc(m.focus||"Not recorded")}</p></div>
      ${m.goals?`<p>Goals: ${esc(m.goals)}</p>`:""}
      ${onboardingSummary(m.member_key)}
      ${isPrivate()?`<div class="team-member-actions"><button class="btn team-edit-focus" data-member="${esc(m.member_key)}">Edit focus</button>
      <button class="btn team-edit-member" data-member="${esc(m.member_key)}">Edit profile</button></div>`:""}
    </div>`;
  }
  function rowEditBtns(type,id,rev){
    return isPrivate()
      ? `${type==="meeting"?`<button class="btn team-inline" data-type="${type}" data-id="${esc(id)}">Edit inline</button>`:""}
        ${type==="meeting"?`<button class="btn danger team-delete-meeting" data-id="${esc(id)}" data-rev="${esc(rev||"")}">Delete entry</button>`:""}
        <button class="btn team-edit" data-type="${type}" data-id="${esc(id)}" data-rev="${esc(rev||"")}">Edit details</button>`
      : type==="meeting"
        ? `<button class="btn team-edit" data-type="${type}" data-id="${esc(id)}" data-rev="${esc(rev||"")}">Edit shared log</button>`
        : "";
  }
  function memberTasks(m){
    const all = memberAssignments(m.member_key), filter=filters.tasks;
    const list=all.filter(a=>matchesText(a,filter.query) &&
      matchesChoices(a.category||"misc",filter.category) &&
      matchesChoices(a.priority||"medium",filter.priority) && matchesChoices(a.status,filter.status) &&
      (!filter.openOnly || !["done","cancelled"].includes(a.status)));
    return `<div class="tile"><h3>Tasks ${isPrivate()?'<button class="btn primary team-new-assignment" data-member="'+esc(m.member_key)+'">New task</button>':""}</h3>
      ${filterToolbar("tasks",[["category","Category",all.map(a=>a.category||"misc")],["priority","Priority",all.map(a=>a.priority||"medium")],["status","Status",all.map(a=>a.status)]],list.length,all.length,false,true)}
      ${selectionBar("tasks",list)}
      <table data-table-key="team-member-tasks"><thead><tr><th aria-label="Selection" data-no-sort></th><th>ID</th><th>Task</th><th>Category</th><th>Priority</th><th>Status</th><th data-sort-type="date">Created</th><th data-sort-type="number">Age</th><th data-sort-type="date">Due</th><th data-no-sort></th></tr></thead><tbody>
      ${list.map(a=>`<tr><td class="team-select-cell">${rowCheckbox("tasks",a)}</td><td><code>${esc(a.assignment_id)}</code></td><td><b>${esc(a.title)}</b>
      <p>${esc(a.description||"")}</p>${a.jira_key?`<a href="${JIRA_BASE+encodeURIComponent(a.jira_key)}" target="_blank" rel="noopener">${esc(a.jira_key)}</a>`:""}
      <ul>${(a.refs||[]).map(ref=>`<li>${referenceLink(ref)}</li>`).join("")}</ul>
      ${(a.updates||[]).map(u=>`<p class="cap">${fmtDate(u.created_at)}: ${esc(u.note)}</p>`).join("")}
      </td><td>${esc(a.category||"misc")}</td><td>${esc(a.priority||"medium")}</td><td>${esc(a.status)}</td><td data-sort-value="${esc(String(a.created_at||""))}">${fmtDate(a.created_at)}</td><td data-sort-value="${esc(String(ageDays(a.created_at)??""))}">${ageDays(a.created_at)==null?"—":ageDays(a.created_at)+"d"}</td><td data-sort-value="${esc(String(a.target_date||""))}">${fmtDate(a.target_date)}</td><td>${rowEditBtns("assignment",a.assignment_id,a.revision)}
      ${isPrivate()?`<button class="btn team-task-note" data-id="${esc(a.assignment_id)}">Add note</button>`:""}</td></tr>
      `).join("")}
      ${list.length?"":'<tr><td colspan="10">No matching tasks.</td></tr>'}</tbody></table></div>`;
  }
  function memberItems(m){
    if(!TEAM.items) return memberTasks(m);
    const all=TEAM.items.filter(i=>i.member_key===m.member_key||i.owner_key===m.member_key);
    const filter=filters.items;
    const labels=Object.fromEntries(Object.keys(itemTypes()).map(tag=>[tag,itemLabel(tag)]));
    labels.action="Task";
    const list=all.filter(i=>matchesText(i,filter.query)&&
      matchesChoices(i.item_type,filter.item_type)&&matchesChoices(i.priority,filter.priority)&&
      matchesChoices(i.status,filter.status)&&matchesChoices(String(i.follow_up),filter.follow_up)&&
      (!filter.openOnly||!["done","cancelled"].includes(i.status)));
    const history=i=>`<details class="team-item-history"><summary>History (${(i.occurrences||[]).length} log rows, ${(i.updates||[]).length} updates)</summary>
      <ul>${(i.occurrences||[]).map(o=>`<li><button class="btn team-item-meeting" data-member="${esc(i.member_key)}" data-meeting="${esc(o.meeting_id)}">${fmtDate(o.meeting_date)} · ${esc(o.title)}</button> ${esc(o.body)}</li>`).join("")}
      ${(i.updates||[]).map(u=>`<li>${fmtDate(u.created_at)}: ${esc(u.note)}</li>`).join("")}</ul></details>`;
    return `<div class="tile"><h3>Items ${isPrivate()?`<button class="btn primary team-new-assignment" data-member="${esc(m.member_key)}">New task</button>
      <button class="btn team-new-meeting" data-member="${esc(m.member_key)}">New 1:1 entry</button>`:""}</h3>
      <p class="cap">Tasks are one item type. Checked follow-ups carry into the next 1:1 until cleared or completed.</p>
      ${filterToolbar("items",[["item_type","Type",all.map(i=>i.item_type),labels],["priority","Priority",all.map(i=>i.priority)],
        ["status","Status",all.map(i=>i.status)],["follow_up","Follow up",["true","false"],{true:"Needed",false:"Not needed"}]],list.length,all.length,false,true)}
      ${selectionBar("items",list)}
      <table data-table-key="team-member-items"><thead><tr><th aria-label="Selection" data-no-sort></th><th>ID</th><th>Type</th><th>Item</th><th>Status</th><th>Priority</th><th>Owner</th><th data-sort-type="date">Due</th><th>Follow up</th><th data-no-sort></th></tr></thead><tbody>
      ${list.map(i=>`<tr><td>${rowCheckbox("items",i)}</td><td><code>${esc(i.item_id)}</code></td>
        <td><span class="badge">${esc(labels[i.item_type]||itemLabel(i.item_type))}</span></td>
        <td><b>${esc(i.body)}</b>${i.fields?`<div class="team-item-meta">${itemDetails(i.member_key,{tag:i.item_type,fields:i.fields})}</div>`:""}${history(i)}</td>
        <td>${esc(i.status)}</td><td>${esc(i.priority)}</td>
        <td>${esc(i.owner_label==="manager"?(TEAM.manager_name||"Manager"):i.owner_key?
          (memberByKey(i.owner_key)?.display_name||i.owner_key):i.owner?partyLabel(i.member_key,i.owner):"Unassigned")}</td>
        <td data-sort-value="${esc(i.target_date||"")}">${fmtDate(i.target_date)}</td>
        <td>${i.follow_up?"Needed":"—"}</td><td>${isPrivate()?`<button class="btn team-edit-item" data-id="${esc(i.item_id)}">Edit tracking</button>
          <button class="btn team-item-note" data-id="${esc(i.item_id)}">Add update</button>
          ${i.assignment_id?rowEditBtns("assignment",i.assignment_id,i.assignment_revision):""}`:""}</td></tr>`).join("")}
      ${list.length?"":'<tr><td colspan="10">No matching items.</td></tr>'}</tbody></table></div>`;
  }
  function referenceLink(ref){
    const id=String(ref.target_id||"");
    let url=null;
    if(ref.domain_name==="github" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(id)) url=id;
    if(ref.domain_name==="jira" && /^[A-Z][A-Z0-9]+-\d+$/.test(id)) url=JIRA_BASE+encodeURIComponent(id);
    if(ref.domain_name==="tasks" && ref.target_type==="task") url="#task/"+encodeURIComponent(id);
    const label=esc(`${ref.domain_name}/${ref.target_type}: ${id}`);
    return url?`<a href="${esc(url)}">${label}</a>`:label;
  }
  function memberActivity(m){
    const e = TEAM.evidence?.per_member?.[m.member_key] || {};
    const scanned=TEAM.activity?.members?.[m.member_key]||{};
    const observations=(scanned.observations||[]).map(a=>({at:a.observed_at,kind:a.kind,label:a.title,url:a.url,source:a.source}));
    const all=[...observations,...(e.activity||[])].sort((a,b)=>String(b.at||"").localeCompare(String(a.at||"")));
    const filter=filters.activity;
    const activity=all.filter(a=>matchesText(a,filter.query) && matchesChoices(a.source,filter.source) &&
      matchesChoices(a.kind,filter.kind) && matchesDates(a.at,filter));
    const selection=selectionBar("activity",activity);
    const rows = activity.map(a=>`<tr><td class="team-select-cell">${rowCheckbox("activity",a)}</td><td>${fmtDate(a.at)}</td><td>${esc(a.kind)}</td><td>${a.url?`<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)}</a>`:esc(a.label)}</td><td>${esc(a.source||"")}</td></tr>`).join("");
    return `<div class="tile"><h3>Activity ${isPrivate()?`<button class="btn primary team-scan" data-member="${esc(m.member_key)}">Scan Jira &amp; GitHub</button>`:""}</h3>
      <p class="cap">Scans continue from each source's last successful scan; first scan covers seven days.</p>
      <p class="cap">${Object.entries(scanned.sources||{}).map(([source,s])=>`${esc(source)}: ${s.last_success_at?fmtDate(s.last_success_at):"not scanned"}`).join(" · ")}</p>
      <div class="team-scan-message" role="status">${(scanned.errors||[]).map(e=>esc(e.source+": "+e.message)).join("; ")}</div>
      ${filterToolbar("activity",[["source","Source",all.map(a=>a.source)],["kind","Activity type",all.map(a=>a.kind)]],activity.length,all.length,true)}
      ${selection}
      <table data-table-key="team-member-activity"><thead><tr><th aria-label="Selection" data-no-sort></th><th data-sort-type="date">When</th><th>Kind</th><th>Item</th><th>Source</th></tr></thead><tbody>${rows||'<tr><td colspan="5">No matching activity.</td></tr>'}</tbody></table></div>`;
  }
  function itemTypes(){ return TEAM.log_item_types||{}; }
  function isLeadKey(k){ return memberByKey(k)?.roster_role==="lead"; }
  function partyLabel(member, value){
    if(value==="me") return isLeadKey(member)?"Me":"Me (lead)";
    if(value==="member") return isLeadKey(member)?`${TEAM.manager_name||"Manager"} (manager)`:(memberByKey(member)?.display_name||member);
    return value?value.charAt(0).toUpperCase()+value.slice(1):"—";
  }
  function itemLabel(tag){ return itemTypes()[tag]?.label||(tag==="notes"||tag==="note"?"Notes":tag||"Note"); }
  function isTypedEntry(e){ return !!itemTypes()[e.tag] && e.fields && Object.keys(e.fields).length>0; }
  function taskTitle(id){ return (TEAM.assignments||[]).find(a=>a.assignment_id===id)?.title||id; }
  function itemDetails(member, e){
    const spec=itemTypes()[e.tag];
    if(!spec) return "";
    return spec.fields.filter(f=>f.key!==spec.summary && f.key!=="priority" &&
      !(e.tag==="discussion"&&f.key==="follow_up") &&
      e.fields[f.key]!==undefined && e.fields[f.key]!=="" && e.fields[f.key]!==false)
      .map(f=>{
        let v=e.fields[f.key];
        if(f.input==="checkbox") v="yes";
        else if(f.input==="task") v=taskTitle(v);
        else if(f.input==="select" && ["owner","raised_by","decided_by","unblocker"].includes(f.key)) v=partyLabel(member,v);
        else if(f.input==="date") v=fmtDate(v);
        return `<span class="team-item-kv"><b>${esc(f.label)}:</b> ${esc(v)}</span>`;
      }).join("");
  }
  function priorityLabel(value){
    const priority=value||"medium";
    return priority.charAt(0).toUpperCase()+priority.slice(1);
  }
  function meetingEntries(mt){
    const entries = (mt.entries || []).map((entry,index)=>({entry,index})).sort((a,b)=>{
      const category=itemLabel(a.entry.tag).localeCompare(itemLabel(b.entry.tag));
      const priority=["critical","high","medium","low"].indexOf(a.entry.priority||"medium")-
        ["critical","high","medium","low"].indexOf(b.entry.priority||"medium");
      return category||priority||a.index-b.index;
    }).map(item=>item.entry);
    return entries.map(e=>{
      const typed=isTypedEntry(e);
      const raid=e.raid_id?` <span class="chip team-raid-chip">RAID ${esc(e.raid_id)}</span>`:
        (isPrivate() && e.tag==="roadblock" && e.record_id?` <button class="btn team-promote-raid" data-meeting="${esc(mt.meeting_id)}" data-entry="${esc(e.entry_id)}">Promote to RAID</button>`:"");
      const task=e.tag==="action" && e.record_id?` <a href="#" class="team-item-task" data-task="${esc(e.record_id)}">task</a>`:"";
      return `<li class="team-item team-item-${esc(e.tag||"note")}"><details class="team-item-view">
        <summary><span class="badge team-item-badge" data-item-type="${esc(e.tag||"note")}">${esc(itemLabel(e.tag))}</span>
          <span class="team-item-view-summary">${esc(e.body)}</span>
          <span class="chip team-priority">Priority: ${esc(priorityLabel(e.priority))}</span>
          ${e.tracking?`<span class="chip">${esc(e.tracking.status)}</span>`:""}
          ${e.follow_up_from?`<span class="chip team-follow-up-label">Follow-up from ${fmtDate(e.follow_up_from)}</span>`:""}
          ${e.tracking?.follow_up?'<span class="chip team-follow-up-label">Follow up next 1:1</span>':""}</summary>
        <div class="team-item-view-details">${task}${raid}
          ${typed?`<div class="team-item-meta">${itemDetails(mt.member_key,e)}</div>`:""}
          ${isPrivate()?`<i class="cap">(${esc(e.visibility==="shared"?"presentation":"private")})</i>`:""}
        </div></details></li>`;
    }).join("");
  }
  function memberOneOnOne(m){
    const types=TEAM.log_types||{one_on_one:"1:1",conversation:"Conversation",meeting:"Meeting",note:"Note"};
    const all=(TEAM.meetings||[]).filter(mt=>mt.member_key===m.member_key);
    const items=filters.log.items;
    const itemLabels=Object.fromEntries(Object.entries(itemTypes()).map(([k,v])=>[k,v.label]));
    const tags=[...Object.keys(itemTypes()),...all.flatMap(mt=>(mt.entries||[]).map(e=>e.tag))];
    tags.forEach(t=>{ if(!itemLabels[t]) itemLabels[t]=itemLabel(t); });
    const meetings=all.filter(mt=>matchesChoices(mt.session_type||"one_on_one",view.logTypes) &&
      (!items.length || (mt.entries||[]).some(e=>items.includes(e.tag))) &&
      matchesText({meeting_id:mt.meeting_id,title:mt.title,entries:mt.entries,shared_summary:mt.shared_summary,
        private_summary:mt.private_summary,full_markdown:mt.full_markdown},filters.log.query) &&
      matchesDates(mt.meeting_date,filters.log));
    return `<div class="tile"><h3>Member log ${isPrivate()?'<button class="btn primary team-new-meeting" data-member="'+esc(m.member_key)+'">New entry</button>':""}</h3>
      ${filterToolbar("log",[["types","Type",Object.keys(types),types],["items","Item type",tags,itemLabels]],meetings.length,all.length,true)}
      ${selectionBar("log",meetings)}
      ${meetings.length?"":'<p class="empty">No matching log entries.</p>'}
      ${meetings.map(mt=>`<div class="team-meeting team-log-row"><div class="team-select-cell">${rowCheckbox("log",mt)}</div><div><h4><span class="badge">${esc(types[mt.session_type]||"1:1")}</span> ${esc(mt.title||"Session")} · ${fmtDate(mt.meeting_date)}</h4>
      <p class="cap">${esc(mt.shared_summary||mt.private_summary||"")}</p><ul>${meetingEntries(mt)}</ul>${rowEditBtns("meeting",mt.meeting_id,mt.revision||mt.edit_token)}${inlineEditor("log",mt)}</div></div>`).join("")}
    </div>`;
  }
  // ---- 1:1 tab: Open Loops per member and one notepad per meeting ----
  const OO_TAB = "1on1";
  const OO_STASH = "team-1on1-notes:";
  const OO_SAVE_MS = 1200, OO_RETRY_MS = 8000, OO_CLOSED_MAX = 60;
  const OO_POLL_MS = 1500, OO_POLL_MAX = 400;
  const OO_KINDS = {action:"Action", blocker:"Blocker", decision:"Decision", topic:"Next time"};
  let oo = ooFresh();
  function ooFresh(){
    return {member:null, pane:"prep", live:null, review:null, focus:null, shown:{}, edit:null, adding:false,
      form:{}, query:"", closedQuery:"", closedOpen:false, message:"", bad:false, prep:null, ai:null};
  }
  function ooSetting(key, fallback){
    const value=Number((((BOOT.settings||{}).settings||{}).one_on_one||{})[key]);
    return Number.isFinite(value)&&value>0?value:fallback;
  }
  function ooData(key){
    return (TEAM.one_on_one?.members||{})[key] || {loops:[], meetings:[], draft:null, stats:{}};
  }
  // Timestamps are stored in UTC; the day is shown in local time, like the clock beside it.
  function ooDay(value){
    const text=String(value||""), at=text.length>10?new Date(text):null, two=n=>String(n).padStart(2,"0");
    if(at&&!Number.isNaN(at.getTime())) return fmtDate(`${at.getFullYear()}-${two(at.getMonth()+1)}-${two(at.getDate())}`);
    return fmtDate(text.slice(0,10));
  }
  function ooToday(){
    const now=new Date(), two=n=>String(n).padStart(2,"0");
    return `${now.getFullYear()}-${two(now.getMonth()+1)}-${two(now.getDate())}`;
  }
  function ooClock(stamp){
    const at=stamp?new Date(stamp):new Date();
    return Number.isNaN(at.getTime())?"":at.toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"});
  }
  // Switching member ends the open notepad: pending text is saved and the private state dropped.
  function ooEnter(key){
    if(oo.member===key) return;
    ooLeave();
    oo=ooFresh(); oo.member=key;
  }
  function ooLeave(){
    const live=oo.live;
    if(!live) return;
    if(live.timer){ clearTimeout(live.timer); live.timer=null; }
    if(live.dirty&&!live.conflict&&isPrivate()) ooSave(false, live).catch(()=>{});
  }
  function ooPane(){
    if(!isPrivate()) return oo.pane==="history"?"history":"prep";
    if(oo.pane==="review"&&oo.review&&oo.live) return "review";
    if((oo.pane==="live"||oo.pane==="review")&&oo.live) return "live";
    return oo.pane==="history"?"history":"prep";
  }
  function ooFocused(){ return ["live","review"].includes(ooPane()); }
  function ooSay(text, bad=false){
    oo.message=text; oo.bad=bad;
    const el=root()?.querySelector("[data-oo-msg]");
    if(el){ el.textContent=text; el.className="oo-msg"+(bad?" bad":""); }
  }
  function ooGuard(action){
    return async(...args)=>{
      try{ ooSay(""); await action(...args); }
      catch(err){ ooSay(err.message, true); }
    };
  }
  function ooStashGet(id){
    try{
      const value=JSON.parse(localStorage.getItem(OO_STASH+id)||"null");
      return value&&typeof value.text==="string"?value:null;
    }catch{ return null; }
  }
  function ooStashSet(id, text){ try{ localStorage.setItem(OO_STASH+id, JSON.stringify({text, at:Date.now()})); }catch(_){} }
  function ooStashDrop(id){ try{ localStorage.removeItem(OO_STASH+id); }catch(_){} }
  // Prep text and AI passes have their own private route; it never writes loops or notes.
  async function ooAction(action, data){
    if(!isPrivate()) throw new Error("Enable private mode for 1:1 prep and AI.");
    const res=await fetch("/api/team/one-on-one", {method:"POST",
      headers:{"Content-Type":"application/json", "X-Team-Private":"1"}, body:JSON.stringify({action, data})});
    const body=await res.json();
    if(!res.ok) throw new Error(body.error||"1:1 action failed");
    return body.result||{};
  }
  // Watch one AI run until it ends; `alive` says whether anyone still waits for it.
  function ooPoll(id, alive, done, tries=0){
    setTimeout(async()=>{
      if(!alive()) return;
      let run=null;
      try{
        const res=await fetch("/api/ai/run/"+encodeURIComponent(id), {headers:{"X-Team-Private":"1"}});
        if(res.ok) run=await res.json();
      }catch(_){}
      if(!alive()) return;
      if(run&&["done","error"].includes(run.status)) return done(run);
      if(tries>=OO_POLL_MAX) return done({status:"error", error:"the AI run did not finish"});
      ooPoll(id, alive, done, tries+1);
    }, OO_POLL_MS);
  }
  // The stored prep text is read once per member, from the portal's own cache; Confluence is
  // only read when the lead clicks.
  function ooPrepLoad(member){
    if(oo.prep&&oo.prep.member===member) return;
    const prep=oo.prep={member, loading:true, error:"", data:null, hasPage:false, fetch:false, digest:false,
      pasting:false, text:"", busy:"", open:false};
    ooAction("prep-get", {member_key:member}).then(got=>{
      Object.assign(prep, {data:got.prep||null, hasPage:!!got.has_page, fetch:!!got.fetch, digest:!!got.digest});
    }).catch(err=>{ prep.error=err.message; }).finally(()=>{
      prep.loading=false;
      if(oo.prep===prep&&view.subtab===OO_TAB) render();
    });
  }
  function ooPrepMeta(data){
    const modes={child:"newest dated child page", section:"newest dated section", page:"whole page"};
    if(data.source!=="confluence") return `Pasted ${ooDay(data.fetched_at)} ${ooClock(data.fetched_at)}`;
    return [`<a href="${esc(data.url||"")}" target="_blank" rel="noopener">${esc(data.title||"Prep page")}</a>`,
      data.version?`version ${esc(data.version)}`:"",
      `${modes[data.mode]||"page"}${data.section?` \u201c${esc(data.section)}\u201d`:""}`,
      `read ${ooDay(data.fetched_at)} ${ooClock(data.fetched_at)}`,
      data.truncated?"cut to the first 12,000 characters":""].filter(Boolean).join(" \u00b7 ");
  }
  function ooPrepText(prep){
    const text=prep&&prep.data&&prep.data.text;
    return text?`<details class="oo-prep-text" ${prep.open?"open":""}><summary>Prep text (${text.split("\n").length} lines)</summary>
      <pre class="oo-notes">${esc(text)}</pre></details>`:"";
  }
  function ooPrepTile(m){
    const prep=oo.prep, key=m.member_key;
    if(!isPrivate()||!prep||prep.member!==key) return "";
    const data=prep.data, off=prep.busy?"disabled":"";
    const buttons=prep.loading||prep.error?"":[
      prep.fetch&&prep.hasPage?`<button class="btn" id="oo-prep-fetch" ${off}>${data&&data.source==="confluence"?"Read again":"Read prep page"}</button>`:"",
      '<button class="btn" id="oo-prep-paste">Paste text</button>',
      data?'<button class="btn" id="oo-prep-clear">Clear</button>':"",
      prep.digest?`<button class="btn" id="oo-prep-digest" ${off} title="AI digest of the open loops, the last recap and the prep text; private">Prep digest</button>`:"",
    ].join(" ");
    const hint=prep.fetch&&prep.hasPage?"Read prep page reads this member\u2019s Confluence page (read-only) when you click; nothing is written there."
      :prep.hasPage?"Reading from Confluence is turned off in Settings; paste the prep text instead."
      :"No Confluence page is on record for this member; paste the prep text instead.";
    return `<div class="tile oo-prep-page"><h3>Prep ${buttons} <span class="oo-save" role="status">${esc(prep.busy)}</span></h3>
      ${prep.loading?'<p class="cap">Loading the stored prep text\u2026</p>':""}
      ${prep.error?`<p class="empty">Prep is not available: ${esc(prep.error)}</p>`:""}
      ${prep.pasting?`<div class="oo-paste"><textarea data-oo-paste data-oo-focus="paste" rows="8" aria-label="Prep text" placeholder="Paste the prep text here">\n${esc(prep.text)}</textarea>
        <span class="oo-live-actions"><button class="btn primary" id="oo-prep-paste-save">Save prep text</button>
        <button class="btn" id="oo-prep-paste-cancel">Cancel</button></span></div>`:""}
      ${data&&data.text?`<p class="cap">${ooPrepMeta(data)}</p>${ooPrepText(prep)}`
        :prep.loading||prep.error?"":`<p class="empty">No prep text stored. ${hint}</p>`}
      ${data&&data.digest?`<div class="oo-digest"><h4>Prep digest <span class="cap">AI \u00b7 ${ooDay(data.digest.at)} ${ooClock(data.digest.at)}</span></h4>${data.digest.html||""}</div>`:""}
      ${m.confluence_host_url?`<p class="cap">Prep page: <a href="${esc(m.confluence_host_url)}" target="_blank" rel="noopener">Confluence space of ${esc(m.display_name||key)}</a></p>`:""}
    </div>`;
  }

  function ooLoopMeta(l){
    const stale=ooSetting("stale_carry",3), open=l.status==="open";
    return [
      l.jira_key?`<a href="${JIRA_BASE+encodeURIComponent(l.jira_key)}" target="_blank" rel="noopener">${esc(l.jira_key)}</a>`:"",
      l.due?`<span class="badge ${open&&l.due<ooToday()?"oo-late":""}">due ${fmtDate(l.due)}</span>`:"",
      l.carried?`<span class="badge ${open&&l.carried>=stale?"oo-stale":""}" title="Still open after ${l.carried} 1:1s">carried ${l.carried}×</span>`:"",
      l.private?'<span class="badge oo-private">private</span>':"",
      open?"":`<span class="badge ${l.status==="done"?"oo-ok":""}">${esc(l.status)}</span>`,
      `<span class="cap">${open?"since":"opened"} ${ooDay(l.opened_at)}${l.closed_at?` · closed ${ooDay(l.closed_at)}`:""}</span>`,
    ].filter(Boolean).join(" ");
  }
  function ooLoopForm(scope, member, l={}){
    const attr=field=>`data-oo-${scope}="${field}" data-oo-focus="${scope}-${field}"`;
    const options=(values,labels,current)=>values.map(v=>
      `<option value="${v}" ${v===current?"selected":""}>${esc(labels[v]||v)}</option>`).join("");
    const owners={member:partyLabel(member,"member"), me:partyLabel(member,"me")};
    return `<span class="oo-form">
      <input type="text" ${attr("text")} value="${esc(l.text||"")}" maxlength="500" placeholder="What is open?" aria-label="Loop text">
      <select ${attr("kind")} aria-label="Kind">${options(TEAM.one_on_one?.kinds||Object.keys(OO_KINDS), OO_KINDS, l.kind||"action")}</select>
      <select ${attr("owner")} aria-label="Owner">${options(["member","me"], owners, l.owner||"member")}</select>
      ${dateInput("", l.due, `${attr("due")} aria-label="Due date"`)}
      <input type="text" ${attr("jira_key")} value="${esc(l.jira_key||"")}" placeholder="Jira key" size="12" aria-label="Jira key">
      <label class="oo-check"><input type="checkbox" ${attr("private")} ${l.private?"checked":""}> private</label>
    </span>`;
  }
  function ooFormValues(scope){
    const out={}, key="oo"+scope[0].toUpperCase()+scope.slice(1);
    root().querySelectorAll(`[data-oo-${scope}]`).forEach(input=>{
      const field=input.dataset[key];
      out[field]=field==="private"?!!input.checked:String(input.value||"").trim();
    });
    if(!out.text) throw new Error("Write what is open.");
    if(out.due){
      const iso=window.PortalDates.parse(out.due);
      if(!iso) throw new Error("Enter the due date as dd/mm/yyyy.");
      out.due=iso;
    }else out.due=null;
    out.jira_key=out.jira_key?out.jira_key.toUpperCase():null;
    return out;
  }
  function ooLoopRow(member, l){
    const id=esc(l.loop_id);
    if(isPrivate()&&oo.edit===l.loop_id){
      return `<li class="oo-loop oo-editing">${ooLoopForm("edit", member, {...l, ...oo.form})}
        <span class="oo-loop-actions"><button class="btn primary oo-edit-save" data-loop="${id}">Save</button>
        <button class="btn oo-edit-cancel">Cancel</button></span></li>`;
    }
    const actions=!isPrivate()?"":l.status==="open"
      ?`<button class="btn oo-loop-set" data-loop="${id}" data-status="done">Done</button>
        <button class="btn oo-loop-set" data-loop="${id}" data-status="dropped">Drop</button>
        <button class="btn oo-loop-edit" data-loop="${id}">Edit</button>`
      :`<button class="btn oo-loop-set" data-loop="${id}" data-status="open">Reopen</button>`;
    return `<li class="oo-loop ${esc(l.status)}"><span class="oo-loop-text">${esc(l.text)}</span>
      <span class="oo-loop-meta">${ooLoopMeta(l)}</span><span class="oo-loop-actions">${actions}</span></li>`;
  }
  function ooStats(m, d){
    const cadence=ooSetting("cadence_days",14), staleAt=ooSetting("stale_carry",3);
    const last=lastOneOnOne(m.member_key), days=last?ageDays(last.meeting_date):null;
    const open=d.loops.filter(l=>l.status==="open");
    const mine=open.filter(l=>l.kind==="action"&&l.owner==="me").length;
    const theirs=open.filter(l=>l.kind==="action"&&l.owner!=="me").length;
    const blockers=open.filter(l=>l.kind==="blocker");
    const oldest=blockers.map(l=>l.opened_at).filter(Boolean).sort()[0];
    const stale=open.filter(l=>l.carried>=staleAt).length;
    const due=days===null?"":days>cadence
      ?`<span class="badge oo-late">${days-cadence} days past the ${cadence}-day target</span>`
      :`<span class="badge oo-ok">within the ${cadence}-day target</span>`;
    return `<div class="oo-stats">
      <span class="oo-stat"><b>${last?fmtDate(last.meeting_date):"—"}</b><span class="cap">last 1:1${days===null?"":` · ${days} days ago`}</span>${due}</span>
      <span class="oo-stat"><b>${open.length}</b><span class="cap">open loops · ${theirs} theirs · ${mine} mine</span></span>
      <span class="oo-stat"><b>${blockers.length}</b><span class="cap">open blockers${oldest?` · oldest since ${ooDay(oldest)}`:""}</span></span>
      <span class="oo-stat"><b>${stale}</b><span class="cap">carried ${staleAt}+ times</span></span>
    </div>`;
  }
  function ooPrep(m, d){
    const key=m.member_key;
    const open=d.loops.filter(l=>l.status==="open"), closed=d.loops.filter(l=>l.status!=="open");
    const groups=[
      [`Actions: ${partyLabel(key,"member")}`, l=>l.kind==="action"&&l.owner!=="me"],
      [`Actions: ${partyLabel(key,"me")}`, l=>l.kind==="action"&&l.owner==="me"],
      ["Blockers", l=>l.kind==="blocker"], ["Raise next time", l=>l.kind==="topic"],
      ["Decisions", l=>l.kind==="decision"],
    ];
    const draft=d.meetings.find(mt=>mt.meeting_id===d.draft);
    const last=d.meetings.find(mt=>mt.state==="done"&&mt.recap);
    const shown=closed.filter(l=>matchesText({text:l.text, jira_key:l.jira_key, kind:OO_KINDS[l.kind], status:l.status}, oo.closedQuery));
    const start=!isPrivate()?"":`<button class="btn primary" id="oo-start" data-oo-member="${esc(key)}">${
      draft?`Resume 1:1 (draft of ${fmtDate(draft.meeting_date)})`:"Start 1:1"}</button>`;
    return `<div class="tile oo-prep"><h3>Open loops ${start} ${isPrivate()?'<button class="btn" id="oo-add">Add loop</button>':""}</h3>
      ${isPrivate()&&oo.adding?`<div class="oo-add">${ooLoopForm("new", key, oo.form)}
        <button class="btn primary" id="oo-add-save" data-oo-member="${esc(key)}">Add</button>
        <button class="btn" id="oo-add-cancel">Cancel</button></div>`:""}
      ${open.length?"":`<p class="empty">No open loops.${isPrivate()?" Marked lines become loops when a 1:1 is finished; Add loop creates one directly.":""}</p>`}
      ${groups.map(([title,test])=>{
        const rows=open.filter(test);
        return rows.length?`<h4>${esc(title)} <span class="cap">${rows.length}</span></h4>
          <ul class="oo-loops">${rows.map(l=>ooLoopRow(key,l)).join("")}</ul>`:"";
      }).join("")}
      ${closed.length?`<details class="oo-closed" ${oo.closedOpen?"open":""}><summary>Closed loops (${closed.length})</summary>
        <input type="search" data-oo-closed-search data-oo-focus="closed-search" value="${esc(oo.closedQuery)}" placeholder="Filter by text, kind or Jira key" aria-label="Filter closed loops">
        <ul class="oo-loops">${shown.slice(0,OO_CLOSED_MAX).map(l=>ooLoopRow(key,l)).join("")}</ul>
        ${shown.length>OO_CLOSED_MAX?`<p class="cap">Showing ${OO_CLOSED_MAX} of ${shown.length}; filter to narrow the list.</p>`:""}
        ${shown.length?"":'<p class="empty">No closed loop matches.</p>'}</details>`:""}
    </div>
    ${ooPrepTile(m)}
    <div class="tile oo-last"><h3>Last recap ${last?`<span class="cap">${fmtDate(last.meeting_date)}</span>
      <button class="btn oo-copy" data-meeting="${esc(last.meeting_id)}">Copy recap</button>`:""}</h3>
      ${last?`<pre class="oo-recap">${esc(last.recap)}</pre>`:'<p class="empty">No recap yet.</p>'}
    </div>`;
  }
  function ooPreviewHtml(live){
    const marked=(live.parsed||[]).filter(p=>p.kind!=="note");
    const hidden=(live.parsed||[]).filter(p=>p.private).length;
    if(!marked.length&&!hidden) return '<span class="cap">No marked lines yet. Plain text is fine; a marker at the start of a line turns it into a loop.</span>';
    const count=(label,test)=>{ const n=marked.filter(test).length; return n?`<span class="chip oo-chip">${n} ${label}</span>`:""; };
    return [
      count("for them", p=>p.kind==="action"&&p.owner!=="me"), count("for me", p=>p.kind==="action"&&p.owner==="me"),
      count("blockers", p=>p.kind==="blocker"), count("decisions", p=>p.kind==="decision"),
      count("next time", p=>p.kind==="topic"),
      hidden?`<span class="chip oo-chip oo-private">${hidden} private</span>`:"",
    ].join("");
  }
  function ooReadBackHtml(live, member){
    const rows=live.readBack||[];
    if(!rows.length) return "";
    const who=p=>p.kind==="action"?partyLabel(member, p.owner||"member"):OO_KINDS[p.kind]||p.kind;
    return `<b>Read back</b>${rows.map(p=>`<span class="oo-rb"><span class="badge">${esc(who(p))}</span> ${esc(p.text)}</span>`).join("")}`;
  }
  function ooPaintParsed(){
    const live=oo.live, el=root();
    if(!live||!el) return;
    const preview=el.querySelector("[data-oo-preview]"), back=el.querySelector("[data-oo-readback]");
    if(preview) preview.innerHTML=ooPreviewHtml(live);
    if(back) back.innerHTML=ooReadBackHtml(live, oo.member);
  }
  function ooStatus(live, text, cls=""){
    live.status=text; live.statusClass=cls;
    if(oo.live!==live) return;
    const el=root()?.querySelector("[data-oo-status]");
    if(el){ el.textContent=text; el.className="oo-save "+cls; }
  }
  function ooSchedule(delay=OO_SAVE_MS){
    const live=oo.live;
    if(!live) return;
    if(live.timer) clearTimeout(live.timer);
    live.timer=setTimeout(()=>{ live.timer=null; ooSave(false, live).catch(()=>{}); }, delay);
  }
  // Notes are saved against the hash they were loaded with, so a second window cannot be overwritten silently.
  async function ooSave(force=false, live=oo.live){
    if(!live) return true;
    if(live.timer){ clearTimeout(live.timer); live.timer=null; }
    while(live.saving) await live.saving;
    if(!live.dirty&&!force) return true;
    if(live.conflict&&!force) return false;
    const text=live.text, day=live.date;
    ooStatus(live, "Saving…");
    live.saving=(async()=>{
      try{
        const data={id:live.id, notes:text, base:live.hash};
        if(force) data.force=true;
        if(day&&day!==live.savedDate) data.meeting_date=day;
        const saved=(await mutate("one-on-one-notes", data)).entity;
        live.hash=saved.notes_hash; live.savedDate=saved.meeting_date;
        live.parsed=saved.parsed||[]; live.readBack=saved.read_back||[];
        live.conflict=false;
        if(live.text===text&&live.date===day){ live.dirty=false; ooStashDrop(live.id); }
        ooStatus(live, `Saved ${ooClock(saved.saved_at)}`, "ok");
        if(oo.live===live) ooPaintParsed();
        return true;
      }catch(err){
        if(/revision/i.test(err.message)){
          live.conflict=true;
          ooStatus(live, "Not saved: these notes were changed in another window.", "bad");
        }else ooStatus(live, `Not saved (${err.message}). The text is kept in this browser.`, "bad");
        return false;
      }finally{ live.saving=null; }
    })();
    const ok=await live.saving;
    if(oo.live===live){
      if(live.conflict) render();
      else if(live.dirty) ooSchedule(ok?OO_SAVE_MS:OO_RETRY_MS);
    }
    return ok;
  }
  function ooOpenLive(entity){
    const text=entity.notes||"";
    oo.live={id:entity.meeting_id, date:entity.meeting_date, savedDate:entity.meeting_date, text, hash:entity.notes_hash,
      dirty:false, conflict:false, saving:null, timer:null, parsed:entity.parsed||[], readBack:entity.read_back||[],
      status:text?"Saved":"Nothing typed yet", statusClass:"", stash:null};
    const stash=ooStashGet(entity.meeting_id);
    if(stash&&stash.text!==text) oo.live.stash=stash;
    oo.review=null; oo.pane="live"; oo.message="";
  }
  async function ooStart(member){
    ooOpenLive((await mutate("one-on-one-start", {member_key:member})).entity);
    await refresh();
  }
  function ooLive(m, d){
    const live=oo.live, key=m.member_key;
    const rows=d.loops.filter(l=>l.opened_meeting_id!==live.id&&(l.status==="open"||l.closed_meeting_id===live.id));
    const state=l=>l.status!=="open"?l.status
      :(l.events||[]).some(e=>e.meeting_id===live.id&&e.event==="carried")?"open":"";
    const mark=(l,value,sign,label)=>`<button class="oo-mark ${state(l)===value?"on":""}" data-loop="${esc(l.loop_id)}" data-mark="${value}" title="${label}" aria-label="${label}" aria-pressed="${state(l)===value}">${sign}</button>`;
    const kind=l=>l.kind==="action"?partyLabel(key, l.owner||"member"):OO_KINDS[l.kind]||l.kind;
    const keys=(TEAM.one_on_one?.markers||[]).map(k=>`<span class="oo-key"><kbd>${esc(k.marker)}</kbd> ${esc(k.label)}</span>`).join("");
    return `<div class="oo oo-focus-mode">
      <div class="oo-live-head"><h3>1:1 with ${esc(m.display_name||key)}</h3>
        <label class="oo-date">Date ${dateInput("", live.date, 'data-oo-date data-oo-focus="date" aria-label="Meeting date"')}</label>
        <span class="oo-save ${esc(live.statusClass||"")}" data-oo-status role="status">${esc(live.status||"")}</span>
        <span class="oo-live-actions"><button class="btn primary" id="oo-finish">Finish…</button>
        <button class="btn" id="oo-close" title="Save and leave the notepad; the draft stays">Close</button>
        <button class="btn danger" id="oo-discard">Discard draft</button></span></div>
      ${live.conflict?`<div class="oo-bar bad">These notes were changed in another window.
        <button class="btn" id="oo-keep-mine">Keep my text</button><button class="btn" id="oo-load-other">Load the other version</button></div>`:""}
      ${live.stash?`<div class="oo-bar">This browser holds unsaved text for this 1:1 from ${ooClock(live.stash.at)} that differs from the saved notes.
        <button class="btn" id="oo-stash-restore">Restore it</button><button class="btn" id="oo-stash-drop">Discard it</button></div>`:""}
      <div class="oo-live">
        <div class="tile oo-side"><h4>Open loops <span class="cap">${rows.length}</span></h4>
          ${rows.length?"":'<p class="empty">Nothing carried into this 1:1.</p>'}
          <ul class="oo-loops">${rows.map(l=>`<li class="oo-carry ${esc(state(l))}"><span class="oo-marks">${
            mark(l,"done","✓","Done")}${mark(l,"open","→","Still open")}${mark(l,"dropped","✕","Drop")}</span>
            <span class="oo-loop-text"><span class="badge">${esc(kind(l))}</span> ${esc(l.text)}</span>
            <span class="oo-loop-meta">${ooLoopMeta(l)}</span></li>`).join("")}</ul>
          <p class="cap">Unmarked loops stay open and count as carried when the 1:1 is finished.</p>
          ${oo.prep&&oo.prep.member===key?ooPrepText(oo.prep):""}</div>
        <div class="tile oo-main">
          <span class="oo-keys">${keys}</span>
          <textarea class="oo-notepad" data-oo-notes="${esc(live.id)}" data-oo-focus="notes" spellcheck="true" aria-label="1:1 notes" placeholder="Type freely. Start a line with a marker to make it a loop.">\n${esc(live.text)}</textarea>
          <span class="oo-preview" data-oo-preview>${ooPreviewHtml(live)}</span>
          <span class="oo-readback" data-oo-readback>${ooReadBackHtml(live, key)}</span>
        </div>
      </div></div>`;
  }
  function ooChosen(review=oo.review){
    return review.proposals.filter(p=>p.accept).map(p=>{
      const text=String(p.text||"").trim();
      if(!text) throw new Error("A selected line has no text.");
      let due=null;
      if(p.due){
        due=/^\d{4}-\d{2}-\d{2}$/.test(p.due)?p.due:window.PortalDates.parse(p.due);
        if(!due) throw new Error("Enter due dates as dd/mm/yyyy.");
      }
      return {text, kind:p.kind, owner:p.owner||"member", due,
        jira_key:String(p.jira_key||"").trim().toUpperCase()||null, private:!!p.private};
    });
  }
  function ooMarks(review){
    return review.updates.filter(u=>u.accept).map(u=>{
      const note=String(u.note||"").trim();
      return note?{loop_id:u.loop_id, mark:u.mark, note}:{loop_id:u.loop_id, mark:u.mark};
    });
  }
  function ooDiscussed(review){
    return review.discussed.filter(x=>x.accept).map(x=>String(x.text||"").trim()).filter(Boolean);
  }
  async function ooRebuild(review){
    const data={id:review.id, loops:ooChosen(review)};
    const discussed=ooDiscussed(review), marks=ooMarks(review);
    if(discussed.length) data.discussed=discussed;
    if(marks.length) data.marks=marks;
    const got=(await mutate("one-on-one-propose", data)).entity;
    Object.assign(review, {recap:got.recap, edited:false, pending:false, withheld:got.withheld||0});
  }
  // The AI's proposals join the marked lines. Nothing is saved until the lead saves the 1:1.
  async function ooMerge(review){
    const result=review.ai.result||{}, loops=ooData(oo.member).loops;
    const name=p=>p.kind+"|"+String(p.text||"").trim().toLowerCase();
    const have=new Set(review.proposals.map(name));
    (result.loops||[]).forEach(l=>{
      if(have.has(name(l))) return;
      have.add(name(l));
      review.proposals.push({...l, source:"ai", exists:false, accept:true});
    });
    (result.enrich||[]).forEach(e=>{
      const row=review.proposals.find(p=>p.source!=="ai"&&p.line===e.line);
      if(!row) return;
      if(e.due&&!row.due) row.due_suggest=e.due;
      if(e.jira_suggest&&!row.jira_key) row.jira_suggest=e.jira_suggest;
    });
    // A loop the lead already marked in this 1:1 keeps the lead's mark.
    const marked=l=>l.status!=="open"||(l.events||[]).some(e=>e.meeting_id===review.id&&e.event==="carried");
    review.updates=(result.updates||[]).filter(u=>{
      const loop=loops.find(l=>l.loop_id===u.loop_id);
      return loop&&!marked(loop);
    }).map(u=>({...u, accept:!u.from_private}));
    review.discussed=(result.discussed||[]).map(x=>({text:x.text, accept:true}));
    if(!review.proposals.some(p=>p.source==="ai")&&!review.updates.length&&!review.discussed.length) return;
    review.pending=true;
    if(!review.edited) try{ await ooRebuild(review); }catch(_){}
  }
  async function ooAiDone(review, run){
    const ai=review.ai;
    if(run.status==="done"&&run.result){
      ai.state="done"; ai.result=run.result;
      await ooMerge(review);
    }else Object.assign(ai, {state:"off", failed:true, note:run.error||"no proposals came back"});
    if(oo.review===review) render();
  }
  function ooAiWatch(review){
    const ai=review.ai;
    ooPoll(ai.run, ()=>oo.review===review&&ai.state==="running", run=>ooAiDone(review, run));
  }
  async function ooPropose(){
    if(oo.proposing) return;                 // a second click must not pay for a second AI pass
    oo.proposing=true;
    try{ await ooProposeOnce(); }finally{ oo.proposing=false; }
  }
  async function ooProposeOnce(){
    const live=oo.live;
    // Back from the notes with nothing changed there: the review as it was left.
    const kept=oo.keptReview;
    if(!await ooSave(false, live)) throw new Error("Save the notes first: "+live.status);
    // An AI pass over the same notes is not paid for twice.
    let ai=oo.ai&&oo.ai.id===live.id&&oo.ai.hash===live.hash&&["running","done"].includes(oo.ai.state)?oo.ai:null;
    if(!ai){
      ai={id:live.id, hash:live.hash, state:"off", failed:false, note:"", run:null, result:null};
      try{
        const out=await ooAction("consolidate", {meeting_id:live.id});
        if(out.run_id) Object.assign(ai, {state:"running", run:out.run_id});
        else ai.note=out.skipped||"";
      }catch(err){ Object.assign(ai, {failed:true, note:err.message}); }
    }
    oo.ai=ai;
    if(kept&&kept.id===live.id&&kept.notes===live.text&&kept.ai===ai){
      oo.review=kept; oo.keptReview=null; oo.pane="review";
      render();
      if(ai.state==="running") ooAiWatch(kept);
      return;
    }
    const proposal=(await mutate("one-on-one-propose", {id:live.id})).entity;
    const review=oo.review={id:live.id, notes:live.text, hash:proposal.notes_hash, recap:proposal.recap, edited:false, pending:false,
      withheld:0, proposals:proposal.proposals.map(p=>({...p, accept:!p.exists})), updates:[], discussed:[], ai};
    oo.pane="review";
    if(ai.state==="done") await ooMerge(review);
    render();
    if(ai.state==="running") ooAiWatch(review);
  }
  function ooAiBar(review){
    const ai=review.ai;
    if(!ai) return "";
    if(ai.state==="running") return `<div class="oo-bar oo-ai-bar" role="status">The AI is reading the notes for more loops, loop updates and recap lines. The marked lines below are ready now.
      <button class="btn" id="oo-ai-skip">Skip the AI pass</button></div>`;
    if(ai.state==="done"){
      const f=(ai.result||{}).filtered||{}, count=(n,word)=>`${n} ${word}${n===1?"":"s"}`;
      const found=[count(review.proposals.filter(p=>p.source==="ai").length, "loop"),
        count(review.updates.length, "loop update"), count(review.discussed.length, "recap line")].join(", ");
      const notes=[f.private?`${count(f.private, "loop")} kept private for touching a private line`:"",
        f.withheld?`${count(f.withheld, "recap line")} withheld for repeating a private line`:"",
        f.invalid?`${f.invalid} dropped as not backed by the notes`:""].filter(Boolean).join("; ");
      return `<div class="oo-bar oo-ai-bar" role="status">AI pass: ${found} proposed.${notes?` ${notes}.`:""} Nothing is saved until you save the 1:1.</div>`;
    }
    return ai.note?`<div class="oo-bar ${ai.failed?"bad":""}" role="status">${ai.failed?"AI pass failed":"No AI pass"}: ${esc(ai.note)}. The marked lines are proposed on their own.</div>`:"";
  }
  function ooReview(m, d){
    const review=oo.review, key=m.member_key, live=oo.live;
    const options=(values,labels,current)=>values.map(v=>
      `<option value="${v}" ${v===current?"selected":""}>${esc(labels[v]||v)}</option>`).join("");
    const owners={member:partyLabel(key,"member"), me:partyLabel(key,"me")};
    const at=(i,field)=>`data-oo-prop="${i}" data-oo-field="${field}" data-oo-focus="prop-${i}-${field}"`;
    const upd=(i,field)=>`data-oo-upd="${i}" data-oo-field="${field}" data-oo-focus="upd-${i}-${field}"`;
    const dis=(i,field)=>`data-oo-dis="${i}" data-oo-field="${field}" data-oo-focus="dis-${i}-${field}"`;
    const kind=l=>l.kind==="action"?"Action":OO_KINDS[l.kind]||l.kind;
    const marks={done:"Done", open:"Still open", dropped:"Dropped"};
    const closed=d.loops.filter(l=>l.closed_meeting_id===review.id&&l.opened_meeting_id!==review.id);
    const open=d.loops.filter(l=>l.status==="open"&&l.opened_meeting_id!==review.id).length;
    return `<div class="oo oo-focus-mode"><div class="tile oo-review">
      <div class="oo-live-head"><h3>Review: 1:1 with ${esc(m.display_name||key)} · ${fmtDate(live.date)}</h3>
        <span class="oo-live-actions"><button class="btn" id="oo-back">Back to notes</button>
        <button class="btn primary" id="oo-save-finish">Save 1:1</button></span></div>
      ${ooAiBar(review)}
      <p class="cap">Ticked lines become loops; decisions are recorded as closed. ${closed.length} loops closed in this 1:1, ${open} stay open and are carried. Private lines never enter the recap.</p>
      ${review.proposals.length?`<div class="oo-proposals">${review.proposals.map((p,i)=>`<div class="oo-proposal ${p.exists?"oo-exists":""}">
        <label class="oo-check"><input type="checkbox" ${at(i,"accept")} ${p.accept?"checked":""} aria-label="Track this line"></label>
        ${p.source==="ai"?`<span class="badge oo-ai" title="Proposed by the AI from note line ${esc((p.lines||[]).join(", "))}">AI</span>`:""}
        <select ${at(i,"kind")} aria-label="Kind">${options(TEAM.one_on_one?.kinds||Object.keys(OO_KINDS), OO_KINDS, p.kind)}</select>
        <select ${at(i,"owner")} aria-label="Owner">${options(["member","me"], owners, p.owner||"member")}</select>
        <input type="text" class="oo-proposal-text" ${at(i,"text")} value="${esc(p.text)}" maxlength="500" aria-label="Loop text">
        ${dateInput("", p.due, `${at(i,"due")} aria-label="Due date"`)}
        <input type="text" ${at(i,"jira_key")} value="${esc(p.jira_key||"")}" placeholder="Jira key" size="12" aria-label="Jira key">
        <label class="oo-check"><input type="checkbox" ${at(i,"private")} ${p.private?"checked":""}> private</label>
        ${p.due_suggest&&!p.due?`<button class="chip oo-suggest" data-oo-suggest="${i}" data-field="due" title="The AI read this date in the notes; click to set it">due ${fmtDate(p.due_suggest)}?</button>`:""}
        ${p.jira_suggest&&!p.jira_key?`<button class="chip oo-suggest" data-oo-suggest="${i}" data-field="jira_key" title="${esc(p.jira_suggest.title||"From this member\u2019s saved Jira activity")}; click to link it">link ${esc(p.jira_suggest.key)}?</button>`:""}
        ${p.exists?'<span class="cap">already tracked</span>':""}</div>`).join("")}</div>`
        :'<p class="empty">No marked lines in the notes. The 1:1 can still be saved with a recap.</p>'}
      ${review.updates.length?`<h4>Updates to open loops <span class="cap">proposed by the AI; ticked ones are applied when the 1:1 is saved</span></h4>
        <div class="oo-proposals">${review.updates.map((u,i)=>`<div class="oo-proposal">
        <label class="oo-check"><input type="checkbox" ${upd(i,"accept")} ${u.accept?"checked":""} aria-label="Apply this update"></label>
        <select ${upd(i,"mark")} aria-label="Update">${options(["done","open","dropped"], marks, u.mark)}</select>
        <span class="oo-update-loop"><span class="badge">${esc(kind(u))}</span> ${esc(u.text)}</span>
        <input type="text" class="oo-proposal-text" ${upd(i,"note")} value="${esc(u.note||"")}" maxlength="500" placeholder="Note (private)" aria-label="Update note">
        ${u.from_private?'<span class="badge oo-private" title="This update comes from a private line; tick it yourself if it should be applied">from a private line</span>':""}</div>`).join("")}</div>`:""}
      ${review.discussed.length?`<h4>Discussed <span class="cap">recap lines proposed by the AI; ticked ones go into a rebuilt recap</span></h4>
        <div class="oo-proposals">${review.discussed.map((x,i)=>`<div class="oo-proposal">
        <label class="oo-check"><input type="checkbox" ${dis(i,"accept")} ${x.accept?"checked":""} aria-label="Include in the recap"></label>
        <input type="text" class="oo-proposal-text" ${dis(i,"text")} value="${esc(x.text)}" maxlength="240" aria-label="Recap line"></div>`).join("")}</div>`:""}
      <label class="oo-recap-edit">Recap <span class="cap">copy-ready for Teams; edit freely</span>
        <textarea data-oo-recap data-oo-focus="recap" rows="12" aria-label="Recap">${esc(review.recap)}</textarea></label>
      ${review.pending?'<p class="cap oo-pending">The recap does not include the AI\u2019s lines yet; rebuild it to add them.</p>':""}
      ${review.withheld?`<p class="cap oo-pending">${review.withheld} recap line${review.withheld===1?" was":"s were"} left out for repeating a private line.</p>`:""}
      <div class="oo-live-actions"><button class="btn" id="oo-rebuild">Rebuild recap from the ticked lines</button></div>
    </div></div>`;
  }
  async function ooFinish(){
    const review=oo.review;
    const data={id:review.id, loops:ooChosen(review), recap:review.recap, base:review.hash};
    const marks=ooMarks(review);
    if(marks.length) data.marks=marks;
    await mutate("one-on-one-finish", data);
    ooStashDrop(review.id);
    oo.live=null; oo.review=null; oo.ai=null; oo.pane="history"; oo.focus=review.id;
    await refresh();
    ooSay("1:1 saved. Copy the recap for Teams when ready.");
  }
  function ooHistory(m, d){
    const key=m.member_key;
    const around=id=>({opened:d.loops.filter(l=>l.opened_meeting_id===id),
      closed:d.loops.filter(l=>l.closed_meeting_id===id&&l.opened_meeting_id!==id)});
    const rows=d.meetings.filter(mt=>{
      const x=around(mt.meeting_id);
      return matchesText({date:fmtDate(mt.meeting_date), title:mt.title, recap:mt.recap, summary:mt.private_summary,
        loops:[...x.opened,...x.closed].map(l=>[l.text,l.jira_key]), notes:oo.shown[mt.meeting_id]}, oo.query);
    });
    const line=l=>`<li><span class="badge">${esc(OO_KINDS[l.kind]||l.kind)}</span> ${esc(l.text)} <span class="oo-loop-meta">${ooLoopMeta(l)}</span></li>`;
    const block=mt=>{
      const id=esc(mt.meeting_id), x=around(mt.meeting_id), notes=oo.shown[mt.meeting_id];
      const badges=[mt.state==="draft"?'<span class="badge oo-late">draft</span>':"",
        mt.legacy?'<span class="badge">old log</span>':"",
        mt.recap_copied_at?`<span class="badge oo-ok">recap copied ${ooDay(mt.recap_copied_at)}</span>`:""].join(" ");
      const actions=[
        mt.recap?`<button class="btn oo-copy" data-meeting="${id}">Copy recap</button>`:"",
        isPrivate()&&mt.has_notes?`<button class="btn oo-notes-toggle" data-meeting="${id}" aria-expanded="${notes!==undefined}">${notes!==undefined?"Hide notes":"Show notes"}</button>`:"",
        isPrivate()&&!mt.legacy&&mt.state==="done"?`<button class="btn oo-reopen" data-meeting="${id}">Reopen</button>`:"",
        isPrivate()&&mt.state==="draft"?`<button class="btn primary oo-resume" data-oo-member="${esc(key)}">Resume</button>`:"",
        mt.legacy?`<a class="team-log-link" href="#member/${encodeURIComponent(key)}/log/${encodeURIComponent(mt.meeting_id)}" data-log-member="${esc(key)}" data-log-meeting="${id}">Open in Log</a>`:"",
      ].filter(Boolean).join(" ");
      return `<div class="oo-meeting ${oo.focus===mt.meeting_id?"oo-focus":""}"><h4>${fmtDate(mt.meeting_date)} ${badges}</h4>
        ${mt.recap?`<pre class="oo-recap">${esc(mt.recap)}</pre>`
          :mt.private_summary?`<p class="cap">Private summary</p><pre class="oo-recap">${esc(mt.private_summary)}</pre>`
          :'<p class="cap">No recap.</p>'}
        ${x.opened.length||x.closed.length?`<details class="oo-meeting-loops"><summary>${x.opened.length} loops opened · ${x.closed.length} closed</summary>
          <ul class="oo-loops">${[...x.opened,...x.closed].map(line).join("")}</ul></details>`:""}
        <div class="oo-meeting-actions">${actions}</div>
        ${notes!==undefined?`<pre class="oo-notes">${esc(notes)}</pre>`:""}</div>`;
    };
    return `<div class="tile oo-history"><h3>1:1 history <span class="cap">${rows.length} of ${d.meetings.length}</span></h3>
      <input type="search" data-oo-history-search data-oo-focus="history-search" value="${esc(oo.query)}" placeholder="Filter by text or Jira key" aria-label="Filter 1:1 history">
      ${rows.length?"":`<p class="empty">${d.meetings.length?"No 1:1 matches.":isPrivate()?"No 1:1 recorded yet.":"No shared 1:1 recap yet."}</p>`}
      ${rows.map(block).join("")}</div>`;
  }
  function memberOneOnOneTab(m){
    const d=ooData(m.member_key), pane=ooPane();
    if(isPrivate()) ooPrepLoad(m.member_key);
    else{ oo.prep=null; oo.ai=null; }
    const message=`<span class="oo-msg${oo.bad?" bad":""}" data-oo-msg role="status">${esc(oo.message)}</span>`;
    if(pane==="live") return ooLive(m,d)+message;
    if(pane==="review") return ooReview(m,d)+message;
    const panes=[["prep","Prep"],...(isPrivate()&&oo.live?[["live","Live notes"]]:[]),["history",`History (${d.meetings.length})`]];
    return `<div class="oo">${ooStats(m,d)}<div class="tabs oo-panes">${panes.map(([id,label])=>
      `<button class="tab ${pane===id?"on":""}" data-oo-pane="${id}">${esc(label)}</button>`).join("")}</div>
      ${message}${pane==="history"?ooHistory(m,d):ooPrep(m,d)}</div>`;
  }
  // A render must not take the caret, scroll position or undo history out of the notepad.
  function ooKeepFocus(el){
    const active=typeof document!=="undefined"?document.activeElement:null;
    const area=el.querySelector("[data-oo-notes]");
    const keep={area, top:area?area.scrollTop:0, focus:null};
    if(active&&active.dataset&&active.dataset.ooFocus){
      keep.focus=active.dataset.ooFocus;
      try{ keep.start=active.selectionStart; keep.end=active.selectionEnd; }catch(_){}
    }
    return keep;
  }
  // A detached textarea loses its undo history even when the same element is put back, so the
  // page is rebuilt around the open notepad: it and its ancestors stay in place, the rest is replaced.
  function ooRenderAround(el, html, keep){
    const area=keep.area;
    if(!area||typeof document==="undefined"||typeof document.createElement!=="function"||
        typeof el.contains!=="function"||!el.contains(area)) return false;
    const fresh=document.createElement("div");
    fresh.innerHTML=html;
    const next=fresh.querySelector("[data-oo-notes]");
    if(!next||next.dataset.ooNotes!==area.dataset.ooNotes||next.value!==area.value) return false;
    const path=(top,node)=>{ const out=[]; for(let n=node; n&&n!==top; n=n.parentNode) out.unshift(n); return out; };
    const old=path(el, area), now=path(fresh, next);
    if(old.length!==now.length||old.some((n,i)=>n.nodeName!==now[i].nodeName)) return false;
    let parent=el, source=fresh;
    old.forEach((mine,i)=>{
      const theirs=now[i];
      [...parent.childNodes].forEach(n=>{ if(n!==mine) n.remove(); });
      let before=true;
      [...source.childNodes].forEach(n=>{
        if(n===theirs){ before=false; return; }
        parent.insertBefore(n, before?mine:null);
      });
      if(mine!==area){
        [...mine.attributes].forEach(a=>{ if(!theirs.hasAttribute(a.name)) mine.removeAttribute(a.name); });
        [...theirs.attributes].forEach(a=>mine.setAttribute(a.name, a.value));
      }
      parent=mine; source=theirs;
    });
    return true;
  }
  function ooRestoreFocus(el, keep){
    const area=el.querySelector("[data-oo-notes]");
    if(area&&keep.top) area.scrollTop=keep.top;
    if(!keep.focus) return;
    const target=el.querySelector(`[data-oo-focus="${keep.focus}"]`);
    if(!target) return;
    target.focus();
    try{ if(keep.start!==null&&keep.start!==undefined) target.setSelectionRange(keep.start, keep.end); }catch(_){}
  }
  function ooAttach(el){
    const loopOf=id=>ooData(view.member).loops.find(l=>l.loop_id===id);
    const meetingOf=id=>ooData(view.member).meetings.find(mt=>mt.meeting_id===id);
    el.querySelectorAll("[data-oo-pane]").forEach(b=>b.onclick=()=>{ oo.pane=b.dataset.ooPane; oo.message=""; render(); });
    el.querySelectorAll(".team-oo-link").forEach(a=>a.onclick=()=>openOneOnOne(a.dataset.ooLinkMember, a.dataset.ooMeeting));
    const start=document.getElementById("oo-start");
    if(start) start.onclick=ooGuard(()=>ooStart(start.dataset.ooMember));
    el.querySelectorAll(".oo-resume").forEach(b=>b.onclick=ooGuard(()=>ooStart(b.dataset.ooMember)));
    const add=document.getElementById("oo-add");
    if(add) add.onclick=()=>{ oo.adding=true; oo.edit=null; oo.form={}; render(); };
    const addCancel=document.getElementById("oo-add-cancel");
    if(addCancel) addCancel.onclick=()=>{ oo.adding=false; oo.form={}; render(); };
    const addSave=document.getElementById("oo-add-save");
    if(addSave) addSave.onclick=ooGuard(async()=>{
      await mutate("loop-add", {member_key:addSave.dataset.ooMember, ...ooFormValues("new")});
      oo.adding=false; oo.form={};
      await refresh();
    });
    ["new","edit"].forEach(scope=>el.querySelectorAll(`[data-oo-${scope}]`).forEach(input=>{
      const field=input.dataset[scope==="new"?"ooNew":"ooEdit"];
      input.oninput=input.onchange=()=>{ oo.form[field]=field==="private"?!!input.checked:input.value; };
    }));
    el.querySelectorAll(".oo-loop-edit").forEach(b=>b.onclick=()=>{ oo.edit=b.dataset.loop; oo.adding=false; oo.form={}; render(); });
    el.querySelectorAll(".oo-edit-cancel").forEach(b=>b.onclick=()=>{ oo.edit=null; oo.form={}; render(); });
    el.querySelectorAll(".oo-edit-save").forEach(b=>b.onclick=ooGuard(async()=>{
      const loop=loopOf(b.dataset.loop), values=ooFormValues("edit");
      const changed=Object.fromEntries(Object.entries(values).filter(([field,value])=>
        (loop[field]??(field==="private"?false:null))!==value));
      if(Object.keys(changed).length) await mutate("loop-set", {id:loop.loop_id, revision:loop.revision, ...changed});
      oo.edit=null; oo.form={};
      await refresh();
    }));
    el.querySelectorAll(".oo-loop-set").forEach(b=>b.onclick=ooGuard(async()=>{
      const loop=loopOf(b.dataset.loop);
      await mutate("loop-set", {id:loop.loop_id, revision:loop.revision, status:b.dataset.status});
      await refresh();
    }));
    const closed=el.querySelector(".oo-closed");
    if(closed) closed.ontoggle=()=>{ oo.closedOpen=!!closed.open; };
    el.querySelectorAll("[data-oo-closed-search]").forEach(input=>input.oninput=()=>{ oo.closedQuery=input.value; oo.closedOpen=true; render(); });
    el.querySelectorAll("[data-oo-history-search]").forEach(input=>input.oninput=()=>{ oo.query=input.value; render(); });
    el.querySelectorAll(".oo-copy").forEach(b=>b.onclick=ooGuard(async()=>{
      const mt=meetingOf(b.dataset.meeting);
      if(!mt||!mt.recap) throw new Error("There is no recap to copy.");
      await navigator.clipboard.writeText(mt.recap);
      if(isPrivate()&&!mt.legacy&&mt.state==="done"){
        await mutate("one-on-one-recap-copied", {id:mt.meeting_id});
        await refresh();
      }
      ooSay("Recap copied.");
    }));
    el.querySelectorAll(".oo-notes-toggle").forEach(b=>b.onclick=ooGuard(async()=>{
      const id=b.dataset.meeting;
      if(oo.shown[id]!==undefined) delete oo.shown[id];
      else oo.shown[id]=(await mutate("one-on-one-get", {id})).entity.notes||"";
      render();
    }));
    el.querySelectorAll(".oo-reopen").forEach(b=>b.onclick=ooGuard(async()=>{
      await mutate("one-on-one-reopen", {id:b.dataset.meeting});
      ooOpenLive((await mutate("one-on-one-get", {id:b.dataset.meeting})).entity);
      await refresh();
    }));

    const live=oo.live;
    const notes=el.querySelector("[data-oo-notes]");
    if(notes&&live){
      notes.oninput=()=>{
        live.text=notes.value; live.dirty=true;
        ooStashSet(live.id, live.text);
        if(!live.conflict){ ooStatus(live, "Typing…"); ooSchedule(); }
      };
      notes.onblur=()=>{ if(live.dirty) ooSave(false, live).catch(()=>{}); };
      notes.onkeydown=e=>{
        if((e.ctrlKey||e.metaKey)&&e.key==="s"){ e.preventDefault(); ooSave(false, live).catch(()=>{}); }
      };
    }
    el.querySelectorAll("[data-oo-date]").forEach(input=>input.onchange=()=>{
      const iso=window.PortalDates.parse(input.value);
      if(!iso){ ooStatus(live, "Enter the date as dd/mm/yyyy.", "bad"); return; }
      live.date=iso; live.dirty=true;
      ooSave(false, live).then(ok=>{ if(ok) refresh(); }).catch(()=>{});
    });
    el.querySelectorAll(".oo-mark").forEach(b=>b.onclick=ooGuard(async()=>{
      await mutate("one-on-one-mark", {id:live.id, loop_id:b.dataset.loop, mark:b.dataset.mark});
      await refresh();
    }));
    const byId=(id,handler)=>{ const b=document.getElementById(id); if(b) b.onclick=ooGuard(handler); };
    byId("oo-keep-mine", async()=>{ if(await ooSave(true, live)) render(); });
    byId("oo-load-other", async()=>{
      const other=(await mutate("one-on-one-get", {id:live.id})).entity;
      ooStashDrop(live.id);
      ooOpenLive(other);
      render();
    });
    byId("oo-stash-restore", async()=>{
      live.text=live.stash.text; live.stash=null; live.dirty=true;
      render();
      await ooSave(false, live);
    });
    byId("oo-stash-drop", ()=>{ live.stash=null; if(!live.dirty) ooStashDrop(live.id); render(); });
    byId("oo-finish", ()=>ooPropose());
    byId("oo-close", async()=>{
      if(!await ooSave(false, live)&&live.dirty&&
        !confirm("The notes are not saved on the server yet; they are kept in this browser. Close anyway?")) return;
      oo.live=null; oo.review=null; oo.pane="prep";
      await refresh();
    });
    byId("oo-discard", async()=>{
      if(!confirm("Discard this draft 1:1 and its notes? Loops closed in it are reopened.")) return;
      if(live.timer){ clearTimeout(live.timer); live.timer=null; }
      while(live.saving) await live.saving;
      await mutate("one-on-one-discard", {id:live.id});
      ooStashDrop(live.id);
      oo.live=null; oo.review=null; oo.ai=null; oo.pane="prep";
      await refresh();
    });

    const review=oo.review;
    el.querySelectorAll("[data-oo-prop]").forEach(input=>input.oninput=input.onchange=()=>{
      const row=review.proposals[Number(input.dataset.ooProp)], field=input.dataset.ooField;
      row[field]=["accept","private"].includes(field)?!!input.checked:input.value;
    });
    el.querySelectorAll("[data-oo-recap]").forEach(area=>area.oninput=()=>{ review.recap=area.value; review.edited=true; });
    byId("oo-back", ()=>{ oo.keptReview=oo.review; oo.review=null; oo.pane="live"; render(); });
    byId("oo-rebuild", async()=>{
      if(review.edited&&!confirm("Replace the edited recap with a rebuilt one?")) return;
      await ooRebuild(review);
      render();
    });
    byId("oo-save-finish", ()=>ooFinish());
    [["ooUpd","updates","[data-oo-upd]"],["ooDis","discussed","[data-oo-dis]"]].forEach(([key,list,selector])=>
      el.querySelectorAll(selector).forEach(input=>input.oninput=input.onchange=()=>{
        const row=review[list][Number(input.dataset[key])], field=input.dataset.ooField;
        row[field]=field==="accept"?!!input.checked:input.value;
      }));
    // A suggested due date or Jira link is only taken when the lead clicks it.
    el.querySelectorAll(".oo-suggest").forEach(b=>b.onclick=()=>{
      const row=review.proposals[Number(b.dataset.ooSuggest)];
      if(b.dataset.field==="due") row.due=row.due_suggest;
      else row.jira_key=row.jira_suggest.key;
      render();
    });
    byId("oo-ai-skip", ()=>{ Object.assign(review.ai, {state:"off", failed:false, note:"skipped"}); render(); });

    const prep=oo.prep;
    el.querySelectorAll("[data-oo-paste]").forEach(area=>area.oninput=()=>{ prep.text=area.value; });
    el.querySelectorAll(".oo-prep-text").forEach(box=>box.ontoggle=()=>{ if(prep) prep.open=!!box.open; });
    byId("oo-prep-fetch", async()=>{
      prep.busy="Reading the prep page\u2026"; render();
      try{ prep.data=(await ooAction("prep-fetch", {member_key:prep.member})).prep||null; prep.open=true; }
      finally{ prep.busy=""; render(); }
    });
    byId("oo-prep-paste", ()=>{ prep.pasting=true; render(); });
    byId("oo-prep-paste-cancel", ()=>{ prep.pasting=false; prep.text=""; render(); });
    byId("oo-prep-paste-save", async()=>{
      prep.data=(await ooAction("prep-paste", {member_key:prep.member, text:prep.text})).prep||null;
      Object.assign(prep, {pasting:false, text:"", open:true});
      render();
    });
    byId("oo-prep-clear", async()=>{
      if(!confirm("Remove the stored prep text and digest of this member? Confluence is not touched.")) return;
      await ooAction("prep-clear", {member_key:prep.member});
      prep.data=null;
      render();
    });
    byId("oo-prep-digest", async()=>{
      const out=await ooAction("digest", {member_key:prep.member});
      prep.busy="Writing the prep digest\u2026"; render();
      ooPoll(out.run_id, ()=>oo.prep===prep, async run=>{
        prep.busy="";
        try{
          if(run.status!=="done") throw new Error("Prep digest failed: "+(run.error||"no answer"));
          prep.data=(await ooAction("prep-get", {member_key:prep.member})).prep||null;
          oo.message="";
        }catch(err){ oo.message=err.message; oo.bad=true; }
        render();
      });
    });
  }
  function openOneOnOne(memberKey, meetingId){
    resetSelection();
    view.tab="members"; view.member=memberKey; view.subtab=OO_TAB;
    ooEnter(memberKey);
    if(meetingId){ oo.pane="history"; oo.focus=meetingId; oo.query=""; }
    else if(!ooFocused()) oo.pane="prep";
    saveState(); render();
  }
  function memberReviews(m){
    const reviews = TEAM.evidence?.per_member?.[m.member_key]?.reviews || [];
    return `<div class="tile"><h3>Reviews waiting for me</h3>
      <table data-table-key="team-member-reviews"><thead><tr><th>Task</th><th>Status</th><th>PRs</th></tr></thead><tbody>
      ${reviews.map(r=>`<tr><td><a href="#task/${encodeURIComponent(r.task_id)}">${esc(r.title||r.task_id)}</a></td><td>${esc(r.status||"")}</td><td>${(r.pr_urls||[]).map(u=>`<a href="${esc(u)}" target="_blank" rel="noopener">PR</a>`).join(" ")}</td></tr>`).join("")}
      </tbody></table></div>`;
  }
  function renderMembers(){
    const members = TEAM.members || [];
    const member = memberByKey(view.member || members[0]?.member_key);
    if(!member) return `<div class="empty">No team members available.</div>`;
    view.member = member.member_key;
    let body = memberItems(member);
    if(view.subtab===OO_TAB){
      ooEnter(member.member_key);
      body = memberOneOnOneTab(member);
      // The open notepad takes the whole page: no header, picker or tabs to distract.
      if(ooFocused()) return body;
    }
    else if(view.subtab==="activity") body = memberActivity(member);
    else if(view.subtab==="oneonone") body = memberOneOnOne(member);
    else if(view.subtab==="reviews") body = memberReviews(member);
    const picker = `<div class="team-member-picker">` + members.map(m=>
      `<button class="chip ${m.member_key===view.member?"on":""}" data-member="${esc(m.member_key)}">${esc(m.display_name||m.member_key)}</button>`
    ).join("") + `</div>`;
    return `${memberHeader(member)}${picker}${memberTabs(member)}${body}`;
  }

  async function fetchTeam(){
    const audience = isPrivate()?"private":"shared";
    const version = ++requestVersion;
    const q = `/api/team?audience=${audience}`;
    const res = await fetch(q, {cache:"no-store", headers: audience==="private"?{"X-Team-Private":"1"}:{}});
    const body = await res.json();
    if(version!==requestVersion) return false;
    if(!res.ok) throw new Error(body.error || "Failed to load Team data");
    if(body.audience!==audience) throw new Error("Team audience mismatch");
    // Same view, newer data: an open edit stays; ticks are dropped, their rows may be gone.
    const editing=TEAM.audience===body.audience?inlineEdit:null;
    TEAM = body;
    resetSelection();
    inlineEdit=editing;
    if(audience==="shared") sharedTeam = body;
    return true;
  }
  async function mutate(action, data){
    const sharedEdit=action==="meeting-shared-save";
    if(!isPrivate()&&!sharedEdit) throw new Error("Enable private mode to edit team records.");
    const headers={"Content-Type":"application/json"};
    if(!sharedEdit) headers["X-Team-Private"]="1";
    const res = await fetch("/api/team", {
      method:"POST",
      headers,
      body:JSON.stringify({action,data}),
    });
    const body = await res.json();
    if(!res.ok) throw new Error(body.error || "Save failed");
    return body.result;
  }
  function visibilitySelect(name, value="private", label="Visibility"){
    return `<label>${label}<select name="${name}"><option value="private" ${value==="private"?"selected":""}>Private</option><option value="shared" ${value==="shared"?"selected":""}>Presentation</option></select></label>`;
  }
  function prioritySelect(name,value="medium"){
    const priorities=TEAM.log_item_priorities||["critical","high","medium","low"];
    return `<label>Priority<select name="${name}">${priorities.map(priority=>
      `<option value="${esc(priority)}" ${priority===value?"selected":""}>${esc(priorityLabel(priority))}</option>`).join("")}</select></label>`;
  }
  function taskFields(current={}){
    const categories=TEAM.task_categories||["development","debug","research","planning","testing","code-review","track","misc"];
    return `<div class="ws-modal-row"><label>Category<select name="category">${categories.map(c=>`<option value="${c}" ${c===(current.category||"misc")?"selected":""}>${c}</option>`).join("")}</select></label>
      <label>Priority<select name="priority">${["critical","high","medium","low"].map(p=>`<option ${p===(current.priority||"medium")?"selected":""}>${p}</option>`).join("")}</select></label></div>
      <label>Jira reference (optional)<input name="jira_key" value="${esc(current.jira_key||"")}"></label>
      <label>PR URLs (one per line)<textarea name="pr_urls">${esc((current.refs||[]).filter(r=>r.domain_name==="github").map(r=>r.target_id).join("\n"))}</textarea></label>
      <label>Other references (one per line: domain | type | ID | relation)<textarea name="other_refs" placeholder="bugs | bug | BUG-ID | related-to">${esc((current.refs||[]).filter(r=>r.domain_name!=="github").map(r=>[r.domain_name,r.target_type,r.target_id,r.relation||"related-to"].join(" | ")).join("\n"))}</textarea></label>`;
  }
  function taskFieldValues(container){
    const value=name=>container.querySelector(`[name="${name}"]`).value;
    const refs=value("pr_urls").split("\n").map(x=>x.trim()).filter(Boolean).map(url=>({domain_name:"github",target_type:"pr",target_id:url,relation:"related-to"}));
    value("other_refs").split("\n").map(x=>x.trim()).filter(Boolean).forEach(line=>{
      const fields=line.split("|").map(x=>x.trim());
      if(fields.length<3 || fields.length>4 || fields.slice(0,3).some(x=>!x)) throw new Error("References need domain | type | ID | relation");
      refs.push({domain_name:fields[0],target_type:fields[1],target_id:fields[2],relation:fields[3]||"related-to"});
    });
    return {category:value("category"),priority:value("priority"),jira_key:value("jira_key")||null,refs};
  }
  function formDialog(title, fields, onSave, {large=false, setup=()=>{}}={}){
    const previous = document.activeElement;
    const overlay = document.createElement("div");
    overlay.className = "ws-modal-ov team-dialog-overlay";
    overlay.innerHTML = `<form class="ws-modal team-dialog ${large?"team-session-dialog":""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h3>${esc(title)}</h3>${fields}<div class="ws-modal-act">
      <span class="ws-modal-msg" role="alert"></span><button type="button" class="team-cancel">Cancel</button><button type="submit" class="primary">Save</button></div></form>`;
    const form = overlay.querySelector("form");
    const close = ()=>{ overlay.remove(); previous?.focus(); };
    let initial="";
    const typed=()=>JSON.stringify([...form.querySelectorAll("input,textarea,select")].map(x=>["checkbox","radio"].includes(x.type)?x.checked:x.value));
    overlay.querySelector(".team-cancel").onclick = close;
    overlay.addEventListener("keydown", e=>{
      if(e.key==="Escape"){
        e.preventDefault();
        if(typed()===initial||confirm("Close and discard what you typed?")) close();
      }
      if(e.key==="Tab"){
        const nodes=[...overlay.querySelectorAll("button,input,select,textarea")].filter(x=>!x.disabled);
        const first=nodes[0], last=nodes[nodes.length-1];
        if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();}
      }
    });
    form.onsubmit = async e=>{
      e.preventDefault();
      const save = form.querySelector('[type="submit"]');
      save.disabled = true;
      try{
        await onSave(normalizedDateFormData(form), form);
        close();
        await refresh();
      }catch(err){
        form.querySelector(".ws-modal-msg").textContent = err.message;
        save.disabled = false;
      }
    };
    document.body.append(overlay);
    setup(form);
    initial=typed();
    form.querySelector("input,textarea,select")?.focus();
    return overlay;
  }
  async function editAssignment(id, rev){
    const current = (TEAM.assignments||[]).find(a=>a.assignment_id===id);
    if(!current) return;
    assignmentDialog(current.member_key, current);
  }
  async function newAssignment(member){
    assignmentDialog(member);
  }
  function assignmentDialog(member, current=null){
    formDialog(current?"Edit task":"New task", `
      <label>Title<input name="title" required value="${esc(current?.title||"")}"></label>
      <label>Description<textarea name="description">${esc(current?.description||"")}</textarea></label>
      ${current?`<p>ID: <code>${esc(current.assignment_id)}</code></p>`:""}
      <div class="ws-modal-row"><label>Status<select name="status">${["todo","backlog","in-progress","blocked","done","cancelled","assigned","open","deferred"].map(s=>`<option ${s===current?.status?"selected":""}>${s}</option>`).join("")}</select></label>
      <label>Due date${dateInput("target_date",current?.target_date||"")}</label></div>
      ${taskFields(current||{})}
      ${visibilitySelect("visibility",current?.visibility)}`, async (data,form)=>{
      const fields = Object.fromEntries(data);
      delete fields.pr_urls;
      delete fields.other_refs;
      fields.target_date ||= null;
      Object.assign(fields,taskFieldValues(form));
      await mutate(current?"assignment-set":"assignment-create",
        current?{id:current.assignment_id,revision:current.revision,...fields}
          :{member_key:member,kind:"task",...fields});
    });
  }
  function meetingById(id){ return (TEAM.meetings||[]).find(m=>m.meeting_id===id); }
  async function editMeeting(id, rev){
    const current=meetingById(id);
    if(current) meetingDialog(current.member_key,current);
  }
  async function deleteMeeting(id, revision){
    if(!isPrivate()) throw new Error("Enable private mode to delete team records.");
    const current=meetingById(id);
    if(!current) throw new Error("Log entry is no longer available; refresh and try again.");
    const title=current.title||"this log entry";
    if(!confirm(`Delete "${title}"? Linked progress, roadblock, and feedback records will be removed; task assignments will remain.`)) return;
    await mutate("meeting-delete",{id,revision});
    await refresh();
  }
  async function newMeeting(member){
    if(!TEAM.items) return meetingDialog(member);
    const draft=(await mutate("meeting-prepare",{member_key:member})).entity;
    if(!isPrivate()) throw new Error("Enable private mode to prepare a 1:1.");
    meetingDialog(member,null,draft);
  }
  function trackingControls(member,entry={},full=false){
    if(!TEAM.items) return "";
    const tracking=entry.tracking||{
      status:entry.tracking_status,owner:entry.tracking_owner,target_date:entry.tracking_due,
      follow_up:entry.follow_up,
    };
    const task=!entry.generic&&(entry.assignment_id||entry.item_type==="action"&&entry.fields?.title||
      entry.tag==="action"&&(entry.fields===undefined||entry.fields?.title||entry.record_id||entry.locked));
    const statuses=task?taskStatuses:(TEAM.item_statuses||["unspecified","open","in-progress","blocked","done","cancelled","deferred"]);
    const status=tracking.status||(task?"todo":"open");
    return `<div class="team-tracking-fields">
      <label>Tracking status<select name="tracking_status">${statuses.map(s=>`<option value="${esc(s)}" ${s===status?"selected":""}>${esc(s==="unspecified"?"Unspecified":s)}</option>`).join("")}</select></label>
      ${!task||full?`<label>Owner (optional)<select name="tracking_owner">${(task?["me","member"]:["","me","member"]).map(owner=>
        `<option value="${owner}" ${owner===(tracking.owner||"")?"selected":""}>${esc(owner?partyLabel(member,owner):"Unassigned")}</option>`).join("")}</select></label>
        <label>Due (optional)${dateInput("tracking_due",tracking.target_date||"")}</label>`:""}
      <label class="team-item-check"><input type="checkbox" name="follow_up" ${tracking.follow_up?"checked":""}> Follow up next 1:1</label>
    </div>`;
  }
  function trackingValues(container,original=null){
    const follow=container.querySelector('[name="follow_up"]');
    if(!follow) return {};
    const status=container.querySelector('[name="tracking_status"]');
    const owner=container.querySelector('[name="tracking_owner"]');
    const due=container.querySelector('[name="tracking_due"]');
    const values={follow_up:follow.checked,tracking_status:status.value};
    if(owner) values.tracking_owner=owner.value||null;
    if(due){
      const day=window.PortalDates.parse(due.value);
      if(due.value.trim()&&!day) throw new Error("Enter a valid due date as dd/mm/yyyy.");
      values.tracking_due=day||null;
    }
    if(original?.item_id){
      const before=original.tracking||{status:original.tracking_status,owner:original.tracking_owner,
        target_date:original.tracking_due};
      if(values.tracking_status===before.status) delete values.tracking_status;
      if(values.tracking_owner===before.owner) delete values.tracking_owner;
      if(values.tracking_due===before.target_date) delete values.tracking_due;
      values.item_id=original.item_id;
      values.item_revision=original.item_revision||original.item_edit_token;
    }
    return values;
  }
  function editItem(ident){
    const item=(TEAM.items||[]).find(i=>i.item_id===ident);
    if(!item) throw new Error("Tracked item not found; refresh Team.");
    formDialog("Edit item tracking",`<p><code>${esc(item.item_id)}</code> · ${esc(item.item_type==="action"?"Task":itemLabel(item.item_type))}</p>
      <h4>${esc(item.body)}</h4>${trackingControls(item.member_key,{...item,tracking:item},true)}
      ${prioritySelect("priority",item.priority)}${visibilitySelect("visibility",item.visibility)}
      <p class="cap">This updates the tracked item. Previous 1:1 text stays in its history.</p>`,
      async(data,form)=>{
        const values=trackingValues(form);
        await mutate("item-set",{id:item.item_id,revision:item.revision,
          status:values.tracking_status,owner:values.tracking_owner,target_date:values.tracking_due,
          follow_up:values.follow_up,priority:data.get("priority"),visibility:data.get("visibility")});
      });
  }
  function itemFieldInput(member, field, value, linkedStatusTask=false){
    const name=`f:${field.key}`;
    const req=field.required?"required":"";
    const statusMode=field._tag==="status"&&field.key==="activity"?"standalone":
      field._tag==="status"&&field.key==="status"?"linked":null;
    const modeAttrs=statusMode?` data-status-mode="${statusMode}" ${statusMode==="standalone"&&linkedStatusTask||statusMode==="linked"&&!linkedStatusTask?"hidden":""}`:"";
    if(field.input==="textarea") return `<label class="team-item-wide">${esc(field.label)}<textarea name="${name}" rows="${field._detail?5:2}" ${req}>${esc(value||"")}</textarea></label>`;
    if(field.input==="checkbox") return `<label class="team-item-check"><input type="checkbox" name="${name}" ${value?"checked":""}> ${esc(field.label)}</label>`;
    if(field.input==="date") return `<label>${esc(field.label)}${dateInput(name,value||"",req)}</label>`;
    if(field.input==="task"){
      const tasks=memberAssignments(member);
      return `<label>${esc(field.label)}<select name="${name}" ${req}><option value="">— no task (standalone update) —</option>${tasks.map(t=>`<option value="${esc(t.assignment_id)}" ${t.assignment_id===value?"selected":""}>${esc(t.title)} (${esc(t.status||"")})</option>`).join("")}</select></label>`;
    }
    if(field.input==="select"){
      const party=["owner","raised_by","decided_by","unblocker"].includes(field.key);
      const disabled=field._tag==="status"&&field.key==="status"&&!linkedStatusTask?"disabled":"";
      return `<label${modeAttrs}>${esc(field.label)}<select name="${name}" ${disabled}>${field.options.map(o=>`<option value="${esc(o)}" ${o===(value??field.options[0])?"selected":""}>${esc(o===""?"(unchanged)":party?partyLabel(member,o):o)}</option>`).join("")}</select></label>`;
    }
    return `<label${modeAttrs} class="${field.key===itemTypes()[field._tag]?.summary?"team-item-main":""}">${esc(field.label)}<input name="${name}" value="${esc(value||"")}" ${req}></label>`;
  }
  function itemRowTitle(tag, fields, entry){
    const spec=itemTypes()[tag];
    if(!spec) return entry?.body||"New item";
    if(tag==="status")
      return fields.assignment_id?taskTitle(fields.assignment_id):
        fields.activity||fields[spec.summary]||"New item";
    return entry?.body||fields[spec.summary]||"New item";
  }
  function itemRow(member, tag, entry=null, sharedOnly=false){
    const known=itemTypes()[tag]&&(!entry||entry.fields)?itemTypes()[tag]:null;
    const spec=known||{label:itemLabel(tag),summary:"body",fields:[]};
    const fields=entry?.fields||{};
    const linkedStatusTask=tag==="status"&&!!fields.assignment_id;
    const locked=tag==="action" && !!(entry?.record_id||entry?.locked);
    const priority=entry?.priority||fields.priority||"medium";
    const priorities=TEAM.log_item_priorities||["critical","high","medium","low"];
    const categories=Object.entries(itemTypes());
    if(!known) categories.push([tag,spec]);
    const visibility=sharedOnly?`<span class="cap">Presentation</span>`:
      spec.always_private?`<span class="cap">Always private</span>`:
        visibilitySelect("visibility",entry?.visibility||spec.default_visibility||"shared");
    const mainKeys=tag==="status"?["activity",spec.summary]:[spec.summary];
    const mainFields=spec.fields.filter(f=>mainKeys.includes(f.key));
    const detailFields=spec.fields.filter(f=>!mainFields.includes(f)&&f.key!=="priority"&&
      !(tag==="discussion"&&f.key==="follow_up"));
    const body=!known?`<label>Entry<textarea name="body" rows="3">${esc(entry?.body||"")}</textarea></label>`:locked
      ? `<div class="team-item-locked"><b>${esc(fields.title||entry.body)}</b> ${itemDetails(member,entry)}
          <span class="cap">Saved as task${entry.record_id?` <code>${esc(entry.record_id)}</code>`:""} — edit it in Tasks.</span></div>`
      : `${mainFields.length?`<div class="team-item-summary-field">${mainFields.map(f=>itemFieldInput(member,{...f,_tag:tag},fields[f.key],linkedStatusTask)).join("")}</div>`:""}
        ${detailFields.length?`<details class="team-item-extra"><summary>More details</summary>
          <div class="team-item-fields">${detailFields.map(f=>itemFieldInput(member,{...f,_tag:tag,_detail:true},fields[f.key],linkedStatusTask)).join("")}</div>
        </details>`:""}`;
    const raid=tag!=="roadblock"?"":entry?.raid_id?`<span class="chip team-raid-chip">RAID ${esc(entry.raid_id)}</span>`:
      entry?.record_id?`<button type="button" class="btn team-promote-raid" data-meeting="${esc(entry.meeting_id||"")}" data-entry="${esc(entry.entry_id)}">Promote to RAID</button>`:
      `<span class="cap">Save to enable RAID promotion</span>`;
    return `<details class="team-item-row" data-item-tag="${esc(tag)}" data-item-type="${esc(tag)}"
        ${!known?'data-item-generic="true"':""}
        ${entry?.follow_up_from?`data-follow-up-item="${esc(entry.item_id)}"`:""}
        ${entry?.entry_id?`data-entry-id="${esc(entry.entry_id)}"`:""} ${entry?"":"open"}>
      <summary class="team-item-row-summary"><span class="badge team-item-badge" data-item-type="${esc(tag)}">${esc(spec.label)}</span>
        <span class="team-item-row-title">${esc(itemRowTitle(tag,fields,entry))}</span>
        <span class="chip team-priority">Priority: ${esc(priorityLabel(priority))}</span>
        ${entry?.follow_up_from?`<span class="chip team-follow-up-label">Follow-up from ${fmtDate(entry.follow_up_from)}</span>`:""}</summary>
      <div class="team-item-row-content">
        <div class="team-item-head"><label>Category<select name="item_tag" ${entry?.follow_up_from?"disabled":""}>${categories.map(([key,item])=>
          `<option value="${esc(key)}" ${key===tag?"selected":""}>${esc(item.label)}</option>`).join("")}</select></label>
          <label>Priority<select name="priority" ${locked?"disabled":""}>${priorities.map(value=>
            `<option value="${esc(value)}" ${value===priority?"selected":""}>${esc(priorityLabel(value))}</option>`).join("")}</select></label>
          ${locked?'<span class="cap">Change task priority in Tasks.</span>':""}${visibility}${raid}
          <button type="button" class="btn team-item-remove" aria-label="Remove ${esc(spec.label)}">−</button></div>
        ${body}${trackingControls(member,{...entry,tag,generic:!known})}</div></details>`;
  }
  function itemRowValue(row, entryById){
    const id=row.dataset.entryId;
    const tag=row.querySelector('[name="item_tag"]').value;
    const spec=row.dataset.itemGeneric?null:itemTypes()[tag];
    const original=id?entryById[id]:null;
    let fields;
    if(!spec) fields=null;
    else if(tag==="action" && original?.tag==="action" && (original?.record_id||original?.locked))
      fields={...original.fields};
    else{
      fields={};
      spec.fields.filter(f=>f.key!=="priority"&&!(tag==="discussion"&&f.key==="follow_up")).forEach(f=>{
        const input=row.querySelector(`[name="f:${f.key}"]`);
        if(!input) return;
        if(f.input==="checkbox") fields[f.key]=input.checked;
        else if(f.input==="date"){
          const iso=window.PortalDates.parse(input.value);
          if(input.value.trim()&&!iso) throw new Error("Enter a valid date as dd/mm/yyyy.");
          if(iso) fields[f.key]=iso;
        }else if(input.value.trim()) fields[f.key]=input.value.trim();
      });
    }
    const priority=row.querySelector('[name="priority"]').value||"medium";
    if(tag==="action"&&fields) fields.priority=priority;
    const vis=row.querySelector('[name="visibility"]');
    return {...(id?{entry_id:id}:{}),tag,...(fields===null?{body:row.querySelector('[name="body"]').value}:{fields}),priority,
      ...trackingValues(row,original?.tag===tag?original:null),
      visibility:spec?.always_private?"private":(vis?.value||"shared")};
  }
  function meetingDialog(member, current=null, draft=null){
    const presentationEdit=!!current&&!isPrivate();
    const existing = current?.entries||draft?.entries||[];
    const note = current?existing.find(e=>e.tag==="notes" || e.tag==="note"):null;
    const typed = existing.filter(e=>e!==note && (!current||isTypedEntry(e)));
    const legacy = current?existing.filter(e=>e!==note && !isTypedEntry(e)):[];
    const entryById=Object.fromEntries(existing.map(e=>[e.entry_id,{...e,meeting_id:current?.meeting_id}]));
    const legacyFields=(entry,index)=>`<details class="team-item-row team-entry" data-entry-index="${index}" open>
      <summary class="team-item-row-summary"><span class="badge">${esc(itemLabel(entry.tag))}</span>
        <span class="team-item-row-title">${esc(entry.body)}</span>
        <span class="chip team-priority">Priority: ${esc(priorityLabel(entry.priority))}</span></summary>
      <div class="team-item-row-content"><label>Category<input name="tag" value="${esc(entry.tag)}" required></label>
        <label>Entry<textarea name="body" rows="2">${esc(entry.body)}</textarea></label>
        ${prioritySelect("priority",entry.priority||"medium")}
        ${presentationEdit?"":visibilitySelect("visibility",entry.visibility||"shared")}
        ${trackingControls(member,entry)}</div></details>`;
    const types=TEAM.log_types||{one_on_one:"1:1",conversation:"Conversation",meeting:"Meeting",note:"Note"};
    const counterpart=isLeadKey(member)?(TEAM.manager_name||"Manager"):(memberByKey(member)?.display_name||member);
    const showTopic=!presentationEdit||current.title_visibility==="shared";
    formDialog(current?"Edit log entry":"New log entry", `
      <div class="team-session-meta">
        <label>Type<select name="session_type">${Object.entries(types).map(([key,label])=>`<option value="${key}" ${key===(current?.session_type||"one_on_one")?"selected":""}>${esc(label)}</option>`).join("")}</select></label>
        ${showTopic?`<label>Topic (optional)<input type="text" name="title" value="${esc(current?.title||"")}" placeholder="1:1 with ${esc(counterpart)} - YYYY-MM-DD"></label>`
          :'<p class="cap">Topic is hidden and will remain unchanged in Presentation mode.</p>'}
        <label>Date (blank = today)${dateInput("meeting_date",current?.meeting_date||"")}</label>
        ${!presentationEdit||showTopic?visibilitySelect("title_visibility",current?.title_visibility||"shared","Topic visibility"):""}
      </div>
      <div class="team-item-toolbar" role="group" aria-label="Add item">${Object.entries(itemTypes()).map(([tag,spec])=>
        `<button type="button" class="btn team-add-item" data-item-type="${esc(tag)}">+ ${esc(spec.label)}</button>`).join("")}</div>
      ${!current&&TEAM.items?'<p class="cap">Checked items below are follow-ups from previous 1:1s. Clear their follow-up checkbox to stop carrying them. Removing a carried row only skips it in this draft.</p><button type="button" class="btn team-reload-follow-ups">Reload follow-ups</button>':""}
      <div class="team-item-rows">${typed.map(e=>itemRow(member,e.tag,entryById[e.entry_id],presentationEdit)).join("")}</div>
      <p class="cap team-item-empty" ${typed.length?"hidden":""}>Add items with the buttons above: actions, decisions, roadblocks, feedback…</p>
      ${legacy.length?`<details class="team-legacy-entries"><summary>Other entries (${legacy.length})</summary>${legacy.map(legacyFields).join("")}</details>`:""}
      <details class="team-item-row team-notes-row" open>
        <summary class="team-item-row-summary"><span class="badge">Notes</span>
          <span class="team-item-row-title">${esc(note?.body||"Add a short note…")}</span>
          <span class="chip team-priority">Priority: ${esc(priorityLabel(note?.priority))}</span>
          <span class="team-notes-toggle" aria-hidden="true"><span class="team-notes-expand">&#9656; Expand</span><span class="team-notes-collapse">&#9662; Collapse</span></span></summary>
        <div class="team-notes-box"><label>Notes<textarea name="notes" rows="3" placeholder="Short freestyle notes (optional)…">${esc(note?.body||"")}</textarea></label>
          ${prioritySelect("notes_priority",note?.priority||"medium")}
          ${presentationEdit?"":visibilitySelect("notes_visibility",note?.visibility||"shared","Notes visibility")}
          ${trackingControls(member,note||{})}</div>
      </details>
      ${current?`<p class="cap">Removing or reclassifying a roadblock, feedback or status row deletes its linked record; saved action items remain in Tasks.</p>`:""}`,
      async (data,form)=>{
        const entries=[];
        if(data.get("notes") || note){
          entries.push({...(note?{entry_id:note.entry_id}:{}),tag:note?.tag||"notes",body:data.get("notes"),
            ...trackingValues(form.querySelector(".team-notes-row"),note),
            priority:data.get("notes_priority")||"medium",
            visibility:presentationEdit?"shared":data.get("notes_visibility")});
        }
        form.querySelectorAll(".team-item-rows .team-item-row").forEach(row=>entries.push(itemRowValue(row,entryById)));
        form.querySelectorAll(".team-entry").forEach(row=>{
          const original=legacy[Number(row.dataset.entryIndex)];
          entries.push({entry_id:original.entry_id,tag:row.querySelector('[name="tag"]').value,
            body:row.querySelector('[name="body"]').value,
            priority:row.querySelector('[name="priority"]').value,
            ...trackingValues(row,original.tag===row.querySelector('[name="tag"]').value?original:null),
            visibility:presentationEdit?"shared":row.querySelector('[name="visibility"]').value});
        });
        const fields={meeting_date:data.get("meeting_date"),session_type:data.get("session_type"),entries};
        if(!presentationEdit||showTopic){
          fields.title=data.get("title");
          fields.title_visibility=data.get("title_visibility");
        }
        await mutate(presentationEdit?"meeting-shared-save":current?"meeting-save":"meeting-create",current
          ?{id:current.meeting_id,revision:current.revision||current.edit_token,...fields}:{member_key:member,...fields});
      },{large:true,setup:form=>{
        const rows=form.querySelector(".team-item-rows");
        const sync=()=>{ form.querySelector(".team-item-empty").hidden=!!rows.children.length; };
        const noteRow=form.querySelector(".team-notes-row");
        const notes=noteRow.querySelector('[name="notes"]');
        const notePriority=noteRow.querySelector('[name="notes_priority"]');
        const updateNotesPreview=()=>{
          noteRow.querySelector(".team-item-row-title").textContent=notes.value||"Add a short note…";
          noteRow.querySelector(".team-priority").textContent=`Priority: ${priorityLabel(notePriority.value)}`;
        };
        notes.addEventListener("input",updateNotesPreview);
        notePriority.addEventListener("change",updateNotesPreview);
        const wire=row=>{
          row.querySelector(".team-item-remove").onclick=()=>{ row.remove(); sync(); };
          const category=row.querySelector('[name="item_tag"]');
          category.onchange=()=>{
            const oldTag=row.dataset.itemTag, oldSpec=itemTypes()[oldTag]||{summary:"body"}, newTag=category.value;
            const newSpec=itemTypes()[newTag];
            const oldSummary=row.querySelector(`[name="f:${oldSpec.summary}"]`)||row.querySelector('[name="body"]');
            const summary=oldSummary?.value||entryById[row.dataset.entryId]?.body||"";
            const priority=row.querySelector('[name="priority"]').value||"medium";
            const visibility=presentationEdit?"shared":row.querySelector('[name="visibility"]')?.value||"shared";
            const tracking=trackingValues(row);
            const entry={...(row.dataset.entryId?{entry_id:row.dataset.entryId}:{}),
              body:summary,fields:{[newSpec.summary]:summary},priority,visibility,
              tracking:{status:newTag==="action"?"todo":tracking.tracking_status,owner:tracking.tracking_owner,
                target_date:tracking.tracking_due,follow_up:tracking.follow_up}};
            const holder=document.createElement("div");
            holder.innerHTML=itemRow(member,newTag,entry,presentationEdit);
            const replacement=holder.firstElementChild;
            row.replaceWith(replacement); wire(replacement);
            replacement.open=true;
            replacement.querySelector(".team-item-summary-field input,.team-item-summary-field textarea")?.focus();
          };
          const updatePreview=()=>{
            const tag=row.dataset.itemTag, spec=itemTypes()[tag]||{summary:"body"};
            const linkedTask=tag==="status"?row.querySelector('[name="f:assignment_id"]')?.value:"";
            const activity=tag==="status"?(row.querySelector('[name="f:activity"]')?.value||"").trim():"";
            const summary=linkedTask?taskTitle(linkedTask):
              activity||row.querySelector(`[name="f:${spec.summary}"]`)?.value||
              row.querySelector('[name="body"]')?.value||"New item";
            row.querySelector(".team-item-row-title").textContent=summary;
            row.querySelector(".team-priority").textContent=
              `Priority: ${priorityLabel(row.querySelector('[name="priority"]').value)}`;
          };
          row.querySelectorAll(".team-item-summary-field input,.team-item-summary-field textarea")
            .forEach(el=>el.addEventListener("input",updatePreview));
          row.querySelector('[name="body"]')?.addEventListener("input",updatePreview);
          if(row.dataset.followUpItem){
            const dirty=()=>{ row.dataset.followUpDirty="true"; };
            row.addEventListener("input",dirty);
            row.addEventListener("change",dirty);
          }
          row.querySelector('[name="priority"]').addEventListener("change",updatePreview);
          if(row.dataset.itemTag==="status"){
            const task=row.querySelector('[name="f:assignment_id"]');
            const activity=row.querySelector('[name="f:activity"]');
            const taskStatus=row.querySelector('[name="f:status"]');
            const activityLabel=row.querySelector('[data-status-mode="standalone"]');
            const statusLabel=row.querySelector('[data-status-mode="linked"]');
            // Guards tolerate a served spec older/newer than this asset.
            const syncStatusFields=()=>{
              const linked=!!task.value;
              if(activityLabel) activityLabel.hidden=linked;
              if(activity){ activity.disabled=linked; if(linked) activity.value=""; }
              if(statusLabel) statusLabel.hidden=!linked;
              if(taskStatus){ taskStatus.disabled=!linked; if(!linked) taskStatus.value=""; }
              updatePreview();
            };
            if(task){ task.onchange=syncStatusFields; syncStatusFields(); }
          }
          const promote=row.querySelector(".team-promote-raid");
          if(promote) promote.onclick=()=>promoteRoadblock(entryById[promote.dataset.entry]);
        };
        rows.querySelectorAll(".team-item-row").forEach(wire);
        form.querySelectorAll(".team-add-item").forEach(btn=>btn.onclick=()=>{
          const holder=document.createElement("div");
          holder.innerHTML=itemRow(member,btn.dataset.itemType,null,presentationEdit);
          const row=holder.firstElementChild;
          rows.append(row); wire(row); sync();
          row.querySelector(".team-item-summary-field input,.team-item-summary-field textarea")?.focus();
        });
        if(!current&&TEAM.items){
          let prepareVersion=0;
          const dayInput=form.querySelector('[name="meeting_date"]');
          const typeInput=form.querySelector('[name="session_type"]');
          const save=form.querySelector('[type="submit"]');
          const message=form.querySelector(".ws-modal-msg");
          let previousDay=dayInput.value, previousType=typeInput.value;
          const reload=async()=>{
            const version=++prepareVersion;
            save.disabled=true;
            message.textContent="Loading follow-ups…";
            try{
              const day=window.PortalDates.parse(dayInput.value);
              if(dayInput.value.trim()&&!day) throw new Error("Enter a valid date as dd/mm/yyyy.");
              const result=await mutate("meeting-prepare",{member_key:member,meeting_date:day||"",
                session_type:typeInput.value});
              if(version!==prepareVersion||!form.isConnected||!isPrivate()) return;
              const carried=result.entity.entries;
              const ids=new Set(carried.map(e=>e.item_id));
              const oldRows=[...rows.querySelectorAll("[data-follow-up-item]")];
              const removed=oldRows.filter(row=>!ids.has(row.dataset.followUpItem));
              if(removed.some(row=>row.dataset.followUpDirty)&&
                !confirm("Changing the date/type removes edited follow-up rows from this draft. Continue?")){
                dayInput.value=previousDay; typeInput.value=previousType;
                message.textContent="Date/type change cancelled; your follow-up edits remain.";
                save.disabled=false;
                return;
              }
              removed.forEach(row=>row.remove());
              const retained=new Set(oldRows.filter(row=>ids.has(row.dataset.followUpItem)).map(row=>row.dataset.followUpItem));
              carried.filter(entry=>!retained.has(entry.item_id)).forEach(entry=>{
                entryById[entry.entry_id]={...entry};
                const holder=document.createElement("div");
                holder.innerHTML=itemRow(member,entry.tag,entry,false);
                const row=holder.firstElementChild;
                rows.prepend(row); wire(row);
              });
              previousDay=dayInput.value; previousType=typeInput.value;
              sync();
              message.textContent=`${carried.length} follow-up item${carried.length===1?"":"s"} available for this 1:1.`;
              save.disabled=false;
            }catch(error){
              if(version===prepareVersion&&form.isConnected){
                message.textContent=`Follow-ups could not be loaded: ${error.message}`;
              }
            }
          };
          dayInput.onchange=reload;
          typeInput.onchange=reload;
          form.querySelector(".team-reload-follow-ups").onclick=reload;
        }
      }});
  }
  function findEntry(meetingId, entryId){
    const mt=meetingById(meetingId);
    const e=(mt?.entries||[]).find(x=>x.entry_id===entryId);
    return e?{...e,meeting_id:meetingId,member_key:mt.member_key}:null;
  }
  function promoteRoadblock(entry){
    if(!entry?.record_id) return;
    const f=entry.fields||{};
    const owner=memberByKey(entry.member_key||view.member)?.display_name||"Team lead";
    let created="";                          // a retry after a failed link must not add a second row
    formDialog("Promote roadblock to RAID", `
      <label>Title<input name="title" required value="${esc(f.blocker||entry.body||"")}"></label>
      <div class="ws-modal-row"><label>FW owner<input name="fw_owner" required value="${esc(owner)}"></label>
      <label>P<select name="p">${[1,2,3,4,5].map(v=>`<option ${v===3?"selected":""}>${v}</option>`).join("")}</select></label>
      <label>I<select name="i">${[1,2,3,4,5].map(v=>`<option ${v===3?"selected":""}>${v}</option>`).join("")}</select></label>
      <label>Due${dateInput("due","")}</label></div>
      <label>Description<textarea name="description">${esc(f.impact||"")}</textarea></label>
      <p class="cap">Creates a RAID issue and links it to this roadblock.</p>`, async data=>{
        if(!isPrivate()) throw new Error("Enable private mode to edit team records.");
        const payload={type:"issue",...Object.fromEntries(data)};
        if(!created){
          const res=await fetch("/api/raid-new",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
          const body=await res.json();
          if(!res.ok||body.error) throw new Error(body.error||"RAID create failed");
          created=body.id;
        }
        try{ await mutate("roadblock-raid-link",{roadblock_id:entry.record_id,raid_id:created}); }
        catch(err){ throw new Error(`RAID ${created} was created, but linking it failed: ${err.message}. Save retries the link only.`); }
      });
  }
  function editFocus(member){
    const current=memberByKey(member);
    formDialog("Edit current focus", `<label>Current focus<textarea name="focus">${esc(current.focus||"")}</textarea></label>
      ${visibilitySelect("focus_visibility",current.focus_visibility||"shared")}`,async data=>{
      await mutate("member-set",{id:member,revision:current.revision,...Object.fromEntries(data)});
    });
  }
  function editMember(memberKey){
    const current = memberByKey(memberKey);
    if(!current) return;
    const employment=TEAM.onboarding_spec?.fields?.find(f=>f.key==="employment_type")?.options||[];
    const value=name=>esc(current[name]||"");
    formDialog("Edit member profile", `
      <label>Role<input name="role_title" value="${value("role_title")}"></label>
      ${employment.length?`<label>Employment type<select name="employment_type"><option value="">Unknown</option>${employment.map(o=>`<option value="${esc(o)}" ${o===current.employment_type?"selected":""}>${esc(o)}</option>`).join("")}</select></label>`:""}
      <label>Main IP ownership<input name="main_ip_ownership" value="${value("main_ip_ownership")}"></label>
      <label>Base country<input name="base_country" value="${value("base_country")}"></label>
      <label>Jira account ID<input name="jira_account_id" value="${value("jira_account_id")}"></label>
      <label>GitHub handle<input name="github_handle" value="${value("github_handle")}"></label>
      <label>Goals (optional)<textarea name="goals">${esc(current.goals||"")}</textarea></label>
      ${visibilitySelect("goals_visibility",current.goals_visibility||"private","Goals visibility")}`,async data=>{
      const optional=["role_title","main_ip_ownership","base_country","jira_account_id","github_handle"];
      if(employment.length) optional.push("employment_type");
      await mutate("member-set", {
        id:memberKey,revision:current.revision,
        ...Object.fromEntries(optional.map(k=>[k,data.get(k)||null])),
        goals:data.get("goals"),goals_visibility:data.get("goals_visibility"),
      });
    });
  }
  function onboardingInput(f){
    const required=f.need==="required"?" required":"";
    const need=f.need==="required"?" *":f.need==="readiness"?' <span class="cap">(readiness)</span>':' <span class="cap">(optional)</span>';
    const label=`${esc(f.label)}${need}`;
    const help=f.help||f.impact?`<small class="cap">${esc(f.help||`If left empty: ${f.impact}`)}</small>`:"";
    let control;
    if(f.input==="date") control=dateInput(f.key,"",required);
    else if(f.input==="textarea") control=`<textarea name="${esc(f.key)}"></textarea>`;
    else if(f.input==="select") control=`<select name="${esc(f.key)}"><option value="">Unknown</option>${(f.options||[]).map(o=>`<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    else if(f.input==="member") control=`<select name="${esc(f.key)}"><option value="">Not assigned yet</option>${(TEAM.members||[]).filter(m=>m.roster_role!=="lead").map(m=>`<option value="${esc(m.member_key)}">${esc(m.display_name||m.member_key)}</option>`).join("")}</select>`;
    else control=`<input name="${esc(f.key)}"${required}>`;
    return `<label>${label}${control}${help}</label>`;
  }
  function onboardingPreviewHtml(plan){
    const list=(title,items,cls="")=>items.length?`<h4>${esc(title)}</h4><ul class="${cls}">${items.map(x=>`<li>${x}</li>`).join("")}</ul>`:"";
    const owner=key=>esc(memberByKey(key)?.display_name||(key===plan.member_key?plan.member.display_name:key)||"—");
    const rows=plan.tasks.map(t=>`<tr><td>${esc(t.stage)}</td><td>${fmtDate(t.target_date)}</td><td>${owner(t.owner_key)}</td><td>${esc(t.title)}</td></tr>`).join("");
    return list("Cannot register",(plan.errors||[]).map(esc),"team-onboarding-errors")
      +list("Warnings",(plan.warnings||[]).map(esc))
      +list("Missing for readiness (can be completed later in Edit profile)",(plan.gaps||[]).map(g=>`<b>${esc(g.label)}</b> — ${esc(g.impact)}`))
      +`<h4>Checklist that will be created (${plan.tasks.length} tasks, ${esc(plan.task_visibility==="shared"?"Presentation":"Private")})</h4>
        <table class="team-onboarding-plan" data-table-key="team-onboarding-plan"><thead><tr><th>Stage</th><th>Due</th><th>Owner</th><th>Task</th></tr></thead><tbody>${rows}</tbody></table>`
      +list("Not done by registration",(plan.not_done||[]).map(esc));
  }
  function onboardMember(){
    const spec=TEAM.onboarding_spec;
    if(!spec) return;
    let reviewed=null;
    formDialog("Add team member", `
      <p class="cap">Fields marked * are required. Preview shows the exact records before anything is saved.</p>
      ${spec.fields.map(onboardingInput).join("")}
      ${visibilitySelect("task_visibility","private","Checklist visibility")}
      <div class="team-onboarding-preview" aria-live="polite"></div>`, async (data, form)=>{
      const intake=Object.fromEntries([...data.entries()].filter(([,v])=>String(v).trim()!==""));
      const save=form.querySelector('[type="submit"]');
      if(!reviewed){
        const result=await mutate("onboarding-preview", intake);
        const plan=result.entity;
        form.querySelector(".team-onboarding-preview").innerHTML=onboardingPreviewHtml(plan);
        if(plan.errors?.length) throw new Error("Fix the problems listed in the preview.");
        reviewed=plan.plan_revision;
        save.textContent="Register";
        throw new Error("Review the preview, then select Register.");
      }
      const result=await mutate("onboarding-apply", {...intake, plan_revision:reviewed});
      resetSelection();
      view.tab="members"; view.member=result.id; view.subtab="tasks"; saveState();
    }, {large:true, setup:form=>{
      const save=form.querySelector('[type="submit"]');
      save.textContent="Preview";
      const invalidate=()=>{
        if(!reviewed) return;
        reviewed=null; save.textContent="Preview";
        form.querySelector(".team-onboarding-preview").innerHTML="";
        form.querySelector(".ws-modal-msg").textContent="Intake changed; preview again.";
      };
      form.addEventListener("input",invalidate);
      form.addEventListener("change",invalidate);
    }});
  }

  function attach(){
    const el = root();
    if(!el) return;
    el.querySelectorAll("[data-team-tab]").forEach(b=>b.onclick=()=>{ view.tab=b.dataset.teamTab; saveState(); render(); });
    el.querySelectorAll("[data-member]").forEach(b=>b.onclick=()=>{ resetSelection(); view.tab="members"; view.member=b.dataset.member; saveState(); render(); });
    el.querySelectorAll("[data-member-tab]").forEach(b=>b.onclick=()=>{ inlineEdit=null; view.subtab=b.dataset.memberTab; saveState(); render(); });
    const activeFilterTab=view.subtab==="oneonone"?"log":view.subtab==="tasks"&&TEAM.items?"items":view.subtab;
    el.querySelectorAll("[data-team-search]").forEach(input=>input.oninput=()=>{
      const tab=input.dataset.teamSearch, caret=input.selectionStart;
      filters[tab].query=input.value;
      render();
      const next=root().querySelector(`[data-team-search="${tab}"]`);
      next.focus();
      if(caret!==null) next.setSelectionRange(caret,caret);
    });
    const renderKeepingGroup=field=>{
      render();
      const group=root().querySelector(`[data-filter-group="${field}"]`);
      if(group) group.open=true;
    };
    el.querySelectorAll("[data-team-filter]").forEach(input=>input.onchange=()=>{
      const field=input.dataset.teamFilter;
      const values=filters[activeFilterTab][field];
      filters[activeFilterTab][field]=input.checked?[...new Set([...values,input.dataset.value])]:values.filter(x=>x!==input.dataset.value);
      renderKeepingGroup(field);
    });
    el.querySelectorAll("[data-team-open-only]").forEach(input=>input.onchange=()=>{
      filters[activeFilterTab].openOnly=input.checked;
      render();
    });
    el.querySelectorAll("[data-team-date]").forEach(input=>{
      input.oninput=()=>input.setCustomValidity("");
      input.onchange=()=>{
        const iso=window.PortalDates.parse(input.value);
        if(input.value.trim()&&!iso){
          input.setCustomValidity("Enter a valid date as dd/mm/yyyy.");
          input.reportValidity();
          return;
        }
        filters[activeFilterTab][input.dataset.teamDate]=iso;
      render();
      };
    });
    el.querySelectorAll("[data-team-clear]").forEach(button=>button.onclick=()=>{
      const tab=button.dataset.teamClear;
      Object.keys(filters[tab]).forEach(key=>{
        const value=filters[tab][key];
        filters[tab][key]=Array.isArray(value)?[]:typeof value==="boolean"?false:"";
      });
      if(tab==="log"){view.logTypes=[];saveState();}
      render();
    });
    el.querySelectorAll("[data-team-row]").forEach(input=>input.onchange=()=>{
      const tab=input.dataset.teamRow, id=input.dataset.rowId;
      if(input.checked) selected[tab].add(id); else selected[tab].delete(id);
      render();
    });
    el.querySelectorAll("[data-team-select-all]").forEach(input=>{
      const tab=input.dataset.teamSelectAll;
      input.indeterminate=selected[tab].size>0&&!input.checked;
      input.onchange=()=>{
        selected[tab]=input.checked?new Set(visibleRows[tab].map(row=>rowId(tab,row))):new Set();
        render();
      };
    });
    el.querySelectorAll("[data-team-deselect]").forEach(button=>button.onclick=()=>{
      selected[button.dataset.teamDeselect].clear(); render();
    });
    el.querySelectorAll("[data-team-bulk]").forEach(button=>button.onclick=()=>{
      if(isPrivate()&&selected[button.dataset.teamBulk].size) bulkDialog(button.dataset.teamBulk);
    });
    el.querySelectorAll("[data-team-copy-links]").forEach(button=>button.onclick=async()=>{
      const message=el.querySelector(".team-selection-message");
      const links=[...new Set(visibleRows.activity.filter(row=>selected.activity.has(rowId("activity",row))).map(row=>row.url).filter(Boolean))];
      try{
        if(!links.length) throw new Error("Selected rows have no source links.");
        await navigator.clipboard.writeText(links.join("\n"));
        message.textContent=`Copied ${links.length} source links.`;
      }catch(err){ message.textContent="Copy failed: "+err.message; }
    });
    el.querySelectorAll(".team-inline").forEach(button=>button.onclick=()=>{
      if(!isPrivate()) return;
      if(button.dataset.type!=="meeting") return;
      const tab="log";
      const row=visibleRows[tab].find(row=>rowId(tab,row)===button.dataset.id);
      inlineEdit={tab,id:button.dataset.id,field:"title",value:row.title||""};
      render();
      root().querySelector("[data-team-edit-value]")?.focus();
    });
    el.querySelectorAll("[data-team-inline-cancel]").forEach(button=>button.onclick=()=>{
      inlineEdit=null; render();
    });
    el.querySelectorAll("[data-team-inline-field]").forEach(input=>input.onchange=()=>{
      const {tab,id}=inlineEdit;
      const row=visibleRows[tab].find(row=>rowId(tab,row)===id);
      inlineEdit.field=input.value;
      inlineEdit.value=fieldValue(tab,row,input.value);
      render();
      root().querySelector("[data-team-edit-value]")?.focus();
    });
    el.querySelectorAll("[data-team-edit-value]").forEach(input=>{
      input.oninput=input.onchange=()=>{if(inlineEdit) inlineEdit.value=input.value;};
    });
    el.querySelectorAll("[data-team-inline-form]").forEach(form=>form.onsubmit=async event=>{
      event.preventDefault();
      if(!isPrivate()) return;
      const {tab,id,field,value}=inlineEdit;
      const row=visibleRows[tab].find(row=>rowId(tab,row)===id);
      const save=form.querySelector('[type="submit"]');
      save.disabled=true;
      try{
        const entries=(row.entries||[]).map(e=>({entry_id:e.entry_id,tag:e.tag,body:e.body,visibility:e.visibility}));
        const data={id,revision:row.revision,meeting_date:row.meeting_date,title:row.title,entries};
        if(field.startsWith("entry:")) entries.find(e=>e.entry_id===field.slice(6)).body=value;
        else if(field==="new-notes") entries.push({tag:"notes",body:value,visibility:"private"});
        else if(field.endsWith("_date")){
          const iso=window.PortalDates.parse(value);
          if(value.trim()&&!iso) throw new Error("Enter a valid date as dd/mm/yyyy.");
          data[field]=iso;
        }else data[field]=value;
        await mutate("meeting-save",data);
        inlineEdit=null;
        await refresh();
      }catch(err){
        form.querySelector(".team-inline-message").textContent=err.message;
        save.disabled=false;
      }
    });
    const toggle = document.getElementById("team-toggle-private");
    if(toggle) toggle.onclick = async()=>{
      if(isPrivate()) hidePrivate();
      else { mode="private"; saveState(); }
      await refresh();
    };
    const refreshBtn = document.getElementById("team-refresh");
    if(refreshBtn) refreshBtn.onclick = ()=>refresh();
    const onboardBtn = document.getElementById("team-onboard");
    if(onboardBtn) onboardBtn.onclick = ()=>onboardMember();
    ooAttach(el);
    const guarded = action => async()=>{ try{ await action(); }catch(err){ alert("Team save failed: "+err.message); } };
    el.querySelectorAll(".team-edit").forEach(b=>b.onclick=guarded(async()=>{
      if(b.dataset.type==="assignment"){
        if(!isPrivate()) return alert("Enable private mode to edit team records.");
        return editAssignment(b.dataset.id, b.dataset.rev);
      }
      if(b.dataset.type==="meeting") return editMeeting(b.dataset.id, b.dataset.rev);
    }));
    el.querySelectorAll(".team-delete-meeting").forEach(b=>
      b.onclick=guarded(()=>deleteMeeting(b.dataset.id,b.dataset.rev)));
    el.querySelectorAll(".team-new-assignment").forEach(b=>b.onclick=guarded(()=>newAssignment(b.dataset.member)));
    el.querySelectorAll(".team-new-meeting").forEach(b=>b.onclick=guarded(()=>newMeeting(b.dataset.member)));
    el.querySelectorAll(".team-promote-raid").forEach(b=>b.onclick=guarded(()=>promoteRoadblock(findEntry(b.dataset.meeting,b.dataset.entry))));
    el.querySelectorAll(".team-item-task").forEach(a=>a.onclick=e=>{
      e.preventDefault();
      view.subtab="tasks";
      if(TEAM.items){
        const item=TEAM.items.find(i=>i.assignment_id===a.dataset.task);
        if(item) view.member=item.member_key;
        filters.items.query=a.dataset.task;
      }else filters.tasks.query=a.dataset.task;
      saveState(); render();
    });
    el.querySelectorAll(".team-item-meeting").forEach(b=>b.onclick=()=>{
      view.member=b.dataset.member; view.subtab="oneonone"; filters.log.query=b.dataset.meeting;
      saveState(); render();
    });
    // The href alone does nothing when the hash already names this entry.
    el.querySelectorAll(".team-log-link").forEach(a=>a.onclick=()=>openLog(a.dataset.logMember,a.dataset.logMeeting));
    el.querySelectorAll(".team-edit-item").forEach(b=>b.onclick=guarded(()=>editItem(b.dataset.id)));
    el.querySelectorAll(".team-item-note").forEach(b=>b.onclick=()=>{
      const item=(TEAM.items||[]).find(i=>i.item_id===b.dataset.id);
      formDialog("Add item update",`<label>Update<textarea name="note" required></textarea></label>${visibilitySelect("visibility")}`,
        async data=>mutate("item-note",{id:item.item_id,revision:item.revision,
          note:data.get("note"),visibility:data.get("visibility")}));
    });
    el.querySelectorAll(".team-edit-member").forEach(b=>b.onclick=()=>editMember(b.dataset.member));
    el.querySelectorAll(".team-edit-focus").forEach(b=>b.onclick=()=>editFocus(b.dataset.member));
    el.querySelectorAll("[data-log-type]").forEach(b=>b.onchange=()=>{
      view.logTypes=b.checked?[...new Set([...view.logTypes,b.dataset.logType])]:view.logTypes.filter(t=>t!==b.dataset.logType);
      saveState(); renderKeepingGroup("types");
    });
    el.querySelectorAll(".team-task-note").forEach(b=>b.onclick=()=>{
      const current=(TEAM.assignments||[]).find(a=>a.assignment_id===b.dataset.id);
      formDialog("Add task progress note",`<label>Note<textarea name="note" required></textarea></label>${visibilitySelect("visibility")}`,async data=>{
        await mutate("assignment-note",{id:current.assignment_id,revision:current.revision,...Object.fromEntries(data)});
      });
    });
    el.querySelectorAll(".team-scan").forEach(b=>b.onclick=async()=>{
      b.disabled=true;
      const message=el.querySelector(".team-scan-message");
      message.textContent="Scanning Jira and GitHub…";
      try{
        const result=await mutate("activity-scan",{member_key:b.dataset.member});
        await refresh();
        const status=root()?.querySelector(".team-scan-message");
        if(status) status.textContent=result.errors?.length?result.errors.map(e=>`${e.source}: ${e.message}`).join("; "):"Scan completed.";
      }catch(err){
        message.textContent="Scan failed: "+err.message;
      }finally{b.disabled=false;}
    });
  }

  function render(){
    const el = root(); if(!el) return;
    const content = view.tab==="overview" ? renderOverview()
      : view.tab==="plan" ? renderPlan()
      : renderMembers();
    const keep = ooKeepFocus(el);
    const html = modeBar()+buildTopTabs()+content;
    if(!ooRenderAround(el, html, keep)) el.innerHTML = html;
    attach();
    applyTableStandards();
    ooRestoreFocus(el, keep);
  }
  // The page, an open notepad included, stays as it was; the banner offers another try.
  function refreshFailed(message){
    const el=root(); if(!el) return;
    el.querySelector(".team-refresh-failed")?.remove();
    const bar=document.createElement("div");
    bar.className="oo-bar bad team-refresh-failed"; bar.setAttribute("role","alert");
    bar.innerHTML=`Team refresh failed: ${esc(message)} <button type="button" class="btn">Retry</button>`;
    bar.querySelector("button").onclick=()=>refresh();
    el.prepend(bar);
  }
  async function refresh(){
    try{
      const loaded=await fetchTeam();
      if(loaded) render();
      return loaded;
    }catch(err){
      refreshFailed(err.message);
      return false;
    }
  }
  function hidePrivate(){
    ++requestVersion;
    document.querySelectorAll(".team-dialog-overlay").forEach(el=>el.remove());
    Object.values(filters).forEach(filter=>Object.keys(filter).forEach(key=>{filter[key]=Array.isArray(filter[key])?[]:"";}));
    resetSelection();
    ooLeave();
    oo=ooFresh();
    mode="presentation";
    TEAM=sharedTeam;
    saveState();
    render();
  }
  function index(){
    const out = [{k:"section",id:"team",tag:"Go to",label:"Team",icon:"✧"}];
    (TEAM.members||[]).forEach(m=>{
      out.push({k:"member",id:m.member_key,tag:"Member",label:m.display_name||m.member_key,icon:"✧"});
    });
    return out;
  }
  function navigate(hashLike){
    const h = String(hashLike||"");
    const log = /^member\/([^/]+)\/log\/(.+)$/.exec(h);
    if(log){ openLog(decodeURIComponent(log[1]), decodeURIComponent(log[2])); return; }
    const oneOnOne = /^member\/([^/]+)\/1on1(?:\/(.+))?$/.exec(h);
    if(oneOnOne){ openOneOnOne(decodeURIComponent(oneOnOne[1]), oneOnOne[2]?decodeURIComponent(oneOnOne[2]):null); return; }
    if(h.startsWith("member/")){ resetSelection(); view.tab="members"; view.member=decodeURIComponent(h.slice(7)); render(); return; }
    if(h.startsWith("team/")){ view.tab = h.slice(5) || "overview"; render(); return; }
  }
  function updateSummary(){
    return Object.fromEntries(["members","assignments","items","meetings"]
      .map(name=>[name,{length:(TEAM[name]||[]).length}]));
  }

  if(state.view) view = Object.assign(view, state.view);
  if(!Array.isArray(view.logTypes)) view.logTypes=[];
  if(view.subtab==="focus") view.subtab="tasks";
  window.TeamUI = {render, refresh, hidePrivate, index, navigate, isPrivate, updateSummary};
})();
