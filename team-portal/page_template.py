"""The portal page: static HTML that portal.render_dashboard_html fills in.

``__STYLES__``, ``__BOOTDATA__``, ``__SCRIPTS__`` and ``__GENERATED__`` are the placeholders.
"""

DASHBOARD_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Task Dashboard</title>
__STYLES__
</head>
<body>
<div class="portal-shell" id="portal-shell">
<aside class="portal-sidebar">
  <div class="portal-brand">
    <span class="portal-mark" aria-hidden="true">✦</span>
    <span class="portal-brand-copy"><b>TEAM PORTAL</b><small>HSI FIRMWARE</small></span>
  </div>
  <nav class="sections" id="sections" aria-label="Portal sections"></nav>
  <div class="sidebar-footer">
    <div class="orbit-card" title="Local stores only — no Jira or GitHub calls on render">
      <span class="orbit-icon" aria-hidden="true">◉</span>
      <span><b>LOCAL STORES</b><small>Generated __GENERATED__</small></span>
      <i aria-hidden="true"></i>
    </div>
    <button type="button" class="nav-collapse" id="nav-collapse" aria-label="Collapse navigation">
      <span aria-hidden="true">⇤</span><span class="collapse-label">Collapse navigation</span>
    </button>
  </div>
</aside>
<div class="portal-main">
<header class="portal-topbar">
  <div class="topbar-heading">
    <span class="topbar-orbit" id="active-section-icon" aria-hidden="true">◈</span>
    <div>
      <h1><span id="active-section-title">Overview</span> <span id="modebadge" class="mode ro">read-only</span></h1>
      <div class="sub">Generated __GENERATED__ · <span id="total"></span></div>
    </div>
  </div>
  <div class="topbar-tools">
    <div class="aq-anchor" id="updates-anchor">
      <button class="aq-card" id="updates-open" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="updates-panel" hidden>
        <span class="aq-text"><small>UPDATES</small><b id="updates-summary">No updates yet</b></span>
        <span class="aq-caret" aria-hidden="true">▾</span>
      </button>
      <div id="updates-panel" hidden>
        <div class="ab-head">
          <b>Recent updates</b>
          <button id="updates-clear" type="button" class="ab-link">Clear</button>
          <button id="updates-close" type="button" class="ab-close" aria-label="Dismiss updates">&times;</button>
        </div>
        <div id="updates-list"></div>
        <div id="updates-detail"></div>
      </div>
    </div>
    <div class="aq-anchor" id="aq-anchor">
      <button class="aq-card" id="action-queue-open" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="align-banner" hidden>
        <span class="aq-spin" id="aq-spin" aria-hidden="true"></span>
        <span class="aq-text"><small>ACTIONS</small><b id="aq-summary">Idle</b></span>
        <span class="aq-caret" aria-hidden="true">▾</span>
      </button>
      <div id="align-banner">
        <div class="ab-head">
          <span id="align-spin" class="ab-spin"></span>
          <b id="align-title">Aligning workspace…</b>
          <button id="align-toggle" type="button" class="ab-toggle" aria-expanded="true" aria-controls="align-body action-queue">Collapse</button>
          <button id="align-close" class="ab-close" aria-label="Dismiss">&times;</button>
        </div>
        <div id="action-queue"></div>
        <div id="align-body"></div>
      </div>
    </div>
    <div class="clock-chip"><span aria-hidden="true">◷</span><time id="local-clock"></time><small>LOCAL</small></div>
    <div class="refresh-wrap">
      <button class="refresh ai-btn" id="ai-open" type="button" hidden aria-haspopup="dialog"><span class="ico" aria-hidden="true">✦</span> AI</button>
      <button class="refresh cmdk-btn" id="cmdk-open" title="Jump to anything (Ctrl/⌘+K)"><span class="ico">⌕</span> Jump <kbd>⌘K</kbd></button>
      <button class="refresh" id="refresh" title="Reload entry values without losing filters, tab, or sort"><span class="ico">↻</span> Refresh</button>
      <div class="refresh-note" id="refresh-note"></div>
    </div>
  </div>
</header>
<div class="wrap">

  <div id="sec-overview">
    <div class="rpt-head">
      <div>
        <h2>HSI Firmware — team report</h2>
        <p class="sub" id="ov-asof"></p>
      </div>
    </div>

    <div class="ov-canvas">
      <div class="tile t12 brief-tile" style="--tk:#118DFF;" data-overview-tile="brief">
        <h3>Morning brief</h3>
        <p class="cap" id="ov-brief-cap"></p>
        <div id="ov-brief"></div>
      </div>
      <div class="fresh-strip t12" id="ov-fresh" aria-label="How old each data source is"></div>
      <div class="tile t12 pulse-tile" style="--tk:#1AAB40;" data-overview-tile="pulse">
        <h3>Live pulse</h3>
        <p class="cap" id="ov-pulse-cap"></p>
        <div class="pulse-grid" id="ov-pulse"></div>
      </div>
      <div class="tile t12 chg-tile" style="--tk:#9E8FE9;" data-overview-tile="changes">
        <h3>What changed since your last visit</h3>
        <p class="cap" id="ov-chg-cap"></p>
        <div id="ov-changes"></div>
      </div>
    </div>
  </div><!-- /sec-overview -->

  <div id="sec-work" style="display:none;">
  <div class="stats" id="stats"></div>

  <div class="controls">
    <div class="row">
      <div class="grp search-wrap">
        <span class="lbl">Search</span>
        <input type="search" id="q" placeholder="Search title, description, jira, context, notes…">
      </div>
      <div class="grp">
        <span class="lbl">Status</span>
        <div class="dd" id="dd-status">
          <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="f-status"></div>
        </div>
      </div>
      <div class="grp" id="grp-category">
        <span class="lbl">Category</span>
        <div class="dd" id="dd-category">
          <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="f-category"></div>
        </div>
      </div>
      <div class="grp">
        <span class="lbl">Priority</span>
        <div class="dd" id="dd-priority">
          <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="f-priority"></div>
        </div>
      </div>
    </div>
    <div class="row" style="margin-top:12px;">
      <div class="grp">
        <span class="lbl">Complexity</span>
        <div class="dd" id="dd-complexity">
          <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="f-complexity"></div>
        </div>
      </div>
      <div class="grp">
        <span class="lbl">Workspace</span>
        <div class="dd" id="dd-workspace">
          <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="f-workspace"></div>
        </div>
      </div>
      <div class="grp">
        <span class="lbl">Sort by</span>
        <select id="sort">
          <option value="priority">Priority</option>
          <option value="created">Created (newest)</option>
          <option value="worked">Last worked (recent)</option>
          <option value="age">Age (oldest)</option>
          <option value="cost">Est. cost</option>
          <option value="id">ID</option>
        </select>
      </div>
      <div class="grp">
        <span class="lbl">Options</span>
        <div class="chips">
          <label class="chip on"><input type="checkbox" id="o-hidedone" checked> Hide done/cancelled</label>
          <label class="chip"><input type="checkbox" id="o-jira"> Has Jira</label>
          <label class="chip"><input type="checkbox" id="o-ws"> Has workspace</label>
        </div>
      </div>
    </div>
    <div class="toolbar">
      <button id="task-bulk-edit" class="btn" style="display:none;" disabled>Edit selected…</button>
      <div class="grp" style="flex-direction:row; align-items:center; gap:8px;">
        <span class="lbl" style="color:var(--muted);font-size:11px;">Columns</span>
        <div class="dd" id="dd-cols">
          <button type="button" class="dd-btn"><span class="dd-label">Columns</span><span class="dd-caret">▾</span></button>
          <div class="dd-panel" id="cols"></div>
        </div>
      </div>
      <button class="link" id="reset" style="margin-left:auto;">Reset filters</button>
    </div>
  </div>

  <div id="task-selectionbar" class="task-selectionbar" aria-live="polite"></div>
  <div class="count" id="count"></div>
  <table id="tbl">
    <thead><tr id="head"></tr></thead>
    <tbody id="body"></tbody>
  </table>
  </div><!-- /sec-work -->

  <div id="sec-reviews" style="display:none;">
  <div class="stats" id="rv-stats"></div>

  <div class="controls">
    <div class="row">
      <div class="grp search-wrap">
        <span class="lbl">Search</span>
        <input type="search" id="rv-q" placeholder="Search feature, PR, repo, author, jira, notes…">
      </div>
      <div class="grp">
        <span class="lbl">State</span>
        <select id="rv-state" data-filter><option value="">All</option></select>
      </div>
      <div class="grp">
        <span class="lbl">Impact</span>
        <select id="rv-impact" data-filter><option value="">All</option></select>
      </div>
      <div class="grp">
        <span class="lbl">Author</span>
        <select id="rv-author" data-filter><option value="">All</option></select>
      </div>
      <div class="grp">
        <span class="lbl">Repo</span>
        <select id="rv-repo" data-filter><option value="">All</option></select>
      </div>
      <div class="grp">
        <span class="lbl">Options</span>
        <div class="chips">
          <label class="chip on"><input type="checkbox" id="rv-hidedone" checked> Hide done/cancelled</label>
          <label class="chip on" title="Hide reviews that need nothing from me now: my review is posted, or I marked them handled. They come back when something new happens."><input type="checkbox" id="rv-hidehandled" checked> Hide handled</label>
          <label class="chip"><input type="checkbox" id="rv-hasdraft"> Has review draft</label>
          <label class="chip" title="New commits, reviews or comments since your last review"><input type="checkbox" id="rv-updated"> Changed since review</label>
        </div>
      </div>
    </div>
    <div class="toolbar">
      <button id="review-auto-run" class="btn" style="display:none;" disabled title="Look for open, ready PRs in the HSI repos now and queue an automatic review for each new or updated feature.">✦ Find HSI reviews</button>
      <button id="review-scan" class="btn" style="display:none;" disabled title="Probe GitHub for the unresolved PRs of the listed open reviews and re-derive their state.">↻ Scan open reviews</button>
      <span class="ro-note" id="review-scan-note" style="display:none;"></span>
      <button class="link" id="rv-reset" style="margin-left:auto;">Reset filters</button>
    </div>
  </div>

  <div class="rv-outage" id="rv-outage" role="alert" hidden></div>
  <div class="task-selectionbar" id="rv-bulk" style="display:none;"></div>
  <div class="count" id="rv-count"></div>
  <table id="rv-tbl">
    <thead><tr>
      <th scope="col" data-col-key="id">ID</th>
      <th scope="col" data-col-key="feature">Feature</th>
      <th scope="col" data-col-key="prs">PRs</th>
      <th scope="col" data-col-key="author">Author</th>
      <th scope="col" data-col-key="state" data-sort-type="number">State</th>
      <th scope="col" data-col-key="impact" data-sort-type="number" title="Impact on overall project functionality, assessed by the review (1-5), and the attention it suggests">Impact</th>
      <th scope="col" data-col-key="verdict" data-sort-type="number" title="What the newest review pass recommends, and what was posted to GitHub">Verdict</th>
      <th scope="col" data-col-key="review" data-sort-type="date" title="When the newest review pass was written, which pass it is and what it found">Review</th>
      <th scope="col" data-col-key="jira">Jira</th>
      <th scope="col" data-col-key="added" data-sort-type="date" title="When the review was added to the portal">Added</th>
      <th scope="col" data-col-key="age" data-sort-type="number">Age</th>
      <th scope="col" data-col-key="actions" data-no-sort data-no-resize aria-label="Actions"></th>
    </tr></thead>
    <tbody id="rv-body"></tbody>
  </table>
  </div><!-- /sec-reviews -->
  <div id="sec-ws" style="display:none;">
    <div id="wsview"></div>
  </div>

  <div id="sec-bugs" style="display:none;">
    <nav class="tabs" id="bug-tabs"></nav>
    <div class="stats" id="bug-stats"></div>

    <div class="bug-controls" id="bug-controls">
      <div class="row">
        <div class="grp search-wrap">
          <span class="lbl">Search</span>
          <input type="search" id="bq" placeholder="Search key, summary, description, root cause, notes…">
        </div>
        <div class="grp">
          <span class="lbl">Signal</span>
          <div class="chips" id="bug-signals"></div>
        </div>
      </div>
      <div class="row" style="margin-top:12px;">
        <div class="grp">
          <span class="lbl">Owner</span>
          <select id="b-owner" data-filter><option value="">All</option></select>
        </div>
        <div class="grp">
          <span class="lbl">Priority</span>
          <select id="b-priority" data-filter><option value="">All</option></select>
        </div>
        <div class="grp">
          <span class="lbl">Component</span>
          <select id="b-component" data-filter><option value="">All</option></select>
        </div>
        <div class="grp">
          <span class="lbl">Family</span>
          <select id="b-family" data-filter><option value="">All</option></select>
        </div>
        <div class="grp">
          <span class="lbl">Evidence</span>
          <select id="b-evidence" data-filter title="bug-triage evidence linked to the bug">
            <option value="">All</option>
            <option value="ph">🔬 Linked phenomenon</option>
            <option value="note">📄 Investigation note</option>
            <option value="mention">… Mentioned in a note</option>
            <option value="any">Any evidence</option>
            <option value="none">No evidence</option>
          </select>
        </div>
        <div class="grp">
          <span class="lbl">Origin</span>
          <select id="b-origin" data-filter title="Who raised the bug: the customer (aqua-external, customer sightings) or internal">
            <option value="">All</option>
            <option value="customer">Customer</option>
            <option value="internal">Internal</option>
          </select>
        </div>
        <div class="grp">
          <span class="lbl">Sort by</span>
          <select id="b-sort">
            <option value="signal">Signal (worst first)</option>
            <option value="idle">Idle (longest)</option>
            <option value="age">Age (oldest)</option>
            <option value="pings">Pings from Oded (most)</option>
            <option value="evidence">Triage evidence (most)</option>
            <option value="priority">Priority</option>
            <option value="key">Key</option>
          </select>
        </div>
        <div class="grp">
          <span class="lbl">Options</span>
          <div class="chips">
            <label class="chip on"><input type="checkbox" id="b-openonly" checked> Open only</label>
            <label class="chip"><input type="checkbox" id="b-untriaged"> Untriaged only</label>
            <label class="chip"><input type="checkbox" id="b-flagged"> Has hygiene flag</label>
            <label class="chip on"><input type="checkbox" id="b-hidemuted" checked> Hide muted</label>
          </div>
        </div>
      </div>
      <div class="toolbar">
        <button id="bug-scan" class="btn" title="Re-read every in-scope bug from Jira into the local mirror. No model, no tokens.">↻ Scan Jira</button>
        <span class="ro-note" id="bug-scanline"></span>
        <button class="link" id="b-reset" style="margin-left:auto;">Reset filters</button>
      </div>
    </div>

    <div class="bulk-bar" id="b-bulk" hidden>
      <b id="b-bulk-n"></b>
      <button class="ci-btn" id="b-bulk-ping" title="Record one more chase from Oded on every ticked bug">📣 +1 ping</button>
      <select id="b-bulk-state" title="Set the local triage state on every ticked bug (never Jira)"></select>
      <button class="ci-btn" id="b-bulk-clear">clear</button>
      <span class="bulk-msg" id="b-bulk-msg"></span>
    </div>
    <div class="count" id="bug-count"></div>
    <table id="bug-tbl">
      <thead><tr id="bug-head"></tr></thead>
      <tbody id="bug-body"></tbody>
    </table>
    <div id="famview" style="display:none;"></div>
    <div id="phview" style="display:none;"></div>
  </div><!-- /sec-bugs -->

  <div id="sec-prs" style="display:none;">
    <div class="rpt-head">
      <div>
        <h2>My feature PRs</h2>
        <p class="sub" id="pr-asof"></p>
      </div>
      <div class="slicer">
        <button id="pr-collapse" class="btn" title="Collapse or expand the PR rows of every feature">⇱ Collapse all</button>
        <button id="pr-track" class="btn" title="Track a new feature by hand: a name, an optional description, and its PRs">＋ Track feature</button>
        <div class="dd pe-menu" title="Open the CI/CD pipeline explorer (Oded's dashboard) on a view"><button type="button" class="dd-btn"><span class="dd-label">⇢ Pipelines</span><span class="dd-caret">▾</span></button><div class="dd-panel" id="pe-menu"></div></div>
        <button id="pr-scan" class="btn primary" title="Re-probe tracked PRs, sync opted-in Jira tickets assigned to you, retry archived Jira syncs, and retire fully merged features. No model, no tokens.">↻ Scan PRs</button>
        <button id="pr-scan-sel" class="btn" hidden title="Re-probe selected features and sync their opted-in Jira tickets; archived Jira retries may also run">↻ Scan selected PRs</button>
        <span id="pr-scan-note" class="ro-note"></span>
      </div>
    </div>
    <div class="kpis" id="pr-kpis"></div>
    <div class="controls pr-controls">
      <div class="row">
        <div class="grp search-wrap">
          <span class="lbl">Search</span>
          <input id="pr-q" type="search" placeholder="feature, description, repo">
        </div>
        <div class="grp">
          <span class="lbl">Feature status</span>
          <div class="dd" id="dd-pr-feature">
            <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
            <div class="dd-panel" id="pf-feature"></div>
          </div>
        </div>
        <div class="grp">
          <span class="lbl">Priority</span>
          <div class="dd" id="dd-pr-priority">
            <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
            <div class="dd-panel" id="pf-priority"></div>
          </div>
        </div>
        <div class="grp">
          <span class="lbl">PLDM</span>
          <div class="dd" id="dd-pr-pldm">
            <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
            <div class="dd-panel" id="pf-pldm"></div>
          </div>
        </div>
        <div class="grp">
          <span class="lbl">Repository</span>
          <div class="dd" id="dd-pr-repo">
            <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
            <div class="dd-panel" id="pf-repo"></div>
          </div>
        </div>
        <div class="grp">
          <span class="lbl">PR status</span>
          <div class="dd" id="dd-pr-prStatus">
            <button type="button" class="dd-btn"><span class="dd-label">All</span><span class="dd-caret">▾</span></button>
            <div class="dd-panel" id="pf-prStatus"></div>
          </div>
        </div>
      </div>
    </div>
    <div class="count" id="pr-count"></div>
    <table id="pr-feature-tbl">
      <thead>
        <tr>
          <th class="prf-sel" data-col-key="sel"><input type="checkbox" id="pr-sel-all" title="Select all shown features"></th>
          <th style="width:36%" data-col-key="feature">Feature</th>
          <th style="width:10%" data-col-key="priority">Priority</th>
          <th style="width:13%" data-col-key="state">State</th>
          <th style="width:7%" data-col-key="prs">PRs</th>
          <th style="width:9%" data-col-key="added" data-sort-type="date" title="When the feature was first tracked">Added</th>
          <th style="width:10%" data-col-key="changed" data-sort-type="date" title="Newest change: the latest GitHub update of one of its PRs (as of the last scan) or the latest activity note">Changed</th>
          <th style="width:15%" data-col-key="actions">Actions</th>
        </tr>
      </thead>
      <tbody id="pr-body"></tbody>
    </table>
  </div><!-- /sec-prs -->

  <div id="sec-vm" style="display:none;">
    <div class="rpt-head">
      <div>
        <h2>Machines</h2>
        <p class="sub" id="vm-asof"></p>
      </div>
      <div class="slicer">
        <select id="vm-target" data-filter><option value="">All targets</option></select>
        <select id="vm-source" data-filter title="Which runner wrote the job record: mctl delegation, the local fw-flash runner, the local job runner (pilot or ad-hoc), or a job left on a BMC by the retired bmcjob">
          <option value="">All sources</option>
          <option value="delegated">Delegated (mctl)</option>
          <option value="flash">Flash (local runner)</option>
          <option value="pilot-local">Local job (pilot / ad-hoc)</option>
          <option value="pilot-bmc">Legacy bmcjob (BMC)</option>
        </select>
        <label class="chip"><input type="checkbox" id="vm-livefirst" checked> Live on top</label>
        <button id="vm-add" class="btn">+ Add machine</button>
        <button id="vm-console" class="btn" title="Open several machine shells, BMCs and UART consoles at once: Windows Terminal split panes or a browser grid with shared input (broadcast).">&#8862; Console</button>
        <button id="vm-vms" class="btn" title="Query `octl vm list` for the power state, lease and IP of every EC2 instance. Does not touch the targets over ssh.">&#9741; Check VM status</button>
        <button id="vm-sync" class="btn" title="Mirror VM and lab-machine job logs into ~/.mctl/jobs. Each target keeps only the newest log per workspace and overwrites it on the next run, so syncing makes an old log openable later.">&#8595; Sync logs</button>
        <button id="vm-refresh" class="btn primary" title="Refresh job state and logs for every VM and lab-machine target, then re-read EC2 power state. One ssh round trip per machine plus an octl call. No model, no tokens.">&#8635; Refresh status</button>
        <span id="vm-refresh-note" class="ro-note"></span>
      </div>
    </div>
    <div id="vm-machines"></div>
    <div id="vm-now"></div>
    <div class="kpis" id="vm-kpis"></div>
    <table id="vm-tbl">
      <thead><tr>
        <th style="width:8%;">Target</th><th style="width:6%;">Kind</th>
        <th style="width:19%;">Workspace</th><th style="width:17%;">Command</th>
        <th style="width:12%;">Started</th><th style="width:7%;">Duration</th>
        <th style="width:19%;">Status</th><th style="width:12%;">Log</th>
      </tr></thead>
      <tbody id="vm-body"></tbody>
    </table>

  </div><!-- /sec-vm -->

  <div id="sec-raid" style="display:none;">
    <div class="rpt-head">
      <div>
        <h2>RAID log</h2>
        <p class="sub" id="raid-asof"></p>
      </div>
      <div class="slicer">
        <label class="chip"><input type="checkbox" id="raid-showclosed"> Show closed</label>
        <button id="raid-new" class="btn primary">+ New row</button>
      </div>
    </div>
    <div class="kpis" id="raid-kpis"></div>
    <div id="raid-form" class="raid-new" style="display:none;"></div>
    <table id="raid-tbl">
      <thead><tr>
        <th style="width:8%;">ID</th><th style="width:34%;">Title</th>
        <th style="width:9%;">RAG</th><th style="width:7%;">Score</th>
        <th style="width:11%;">Owner</th><th style="width:12%;">Due</th>
        <th style="width:19%;">Status</th>
      </tr></thead>
      <tbody id="raid-body"></tbody>
    </table>
  </div><!-- /sec-raid -->

  <div id="sec-automations" style="display:none;">
    <div class="rpt-head">
      <div>
        <h2>Automations</h2>
        <p class="sub" id="automations-asof"></p>
      </div>
      <div class="slicer">
        <select id="au-kind"><option value="">All kinds</option><option value="ai">AI (Claude via ai-run)</option><option value="shell">Shell</option></select>
        <label class="chip"><input type="checkbox" id="au-enabled-only"> Enabled only</label>
        <button id="au-new" class="btn primary">+ New automation</button>
        <button id="au-refresh" class="btn" title="Re-read definitions and run states. Starts nothing.">&#8635; Refresh</button>
        <span id="au-note" class="ro-note"></span>
      </div>
    </div>
    <div class="kpis" id="au-kpis"></div>
    <table id="au-tbl">
      <thead><tr>
        <th style="width:24%;">Name</th><th style="width:6%;">Kind</th>
        <th style="width:13%;">Schedule</th><th style="width:13%;">Next run</th>
        <th style="width:16%;">Last run</th><th style="width:28%;">Actions</th>
      </tr></thead>
      <tbody id="au-body"></tbody>
    </table>
    <h3 class="au-h3">Runs</h3>
    <table id="au-runs-tbl">
      <thead><tr>
        <th style="width:24%;">Automation</th><th style="width:8%;">Trigger</th>
        <th style="width:15%;">Started</th><th style="width:9%;">Duration</th>
        <th style="width:14%;">Status</th><th style="width:30%;">Output</th>
      </tr></thead>
      <tbody id="au-runs-body"></tbody>
    </table>
  </div><!-- /sec-automations -->

  <div id="sec-team" style="display:none;">
    <div id="team-root"></div>
  </div>

  <div id="sec-settings" style="display:none;">
    <div class="rpt-head">
      <div>
        <h2>Settings</h2>
        <p class="sub">Portal settings are saved on the server and journaled; browser preferences stay in this browser only.</p>
      </div>
    </div>
    <div class="ov-canvas">
      <div class="tile t7" style="--tk:#118DFF;"><h3>Daily routine</h3>
        <p class="cap">Portal setting · applies to the maintenance timer and <code>routine.py</code>.</p>
        <div id="set-routine"></div></div>
      <div class="tile t5" style="--tk:#6B007B;"><h3>Routine status</h3>
        <p class="cap">Live from systemd and the latest morning brief.</p>
        <div id="set-status"></div></div>
      <div class="tile t12" style="--tk:#12239E;"><h3>AI, machines &amp; notifications</h3>
        <p class="cap">Portal setting · AI runs (Copilot CLI), browser terminals, the live ssh status link and pop-up notifications.</p>
        <div id="set-groups"></div></div>
      <div class="tile t12" style="--tk:#E66C37;"><h3>Display &amp; live behaviour</h3>
        <p class="cap">Browser preference · saved instantly in this browser.</p>
        <div id="set-prefs"></div></div>
    </div>
  </div>
</div><!-- /wrap -->
</div><!-- /portal-main -->
</div><!-- /portal-shell -->

<script>window.__PORTAL__ = __BOOTDATA__;</script>
__SCRIPTS__
</body>
</html>
"""
