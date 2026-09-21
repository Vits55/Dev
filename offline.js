/* On-device store. Works with no network. Live ranks via BroadcastChannel. */
(function (root) {
  const DB_NAME = "siq-live";
  const DB_VER = 1;
  const CH = "siq-live";
  const channel = ("BroadcastChannel" in root) ? new BroadcastChannel(CH) : null;
  const listeners = { project: [], list: [], activity: [], settings: [] };

  let dbp;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }
  async function kvGet(key, fallback) {
    const d = await db();
    return new Promise((resolve) => {
      const q = d.transaction("kv").objectStore("kv").get(key);
      q.onsuccess = () => resolve(q.result === undefined ? fallback : q.result);
      q.onerror = () => resolve(fallback);
    });
  }
  async function kvSet(key, val) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const q = d.transaction("kv", "readwrite").objectStore("kv").put(val, key);
      q.onsuccess = () => resolve();
      q.onerror = () => reject(q.error);
    });
  }

  async function loadBundle() {
    const bundle = await kvGet("bundle", null);
    if (bundle && Array.isArray(bundle.projects)) return bundle;
    return { projects: [], settings: { weights: { mustHave: 60, niceToHave: 25, experience: 15 } } };
  }
  async function saveBundle(bundle) {
    await kvSet("bundle", bundle);
  }

  function emit(type, payload) {
    (listeners[type] || []).forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(e); }
    });
    if (channel) {
      try { channel.postMessage({ type, payload }); } catch { /* ignore */ }
    }
  }
  if (channel) {
    channel.onmessage = (ev) => {
      const msg = ev.data || {};
      (listeners[msg.type] || []).forEach((fn) => {
        try { fn(msg.payload); } catch (e) { console.error(e); }
      });
    };
  }

  function on(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); }

  function listSummary(p) {
    const scored = (p.candidates || []).filter((c) => c.score != null).length;
    return {
      id: p.id, name: p.name, role: p.role, company: p.company, createdAt: p.createdAt,
      count: (p.candidates || []).length, scored, screening: p.screening,
      topScore: (p.candidates || []).reduce((m, c) => Math.max(m, c.score == null ? 0 : c.score), 0),
    };
  }

  function findP(bundle, id) { return bundle.projects.find((p) => p.id === id); }

  function pushAct(p, text, extra) {
    const E = root.SIQ;
    const item = { id: E.uid("act"), ts: E.nowIso(), text, projectId: p && p.id, ...(extra || {}) };
    p.activity = [item, ...(p.activity || [])].slice(0, 80);
    emit("activity", item);
  }

  const locks = new Set();
  async function screenProject(bundle, projectId, { reset } = { reset: true }) {
    const E = root.SIQ;
    const p = findP(bundle, projectId);
    if (!p || locks.has(projectId)) return;
    locks.add(projectId);
    try {
      if (reset) {
        for (const c of p.candidates) {
          c.score = null; c.rank = null; c.evidence = []; c.scoredAt = null;
          c.verdict = null; c.knockout = ""; c.strengths = []; c.gaps = [];
          c.watchOuts = []; c.interviewQuestions = []; c.drafts = null;
          c.dimensions = null; c.why = []; c.scoreBreakdown = null;
        }
      }
      const pending = p.candidates.filter((c) => c.score == null);
      p.screening = { status: "running", progress: p.candidates.length - pending.length, total: p.candidates.length };
      await saveBundle(bundle);
      emit("project", E.clone(p));
      emit("list", bundle.projects.map(listSummary));
      pushAct(p, "Screening started · " + pending.length + " resumes");
      for (const c of pending) {
        await new Promise((r) => setTimeout(r, 380));
        E.scoreCandidate(p, c);
        E.recomputeRanks(p);
        p.screening.progress += 1;
        await saveBundle(bundle);
        emit("project", E.clone(p));
        pushAct(p, c.name + " scored " + c.score + " · rank " + c.rank, { candidateId: c.id, score: c.score, rank: c.rank });
      }
      p.screening.status = "done";
      await saveBundle(bundle);
      emit("project", E.clone(p));
      emit("list", bundle.projects.map(listSummary));
      pushAct(p, "Screening complete · " + p.candidates.length + " ranked");
    } finally {
      locks.delete(projectId);
    }
  }

  async function rememberFromServer(projects, settings) {
    const bundle = await loadBundle();
    if (settings) bundle.settings = settings;
    for (const p of projects || []) {
      if (!p || !p.id || !p.candidates) continue;
      const i = bundle.projects.findIndex((x) => x.id === p.id);
      if (i >= 0) bundle.projects[i] = p;
      else bundle.projects.unshift(p);
    }
    await saveBundle(bundle);
  }

  async function parseFile(file) {
    const name = file.name || "resume";
    const lower = name.toLowerCase();
    const buf = await file.arrayBuffer();
    let raw = "";
    if (lower.endsWith(".txt") || lower.endsWith(".md") || (file.type || "").startsWith("text/")) {
      raw = new TextDecoder("utf-8").decode(buf);
    } else if (lower.endsWith(".docx") || (file.type || "").includes("wordprocessingml")) {
      if (!root.mammoth) throw new Error(name + ": Word parser missing (vendor/mammoth.min.js).");
      const result = await root.mammoth.extractRawText({ arrayBuffer: buf });
      raw = String(result.value || "");
    } else if (lower.endsWith(".pdf") || (file.type || "").includes("pdf")) {
      if (!root.pdfjsLib) throw new Error(name + ": PDF parser missing (vendor/pdf.min.js).");
      root.pdfjsLib.GlobalWorkerOptions.workerSrc = (function(){try{return new URL("vendor/pdf.worker.min.js", root.location.href).href;}catch(e){return "vendor/pdf.worker.min.js";}})();
      const pdf = await root.pdfjsLib.getDocument({ data: buf }).promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        pages.push(content.items.map((it) => it.str).join(" "));
      }
      raw = pages.join("\n");
    } else if (lower.endsWith(".doc")) {
      throw new Error(name + ": old .doc isn't supported. Save as .docx or PDF.");
    } else {
      throw new Error(name + ": use PDF, Word (.docx), .txt, or .zip");
    }
    raw = String(raw || "").replace(/\u0000/g, "").trim();
    if (raw.length < 40) throw new Error(name + ": could not read enough text");
    const fallback = name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Candidate";
    const first = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || "";
    const cleaned = first.replace(/\s+[-–|•].*$/, "").trim();
    const person = (cleaned && cleaned.length < 80 && /[A-Za-z]/.test(cleaned) && cleaned.split(/\s+/).length <= 6) ? cleaned : fallback;
    return { name: person, raw, filename: name };
  }

  async function ingest(fd) {
    const E = root.SIQ;
    const bundle = await loadBundle();
    const jd = String(fd.get("jd") || "").trim();
    const name = String(fd.get("name") || "Quick screen");
    const projectId = String(fd.get("projectId") || "");
    const screen = String(fd.get("screen") || "true") !== "false";
    const pasted = String(fd.get("resumesText") || "");
    const errors = [];
    const parsed = [];
    const files = fd.getAll("resumes");
    const flat = [];
    for (const f of files) {
      if (!f || !f.size) continue;
      const lower = (f.name || "").toLowerCase();
      if (lower.endsWith(".zip") || (f.type || "").includes("zip")) {
        try {
          if (!root.JSZip) throw new Error(f.name + ": zip needs vendor/jszip.min.js (or multi-select PDF/DOCX instead)");
          const zip = await root.JSZip.loadAsync(await f.arrayBuffer());
          const names = Object.keys(zip.files).sort();
          let n = 0;
          for (const entryName of names) {
            const entry = zip.files[entryName];
            if (!entry || entry.dir) continue;
            const base = entryName.split("/").pop() || "";
            if (!base || base.startsWith(".")) continue;
            const bl = base.toLowerCase();
            if (!(bl.endsWith(".pdf") || bl.endsWith(".docx") || bl.endsWith(".txt") || bl.endsWith(".md"))) continue;
            const buf = await entry.async("arraybuffer");
            flat.push(new File([buf], base));
            n += 1;
            if (flat.length >= 1000) break;
          }
          if (!n) errors.push(f.name + ": zip had no PDF/DOCX/TXT resumes");
        } catch (err) { errors.push(err.message || String(err)); }
      } else {
        flat.push(f);
      }
    }
    for (const f of flat) {
      if (!f || !f.size) continue;
      try { parsed.push(await parseFile(f)); }
      catch (err) { errors.push(err.message || String(err)); }
    }
    parsed.push(...E.splitResumes(pasted));
    if (!parsed.length) {
      const err = new Error(errors.join("; ") || "No readable resumes.");
      err.status = 400;
      throw err;
    }
    let p;
    if (projectId) {
      p = findP(bundle, projectId);
      if (!p) { const e = new Error("not found"); e.status = 404; throw e; }
      const added = parsed.map((r, i) => E.blankCandidate(r, p.candidates.length + i));
      p.candidates.push(...added);
      p.screening = { status: "idle", progress: p.candidates.filter((c) => c.score != null).length, total: p.candidates.length };
      pushAct(p, "Added " + added.length + " file" + (added.length === 1 ? "" : "s"));
    } else {
      if (!jd) { const e = new Error("Paste a job description, then drop the resumes."); e.status = 400; throw e; }
      p = E.createProject({ name, jd, resumesText: parsed, company: "Desk" });
      p.weights = { ...(bundle.settings.weights || E.DEFAULT_WEIGHTS) };
      bundle.projects.unshift(p);
      pushAct(p, "Desk opened · " + p.name + " · " + p.candidates.length + " resumes");
    }
    await saveBundle(bundle);
    emit("project", E.clone(p));
    emit("list", bundle.projects.map(listSummary));
    if (screen) screenProject(bundle, p.id, { reset: !projectId }).catch((err) => console.error(err));
    return { added: parsed.length, errors, project: E.clone(p) };
  }

  async function api(path, opts) {
    const E = root.SIQ;
    const method = ((opts && opts.method) || "GET").toUpperCase();
    let body = {};
    if (opts && opts.body && typeof opts.body === "string") {
      try { body = JSON.parse(opts.body); } catch { body = {}; }
    }
    const bundle = await loadBundle();
    const proj = path.match(/^\/api\/projects\/([^/]+)(.*)$/);

    if (path === "/api/health") return { ok: true, service: "shortlistiq-live", mode: "device" };
    if (path === "/api/projects" && method === "GET") {
      return { projects: bundle.projects.map(listSummary), settings: bundle.settings };
    }
    if (path === "/api/projects" && method === "POST") {
      const p = E.createProject({ name: body.name, jd: body.jd, resumesText: body.resumes || body.resumesText, mustHaves: body.mustHaves, niceToHaves: body.niceToHaves, company: body.company });
      p.weights = { ...(bundle.settings.weights || E.DEFAULT_WEIGHTS) };
      bundle.projects.unshift(p);
      await saveBundle(bundle);
      emit("list", bundle.projects.map(listSummary));
      return E.clone(p);
    }
    if (path === "/api/quick-screen" && method === "POST") {
      const p = E.createProject({ name: body.name || "Quick screen", jd: body.jd, resumesText: body.resumes || body.resumesText, company: "Quick screen" });
      bundle.projects.unshift(p);
      await saveBundle(bundle);
      screenProject(bundle, p.id, { reset: true }).catch(() => {});
      return E.clone(p);
    }
    if (path === "/api/settings" && method === "PATCH") {
      const w = body.weights || {};
      bundle.settings.weights = {
        mustHave: Number(w.mustHave) || bundle.settings.weights.mustHave,
        niceToHave: Number(w.niceToHave) || bundle.settings.weights.niceToHave,
        experience: Number(w.experience) || bundle.settings.weights.experience,
      };
      await saveBundle(bundle);
      emit("settings", bundle.settings);
      return bundle.settings;
    }
    if (!proj) {
      const e = new Error("offline: " + path); e.status = 404; throw e;
    }
    const id = decodeURIComponent(proj[1]);
    const rest = proj[2] || "";
    const p = findP(bundle, id);
    if (!p) { const e = new Error("not found"); e.status = 404; throw e; }

    if (rest === "" && method === "GET") return E.clone(p);
    if (rest === "" && method === "PATCH") {
      if (body.jd != null) { p.jd = String(body.jd); p.mustHaves = E.extractMustHaves(p.jd); p.niceToHaves = E.extractNiceToHaves(p.jd); }
      if (body.name) p.name = String(body.name);
      if (body.goodHires) p.goodHires = body.goodHires;
      if (body.niceToHaves) p.niceToHaves = body.niceToHaves;
      if (body.mustHaves) p.mustHaves = body.mustHaves;
      if (body.rubricLearned) p.rubricLearned = body.rubricLearned;
      if (body.candidates) p.candidates = body.candidates;
      if (body.screening) p.screening = body.screening;
      if (body.interviewProbes) p.interviewProbes = body.interviewProbes;
      await saveBundle(bundle);
      emit("project", E.clone(p));
      return E.clone(p);
    }
    if (rest === "/screen" && method === "POST") {
      screenProject(bundle, p.id, { reset: true }).catch(() => {});
      return { ok: true, screening: "started" };
    }
    if (rest === "/jd-feed" && method === "POST") {
      const note = String(body.note || "").trim();
      const I = root.SIQIntel;
      const mustIn = E.splitCsv(body.mustHaves);
      const niceIn = E.splitCsv(body.niceToHaves);
      const killNice = E.splitCsv(body.killNiceToHaves || body.killNice);
      const antiIn = E.splitCsv(body.antiRequirements);
      p.jdFeed = p.jdFeed || [];
      p.jdFeed.unshift({ id: E.uid("jd"), ts: E.nowIso(), author: body.author || "Hiring manager", note });
      if (note) p.jd += "\n\nHiring manager update (" + (body.author || "Hiring manager") + "):\n" + note;
      if (I && I.parseHmFeedback) {
        const learned = I.parseHmFeedback(note, { mustHaves: p.mustHaves, niceToHaves: p.niceToHaves, antiRequirements: p.antiRequirements, weights: p.weights });
        learned.mustHaves = I.mergeUnique(learned.mustHaves, mustIn);
        learned.niceToHaves = I.mergeUnique(learned.niceToHaves, niceIn);
        learned.antiRequirements = I.mergeUnique(learned.antiRequirements, antiIn);
        learned.killNice = I.mergeUnique(learned.killNice, killNice);
        I.applyLearnedToProject(p, learned, { source: "hm" });
      } else {
        if (mustIn.length) p.mustHaves = E.mergeUnique(p.mustHaves, mustIn);
        else p.mustHaves = E.extractMustHaves(p.jd);
        if (niceIn.length) p.niceToHaves = E.mergeUnique(p.niceToHaves, niceIn);
        p.rubricVersion = (p.rubricVersion || 1) + 1;
      }
      await saveBundle(bundle);
      emit("project", E.clone(p));
      if (body.rescreen !== false) screenProject(bundle, p.id, { reset: true }).catch(() => {});
      return E.clone(p);
    }
    if (rest === "/ask" && method === "POST") {
      return E.assistantAnswer(p, body.question || "", body.candidateId);
    }
    if (rest === "/export" || rest.startsWith("/export?")) {
      const format = (rest.split("format=")[1] || "json").toLowerCase();
      if (format === "memo" || format === "md") return E.buildHiringMemo(p);
      return { project: p.name, shortlist: p.candidates };
    }
    const cand = rest.match(/^\/candidates\/([^/]+)\/(status|notes|interview-feedback)$/);
    if (cand) {
      const c = p.candidates.find((x) => x.id === cand[1]);
      if (!c) { const e = new Error("candidate not found"); e.status = 404; throw e; }
      if (cand[2] === "status") {
        c.status = String(body.status || c.status);
        await saveBundle(bundle);
        emit("project", E.clone(p));
        return { ok: true, candidate: c };
      }
      if (cand[2] === "notes") {
        c.notes = String(body.notes || "");
        await saveBundle(bundle);
        emit("project", E.clone(p));
        return { ok: true };
      }
      if (cand[2] === "interview-feedback") {
        const notes = String(body.notes || body.note || "").trim();
        if (!notes) { const e = new Error("Write what you learned in the interview."); e.status = 400; throw e; }
        const item = {
          id: E.uid("iv"), ts: E.nowIso(), author: body.author || "Interviewer", notes,
          recommendation: body.recommendation || "maybe",
          mustHaves: E.splitCsv(body.mustHaves), niceToHaves: E.splitCsv(body.niceToHaves),
          candidateId: c.id, candidateName: c.name,
        };
        c.interviewFeedback = c.interviewFeedback || [];
        c.interviewFeedback.unshift(item);
        p.interviewLoop = p.interviewLoop || [];
        p.interviewLoop.unshift(item);
        const I = root.SIQIntel;
        if (I && I.parseHmFeedback) {
          const learned = I.parseHmFeedback(notes, { mustHaves: p.mustHaves, niceToHaves: p.niceToHaves, antiRequirements: p.antiRequirements, weights: p.weights });
          learned.mustHaves = I.mergeUnique(learned.mustHaves, item.mustHaves);
          learned.niceToHaves = I.mergeUnique(learned.niceToHaves, item.niceToHaves);
          I.applyLearnedToProject(p, learned, { source: "interview" });
          p.interviewProbes = p.interviewProbes || [];
          for (const m of (learned.mustHaves || []).slice(0, 3)) {
            const q = "Interview loop: probe " + m + " — after " + c.name + ".";
            if (!p.interviewProbes.includes(q)) p.interviewProbes.unshift(q);
          }
          p.interviewProbes = p.interviewProbes.slice(0, 12);
        } else {
          if (item.mustHaves.length) p.mustHaves = E.mergeUnique(p.mustHaves, item.mustHaves);
          if (item.niceToHaves.length) p.niceToHaves = E.mergeUnique(p.niceToHaves, item.niceToHaves);
          p.rubricVersion = (p.rubricVersion || 1) + 1;
        }
        p.jd += "\n\nInterview feedback (" + item.author + ") on " + c.name + ":\n" + notes;
        await saveBundle(bundle);
        emit("project", E.clone(p));
        if (body.rescreen !== false) screenProject(bundle, p.id, { reset: true }).catch(() => {});
        return { ok: true, feedback: item, project: E.clone(p) };
      }
    }
    const e = new Error("offline: " + path); e.status = 404; throw e;
  }

  root.SIQOffline = { api, ingest, rememberFromServer, loadBundle, on, screenProject };
})(typeof window !== "undefined" ? window : globalThis);
