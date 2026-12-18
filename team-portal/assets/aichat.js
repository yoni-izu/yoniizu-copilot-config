/* AI Ask thread shared by the portal drawer and the detached window
   (/ai-chat?run=<ai-id>[&private=1]): a detached copy of the Ask drawer
   conversation (follow-ups continue the same Copilot session).

   Answers arrive as HTML rendered server-side (markdown-it, raw HTML off).
   State lives on the server, so the drawer and a popped-out window can show
   the same thread; each just polls it. */
(function(){
  "use strict";
  const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const when=s=>{ if(!s) return ""; const d=new Date(s); return isNaN(d)?String(s):d.toLocaleString(); };
  const POLL_BUSY_MS=2500;

  async function api(url,opts,priv){
    const headers={"Content-Type":"application/json"};
    if(priv) headers["X-Team-Private"]="1";
    const r=await fetch(url,{cache:"no-store",...(opts||{}),headers});
    let j={}; try{ j=await r.json(); }catch(e){}
    if(!r.ok) throw new Error(j.error||("HTTP "+r.status));
    return j;
  }
  function popOut(query,name){
    const w=window.open("/ai-chat?"+query,name,"width=780,height=920");
    if(w) w.focus();
    return !!w;
  }
  function turnHtml(r,qLabel){
    const meta=[r.model, r.premium?`${r.premium} premium`:"", r.finished?when(r.finished):""].filter(Boolean).join(" · ");
    const body=r.status==="done"?`<div class="ai-answer">${r.answer_html||esc(r.answer||"")}</div>`
      :r.status==="error"?`<div class="ai-err">${esc(r.error||"failed")}</div>`
      :`<div class="ai-wait"><span class="aq-spin" aria-hidden="true"></span> ${esc(r.progress||"working…")}</div>`;
    return `<div class="ai-turn ai-role-${esc(r.role||"turn")}"><div class="ai-q">${esc(qLabel(r))}</div>${body}${meta?`<small class="ai-meta">${esc(meta)}</small>`:""}</div>`;
  }

  // ------------------------------------------------------------ ask thread
  function mountThread(root,runId,opts){
    opts=opts||{};
    const priv=!!opts.private;
    const st={thread:[],busy:false};
    root.classList.add("aichat-panel");
    root.innerHTML=`<div class="ai-head"><b>✦ AI · <span class="at-sec"></span></b><small class="at-usage"></small></div>
      <div class="ai-thread at-thread" aria-live="polite"></div>
      <form class="ai-ask at-ask"><textarea rows="3" placeholder="Follow-up question… (Ctrl+Enter to send)"></textarea>
        <button type="submit" class="btn primary">Ask</button></form>
      <p class="ai-foot">Read-only: the assistant answers from the snapshot it was given and cannot change anything.</p>`;
    const $=s=>root.querySelector(s);
    const ta=$(".at-ask textarea");
    $(".at-ask").addEventListener("submit",e=>{ e.preventDefault(); ask(); });
    ta.addEventListener("keydown",e=>{ if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){ e.preventDefault(); ask(); } });
    const label=r=>r.kind==="explain"?"Explain this view":r.kind==="brief"?"AI brief":(r.question||"");
    function render(){
      const th=$(".at-thread");
      th.innerHTML=st.thread.map(r=>turnHtml(r,label)).join("")||`<p class="muted">Loading…</p>`;
      th.scrollTop=th.scrollHeight;
      const last=st.thread[st.thread.length-1];
      $(".at-sec").textContent=(last&&last.section)||"";
      ta.disabled=$(".at-ask button").disabled=st.busy||!(last&&last.status==="done"&&last.session_id);
    }
    async function load(){
      const chain=[]; let id=runId;
      for(let i=0;id&&i<50;i++){
        const r=await api("/api/ai/run/"+encodeURIComponent(id),null,priv);
        chain.unshift(r); id=r.parent;
      }
      st.thread=chain; render();
      const last=chain[chain.length-1];
      if(last&&!["done","error"].includes(last.status)) await wait(last);
    }
    async function wait(turn){
      for(;;){
        await new Promise(res=>setTimeout(res,POLL_BUSY_MS));
        const r=await api("/api/ai/run/"+encodeURIComponent(turn.id),null,priv).catch(()=>null);
        if(r){ Object.assign(turn,r); render(); if(["done","error"].includes(r.status)) return; }
      }
    }
    async function ask(){
      const last=st.thread[st.thread.length-1];
      const q=ta.value.trim(); if(!q||st.busy||!last) return;
      st.busy=true;
      const turn={id:null,kind:"ask",question:q,status:"queued",section:last.section};
      st.thread.push(turn); render();
      try{
        const j=await api("/api/ai/run",{method:"POST",body:JSON.stringify({kind:"ask",section:last.section,question:q,parent:last.id})},priv);
        ta.value=""; turn.id=j.run_id; await wait(turn);
      }catch(e){ Object.assign(turn,{status:"error",error:String(e.message||e)}); }
      st.busy=false; render();
    }
    load().catch(e=>{ $(".at-thread").innerHTML=`<div class="ai-err">${esc(e.message||e)}</div>`; });
  }

  function mountFromQuery(root){
    const q=new URLSearchParams(location.search);
    const run=q.get("run");
    if(run&&/^ai-[0-9a-f]{32}$/.test(run)){ document.title="Portal AI"; return mountThread(root,run,{private:q.get("private")==="1"}); }
    root.innerHTML=`<p class="ai-err">Nothing to show: open this window from the portal.</p>`;
  }

  window.PortalAIChat={mountThread,mountFromQuery,popOut};
})();
