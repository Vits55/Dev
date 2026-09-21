(() => {
  const socket = (typeof io === "function")
    ? io({ reconnection: true, timeout: 2500, autoConnect: true })
    : { on() {}, emit() {}, connected: false };
  const state = {
    me: "",
    projects: [],
    settings: { weights: { mustHave: 60, niceToHave: 25, experience: 15 } },
    currentId: null,
    project: null,
    selectedId: null,
    compare: new Set(),
    presence: { count: 1, desks: [] },
    ticker: [],
    view: "desk",
    flashed: new Set(), chat: [], tab: "score", rec: "maybe", mode: "live",
    filter: "all",
    mobPane: "stage",
    renderTimer: null,
    ingestProgress: null,
    briefOpen: true,
    workflow: "brief",
  };

  const WORKFLOW = [
    { id: "brief", n: 1, short: "Brief", label: "JD + good hires" },
    { id: "rank", n: 2, short: "Rank", label: "AI rank inbound" },
    { id: "rediscover", n: 3, short: "Rediscover", label: "Past pile / silver" },
    { id: "outreach", n: 4, short: "Outreach", label: "Personalized outreach" },
    { id: "prescreen", n: 5, short: "Pre-screen", label: "AI pre-screen" },
    { id: "interview", n: 6, short: "Interview", label: "Human + AI notes" },
    { id: "scorecard", n: 7, short: "Scorecard", label: "Scorecard debrief" },
  ];


  const $ = (id) => document.getElementById(id);

  // Permanent offline / static-host mode.
  // Force with ?offline=1 (or ?offline), localStorage siq_force_offline=1,
  // or auto when /api/health is unreachable (GitHub Pages, npx serve, etc.).
  const params = new URLSearchParams(location.search);
  let forceOffline = params.has("offline") && params.get("offline") !== "0";
  try {
    if (localStorage.getItem("siq_force_offline") === "1") forceOffline = true;
  } catch (_) {}
  // This static package always prefers on-device; live socket is optional.
  const STATIC_OFFLINE_BUILD = true;
  if (STATIC_OFFLINE_BUILD) forceOffline = true;
  try { if (forceOffline) localStorage.setItem("siq_force_offline", "1"); } catch (_) {}


  const HIST_KEY = "siq_history";
  const DIM_KEYS = ["skills", "tenure", "projects", "production", "architecture", "scale", "reliability", "impact"];

  function uiStatus(c) {
    if (!c || c.score == null || c.status === "screen") return { key: "scoring", label: "scoring", cls: "scoring" };
    if (c.status === "interview") return { key: "advance", label: "Advance", cls: "advance" };
    if (c.status === "hold") return { key: "maybe", label: "Maybe", cls: "maybe" };
    if (c.status === "reject") return { key: "pass", label: "Pass", cls: "pass" };
    return { key: "scoring", label: "scoring", cls: "scoring" };
  }
  function verdictUi(v) {
    if (v === "advance") return { label: "Advance", cls: "advance" };
    if (v === "maybe") return { label: "Maybe", cls: "maybe" };
    if (v === "pass") return { label: "Pass", cls: "pass" };
    return { label: "scoring", cls: "scoring" };
  }
  function readHistory() {
    try { return JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); } catch { return []; }
  }
  function writeHistory(list) {
    localStorage.setItem(HIST_KEY, JSON.stringify((list || []).slice(0, 30)));
  }
  function historyVerdicts(project) {
    const vs = { advance: 0, maybe: 0, pass: 0 };
    for (const c of project.candidates || []) {
      if (c.verdict === "advance") vs.advance += 1;
      else if (c.verdict === "maybe") vs.maybe += 1;
      else if (c.verdict === "pass") vs.pass += 1;
    }
    return vs;
  }
  function upsertHistory(project) {
    if (!project || !project.id) return;
    const scored = (project.candidates || []).filter((c) => c.score != null);
    const row = {
      id: project.id,
      name: project.name,
      ts: Date.now(),
      count: (project.candidates || []).length,
      scored: scored.length,
      topScore: scored.reduce((m, c) => Math.max(m, c.score || 0), 0),
      verdicts: historyVerdicts(project),
      missing: false,
    };
    const list = readHistory().filter((x) => x.id !== project.id);
    list.unshift(row);
    writeHistory(list);
    renderHistory();
  }
  function markHistoryMissing(id) {
    const list = readHistory();
    const row = list.find((x) => x.id === id);
    if (row) { row.missing = true; writeHistory(list); }
    renderHistory();
  }
  function screeningComplete(project) {
    if (!project) return false;
    if (project.screening && project.screening.status === "done") return true;
    const all = project.candidates || [];
    return all.length > 0 && all.every((c) => c.score != null);
  }
  function renderHistory() {
    const el = $("history-list");
    if (!el) return;
    const list = readHistory();
    if (!list.length) {
      el.innerHTML = `<div class="meta">No earlier screens yet.</div>`;
      return;
    }
    el.innerHTML = list.map((h) => {
      const active = h.id === state.currentId ? " active" : "";
      const miss = h.missing ? " missing" : "";
      const v = h.verdicts || {};
      const meta = h.missing
        ? "missing on server"
        : `${h.scored || 0}/${h.count || 0} · top ${h.topScore || "—"} · A${v.advance || 0} M${v.maybe || 0} P${v.pass || 0}`;
      return `<button class="hist-item${active}${miss}" data-id="${h.id}">
        <div class="n">${esc(h.name || "Desk")}</div>
        <div class="m">${esc(meta)}</div>
      </button>`;
    }).join("");
    el.querySelectorAll(".hist-item").forEach((btn) => {
      btn.onclick = () => openProject(btn.dataset.id);
    });
  }
  function askAnalyst(question) {
    const p = state.project;
    if (!p || !question) return;
    state.chat.push({ role: "me", text: question });
    socket.emit("assistant:ask", { projectId: p.id, question, candidateId: state.selectedId });
    renderDetail();
  }
  function copyText(text) {
    const t = String(text || "");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).catch(() => {});
    }
  }
  function evidenceHtml(evidence) {
    if (!evidence || !evidence.length) return '<span class="chip unknown">not scored yet</span>';
    return `<div class="ev-stack">${evidence.map((e) => {
      const st = e.status === "unknown" ? "unknown" : (e.hit ? "hit" : "miss");
      const tag = e.kind === "must" ? "MUST" : "NICE";
      const lab = e.kind === "nice" ? (e.hit ? "hit" : "unknown") : (e.hit ? "hit" : "miss");
      const quote = e.hit && e.snippet ? `<div class="quote" title="${esc(e.snippet)}">“${esc(e.snippet)}”</div>` : "";
      return `<div class="ev-item"><span class="chip ${st}">${tag} · ${esc(e.keyword)} · ${lab}</span>${quote}</div>`;
    }).join("")}</div>`;
  }
  function dimGrid(dims) {
    if (!dims) return '<div class="meta">unscored</div>';
    return `<div class="dim-grid">${DIM_KEYS.map((k) => {
      const d = dims[k] || { score: 0, note: "unknown — not in resume" };
      return `<div class="dim-cell"><div class="dim-k">${k}</div><div class="dim-s ${scoreClass(d.score)}">${d.score}</div><div class="dim-n">${esc(d.note)}</div></div>`;
    }).join("")}</div>`;
  }
  function clientMemo(p) {
    const scored = (p.candidates || []).filter((c) => c.score != null).sort((a, b) => (a.rank || 999) - (b.rank || 999));
    const adv = scored.filter((c) => c.verdict === "advance");
    const maybe = scored.filter((c) => c.verdict === "maybe");
    const pass = scored.filter((c) => c.verdict === "pass");
    const lines = [];
    lines.push("# Hiring-manager memo — " + (p.name || "Desk"));
    lines.push("");
    lines.push("Role: " + (p.role || p.name || ""));
    if (p.company) lines.push("Company: " + p.company);
    lines.push("Screened: " + scored.length + " of " + (p.candidates || []).length);
    lines.push("");
    lines.push("This memo uses resume text and extracted evidence only. Missing stays unknown.");
    lines.push("");
    lines.push("## Recommended Advance");
    if (!adv.length) lines.push("None met the Advance bar (score ≥ 75 with no must-have misses).");
    else adv.forEach((c) => {
      lines.push("- " + c.name + " — " + c.score + " (rank " + c.rank + "). " + ((c.why || []).slice(0, 3).join(" ")) + " Gaps: " + ((c.gaps || []).join(", ") || "none") + ".");
    });
    lines.push("");
    lines.push("## Maybe — verify before advancing");
    if (!maybe.length) lines.push("None.");
    else maybe.forEach((c) => {
      lines.push("- " + c.name + " — " + c.score + ". Verify: " + ((c.gaps || []).join(", ") || "none") + ".");
    });
    lines.push("");
    lines.push("## Pass");
    if (!pass.length) lines.push("None.");
    else pass.forEach((c) => {
      lines.push("- " + c.name + " — " + c.score + ". Knockout: " + (c.knockout || "Score below floor") + ".");
    });
    lines.push("");
    return lines.join("\n");
  }
  function rubricChipsHtml(p) {
    const ver = p.rubricVersion || 1;
    const learned = p.rubricLearned || [];
    const latest = learned[0];
    const chips = (latest && latest.chips) || [];
    const anti = p.antiRequirements || [];
    let html = `<div class="rubric-row">
      <span class="rubric-pill">Rubric v${ver}</span>
      ${(p.mustHaves || []).slice(0, 8).map((m) => `<span class="chip hit">must · ${esc(m)}</span>`).join("")}
      ${(p.niceToHaves || []).slice(0, 6).map((m) => `<span class="chip unknown">nice · ${esc(m)}</span>`).join("")}
      ${anti.slice(0, 4).map((m) => `<span class="chip miss">anti · ${esc(m)}</span>`).join("")}
    </div>`;
    if (chips.length) {
      html += `<div class="learned-row"><span class="meta">Learned from feedback</span>
        ${chips.slice(0, 8).map((c) => `<span class="learn-chip ${esc(c.kind || "")}">${esc(c.label)}</span>`).join("")}
      </div>`;
    }
    return html;
  }


  function workflowBarHtml() {
    const cur = state.workflow || "brief";
    const idx = WORKFLOW.findIndex((w) => w.id === cur);
    return `<nav class="workflow-bar" aria-label="Hiring workflow">
      ${WORKFLOW.map((w, i) => {
        const cls = [
          "wf-step",
          w.id === cur ? "on" : "",
          i < idx ? "done" : "",
        ].filter(Boolean).join(" ");
        return `<button type="button" class="${cls}" data-wf="${w.id}" title="${esc(w.label)}">
          <span class="wf-n">${w.n}</span>
          <span class="wf-t"><b>${esc(w.short)}</b><i>${esc(w.label)}</i></span>
        </button>`;
      }).join('<span class="wf-sep" aria-hidden="true"></span>')}
    </nav>`;
  }

  function ensureGoodHires(p) {
    if (!p.goodHires) p.goodHires = [];
    return p.goodHires;
  }

  function ensurePreScreen(c) {
    if (!c.preScreen) c.preScreen = { items: [], status: "pending", notes: "" };
    return c.preScreen;
  }

  function buildPreScreenItems(p, c) {
    const items = [];
    const must = p.mustHaves || [];
    const gaps = c.gaps || [];
    const evidence = c.evidence || [];
    for (const m of must.slice(0, 8)) {
      const ev = evidence.find((e) => e.kind === "must" && String(e.keyword).toLowerCase() === String(m).toLowerCase());
      const miss = ev ? !ev.hit : gaps.some((g) => String(g).toLowerCase().includes(String(m).toLowerCase()));
      items.push({
        id: "must:" + m,
        q: "Confirm must-have: " + m + (miss ? " (gap on resume — probe)" : " (claimed — verify)"),
        kind: "must",
        suggested: miss ? "fail" : "pass",
        result: null,
      });
    }
    for (const g of gaps.slice(0, 4)) {
      if (items.some((it) => it.q.toLowerCase().includes(String(g).toLowerCase()))) continue;
      items.push({
        id: "gap:" + g,
        q: "Pre-screen knockout: " + g + "?",
        kind: "gap",
        suggested: "fail",
        result: null,
      });
    }
    if (!items.length) {
      items.push({ id: "gen:fit", q: "Overall role fit for a first conversation?", kind: "fit", suggested: "pass", result: null });
    }
    return items;
  }

  async function saveProjectPatch(p, patch) {
    Object.assign(p, patch);
    try {
      await api("/api/projects/" + p.id, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    } catch (err) {
      console.warn(err);
    }
    // Persist full project into IndexedDB when offline shim is present
    if (window.SIQOffline && window.SIQOffline.loadBundle) {
      try {
        const bundle = await window.SIQOffline.loadBundle();
        const i = bundle.projects.findIndex((x) => x.id === p.id);
        if (i >= 0) {
          bundle.projects[i] = p;
          const d = await new Promise((resolve, reject) => {
            const req = indexedDB.open("siq-live", 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          await new Promise((resolve, reject) => {
            const q = d.transaction("kv", "readwrite").objectStore("kv").put(bundle, "bundle");
            q.onsuccess = () => resolve();
            q.onerror = () => reject(q.error);
          });
        }
      } catch (e) { console.warn(e); }
    }
    applyProjectUpdate(p);
  }

  function bindWorkflowBar() {
    stageEl.querySelectorAll(".wf-step").forEach((btn) => {
      btn.onclick = () => {
        state.workflow = btn.dataset.wf;
        if (state.workflow === "brief") state.briefOpen = true;
        if (state.workflow === "interview" || state.workflow === "scorecard") {
          /* keep selection */
        }
        renderStage();
        renderDetail();
      };
    });
  }

  function briefPanelHtml(p) {
    const feed = p.jdFeed || [];
    const loop = p.interviewLoop || [];
    const open = state.briefOpen !== false;
    return `<section class="brief-panel ${open ? "open" : "collapsed"}" id="brief-panel">
      <div class="brief-head">
        <div>
          <strong>JD / Brief</strong>
          <span class="meta"> · ${esc(p.role || p.name)} · ${(p.candidates || []).length} resumes</span>
        </div>
        <button type="button" class="btn tiny" id="toggle-brief">${open ? "Collapse" : "Expand"} brief</button>
      </div>
      ${open ? `
      ${rubricChipsHtml(p)}
      <div class="brief-grid">
        <div class="hm-box">
          <div class="section-label">Good-hire examples (calibrate)</div>
          <p class="hint">Attach 1–3 profiles or notes of people you’d happily hire for this JD. Used to bias must/nice signals offline.</p>
          <textarea id="gh-notes" placeholder="Paste a strong profile, LinkedIn blurb, or what “good” looks like…">${esc(((p.goodHires||[])[0]&&(p.goodHires[0].notes))||"")}</textarea>
          <div class="hm-fields">
            <input id="gh-name" placeholder="Example name (optional)" value="${esc(((p.goodHires||[])[0]&&(p.goodHires[0].name))||"")}" />
            <input id="gh-name2" placeholder="Example 2 name" value="${esc(((p.goodHires||[])[1]&&(p.goodHires[1].name))||"")}" />
            <input id="gh-notes2" placeholder="Example 2 notes / traits" value="${esc(((p.goodHires||[])[1]&&(p.goodHires[1].notes))||"")}" />
            <input id="gh-notes3" placeholder="Example 3 notes / traits" value="${esc(((p.goodHires||[])[2]&&(p.goodHires[2].notes))||"")}" />
          </div>
          <button class="btn tiny" id="gh-save" type="button">Save good-hire examples</button>
          <div class="section-label" style="margin-top:14px">Hiring manager feedback</div>
          <p class="hint">Paste notes. Add must-haves, kill nice-to-haves, set bars. Parses anti-requirements and weight shifts, then full re-rank.</p>
          <textarea id="hm-note" placeholder="e.g. Must-haves: Kafka, ownership. No agencies. Systems design > leetcode. Must be in IST."></textarea>
          <div class="hm-fields">
            <input id="hm-must" placeholder="Add must-haves (comma-separated)" />
            <input id="hm-nice" placeholder="Add nice-to-haves" />
            <input id="hm-kill" placeholder="Kill nice-to-haves" />
            <input id="hm-anti" placeholder="Anti-requirements (no agencies, …)" />
          </div>
          <label class="hint"><input type="checkbox" id="hm-screen" checked /> Rescreen whole pile (rubric bump)</label>
          <button class="btn primary" id="hm-go">Apply HM feedback</button>
          <div class="jd-notes">${(feed.slice(0, 4).map((n) => `<div class="jd-note"><span>${esc(n.author || "HM")}</span>${esc(String(n.note || "").slice(0, 180))}</div>`).join("")) || '<div class="meta">No HM notes yet.</div>'}</div>
        </div>
        <div class="loop-box">
          <div class="section-label">Interview loop</div>
          <p class="hint">Per-candidate hire/maybe/no + notes land here and teach the brief for everyone.</p>
          ${(loop.length ? loop.slice(0, 5).map((n) => `<div class="iv-item"><strong>${esc(n.candidateName || "")}</strong> · ${esc(n.recommendation || "")} · ${ago(n.ts)}<div>${esc(String(n.notes || "").slice(0, 140))}</div></div>`).join("") : '<div class="meta">No interview notes yet — open a candidate → Interview tab.</div>')}
        </div>
      </div>` : rubricChipsHtml(p)}
    </section>`;
  }

  function jdLiveHtml(p) { return ""; }
  function interviewLoopHtml(p) { return ""; }

  const projectListEl = $("project-list");
  const stageEl = $("stage");
  const detailEl = $("detail");
  const tickerEl = $("ticker");
  const modalEl = $("modal");
  const modalBody = $("modal-body");
  const modalTitle = $("modal-title");

  const storedName = localStorage.getItem("siq_name") || "Vits";
  socket.on("connect", () => {
    if (forceOffline) { try { socket.disconnect(); } catch (_) {} return; }
    socket.emit("identify", storedName);
    setMode("live");
  });
  socket.on("connect_error", () => setMode("device"));
  socket.on("disconnect", () => setMode("device"));
  window.addEventListener("offline", () => setMode("device"));
  window.addEventListener("online", () => { if (!forceOffline && socket.connected) setMode("live"); });
  if (forceOffline) {
    setMode("device");
    try { socket.disconnect(); } catch (_) {}
  }
  if (window.SIQOffline) {
    window.SIQOffline.on("project", applyProjectUpdate);
    window.SIQOffline.on("list", (list) => { state.projects = list; renderProjectList(); });
    window.SIQOffline.on("activity", (item) => {
      state.ticker.unshift(item);
      state.ticker = state.ticker.slice(0, 12);
      renderTicker();
    });
    window.SIQOffline.on("settings", (s) => { state.settings = s; });
  }
  socket.on("hello", (msg) => {
    state.me = msg.label;
    if (msg.settings) state.settings = msg.settings;
    $("me-label").textContent = state.me;
  });
  socket.on("assistant:answer", (msg) => {
    state.chat.push({ role: "bot", text: msg.answer });
    if (state.view === "desk") renderDetail();
  });
  socket.on("presence", (p) => {
    state.presence = p;
    const n = p.count || 0;
    $("presence-count").textContent = n + (n === 1 ? " desk" : " desks");
  });
  socket.on("activity", (item) => {
    state.ticker.unshift(item);
    state.ticker = state.ticker.slice(0, 12);
    renderTicker();
    if (state.project && item.projectId === state.project.id) {
      state.project.activity = [item, ...(state.project.activity || [])].slice(0, 80);
      if (state.view === "desk") renderDetail();
    }
  });
  function scheduleProjectRender(project) {
    state.project = project;
    if (state.renderTimer) return;
    const n = (project.candidates || []).length;
    const wait = n > 200 ? 450 : n > 80 ? 220 : n > 30 ? 120 : 40;
    state.renderTimer = setTimeout(() => {
      state.renderTimer = null;
      if (state.currentId === project.id) {
        renderStage();
        renderDetail();
      }
    }, wait);
  }
  socket.on("project:update", (project) => {
    if (!project) return;
    const prev = state.project && state.project.id === project.id ? state.project : null;
    if (prev) {
      for (const c of project.candidates) {
        const old = prev.candidates.find((x) => x.id === c.id);
        if (c.score != null && (!old || old.score !== c.score)) state.flashed.add(c.id);
      }
    }
    upsertList(project);
    if (state.currentId === project.id) scheduleProjectRender(project);
    if (screeningComplete(project)) upsertHistory(project);
  });
  socket.on("projects:list", (list) => {
    state.projects = list;
    renderProjectList();
  });
  socket.on("settings", (s) => { state.settings = s; });

  function upsertList(project) {
    const scored = project.candidates.filter((c) => c.score != null).length;
    const summary = {
      id: project.id, name: project.name, role: project.role, company: project.company,
      createdAt: project.createdAt, count: project.candidates.length, scored,
      screening: project.screening,
      topScore: project.candidates.reduce((m, c) => Math.max(m, c.score == null ? 0 : c.score), 0),
    };
    const i = state.projects.findIndex((p) => p.id === project.id);
    if (i >= 0) state.projects[i] = summary;
    else state.projects.unshift(summary);
    renderProjectList();
  }

  function setMode(mode) {
    if (forceOffline) mode = "device";
    state.mode = mode;
    const el = $("mode-pill");
    if (!el) return;
    el.textContent = mode === "device" ? "on-device" : "live";
    el.classList.toggle("device", mode === "device");
  }
  function preferDevice() {
    return forceOffline || !navigator.onLine;
  }
  async function probeApi() {
    if (forceOffline) return false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch("api/health", { signal: ctrl.signal, cache: "no-store" });
      clearTimeout(t);
      if (!res.ok) return false;
      const ct = res.headers.get("content-type") || "";
      if (!ct.includes("application/json")) return false;
      const data = await res.json();
      return !!(data && data.ok);
    } catch {
      return false;
    }
  }
  function applyProjectUpdate(project) {
    if (!project) return;
    const prev = state.project && state.project.id === project.id ? state.project : null;
    if (prev) {
      for (const c of project.candidates || []) {
        const old = prev.candidates.find((x) => x.id === c.id);
        if (c.score != null && (!old || old.score !== c.score)) state.flashed.add(c.id);
      }
    }
    upsertList(project);
    if (state.currentId === project.id) {
      state.project = project;
      renderStage();
      renderDetail();
    }
  }
  function apiPath(path) {
    // Relative so GitHub Pages / subfolder / static hosts work
    if (path.startsWith("/api/")) return path.slice(1);
    if (path.startsWith("api/")) return path;
    return path.replace(/^\//, "");
  }

  async function api(path, opts) {
    const goLocal = async () => {
      setMode("device");
      if (!window.SIQOffline) throw new Error("On-device engine missing");
      return window.SIQOffline.api(path.startsWith("/") ? path : "/" + path, opts || {});
    };
    if (forceOffline || !navigator.onLine) return goLocal();
    try {
      const res = await fetch(apiPath(path), { headers: { "Content-Type": "application/json" }, ...opts });
      const ct = res.headers.get("content-type") || "";
      // Static hosts often return 404 HTML for /api — treat as offline
      if (!res.ok || !ct.includes("application/json") && !ct.includes("text/plain") && path.includes("/export")) {
        if (!res.ok) {
          if (window.SIQOffline) return goLocal();
          throw new Error(await res.text());
        }
      }
      if (!res.ok) {
        if (res.status >= 400 && window.SIQOffline) return goLocal();
        throw new Error(await res.text());
      }
      if (!ct.includes("application/json") && path.includes("/api/")) {
        if (window.SIQOffline) return goLocal();
      }
      setMode("live");
      if (ct.includes("application/json")) return res.json();
      return res.text();
    } catch (err) {
      if (window.SIQOffline) return goLocal();
      throw err;
    }
  }

  async function loadProjects() {
    if (!forceOffline) {
      const alive = await probeApi();
      if (!alive) {
        forceOffline = true;
        try { localStorage.setItem("siq_force_offline", "1"); } catch (_) {}
        setMode("device");
      }
    } else {
      setMode("device");
    }
    const data = await api("/api/projects");
    state.projects = data.projects || [];
    if (data.settings) state.settings = data.settings;
    renderProjectList();
    if (!forceOffline && navigator.onLine && window.SIQOffline) {
      const full = [];
      for (const row of state.projects.slice(0, 12)) {
        try {
          const p = await fetch(apiPath("/api/projects/" + row.id)).then((r) => {
            const ct = r.headers.get("content-type") || "";
            return (r.ok && ct.includes("json")) ? r.json() : null;
          });
          if (p && p.candidates) full.push(p);
        } catch { /* keep going */ }
      }
      if (full.length) window.SIQOffline.rememberFromServer(full, state.settings).catch(() => {});
    }
    const first = state.projects[0];
    if (first) openProject(first.id);
  }

  async function openProject(id) {
    state.currentId = id;
    state.selectedId = null;
    state.compare = new Set();
    state.view = "desk";
    socket.emit("join:project", id);
    try {
      const p = await api("/api/projects/" + id);
      state.project = p;
      upsertHistory(p);
      renderProjectList();
      renderHistory();
      renderStage();
      renderDetail();
    } catch (err) {
      markHistoryMissing(id);
      renderProjectList();
      renderHistory();
      state.project = null;
      stageEl.innerHTML = `<div class="empty">That desk is missing on the server. The history row stays on this device.</div>`;
      detailEl.innerHTML = "";
    }
  }

  function renderTicker() {
    tickerEl.innerHTML = state.ticker.map((t) => `<span>${esc(t.text)} · ${ago(t.ts)}</span>`).join("");
  }

  function renderProjectList() {
    projectListEl.innerHTML = state.projects.map((p) => {
      const active = p.id === state.currentId ? " active" : "";
      const prog = p.screening && p.screening.status === "running"
        ? `${p.screening.progress}/${p.screening.total} live`
        : `${p.scored || 0}/${p.count || 0}`;
      return `<button class="proj-item${active}" data-id="${p.id}">
        <div class="n">${esc(p.name)}</div>
        <div class="m">${esc(prog)}</div>
      </button>`;
    }).join("");
    projectListEl.querySelectorAll(".proj-item").forEach((btn) => {
      btn.onclick = () => openProject(btn.dataset.id);
    });
    renderHistory();
  }

  function scoreClass(s) {
    if (s == null) return "score-wait";
    if (s >= 80) return "score-hi";
    if (s >= 55) return "score-mid";
    return "score-lo";
  }

  function ranked(project) {
    return [...project.candidates].sort((a, b) => {
      if (a.score == null && b.score == null) return a.name.localeCompare(b.name);
      if (a.score == null) return 1;
      if (b.score == null) return -1;
      return a.rank - b.rank;
    });
  }

  function renderStage() {
    const p = state.project;
    if (!p) { stageEl.innerHTML = `<div class="empty">Open a desk to begin.</div>`; return; }
    if (state.view === "settings") return renderSettings();
    if (state.view === "reports") return renderReports();
    if (state.view === "compare") return renderCompare();

    const wf = state.workflow || "brief";
    if (wf === "brief") return renderWorkflowBrief(p);
    if (wf === "rank") return renderWorkflowRank(p);
    if (wf === "rediscover") return renderWorkflowRediscover(p);
    if (wf === "outreach") return renderWorkflowOutreach(p);
    if (wf === "prescreen") return renderWorkflowPrescreen(p);
    if (wf === "interview") return renderWorkflowInterview(p);
    if (wf === "scorecard") return renderWorkflowScorecard(p);
    return renderWorkflowRank(p);
  }

  function deskHeadHtml(p, extraActions) {
    const all = p.candidates || [];
    const sc = p.screening || { progress: 0, total: all.length, status: "idle" };
    return `<div class="desk-head">
      <div>
        <h1>${esc(p.name)}</h1>
        <div class="meta">${esc(p.company || "Desk")} · ${all.length} resumes · ${sc.status}${p.createdAt ? " · " + fmtDate(p.createdAt) : ""} · rubric v${p.rubricVersion || 1}</div>
      </div>
      <div class="head-actions">
        ${extraActions || ""}
        <button class="btn tiny" id="act-paste">Paste / edit JD</button>
        <button class="btn tiny primary" id="act-add">Add resumes (bulk)</button>
        <button class="btn tiny" id="act-screen">Rescreen</button>
        <button class="btn tiny" id="act-compare">Compare (${state.compare.size})</button>
        <button class="btn tiny" id="act-export-json">Export JSON</button>
        <button class="btn tiny" id="act-export-text">Export text</button>
      </div>
    </div>`;
  }

  function bindDeskHeadActions(p) {
    if ($("act-screen")) $("act-screen").onclick = () => api("/api/projects/" + p.id + "/screen", { method: "POST", body: "{}" });
    if ($("act-add")) $("act-add").onclick = openAddResumes;
    if ($("act-compare")) $("act-compare").onclick = () => {
      if (state.compare.size < 2) { alert("Select 2–3 candidates with the checkboxes."); return; }
      state.view = "compare";
      renderStage();
      renderDetail();
    };
    if ($("act-export-json")) $("act-export-json").onclick = () => exportShortlist("json");
    if ($("act-export-text")) $("act-export-text").onclick = () => exportShortlist("text");
    if ($("act-paste")) $("act-paste").onclick = () => openPasteJob();
  }

  function bindBriefHandlers(p) {
    const tog = $("toggle-brief");
    if (tog) tog.onclick = () => { state.briefOpen = !state.briefOpen; renderStage(); };
    const hmGo = $("hm-go");
    if (hmGo) hmGo.onclick = async () => {
      const note = ($("hm-note") && $("hm-note").value.trim()) || "";
      const must = $("hm-must") ? $("hm-must").value : "";
      const nice = $("hm-nice") ? $("hm-nice").value : "";
      const kill = $("hm-kill") ? $("hm-kill").value : "";
      const anti = $("hm-anti") ? $("hm-anti").value : "";
      if (!note && !must && !nice && !kill && !anti) { alert("Paste HM notes or adjust must/nice/anti fields."); return; }
      hmGo.disabled = true;
      hmGo.textContent = "Applying…";
      try {
        const split = (v) => String(v || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        await api("/api/projects/" + p.id + "/jd-feed", {
          method: "POST",
          body: JSON.stringify({
            note,
            author: state.me || "Hiring manager",
            mustHaves: split(must),
            niceToHaves: split(nice),
            killNiceToHaves: split(kill),
            antiRequirements: split(anti),
            rescreen: $("hm-screen") ? $("hm-screen").checked : true,
          }),
        });
      } catch (err) {
        alert(err.message || "Could not apply HM feedback");
        hmGo.disabled = false;
        hmGo.textContent = "Apply HM feedback";
      }
    };
    const ghSave = $("gh-save");
    if (ghSave) ghSave.onclick = async () => {
      const hires = [];
      const n1 = ($("gh-notes") && $("gh-notes").value.trim()) || "";
      const name1 = ($("gh-name") && $("gh-name").value.trim()) || "Good hire 1";
      if (n1) hires.push({ id: "gh1", name: name1, notes: n1 });
      const n2 = ($("gh-notes2") && $("gh-notes2").value.trim()) || "";
      const name2 = ($("gh-name2") && $("gh-name2").value.trim()) || "Good hire 2";
      if (n2) hires.push({ id: "gh2", name: name2, notes: n2 });
      const n3 = ($("gh-notes3") && $("gh-notes3").value.trim()) || "";
      if (n3) hires.push({ id: "gh3", name: "Good hire 3", notes: n3 });
      p.goodHires = hires;
      // Calibrate: pull tokens from examples into nice-to-haves / soft must hints
      const blob = hires.map((h) => h.notes).join("\n");
      const tokens = Array.from(new Set(
        (blob.match(/\b[A-Za-z][A-Za-z0-9+.#]{2,}\b/g) || [])
          .map((t) => t.trim())
          .filter((t) => t.length >= 3 && t.length <= 24)
      )).slice(0, 12);
      const E = window.SIQ;
      if (E && tokens.length) {
        p.niceToHaves = E.mergeUnique(p.niceToHaves || [], tokens.slice(0, 6));
        p.rubricLearned = p.rubricLearned || [];
        p.rubricLearned.unshift({
          ts: new Date().toISOString(),
          source: "good-hire",
          chips: hires.map((h) => ({ kind: "example", label: h.name })),
        });
      }
      await saveProjectPatch(p, { goodHires: hires, niceToHaves: p.niceToHaves, rubricLearned: p.rubricLearned });
      ghSave.textContent = "Saved · calibrated";
      setTimeout(() => { ghSave.textContent = "Save good-hire examples"; }, 1600);
    };
  }

  function renderWorkflowBrief(p) {
    state.briefOpen = true;
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 1 — Brief.</strong> Paste the JD, then attach 1–3 “good hire” examples so scoring knows what excellence looks like. HM feedback still re-ranks later.</div>
      ${briefPanelHtml(p)}
      <div class="jd-preview">
        <div class="section-label">Current JD</div>
        <pre class="jd-block">${esc(p.jd || "(no JD yet — Paste / edit JD)")}</pre>
      </div>
      <div class="wf-nav">
        <button class="btn primary" id="wf-next">Continue → AI rank inbound</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    bindBriefHandlers(p);
    $("wf-next").onclick = () => { state.workflow = "rank"; renderStage(); };
  }

  function candidateBoardHtml(p, { candidates, emptyMsg } = {}) {
    const all = candidates || ranked(p);
    const filter = state.filter || "all";
    const filtered = all.filter((c) => {
      if (filter === "all") return true;
      const v = c.verdict || (c.score == null ? "scoring" : "maybe");
      if (filter === "advance") return v === "advance" || c.status === "interview";
      if (filter === "maybe") return v === "maybe" || c.status === "hold";
      if (filter === "pass") return v === "pass" || c.status === "reject";
      if (filter === "scoring") return c.score == null;
      return true;
    });
    const MAX_ROWS = 150;
    const rows = filtered.slice(0, MAX_ROWS);
    const truncated = filtered.length > MAX_ROWS;
    const sc = p.screening || { progress: 0, total: (p.candidates || []).length, status: "idle" };
    const pct = sc.total ? Math.round((sc.progress / sc.total) * 100) : 0;
    const counts = {
      all: all.length,
      advance: all.filter((c) => c.verdict === "advance").length,
      maybe: all.filter((c) => c.verdict === "maybe").length,
      pass: all.filter((c) => c.verdict === "pass").length,
      scoring: all.filter((c) => c.score == null).length,
    };
    const filtBtn = (id, label, n) =>
      `<button type="button" class="filt ${filter === id ? "on" : ""}" data-filt="${id}">${label} <b>${n}</b></button>`;
    if (!all.length) {
      return `<div class="empty soft">${esc(emptyMsg || "No candidates yet.")}</div>`;
    }
    return `
      <div class="progress-wrap">
        <div class="progress-bar"><i style="width:${pct}%"></i></div>
        <div class="progress-label">${sc.status === "running" ? "Scoring on-device" : "Screening"} · ${sc.progress}/${sc.total}${state.ingestProgress ? " · upload " + state.ingestProgress : ""}</div>
      </div>
      <div class="filt-row">
        ${filtBtn("all", "All", counts.all)}
        ${filtBtn("advance", "Advance", counts.advance)}
        ${filtBtn("maybe", "Maybe", counts.maybe)}
        ${filtBtn("pass", "Pass", counts.pass)}
        ${filtBtn("scoring", "Scoring", counts.scoring)}
      </div>
      <div class="board-wrap">
      <table class="board">
        <thead>
          <tr>
            <th></th><th>Rank</th><th>Candidate</th><th>Score</th><th>Must-haves</th><th>Evidence</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((c) => {
            const flash = state.flashed.has(c.id) ? " just-scored" : "";
            const sel = c.id === state.selectedId ? " selected" : "";
            const checked = state.compare.has(c.id) ? "checked" : "";
            const must = (c.evidence || []).filter((e) => e.kind === "must");
            const st = uiStatus(c);
            const ko = st.key === "pass" && c.knockout ? `<div class="knockout-mini">${esc(c.knockout)}</div>` : "";
            const quote = ((c.strengths || [])[0] && (c.strengths[0].quote)) || ((c.evidence || []).find((e) => e.snippet) || {}).snippet || "";
            const profile = (c.parsed && c.parsed.summaryLine) || c.parsed && [c.parsed.current, c.parsed.years != null ? c.parsed.years + "y" : null, c.parsed.location].filter(Boolean).join(" · ") || "";
            return `<tr class="${sel}${flash}" data-id="${c.id}">
              <td><input type="checkbox" class="cmp" data-id="${c.id}" ${checked} /></td>
              <td class="rank">${c.rank == null ? "—" : c.rank}</td>
              <td>
                <strong>${esc(c.name)}</strong>
                <div class="meta">${esc(profile || "profile pending")}</div>
              </td>
              <td class="score-cell ${scoreClass(c.score)}">${c.score == null ? "…" : c.score}</td>
              <td><div class="chips">${must.map((e) => `<span class="chip ${e.status === "unknown" ? "unknown" : (e.hit ? "hit" : "miss")}">${esc(e.keyword)}</span>`).join("") || '<span class="chip unknown">unscored</span>'}</div></td>
              <td class="ev-cell">${quote ? `<span class="quote-inline">“${esc(String(quote).slice(0, 90))}”</span>` : '<span class="chip unknown">—</span>'}</td>
              <td><span class="status ${st.cls}">${esc(st.label)}</span>${ko}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
      ${truncated ? `<div class="meta trunc-note">Showing top ${MAX_ROWS} of ${filtered.length} in this filter.</div>` : ""}
      </div>`;
  }

  function bindBoardInteractions(p) {
    stageEl.querySelectorAll("tbody tr").forEach((tr) => {
      tr.addEventListener("click", (ev) => {
        if (ev.target.classList.contains("cmp")) return;
        state.selectedId = tr.dataset.id;
        state.mobPane = "detail";
        applyMobPane();
        renderStage();
        renderDetail();
      });
    });
    stageEl.querySelectorAll(".cmp").forEach((cb) => {
      cb.addEventListener("click", (ev) => ev.stopPropagation());
      cb.addEventListener("change", () => {
        if (cb.checked) {
          if (state.compare.size >= 3) { cb.checked = false; return; }
          state.compare.add(cb.dataset.id);
        } else state.compare.delete(cb.dataset.id);
      });
    });
    stageEl.querySelectorAll(".filt").forEach((btn) => {
      btn.onclick = () => { state.filter = btn.dataset.filt; renderStage(); };
    });
    state.flashed.clear();
  }

  function renderWorkflowRank(p) {
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 2 — AI rank inbound.</strong> Bulk-screen the pile against the brief. Ranks and evidence fill on-device.</div>
      ${candidateBoardHtml(p)}
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Brief</button>
        <button class="btn primary" id="wf-next">Continue → Rediscover ATS</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    bindBoardInteractions(p);
    $("wf-prev").onclick = () => { state.workflow = "brief"; renderStage(); };
    $("wf-next").onclick = () => { state.workflow = "rediscover"; renderStage(); };
  }

  async function collectSilverMedalists(p) {
    const pool = [];
    const seen = new Set((p.candidates || []).map((c) => (c.raw || "").slice(0, 200)));
    // Current desk: maybe/pass with prior scores = silver
    for (const c of p.candidates || []) {
      if (c.verdict === "maybe" || c.verdict === "pass" || c.status === "hold" || c.archived) {
        pool.push({ ...c, _source: p.name || "This desk", _projectId: p.id });
      }
    }
    if (window.SIQOffline && window.SIQOffline.loadBundle) {
      try {
        const bundle = await window.SIQOffline.loadBundle();
        for (const other of bundle.projects || []) {
          if (!other || other.id === p.id) continue;
          for (const c of other.candidates || []) {
            const key = (c.raw || "").slice(0, 200);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            pool.push({ ...c, _source: other.name || "Past desk", _projectId: other.id, id: c.id + "::" + other.id });
          }
        }
      } catch (e) { console.warn(e); }
    }
    // Re-score against current JD using local engine
    const E = window.SIQ;
    if (E && E.scoreCandidate) {
      const ghost = {
        ...p,
        candidates: pool.map((c) => ({ ...c, score: null, rank: null })),
      };
      for (const c of ghost.candidates) {
        try { E.scoreCandidate(ghost, c); } catch (e) { /* keep prior */ }
      }
      E.recomputeRanks(ghost);
      return ghost.candidates.sort((a, b) => (b.score || 0) - (a.score || 0));
    }
    return pool;
  }

  function renderWorkflowRediscover(p) {
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 3 — Rediscover ATS.</strong> Re-rank previously screened / archived candidates (and other on-device desks in IndexedDB) against the current JD + feedback.</div>
      <div id="silver-box"><div class="meta">Loading past pile…</div></div>
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Rank</button>
        <button class="btn primary" id="wf-pull" type="button">Pull selected into this desk</button>
        <button class="btn primary" id="wf-next">Continue → Outreach</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    $("wf-prev").onclick = () => { state.workflow = "rank"; renderStage(); };
    $("wf-next").onclick = () => { state.workflow = "outreach"; renderStage(); };
    collectSilverMedalists(p).then((list) => {
      const box = $("silver-box");
      if (!box) return;
      if (!list.length) {
        box.innerHTML = `<div class="empty soft">No past pile yet. Screen this desk or open other desks — history stays on-device and shows up here.</div>`;
        return;
      }
      state._silver = list;
      box.innerHTML = candidateBoardHtml(p, {
        candidates: list,
        emptyMsg: "No silver medalists yet.",
      });
      bindBoardInteractions(p);
    });
    const pull = $("wf-pull");
    if (pull) pull.onclick = async () => {
      const silver = state._silver || [];
      const picked = silver.filter((c) => state.compare.has(c.id));
      if (!picked.length) { alert("Select 1–3 past candidates with checkboxes, then pull."); return; }
      const E = window.SIQ;
      for (const c of picked) {
        const copy = E ? E.blankCandidate({ name: c.name, raw: c.raw, filename: c.filename }, p.candidates.length) : { ...c, id: "cand_" + Date.now() };
        copy.notes = (copy.notes || "") + (c._source ? `\\n(From past pile: ${c._source})` : "");
        p.candidates.push(copy);
      }
      p.screening = { status: "idle", progress: p.candidates.filter((c) => c.score != null).length, total: p.candidates.length };
      await saveProjectPatch(p, { candidates: p.candidates, screening: p.screening });
      state.compare.clear();
      api("/api/projects/" + p.id + "/screen", { method: "POST", body: "{}" });
      state.workflow = "rank";
      renderStage();
    };
  }

  function renderWorkflowOutreach(p) {
    const topN = 10;
    const list = ranked(p).filter((c) => c.score != null).slice(0, 40);
    const adv = list.filter((c) => c.verdict === "advance" || c.status === "interview");
    stageEl.innerHTML = `
      ${deskHeadHtml(p, `<button class="btn tiny primary" id="bulk-copy">Copy top ${Math.min(topN, list.length)} outreach</button>`)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 4 — Personalized outreach.</strong> Advance / hold / decline drafts per candidate. Bulk-copy the top N.</div>
      <div class="outreach-list">
        ${list.length ? list.map((c) => {
          const d = c.drafts || {};
          const kind = c.verdict === "advance" ? "outreach" : (c.verdict === "pass" ? "decline" : "hold");
          const text = d[kind] || d.outreach || "";
          return `<article class="outreach-card" data-id="${c.id}">
            <header>
              <strong>${esc(c.name)}</strong>
              <span class="chip ${c.verdict || "unknown"}">${esc(c.verdict || "—")} · ${c.score == null ? "—" : c.score}</span>
              <button type="button" class="btn tiny copy-one" data-text="${esc(text)}">Copy ${kind}</button>
            </header>
            <pre>${esc(text || "Draft pending — screen first.")}</pre>
            <div class="draft-alts">
              <button type="button" class="chip-btn copy-one" data-text="${esc(d.outreach || "")}">outreach</button>
              <button type="button" class="chip-btn copy-one" data-text="${esc(d.hold || "")}">hold</button>
              <button type="button" class="chip-btn copy-one" data-text="${esc(d.decline || "")}">decline</button>
            </div>
          </article>`;
        }).join("") : `<div class="empty soft">Screen the pile to unlock drafts.</div>`}
      </div>
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Rediscover</button>
        <button class="btn primary" id="wf-next">Continue → Pre-screen</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    stageEl.querySelectorAll(".copy-one").forEach((btn) => {
      btn.onclick = () => { copyText(btn.dataset.text || ""); btn.textContent = "Copied"; };
    });
    const bulk = $("bulk-copy");
    if (bulk) bulk.onclick = () => {
      const lines = list.slice(0, topN).map((c) => {
        const d = c.drafts || {};
        const kind = c.verdict === "advance" ? "outreach" : (c.verdict === "pass" ? "decline" : "hold");
        return `## ${c.name} (${kind})\\n${d[kind] || d.outreach || ""}`;
      });
      copyText(lines.join("\\n\\n"));
      bulk.textContent = "Copied top " + Math.min(topN, list.length);
    };
    stageEl.querySelectorAll(".outreach-card").forEach((card) => {
      card.onclick = (ev) => {
        if (ev.target.closest("button")) return;
        state.selectedId = card.dataset.id;
        renderDetail();
      };
    });
    $("wf-prev").onclick = () => { state.workflow = "rediscover"; renderStage(); };
    $("wf-next").onclick = () => { state.workflow = "prescreen"; renderStage(); };
  }

  function renderWorkflowPrescreen(p) {
    const list = ranked(p).filter((c) => c.score != null).slice(0, 30);
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 5 — AI pre-screen.</strong> Lightweight must-have knockout checklist from gaps. Mark pass/fail before interview.</div>
      <div class="prescreen-list">
        ${list.length ? list.map((c) => {
          let ps = ensurePreScreen(c);
          if (!ps.items || !ps.items.length) {
            ps.items = buildPreScreenItems(p, c);
            c.preScreen = ps;
          }
          const status = ps.status || "pending";
          return `<article class="prescreen-card" data-id="${c.id}">
            <header>
              <strong>${esc(c.name)}</strong>
              <span class="status ${status === "pass" ? "advance" : status === "fail" ? "pass" : "scoring"}">${esc(status)}</span>
              <span class="meta">score ${c.score} · ${esc(c.verdict || "")}</span>
            </header>
            <ul class="ps-items">
              ${(ps.items || []).map((it, idx) => `
                <li>
                  <span>${esc(it.q)}</span>
                  <span class="ps-actions">
                    <button type="button" class="btn tiny ps-pass ${it.result === "pass" ? "primary" : ""}" data-id="${c.id}" data-idx="${idx}">Pass</button>
                    <button type="button" class="btn tiny ps-fail ${it.result === "fail" ? "primary" : ""}" data-id="${c.id}" data-idx="${idx}">Fail</button>
                  </span>
                </li>`).join("")}
            </ul>
            <div class="ps-foot">
              <button type="button" class="btn tiny primary ps-all-pass" data-id="${c.id}">Mark candidate PASS</button>
              <button type="button" class="btn tiny ps-all-fail" data-id="${c.id}">Mark FAIL</button>
            </div>
          </article>`;
        }).join("") : `<div class="empty soft">Score candidates first, then run pre-screen knockouts.</div>`}
      </div>
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Outreach</button>
        <button class="btn primary" id="wf-next">Continue → Interview</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    const persistPs = async () => {
      await saveProjectPatch(p, { candidates: p.candidates });
    };
    stageEl.querySelectorAll(".ps-pass, .ps-fail").forEach((btn) => {
      btn.onclick = async () => {
        const c = p.candidates.find((x) => x.id === btn.dataset.id);
        if (!c) return;
        const ps = ensurePreScreen(c);
        const item = ps.items[Number(btn.dataset.idx)];
        if (!item) return;
        item.result = btn.classList.contains("ps-pass") ? "pass" : "fail";
        const results = ps.items.map((x) => x.result).filter(Boolean);
        if (results.length === ps.items.length) {
          ps.status = results.every((r) => r === "pass") ? "pass" : "fail";
        }
        await persistPs();
        renderStage();
      };
    });
    stageEl.querySelectorAll(".ps-all-pass, .ps-all-fail").forEach((btn) => {
      btn.onclick = async () => {
        const c = p.candidates.find((x) => x.id === btn.dataset.id);
        if (!c) return;
        const ps = ensurePreScreen(c);
        const pass = btn.classList.contains("ps-all-pass");
        ps.status = pass ? "pass" : "fail";
        (ps.items || []).forEach((it) => { it.result = pass ? "pass" : "fail"; });
        if (pass && c.status === "screen") c.status = "interview";
        if (!pass) c.status = "reject";
        await persistPs();
        renderStage();
      };
    });
    $("wf-prev").onclick = () => { state.workflow = "outreach"; renderStage(); };
    $("wf-next").onclick = () => { state.workflow = "interview"; renderStage(); };
  }

  function renderWorkflowInterview(p) {
    const list = ranked(p).filter((c) => c.score != null && (c.preScreen?.status !== "fail") && c.status !== "reject");
    const c = p.candidates.find((x) => x.id === state.selectedId) || list[0];
    if (c) state.selectedId = c.id;
    const qs = (c && (c.interviewQuestions || [])) || [];
    const probes = p.interviewProbes || [];
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 6 — Structured human interview.</strong> Kit aimed at holes + note capture that feeds the HM feedback loop.</div>
      <div class="interview-layout">
        <aside class="iv-roster">
          ${(list.length ? list : ranked(p)).slice(0, 40).map((x) => `
            <button type="button" class="iv-person ${c && x.id === c.id ? "on" : ""}" data-id="${x.id}">
              <strong>${esc(x.name)}</strong>
              <span class="meta">${x.score == null ? "—" : x.score} · ${esc(x.verdict || "")}</span>
            </button>`).join("") || '<div class="meta">No candidates</div>'}
        </aside>
        <div class="iv-kit">
          ${c ? `
            <h2>${esc(c.name)} — interview kit</h2>
            <div class="section-label">Questions aimed at gaps</div>
            <ol class="iv-qs">${(qs.length ? qs : ["Walk me through a production incident you owned.", "Where does this role stretch you?"]).map((q) => `<li>${esc(q)}</li>`).join("")}</ol>
            ${probes.length ? `<div class="section-label">Learned probes</div><ul>${probes.slice(0, 6).map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
            <div class="section-label">Capture notes (feeds brief)</div>
            <textarea id="iv-notes" placeholder="What you learned — strengths, risks, must-have confirmation…">${esc("")}</textarea>
            <div class="hm-fields">
              <label class="hint">Recommendation
                <select id="iv-rec">
                  <option value="hire">hire</option>
                  <option value="maybe" selected>maybe</option>
                  <option value="no">no</option>
                </select>
              </label>
            </div>
            <button class="btn primary" id="iv-save">Save interview notes + teach brief</button>
          ` : `<div class="empty soft">Select a candidate.</div>`}
        </div>
      </div>
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Pre-screen</button>
        <button class="btn primary" id="wf-next">Continue → Scorecard</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    stageEl.querySelectorAll(".iv-person").forEach((btn) => {
      btn.onclick = () => { state.selectedId = btn.dataset.id; state.tab = "interview"; renderStage(); renderDetail(); };
    });
    const save = $("iv-save");
    if (save && c) save.onclick = async () => {
      const notes = ($("iv-notes") && $("iv-notes").value.trim()) || "";
      if (!notes) { alert("Write what you learned."); return; }
      const recommendation = $("iv-rec") ? $("iv-rec").value : "maybe";
      save.disabled = true;
      try {
        await api(`/api/projects/${p.id}/candidates/${c.id}/interview-feedback`, {
          method: "POST",
          body: JSON.stringify({
            notes,
            recommendation,
            author: state.me || "Interviewer",
            rescreen: true,
          }),
        });
        state.tab = "interview";
        renderDetail();
      } catch (err) {
        alert(err.message || "Could not save");
        save.disabled = false;
      }
    };
    $("wf-prev").onclick = () => { state.workflow = "prescreen"; renderStage(); };
    $("wf-next").onclick = () => { state.workflow = "scorecard"; renderStage(); };
  }

  function renderWorkflowScorecard(p) {
    const list = ranked(p).filter((c) => c.score != null);
    const c = p.candidates.find((x) => x.id === state.selectedId) || list[0];
    if (c) state.selectedId = c.id;
    const feed = p.jdFeed || [];
    const loop = (c && c.interviewFeedback) || [];
    const ps = c ? ensurePreScreen(c) : null;
    stageEl.innerHTML = `
      ${deskHeadHtml(p)}
      ${workflowBarHtml()}
      <div class="help-strip"><strong>Stage 7 — Scorecard debrief.</strong> Final verdict, evidence, HM + interview notes, recommendation.</div>
      <div class="scorecard-layout">
        <aside class="iv-roster">
          ${list.slice(0, 40).map((x) => `
            <button type="button" class="iv-person ${c && x.id === c.id ? "on" : ""}" data-id="${x.id}">
              <strong>${esc(x.name)}</strong>
              <span class="meta">${x.score} · ${esc(x.verdict || "")}</span>
            </button>`).join("") || '<div class="meta">Nobody scored yet</div>'}
        </aside>
        <div class="scorecard-main">
          ${c ? `
            <div class="sc-hero">
              <div>
                <h2>${esc(c.name)}</h2>
                <div class="meta">Rank ${c.rank == null ? "—" : c.rank} · Rubric v${p.rubricVersion || 1}</div>
              </div>
              <div class="sc-score ${scoreClass(c.score)}">${c.score == null ? "—" : c.score}</div>
              <span class="status ${verdictUi(c.verdict).cls}">${esc(verdictUi(c.verdict).label)}</span>
            </div>
            <div class="section-label">Evidence</div>
            ${evidenceHtml(c.evidence)}
            <div class="section-label">Strengths</div>
            <ul>${(c.strengths || []).length ? (c.strengths || []).map((s) => `<li><strong>${esc(s.label || s)}</strong>${s.quote ? ` — “${esc(s.quote)}”` : ""}</li>`).join("") : "<li class='meta'>None extracted</li>"}</ul>
            <div class="section-label">Gaps / watch-outs</div>
            <ul>${[...(c.gaps || []), ...(c.watchOuts || [])].map((g) => `<li>${esc(typeof g === "string" ? g : g.label || JSON.stringify(g))}</li>`).join("") || "<li class='meta'>None</li>"}</ul>
            <div class="section-label">Pre-screen</div>
            <div class="meta">${ps ? esc(ps.status || "pending") : "—"}</div>
            <div class="section-label">HM notes</div>
            <div class="jd-notes">${feed.slice(0, 4).map((n) => `<div class="jd-note"><span>${esc(n.author || "HM")}</span>${esc(String(n.note || "").slice(0, 220))}</div>`).join("") || '<div class="meta">No HM notes</div>'}</div>
            <div class="section-label">Interview notes</div>
            <div class="jd-notes">${loop.slice(0, 4).map((n) => `<div class="jd-note"><span>${esc(n.recommendation || "")} · ${esc(n.author || "")}</span>${esc(String(n.notes || "").slice(0, 220))}</div>`).join("") || '<div class="meta">No interview notes</div>'}</div>
            <div class="section-label">Recommendation</div>
            <div class="rec-row">
              <button type="button" class="btn tiny rec-set" data-s="interview">Advance</button>
              <button type="button" class="btn tiny rec-set" data-s="hold">Hold</button>
              <button type="button" class="btn tiny rec-set" data-s="reject">Decline</button>
              <span class="meta">Current status: ${esc(c.status || "screen")}</span>
            </div>
            <button class="btn" id="sc-memo">Copy hiring memo</button>
          ` : `<div class="empty soft">Screen someone to open a scorecard.</div>`}
        </div>
      </div>
      <div class="wf-nav">
        <button class="btn" id="wf-prev">← Interview</button>
        <button class="btn" id="wf-restart">Back to Brief</button>
      </div>
    `;
    bindWorkflowBar();
    bindDeskHeadActions(p);
    stageEl.querySelectorAll(".iv-person").forEach((btn) => {
      btn.onclick = () => { state.selectedId = btn.dataset.id; renderStage(); renderDetail(); };
    });
    stageEl.querySelectorAll(".rec-set").forEach((btn) => {
      btn.onclick = async () => {
        if (!c) return;
        await api(`/api/projects/${p.id}/candidates/${c.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: btn.dataset.s }),
        });
        renderStage();
        renderDetail();
      };
    });
    const memo = $("sc-memo");
    if (memo) memo.onclick = () => { copyText(clientMemo(p)); memo.textContent = "Copied"; };
    $("wf-prev").onclick = () => { state.workflow = "interview"; renderStage(); };
    $("wf-restart").onclick = () => { state.workflow = "brief"; renderStage(); };
  }

  function renderDetail() {
    const p = state.project;
    if (!p) { detailEl.innerHTML = ""; return; }
    if (state.view === "compare") {
      detailEl.innerHTML = `<div class="section-label">Compare</div><p class="sub">Two or three people, evidence only. Tick them on the board.</p>`;
      return;
    }
    const c = p.candidates.find((x) => x.id === state.selectedId) || ranked(p)[0];
    if (!c) {
      detailEl.innerHTML = `<div class="section-label">Activity</div>${activityHtml(p)}`;
      return;
    }
    state.selectedId = c.id;
    const tab = state.tab || "score";
    const vu = verdictUi(c.verdict);
    const b = c.scoreBreakdown || {};
    const drafts = c.drafts || {};
    const qs = c.interviewQuestions || [];
    const strengths = c.strengths || [];
    const gaps = c.gaps || [];
    const watch = c.watchOuts || [];
    const why = c.why || [];
    const iv = c.interviewFeedback || [];
    const rec = state.rec || "maybe";
    const tabBtn = (id, label) => `<button class="${tab === id ? "on" : ""}" data-tab="${id}">${label}</button>`;
    let pane = "";
    if (tab === "score") {
      pane = `
        <div class="section-label">Why this score</div>
        <ul class="why-list">${why.length ? why.map((w) => `<li>${esc(w)}</li>`).join("") : "<li>Not scored yet.</li>"}</ul>
        <div class="breakdown">must ${b.mustHits ?? "—"}/${b.mustTotal ?? "—"} · nice ${b.niceHits ?? "—"}/${b.niceTotal ?? "—"} · exp ${b.expScore ?? "—"}</div>
        ${c.knockout ? `<div class="knockout">${esc(c.knockout)}</div>` : ""}
        <div class="section-label">Dimensions</div>
        ${dimGrid(c.dimensions)}
        <div class="section-label">Decision</div>
        <div class="status-row" id="status-row">
          <button class="btn tiny ${c.status === "interview" ? "primary" : "good"}" data-s="interview">Advance</button>
          <button class="btn tiny ${c.status === "hold" ? "primary" : ""}" data-s="hold">Maybe</button>
          <button class="btn tiny ${c.status === "reject" ? "primary" : "danger"}" data-s="reject">Pass</button>
        </div>
        <div class="section-label">Recruiter notes</div>
        <textarea id="cand-notes">${esc(c.notes || "")}</textarea>
        <button class="btn tiny" id="save-notes" style="margin-top:6px">Save notes</button>`;
    } else if (tab === "evidence") {
      pane = `
        <div class="section-label">Must / nice with quotes</div>
        ${evidenceHtml(c.evidence)}
        <div class="section-label">Strengths</div>
        <div class="strengths">${strengths.length ? strengths.map((x) => `<div class="sg-item"><strong>${esc(x.label)}</strong><div class="quote">“${esc(x.quote || "")}”</div></div>`).join("") : '<div class="meta">None extracted.</div>'}</div>
        <div class="section-label">Gaps</div>
        <div class="chips">${gaps.length ? gaps.map((g) => `<span class="chip miss">${esc(g)}</span>`).join("") : '<span class="chip unknown">none</span>'}</div>
        <div class="section-label">Watch-outs</div>
        <ul class="why-list">${watch.length ? watch.map((w) => `<li>${esc(w)}</li>`).join("") : "<li>None flagged.</li>"}</ul>
        <div class="section-label">Resume</div>
        <div class="raw">${esc(c.raw)}</div>`;
    } else if (tab === "interview") {
      pane = `
        <div class="section-label">Questions aimed at the holes</div>
        <ol class="q-list">${qs.length ? qs.map((q) => `<li>${esc(q)}</li>`).join("") : "<li>Score first.</li>"}</ol>
        <div class="section-label">Interview feedback — hire / maybe / no · teaches the brief</div>
        <div class="composer">
          <textarea id="iv-notes" placeholder="What you learned. Missing Kafka in prod? No ownership? Flag it — must/anti parse + full re-rank."></textarea>
          <input id="iv-must" placeholder="New must-haves learned (comma-separated)" />
          <input id="iv-nice" placeholder="New nice-to-haves (comma-separated)" />
          <div class="rec-row">
            <button class="btn tiny ${rec === "hire" ? "on primary" : ""}" id="rec-hire">Hire signal</button>
            <button class="btn tiny ${rec === "maybe" ? "on primary" : ""}" id="rec-maybe">Maybe</button>
            <button class="btn tiny ${rec === "no" ? "on danger" : ""}" id="rec-no">No</button>
          </div>
          <label class="hint"><input type="checkbox" id="iv-screen" checked /> Rescreen the pile against what we just learned</label>
          <button class="btn primary" id="iv-go">Post to desk</button>
        </div>
        <div class="section-label">Loop on this person</div>
        ${iv.length ? iv.map((n) => `<div class="iv-item"><strong>${esc(n.author)}</strong> · ${esc(n.recommendation)} · ${ago(n.ts)}<div>${esc(n.notes)}</div></div>`).join("") : '<div class="meta">No interview notes yet.</div>'}`;
    } else if (tab === "drafts") {
      pane = `
        <div class="draft-block"><div class="draft-head"><span>Outreach</span><button class="btn tiny copy-draft" data-k="outreach">Copy</button></div><p>${esc(drafts.outreach || "—")}</p></div>
        <div class="draft-block"><div class="draft-head"><span>Hold</span><button class="btn tiny copy-draft" data-k="hold">Copy</button></div><p>${esc(drafts.hold || "—")}</p></div>
        <div class="draft-block"><div class="draft-head"><span>Decline</span><button class="btn tiny copy-draft" data-k="decline">Copy</button></div><p>${esc(drafts.decline || "—")}</p></div>`;
    } else {
      pane = `
        <div id="chat-log">${(state.chat || []).slice(-8).map((m) => `<div class="meta" style="white-space:pre-wrap;margin-bottom:6px">${m.role === "me" ? "You" : "Analyst"}: ${esc(m.text)}</div>`).join("") || '<div class="meta">Ask about hiring risk, outreach language, or why this score.</div>'}</div>
        <input id="ask-q" placeholder="What’s the biggest hiring risk?" style="width:100%;margin:6px 0" />
        <div class="ask-row">
          <button class="btn tiny" id="ask-go">Ask</button>
          <button class="chip-btn" id="ask-risk" type="button">What’s the biggest hiring risk?</button>
          <button class="chip-btn" id="ask-why" type="button">Why this score?</button>
        </div>
        <div class="section-label">Live activity</div>
        ${activityHtml(p)}`;
    }
    const profile = c.parsed || {};
    const profileBlock = `
      <div class="profile-card">
        <div class="section-label">Candidate profile</div>
        <div class="profile-line">${esc(profile.summaryLine || [profile.current, profile.years != null ? profile.years + "y" : null, profile.location].filter(Boolean).join(" · ") || "Profile extracts after score")}</div>
        <div class="chips">
          ${(profile.domains || []).map((d) => `<span class="chip hit">${esc(d.label)}</span>`).join("")}
          ${profile.seniority && profile.seniority.level && profile.seniority.level !== "ic" ? `<span class="chip unknown">${esc(profile.seniority.level)}</span>` : ""}
          ${(profile.stack || []).slice(0, 6).map((sk) => `<span class="chip hit">${esc(sk.skill)}</span>`).join("")}
          ${(profile.redFlags || []).slice(0, 3).map((f) => `<span class="chip miss">${esc(f.label)}</span>`).join("")}
        </div>
        ${(profile.roles || []).slice(0, 3).map((r) => `<div class="meta">· ${esc(r.title)}${r.tenure ? " · " + esc(r.tenure) : ""}</div>`).join("")}
        ${(profile.achievements || []).slice(0, 2).map((a) => `<div class="quote">“${esc(a.quote)}”</div>`).join("")}
      </div>`;

    detailEl.innerHTML = `
      <div class="detail-head">
        <div>
          <h2>${esc(c.name)}</h2>
          <div class="sub">${c.rank ? "Rank " + c.rank : "Unranked"} · ${c.score == null ? "scoring…" : "score " + c.score} · rubric v${(c.scoreBreakdown && c.scoreBreakdown.rubricVersion) || (p.rubricVersion || 1)}</div>
        </div>
        <span class="verdict ${vu.cls}">${esc(vu.label)}</span>
      </div>
      ${profileBlock}
      <div class="tabs">
        ${tabBtn("score", "Score")}
        ${tabBtn("evidence", "Evidence")}
        ${tabBtn("interview", "Interview")}
        ${tabBtn("drafts", "Drafts")}
        ${tabBtn("ask", "Ask")}
      </div>
      <div class="tab-pane">${pane}</div>
    `;
    detailEl.querySelectorAll(".tabs button").forEach((btn) => {
      btn.onclick = () => { state.tab = btn.dataset.tab; renderDetail(); };
    });
    detailEl.querySelectorAll("#status-row button").forEach((btn) => {
      btn.onclick = () => api(`/api/projects/${p.id}/candidates/${c.id}/status`, {
        method: "POST", body: JSON.stringify({ status: btn.dataset.s }),
      });
    });
    const saveN = $("save-notes");
    if (saveN) saveN.onclick = () => api(`/api/projects/${p.id}/candidates/${c.id}/notes`, {
      method: "POST", body: JSON.stringify({ notes: $("cand-notes").value }),
    });
    detailEl.querySelectorAll(".copy-draft").forEach((btn) => {
      btn.onclick = () => copyText(drafts[btn.dataset.k] || "");
    });
    const askGo = $("ask-go");
    if (askGo) askGo.onclick = () => {
      const q = $("ask-q").value.trim();
      if (!q) return;
      askAnalyst(q);
    };
    const askRisk = $("ask-risk");
    if (askRisk) askRisk.onclick = () => askAnalyst("What’s the biggest hiring risk?");
    const askWhy = $("ask-why");
    if (askWhy) askWhy.onclick = () => askAnalyst("Why did this candidate score this number?");
    const bindRec = (k) => {
      const el = $("rec-" + k);
      if (el) el.onclick = () => { state.rec = k; renderDetail(); };
    };
    bindRec("hire"); bindRec("maybe"); bindRec("no");
    const ivGo = $("iv-go");
    if (ivGo) ivGo.onclick = async () => {
      const notes = ($("iv-notes") && $("iv-notes").value.trim()) || "";
      if (!notes) { alert("Write what you learned."); return; }
      ivGo.disabled = true;
      ivGo.textContent = "Posting…";
      try {
        await api(`/api/projects/${p.id}/candidates/${c.id}/interview-feedback`, {
          method: "POST",
          body: JSON.stringify({
            notes,
            author: state.me || "Vits",
            recommendation: state.rec || "maybe",
            mustHaves: $("iv-must") ? $("iv-must").value : "",
            niceToHaves: $("iv-nice") ? $("iv-nice").value : "",
            rescreen: $("iv-screen") ? $("iv-screen").checked : true,
          }),
        });
        state.tab = "interview";
      } catch (err) {
        alert(err.message || "Could not post feedback");
        ivGo.disabled = false;
        ivGo.textContent = "Post to desk";
      }
    };
  }

  function activityHtml(p) {
    const items = (p.activity || []).slice(0, 10);
    if (!items.length) return `<div class="meta">No activity yet.</div>`;
    return items.map((a) => `<div class="meta">${esc(a.text)} · ${ago(a.ts)}</div>`).join("");
  }

  function renderCompare() {
    const p = state.project;
    const cs = [...state.compare].map((id) => p.candidates.find((c) => c.id === id)).filter(Boolean);
    stageEl.innerHTML = `
      <div class="desk-head">
        <div>
          <h1>Compare · ${esc(p.name)}</h1>
          <div class="meta">${cs.length} candidates · evidence from resume text only</div>
        </div>
        <div class="head-actions"><button class="btn tiny" id="back-desk">Back to shortlist</button></div>
      </div>
      <div class="compare-box" style="grid-template-columns: repeat(${cs.length}, 1fr); margin-top:16px">
        ${cs.map((c) => {
          const vu = verdictUi(c.verdict);
          const st = uiStatus(c);
          return `
          <div class="compare-card">
            <h3>#${c.rank || "—"} ${esc(c.name)} · <span class="${scoreClass(c.score)}">${c.score == null ? "—" : c.score}</span></h3>
            <div class="kv">
              <span>verdict</span><div><span class="verdict ${vu.cls}">${esc(vu.label)}</span></div>
              <span>status</span><div><span class="status ${st.cls}">${esc(st.label)}</span></div>
              <span>years</span><div>${c.parsed.years == null ? "unknown" : c.parsed.years}</div>
              <span>location</span><div>${c.parsed.location || "unknown"}</div>
              <span>current</span><div>${c.parsed.current || "unknown"}</div>
            </div>
            ${c.knockout ? `<div class="knockout">${esc(c.knockout)}</div>` : ""}
            <div class="section-label">Top gaps</div>
            <div class="chips">${(c.gaps || []).slice(0, 3).map((g) => `<span class="chip miss">${esc(g)}</span>`).join("") || '<span class="chip unknown">none</span>'}</div>
            <div class="section-label">Top strengths</div>
            ${(c.strengths || []).slice(0, 3).map((x) => `<div class="sg-item"><strong>${esc(x.label)}</strong><div class="quote">“${esc(x.quote || "")}”</div></div>`).join("") || '<div class="meta">none</div>'}
            <div class="section-label">Interview</div>
            <ol class="q-list">${(c.interviewQuestions || []).slice(0, 2).map((q) => `<li>${esc(q)}</li>`).join("") || "<li>—</li>"}</ol>
            <div class="section-label">Dimensions</div>
            ${dimGrid(c.dimensions)}
            <div class="section-label">Must / nice</div>
            <div class="chips">
              ${(c.evidence || []).map((e) =>
                `<span class="chip ${e.status === "unknown" ? "unknown" : (e.hit ? "hit" : "miss")}">${esc(e.keyword)} ${e.status || (e.hit ? "hit" : "miss")}</span>`
              ).join("")}
            </div>
          </div>`;
        }).join("")}
      </div>
    `;
    $("back-desk").onclick = () => { state.view = "desk"; renderStage(); renderDetail(); };
  }

  function renderSettings() {
    const w = (state.project && state.project.weights) || state.settings.weights;
    stageEl.innerHTML = `
      <div class="desk-head">
        <div>
          <h1>Settings</h1>
          <div class="meta">Scoring weights for must-haves, nice-to-haves, and years of experience. Applied on the next screen.</div>
        </div>
        <button class="btn tiny" id="back-desk">Back</button>
      </div>
      <div class="weights" style="max-width:520px;margin-top:18px">
        ${weightRow("mustHave", "Must-have", w.mustHave)}
        ${weightRow("niceToHave", "Nice-to-have", w.niceToHave)}
        ${weightRow("experience", "Experience", w.experience)}
        <button class="btn primary" id="save-w">Save weights</button>
      </div>
      <div class="pwa-block">
        <h3>Install on phone</h3>
        <p>Install as PWA (Chrome → Install / Add to Home screen). This build is on-device by default: screen, rank, HM + interview notes, IndexedDB history — no Node server, no API keys.</p>
      </div>
    `;
    bindWeight("mustHave"); bindWeight("niceToHave"); bindWeight("experience");
    $("save-w").onclick = async () => {
      const weights = {
        mustHave: Number($("w-mustHave").value),
        niceToHave: Number($("w-niceToHave").value),
        experience: Number($("w-experience").value),
      };
      state.settings = await api("/api/settings", { method: "PATCH", body: JSON.stringify({ weights }) });
      if (state.project) state.project.weights = weights;
      $("save-w").textContent = "Saved";
    };
    $("back-desk").onclick = () => { state.view = "desk"; renderStage(); };
  }

  function weightRow(id, label, val) {
    return `<div class="row"><label>${label}</label><input type="range" min="0" max="100" id="w-${id}" value="${val}" /><span id="wv-${id}">${val}</span></div>`;
  }
  function bindWeight(id) {
    const el = $("w-" + id);
    el.oninput = () => { $("wv-" + id).textContent = el.value; };
  }

  function renderReports() {
    const p = state.project;
    if (!p) { stageEl.innerHTML = `<div class="empty">Open a desk first.</div>`; return; }
    const scored = p.candidates.filter((c) => c.score != null);
    const avg = scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : 0;
    const byStatus = [
      { s: "Advance", n: p.candidates.filter((c) => c.status === "interview").length },
      { s: "Maybe", n: p.candidates.filter((c) => c.status === "hold").length },
      { s: "Pass", n: p.candidates.filter((c) => c.status === "reject").length },
      { s: "scoring", n: p.candidates.filter((c) => c.status === "screen" || c.score == null).length },
    ];
    const memo = clientMemo(p);
    stageEl.innerHTML = `
      <div class="desk-head">
        <div>
          <h1>Report · ${esc(p.name)}</h1>
          <div class="meta">Hiring-manager memo. Facts only from resume text.</div>
        </div>
        <div class="head-actions">
          <button class="btn tiny" id="dl-memo">Download memo</button>
          <button class="btn tiny" id="act-export-json">Export JSON</button>
          <button class="btn tiny" id="act-export-text">Export text</button>
          <button class="btn tiny" id="back-desk">Back</button>
        </div>
      </div>
      <div class="compare-box" style="grid-template-columns:repeat(3,1fr);margin-top:16px">
        <div class="compare-card"><h3>Scored</h3><div style="font-size:28px;font-family:var(--mono)">${scored.length}/${p.candidates.length}</div></div>
        <div class="compare-card"><h3>Avg score</h3><div style="font-size:28px;font-family:var(--mono)">${avg}</div></div>
        <div class="compare-card"><h3>Pipeline</h3>${byStatus.map((x) => `<div class="meta">${x.s}: ${x.n}</div>`).join("")}</div>
      </div>
      <div class="section-label">Hiring-manager memo</div>
      <div class="memo">${esc(memo)}</div>
    `;
    $("back-desk").onclick = () => { state.view = "desk"; renderStage(); };
    $("act-export-json").onclick = () => exportShortlist("json");
    $("act-export-text").onclick = () => exportShortlist("text");
    $("dl-memo").onclick = () => {
      const blob = new Blob([memo], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(p.name || "desk").replace(/\s+/g, "-").toLowerCase()}-memo.md`;
      a.click();
      URL.revokeObjectURL(url);
    };
  }

  async function exportShortlist(format) {
    if (!state.project) return;
    let res;
      if (forceOffline && window.SIQOffline) {
        const raw = await window.SIQOffline.api("/api/projects/" + state.project.id + "/export?format=" + format);
        const blob = new Blob([typeof raw === "string" ? raw : JSON.stringify(raw, null, 2)], { type: "text/plain" });
        res = { ok: true, blob: async () => blob, text: async () => (typeof raw === "string" ? raw : JSON.stringify(raw, null, 2)) };
      } else {
        res = await fetch(apiPath(`/api/projects/${state.project.id}/export?format=${format}`));
        if (!res.ok && window.SIQOffline) {
          const raw = await window.SIQOffline.api("/api/projects/" + state.project.id + "/export?format=" + format);
          const blob = new Blob([typeof raw === "string" ? raw : JSON.stringify(raw, null, 2)], { type: "text/plain" });
          res = { ok: true, blob: async () => blob, text: async () => (typeof raw === "string" ? raw : JSON.stringify(raw, null, 2)) };
        }
      }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const ext = format === "text" ? "txt" : format === "memo" ? "md" : "json";
    a.download = `${state.project.name.replace(/\s+/g, "-").toLowerCase()}-shortlist.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function openModal(title, html) {
    modalTitle.textContent = title;
    modalBody.innerHTML = html;
    modalEl.hidden = false;
  }
  function closeModal() { modalEl.hidden = true; }
  $("modal-close").onclick = closeModal;
  modalEl.addEventListener("click", (e) => { if (e.target === modalEl) closeModal(); });

  function formShell(extraFields) {
    return `
      ${extraFields}
      <div>
        <label>One job description</label>
        <textarea id="f-jd" placeholder="Paste the JD. Include Must-haves: and Nice-to-haves: lists."></textarea>
      </div>
      <div>
        <label>Resumes — drop many PDFs or Word files</label>
        <div class="drop" id="drop">Drop PDF / Word / .txt / .zip (up to 1000) — or click to multi-select</div>
        <input type="file" id="f-files" multiple accept=".pdf,.doc,.docx,.txt,.md,.zip,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/zip" hidden />
        <div class="file-list" id="f-filelist"></div>
        <textarea id="f-resumes" placeholder="Optional: paste extra resumes, split with ---"></textarea>
      </div>
      <div class="hint">Each file is one candidate. Zip of resumes OK. Uploads in chunks of 50 (max 1000). Old .doc: save as .docx or PDF.</div>
      <button class="btn primary" id="f-go">Screen the pile</button>
    `;
  }

  $("btn-quick").onclick = () => {
    openModal("Quick screen", formShell(""));
    bindFilePile();
    $("f-go").onclick = () => submitIngest({ name: "Quick screen" });
  };
  $("btn-new").onclick = () => {
    openModal("New project", formShell(`<div><label>Desk name</label><input id="f-name" placeholder="e.g. Staff Backend Engineer" /></div>`));
    bindFilePile();
    $("f-go").onclick = () => submitIngest({ name: ($("f-name") && $("f-name").value.trim()) || "Untitled desk" });
  };

  function openPasteJob() {
    const p = state.project;
    openModal("Paste the job",
      `<div><label>Replace JD / criteria on ${esc(p.name)}</label>
       <textarea id="f-jd">${esc(p.jd || "")}</textarea></div>
       <div class="hint">Must-haves and nice-to-haves are parsed from labeled lists. Rescreen after saving.</div>
       <button class="btn primary" id="f-go">Save brief</button>`);
    $("f-go").onclick = async () => {
      const jd = $("f-jd").value;
      await api("/api/projects/" + p.id, { method: "PATCH", body: JSON.stringify({ jd }) });
      closeModal();
      api("/api/projects/" + p.id + "/screen", { method: "POST", body: "{}" });
    };
  }

  async function submitIngest({ name, projectId, screen } = {}) {
    const jd = $("f-jd") ? $("f-jd").value.trim() : "";
    const pasted = $("f-resumes") ? $("f-resumes").value.trim() : "";
    const files = state.pendingFiles || [];
    if (!projectId && !jd) { alert("Paste the job description first."); return; }
    if (!files.length && !pasted) { alert("Drop PDF/Word/zip resumes or paste text."); return; }
    const btn = $("f-go");
    const CHUNK = 50;
    const MAX = 1000;
    const queue = files.slice(0, MAX);
    let projectIdOut = projectId;
    let totalAdded = 0;
    const allErrors = [];

    async function sendChunk(chunkFiles, opts) {
      const fd = new FormData();
      if (opts.jd) fd.append("jd", opts.jd);
      if (opts.name) fd.append("name", opts.name);
      if (opts.projectId) fd.append("projectId", opts.projectId);
      fd.append("screen", opts.screen === false ? "false" : "true");
      if (opts.pasted) fd.append("resumesText", opts.pasted);
      for (const f of chunkFiles) fd.append("resumes", f, f.name);
      let data;
      try {
        if (forceOffline) throw new Error("force-offline");
        const res = await fetch(apiPath("/api/ingest"), { method: "POST", body: fd });
        const ct = res.headers.get("content-type") || "";
        if (!ct.includes("application/json")) throw new Error("no-api");
        data = await res.json();
        if (!res.ok) throw new Error(data.error || "Upload failed");
        setMode("live");
      } catch (err) {
        if (!window.SIQOffline) throw err;
        data = await window.SIQOffline.ingest(fd);
        setMode("device");
      }
      return data;
    }

    try {
      if (!queue.length && pasted) {
        if (btn) { btn.disabled = true; btn.textContent = "Uploading…"; }
        const data = await sendChunk([], { jd, name, projectId: projectIdOut, screen, pasted });
        totalAdded += data.added || 0;
        if (data.errors) allErrors.push(...data.errors);
        projectIdOut = (data.project && data.project.id) || projectIdOut;
      } else {
        // First chunk may create the project
        for (let i = 0; i < queue.length; i += CHUNK) {
          const chunk = queue.slice(i, i + CHUNK);
          const isFirst = i === 0;
          state.ingestProgress = `${Math.min(i + chunk.length, queue.length)}/${queue.length}`;
          if (btn) {
            btn.disabled = true;
            btn.textContent = `Uploading ${state.ingestProgress}…`;
          }
          const data = await sendChunk(chunk, {
            jd: isFirst && !projectIdOut ? jd : "",
            name: isFirst ? name : undefined,
            projectId: projectIdOut,
            // screen only on last chunk to avoid overlapping screens; intermediate add without screen if many chunks
            screen: (i + CHUNK >= queue.length) ? (screen !== false) : false,
            pasted: isFirst ? pasted : "",
          });
          totalAdded += data.added || 0;
          if (data.errors) allErrors.push(...data.errors);
          projectIdOut = (data.project && data.project.id) || projectIdOut;
          if (data.project) {
            state.project = data.project;
            state.currentId = data.project.id;
          }
        }
        // If we deferred screening on intermediate chunks, kick one screen now
        if (projectIdOut && screen !== false && queue.length > CHUNK) {
          try { await api("/api/projects/" + projectIdOut + "/screen", { method: "POST", body: "{}" }); } catch (_) {}
        }
      }
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = "Screen the pile"; }
      state.ingestProgress = null;
      alert(err.message || "Upload failed");
      return;
    }
    state.pendingFiles = [];
    state.ingestProgress = null;
    closeModal();
    if (allErrors.length) alert("Some files skipped:\n" + allErrors.slice(0, 12).join("\n") + (allErrors.length > 12 ? "\n…" : ""));
    await openProject(projectIdOut);
  }

  $("btn-settings").onclick = () => { state.view = "settings"; renderStage(); };
  $("btn-reports").onclick = () => { state.view = "reports"; renderStage(); };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function ago(ts) {
    if (!ts) return "";
    const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
    if (s < 5) return "now";
    if (s < 60) return Math.floor(s) + "s";
    if (s < 3600) return Math.floor(s / 60) + "m";
    return Math.floor(s / 3600) + "h";
  }
  function fmtDate(ts) {
    try { return new Date(ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }); }
    catch { return ts; }
  }

  function openAddResumes() {
    const p = state.project;
    openModal("Bulk add resumes",
      `<div>
         <label>Add more to ${esc(p.name)} — same JD (up to 1000 total)</label>
         <div class="drop" id="drop">Drop PDF / Word / .txt / .zip — or click to multi-select a pile</div>
         <input type="file" id="f-files" multiple accept=".pdf,.doc,.docx,.txt,.md,.zip,application/pdf,application/zip,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden />
         <div class="file-list" id="f-filelist"></div>
         <textarea id="f-resumes" placeholder="Optional paste, split with ---"></textarea>
       </div>
       <div class="hint">Large piles upload in chunks so the desk stays responsive. Duplicates (same text) are skipped.</div>
       <label class="hint"><input type="checkbox" id="f-screen" checked /> Screen as they land</label>
       <button class="btn primary" id="f-go">Add to desk</button>`);
    bindFilePile();
    $("f-go").onclick = () => submitIngest({
      projectId: p.id,
      screen: $("f-screen") ? $("f-screen").checked : true,
    });
  }

  function renderFileList() {
    const el = $("f-filelist");
    if (!el) return;
    const files = state.pendingFiles || [];
    el.innerHTML = files.length
      ? files.map((f, i) => `<span class="file-chip" data-i="${i}">${esc(f.name)} <b>×</b></span>`).join("")
      : "";
    el.querySelectorAll(".file-chip").forEach((chip) => {
      chip.onclick = () => {
        const i = Number(chip.dataset.i);
        state.pendingFiles.splice(i, 1);
        renderFileList();
      };
    });
    const drop = $("drop");
    if (drop) drop.textContent = files.length
      ? files.length + " file" + (files.length === 1 ? "" : "s") + " ready (max 1000) — drop more or click"
      : "Drop PDF / Word / .txt / .zip — or click to multi-select";
  }

  function addPendingFiles(list) {
    state.pendingFiles = state.pendingFiles || [];
    for (const f of list) {
      const n = f.name.toLowerCase();
      if (!(n.endsWith(".pdf") || n.endsWith(".docx") || n.endsWith(".doc") || n.endsWith(".txt") || n.endsWith(".md") || n.endsWith(".zip"))) continue;
      if (f.size > 4 * 1024 * 1024 && !n.endsWith(".zip")) continue;
      if (n.endsWith(".zip") && f.size > 80 * 1024 * 1024) continue;
      if (state.pendingFiles.length >= 1000) break;
      if (state.pendingFiles.some((x) => x.name === f.name && x.size === f.size)) continue;
      state.pendingFiles.push(f);
    }
    renderFileList();
  }

  function bindFilePile() {
    state.pendingFiles = [];
    const drop = $("drop");
    const input = $("f-files");
    if (!drop || !input) return;
    drop.onclick = () => input.click();
    input.onchange = () => addPendingFiles(input.files);
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("hot"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("hot"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("hot");
      addPendingFiles(e.dataTransfer.files);
    });
    renderFileList();
  }

  $("me-label").style.cursor = "pointer";
  $("me-label").title = "Set display name";
  $("me-label").onclick = () => {
    const n = prompt("Display name on this desk", localStorage.getItem("siq_name") || "Vits");
    if (!n) return;
    localStorage.setItem("siq_name", n.trim());
    socket.emit("identify", n.trim());
  };


  function applyMobPane() {
    const pane = state.mobPane || "stage";
    document.body.dataset.mob = pane;
    document.querySelectorAll("#mob-nav button").forEach((b) => {
      b.classList.toggle("on", b.dataset.pane === pane);
    });
  }
  const mobNav = $("mob-nav");
  if (mobNav) {
    mobNav.querySelectorAll("button").forEach((btn) => {
      btn.onclick = () => {
        state.mobPane = btn.dataset.pane;
        if (btn.dataset.pane === "brief") {
          state.briefOpen = true;
          if (state.view === "desk") renderStage();
          state.mobPane = "stage";
        }
        applyMobPane();
      };
    });
    applyMobPane();
    window.addEventListener("resize", applyMobPane);
  }

  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  loadProjects().catch((err) => {
    stageEl.innerHTML = `<div class="empty">Failed to load desks: ${esc(err.message)}</div>`;
  });
})();
