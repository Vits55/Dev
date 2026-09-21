/* ShortlistIQ on-device engine. Same scorer as the server. */
(function (root) {
  const DEFAULT_WEIGHTS = { mustHave: 60, niceToHave: 25, experience: 15 };
const SYNONYMS = {
  go: ["golang", "go lang"],
  golang: ["go"],
  kubernetes: ["k8s", "kube"],
  k8s: ["kubernetes", "kube"],
  postgres: ["postgresql", "psql"],
  postgresql: ["postgres"],
  grpc: ["g rpc", "protobuf", "protocol buffers"],
  kafka: ["apache kafka", "event streaming"],
  distributed: ["distributed systems", "distributed computing"],
  observability: ["metrics", "tracing", "opentelemetry", "prometheus", "grafana"],
  mentorship: ["mentor", "tech lead"],
  "on-call": ["oncall", "pager", "incident response"],
};
function nowIso() { return new Date().toISOString(); }
function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function clone(v) { return JSON.parse(JSON.stringify(v)); }
function parseResume(raw, fallbackName) {
  const text = String(raw || "");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const name = fallbackName || (lines[0] || "Unknown candidate");
  let years = null;
  const yearMatch = text.match(/(\d+)\s*\+?\s*years?/i);
  if (yearMatch) years = Number(yearMatch[1]);
  let location = null;
  const locLine = lines.find((l) =>
    /·|•/.test(l) && /(bengaluru|seattle|hyderabad|mexico|berlin|london|paris|tokyo|remote|city)/i.test(l)
  );
  if (locLine) {
    const parts = locLine.split(/·|•/).map((p) => p.trim());
    const locPart = parts.find((p) =>
      /(bengaluru|seattle|hyderabad|mexico|berlin|london|paris|tokyo|remote|city)/i.test(p)
    );
    if (locPart) location = locPart.trim();
  }
  if (!location) {
    const locMatch = text.match(/Location:\s*([^\n]+)/i);
    if (locMatch) location = locMatch[1].trim();
  }
  let current = null;
  const curMatch = text.match(/Current:\s*([^\n]+)/i);
  if (curMatch) current = curMatch[1].trim();
  const unknown = [];
  if (years == null) unknown.push("years");
  if (!location) unknown.push("location");
  if (!current) unknown.push("current role");
  return { name, years, location, current, unknown };
}

function normalize(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, " ").replace(/\s+/g, " ").trim();
}

function sentenceAt(text, index) {
  const start = Math.max(
    text.lastIndexOf("\n", index),
    text.lastIndexOf(".", index),
    0
  );
  let end = text.length;
  const dot = text.indexOf(".", index + 1);
  const nl = text.indexOf("\n", index + 1);
  if (dot >= 0) end = Math.min(end, dot);
  if (nl >= 0) end = Math.min(end, nl);
  return text.slice(start, end);
}

function isNegatedSentence(sent) {
  return /\b(no|not|without|never|none|isn't|isnt)\b/i.test(sent);
}

function locatePositive(hay, re) {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  let m;
  while ((m = g.exec(hay))) {
    const sent = sentenceAt(hay, m.index);
    if (!isNegatedSentence(sent)) return m.index;
    if (!m[0]) break;
  }
  return -1;
}

function hitIndex(hay, needle) {
  const h = String(hay || "");
  const n = normalize(needle);
  if (!n) return -1;
  const terms = [needle, ...(SYNONYMS[n] || SYNONYMS[String(needle).toLowerCase()] || [])];
  for (const t of terms) {
    const token = String(t).trim();
    if (!token) continue;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = token.length <= 3
      ? new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i")
      : new RegExp(escaped, "i");
    const idx = locatePositive(h, re);
    if (idx >= 0) return idx;
  }
  if (n === "8 years" || n === "8+ years" || n.startsWith("8 ")) {
    const m = h.match(/(\d+)\s*\+?\s*years?/i);
    if (m && Number(m[1]) >= 8) return m.index;
  }
  if (n === "go" || n === "golang") {
    let idx = locatePositive(h, /\bgolang\b/i);
    if (idx >= 0) return idx;
    idx = locatePositive(h, /\bgo\b/i);
    if (idx >= 0) return idx;
  }
  if (n.includes("api")) {
    const idx = locatePositive(h, /\b(rest|http apis?|grpc|api design|public apis?)\b/i);
    if (idx >= 0) return idx;
  }
  if (n.includes("on-call") || n.includes("on call")) {
    const idx = locatePositive(h, /\b(on-call|oncall|pager|incident)\b/i);
    if (idx >= 0) return idx;
  }
  if (n.includes("distributed")) {
    const idx = locatePositive(h, /\bdistributed\b/i);
    if (idx >= 0) return idx;
  }
  return -1;
}

function haystackHas(hay, needle) {
  return hitIndex(hay, needle) >= 0;
}

function snippetAround(raw, keyword) {
  const h = String(raw || "");
  const idx = hitIndex(h, keyword);
  if (idx < 0) return null;
  let sent = sentenceAt(h, idx).replace(/^[.\n\s]+/, "").replace(/\s+/g, " ").trim();
  if (!sent || sent.length < 12) {
    const start = Math.max(0, idx - 42);
    const end = Math.min(h.length, idx + String(keyword).length + 42);
    sent = h.slice(start, end).replace(/\s+/g, " ").trim();
  }
  if (sent.length > 180) {
    const start = Math.max(0, idx - 50);
    const end = Math.min(h.length, idx + 90);
    sent = h.slice(start, end).replace(/\s+/g, " ").trim();
  }
  return sent || null;
}

function dimFromKeywords(raw, keywords) {
  const hits = [];
  for (const kw of keywords) {
    if (haystackHas(raw, kw)) hits.push(kw);
  }
  if (!hits.length) return { score: 0, note: "unknown — not in resume" };
  const score = Math.max(20, Math.min(100, Math.round((hits.length / keywords.length) * 100)));
  const quote = snippetAround(raw, hits[0]);
  return { score, note: quote || hits.slice(0, 3).join(", ") };
}

function scoreDimensions(raw, parsed, evidence) {
  const must = evidence.filter((e) => e.kind === "must");
  const mustHits = must.filter((e) => e.hit);
  let skills;
  if (!must.length) {
    skills = dimFromKeywords(raw, ["go", "kubernetes", "grpc", "postgres", "kafka", "python", "java"]);
  } else if (!mustHits.length) {
    skills = { score: 0, note: "unknown — not in resume" };
  } else {
    skills = {
      score: Math.round((mustHits.length / must.length) * 100),
      note: mustHits.map((e) => e.keyword).join(", "),
    };
  }
  let tenure;
  if (parsed.years == null) tenure = { score: 0, note: "unknown — not in resume" };
  else if (parsed.years >= 12) tenure = { score: 100, note: parsed.years + " years on resume" };
  else if (parsed.years >= 10) tenure = { score: 90, note: parsed.years + " years on resume" };
  else if (parsed.years >= 8) tenure = { score: 80, note: parsed.years + " years on resume" };
  else if (parsed.years >= 6) tenure = { score: 55, note: parsed.years + " years on resume" };
  else tenure = { score: 30, note: parsed.years + " years on resume" };
  return {
    skills,
    tenure,
    projects: dimFromKeywords(raw, ["designed", "built", "launched", "rfc", "design doc", "prototype"]),
    production: dimFromKeywords(raw, ["production", "on-call", "pager", "incident", "slo"]),
    architecture: dimFromKeywords(raw, ["architecture", "distributed", "consistency", "backpressure", "saga", "raft"]),
    scale: dimFromKeywords(raw, ["scale", "rps", "multi-region", "throughput", "peak", "replicas"]),
    reliability: dimFromKeywords(raw, ["slo", "error budget", "postmortem", "retry", "failover", "incident"]),
    impact: dimFromKeywords(raw, ["led", "mentored", "promoted", "owned", "owner"]),
  };
}

function buildInterviewQuestions(mustMisses, yearsUnknown, niceUnknown) {
  const qs = [];
  for (const kw of mustMisses) {
    qs.push(`Walk me through production ${kw} at your last shop — what failed and how you recovered.`);
  }
  if (yearsUnknown) {
    qs.push("Walk me through tenure on your last two roles — dates, scope, and what you owned versus inherited.");
  }
  for (const kw of niceUnknown.slice(0, 2)) {
    qs.push(`Have you used ${kw} in production, or should we treat that as unknown for this screen?`);
  }
  if (qs.length < 3) {
    const extras = [
      "What production incident did you lead, and what changed after the postmortem?",
      "Which system did you personally design the failure modes for?",
      "What is the largest scale you have operated — traffic, data, or regions — and what broke first?",
    ];
    for (const q of extras) {
      if (qs.length >= 5) break;
      if (!qs.includes(q)) qs.push(q);
    }
  }
  return qs.slice(0, 5);
}

function buildDrafts(candidate, project, verdict, knockout, strengths, gaps) {
  const role = project.role || project.name || "this role";
  const first = String(candidate.name || "there").split(/\s+/)[0];
  const cited = strengths.slice(0, 2).map((s) => s.label).filter(Boolean);
  const strengthBit = cited.length ? cited.join(" and ") : "background";
  const outreach = `Hi ${first} — your ${strengthBit} lines up with ${role}. Would you be open to a conversation this week?`;
  const verify = gaps.length ? gaps.slice(0, 3).join(", ") : "tenure, location, and a couple of production details";
  const hold = `Holding ${candidate.name} (score ${candidate.score}) pending verification of: ${verify}. Confirm before advancing.`;
  const decline = knockout
    ? `Thank you for sharing your materials. We are moving forward with profiles closer to this brief (${knockout}). We will keep your resume on file.`
    : `Thank you for sharing your materials. We are not moving forward for this role at this time. We will keep your resume on file.`;
  return { outreach, hold, decline };
}

function scoreCandidate(project, candidate) {
  const weights = project.weights || DEFAULT_WEIGHTS;
  const must = project.mustHaves || [];
  const nice = project.niceToHaves || [];
  const raw = candidate.raw || "";
  candidate.parsed = parseResume(raw, candidate.name, project.jd);
    candidate.profile = candidate.parsed;
  const evidence = [];
  let mustHits = 0;
  for (const kw of must) {
    const hit = haystackHas(raw, kw);
    if (hit) mustHits += 1;
    evidence.push({
      keyword: kw, kind: "must", hit,
      status: hit ? "hit" : "miss",
      snippet: hit ? snippetAround(raw, kw) : null,
    });
  }
  let niceHits = 0;
  for (const kw of nice) {
    const hit = haystackHas(raw, kw);
    if (hit) niceHits += 1;
    evidence.push({
      keyword: kw, kind: "nice", hit,
      status: hit ? "hit" : "unknown",
      snippet: hit ? snippetAround(raw, kw) : null,
    });
  }
  const mustScore = must.length ? (mustHits / must.length) * 100 : 0;
  const niceScore = nice.length ? (niceHits / nice.length) * 100 : 0;
  let expScore = 40;
  if (candidate.parsed.years == null) expScore = 35;
  else if (candidate.parsed.years >= 12) expScore = 100;
  else if (candidate.parsed.years >= 10) expScore = 90;
  else if (candidate.parsed.years >= 8) expScore = 80;
  else if (candidate.parsed.years >= 6) expScore = 55;
  else expScore = 30;
  const wMust = Number(weights.mustHave) || 0;
  const wNice = Number(weights.niceToHave) || 0;
  const wExp = Number(weights.experience) || 0;
  const wSum = wMust + wNice + wExp || 1;
  candidate.score = Math.max(0, Math.min(100, Math.round((mustScore * wMust + niceScore * wNice + expScore * wExp) / wSum)));
  candidate.evidence = evidence;
  candidate.scoredAt = nowIso();

  const mustMisses = evidence.filter((e) => e.kind === "must" && !e.hit).map((e) => e.keyword);
  const niceUnknown = evidence.filter((e) => e.kind === "nice" && !e.hit).map((e) => e.keyword);
  const knockoutMiss = mustMisses.length > 0;
  let verdict = "maybe";
  let knockout = "";
  if (knockoutMiss || candidate.score < 45) {
    verdict = "pass";
    knockout = knockoutMiss
      ? (mustMisses.length === 1
        ? `Missing must-have: ${mustMisses[0]}`
        : `Missing must-haves: ${mustMisses.join(", ")}`)
      : "Score below floor";
  } else if (candidate.score >= 75 && mustMisses.length === 0) {
    verdict = "advance";
  } else {
    verdict = "maybe";
  }
  candidate.verdict = verdict;
  candidate.knockout = knockout;

  const hitEv = evidence.filter((e) => e.hit);
  if (root.SIQIntel) {
    candidate.strengths = root.SIQIntel.profileToStrengths(candidate.parsed, hitEv);
    candidate.watchOuts = root.SIQIntel.profileToWatchOuts(candidate.parsed, niceUnknown);
    for (const e of evidence) {
      if (e.hit && (!e.snippet || e.snippet.length < 20)) candidate.watchOuts.push("Thin evidence for " + e.keyword);
    }
    candidate.watchOuts = candidate.watchOuts.slice(0, 10);
    candidate.interviewQuestions = root.SIQIntel.buildSmarterQuestions(
      project, candidate, mustMisses, candidate.parsed.years == null, niceUnknown
    );
  } else {
    candidate.strengths = hitEv.slice(0, 6).map((e) => ({ label: e.keyword, quote: e.snippet || e.keyword }));
    const watchOuts = [];
    if (candidate.parsed.years == null) watchOuts.push("Years of experience unknown — not in resume");
    if (!candidate.parsed.location) watchOuts.push("Location unknown — not in resume");
    if (!candidate.parsed.current) watchOuts.push("Current role unknown — not in resume");
    for (const kw of niceUnknown) watchOuts.push("Nice-to-have unknown: " + kw);
    candidate.watchOuts = watchOuts.slice(0, 10);
    candidate.interviewQuestions = buildInterviewQuestions(mustMisses, candidate.parsed.years == null, niceUnknown);
  }
  const gaps = mustMisses.slice();
  if (candidate.parsed.years == null) gaps.push("years of experience");
  candidate.gaps = gaps;
  candidate.drafts = buildDrafts(candidate, project, verdict, knockout, candidate.strengths, gaps);
  candidate.dimensions = scoreDimensions(raw, candidate.parsed, evidence);

  const why = [];
  why.push(`Must-haves ${mustHits}/${must.length || 0} (${Math.round(mustScore)}%) at weight ${wMust}.`);
  why.push(`Nice-to-haves ${niceHits}/${nice.length || 0} (${Math.round(niceScore)}%) at weight ${wNice}.`);
  if (candidate.parsed.years == null) why.push("Years of experience unknown — tenure scored as a conservative default.");
  else why.push(`${candidate.parsed.years} years on resume → experience score ${expScore} at weight ${wExp}.`);
  if (mustMisses.length) why.push(`Knockout: missing ${mustMisses.join(", ")}.`);
  else why.push("No must-have misses.");
  why.push(`Weighted total ${candidate.score}/100 → verdict ${verdict}.`);
  candidate.why = why.slice(0, 6);
  candidate.scoreBreakdown = {
    mustHits, mustTotal: must.length, niceHits, niceTotal: nice.length,
    expScore: Math.round(expScore), mustScore: Math.round(mustScore), niceScore: Math.round(niceScore),
  };
  return candidate;
}

  function recomputeRanks(project) {
    const scored = project.candidates.filter((c) => c.score != null)
      .sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)));
    scored.forEach((c, i) => { c.rank = i + 1; });
    project.candidates.filter((c) => c.score == null).forEach((c) => { c.rank = null; });
  }
function splitResumes(blob) {
  const text = String(blob || "").trim();
  if (!text) return [];
  let parts = text.split(/\n\s*[-]{3,}\s*\n|\n\s*[=]{3,}\s*\n/);
  if (parts.length === 1) {
    const named = text.split(/\n(?=[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\s*$)/m);
    if (named.length > 1) parts = named;
  }
  return parts.map((p) => p.trim()).filter(Boolean).map((raw) => {
    const first = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || "Candidate";
    const name = first.replace(/\s+[-–|].*$/, "").trim().slice(0, 80);
    return { name, raw };
  });
}
function extractSection(jd, label) {
  const re = new RegExp(label + "\\s*:\\s*([\\s\\S]*?)(?:\\n\\s*\\n|Nice-to-haves|Must-haves|You will|$)", "i");
  const m = String(jd || "").match(re);
  if (!m) return [];
  return m[1].split(/\n/).map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter((l) => l && l.length < 80);
}
function extractMustHaves(jd) {
  const fromSection = extractSection(jd, "Must-haves");
  return fromSection.length ? fromSection.slice(0, 8) : ["backend", "production"];
}
function extractNiceToHaves(jd) {
  const fromSection = extractSection(jd, "Nice-to-haves");
  return fromSection.length ? fromSection.slice(0, 8) : [];
}

  function mergeUnique(existing, extra) {
    const out = Array.isArray(existing) ? existing.slice() : [];
    const seen = new Set(out.map((x) => String(x).toLowerCase()));
    for (const item of extra || []) {
      const s = String(item).trim();
      if (!s) continue;
      const k = s.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
    }
    return out;
  }
  function splitCsv(v) {
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    return String(v || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  }
function verdictLabel(v) {
  if (v === "advance") return "Advance";
  if (v === "maybe") return "Maybe";
  if (v === "pass") return "Pass";
  return "scoring";
}

function buildHiringMemo(p) {
  const scored = (p.candidates || []).filter((c) => c.score != null)
    .sort((a, b) => (a.rank || 999) - (b.rank || 999));
  const adv = scored.filter((c) => c.verdict === "advance");
  const maybe = scored.filter((c) => c.verdict === "maybe");
  const pass = scored.filter((c) => c.verdict === "pass");
  const lines = [];
  lines.push(`# Hiring-manager memo — ${p.name}`);
  lines.push("");
  lines.push(`Role: ${p.role || p.name}`);
  if (p.company) lines.push(`Company: ${p.company}`);
  lines.push(`Screened: ${scored.length} of ${(p.candidates || []).length}`);
  lines.push(`Generated: ${nowIso()}`);
  lines.push("");
  lines.push("This memo uses resume text and extracted evidence only. Missing stays unknown.");
  lines.push("");
  lines.push("## Recommended Advance");
  if (!adv.length) lines.push("None met the Advance bar (score ≥ 75 with no must-have misses).");
  else {
    for (const c of adv) {
      const why = (c.why || []).slice(0, 3).join(" ");
      const gaps = (c.gaps || []).join(", ") || "none";
      lines.push(`- **${c.name}** — ${c.score} (rank ${c.rank}). ${why} Gaps: ${gaps}.`);
    }
  }
  lines.push("");
  lines.push("## Maybe — verify before advancing");
  if (!maybe.length) lines.push("None.");
  else {
    for (const c of maybe) {
      const why = (c.why || []).slice(0, 2).join(" ");
      const gaps = (c.gaps || []).join(", ") || "none";
      lines.push(`- **${c.name}** — ${c.score}. ${why} Verify: ${gaps}.`);
    }
  }
  lines.push("");
  lines.push("## Pass");
  if (!pass.length) lines.push("None.");
  else {
    for (const c of pass) {
      lines.push(`- **${c.name}** — ${c.score}. Knockout: ${c.knockout || "Score below floor"}.`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
function pickFocus(project, candidateId) {
  if (candidateId) {
    const c = project.candidates.find((x) => x.id === candidateId);
    if (c) return c;
  }
  const done = project.candidates.filter((c) => c.score != null).sort((a, b) => (a.rank || 999) - (b.rank || 999));
  return done[0] || project.candidates[0] || null;
}
function assistantAnswer(project, question, candidateId) {
  const q = String(question || "").trim();
  if (!q) return { answer: "Ask who has a skill, or why A ranks above B. I only use resume text and scores.", citations: [] };
  const lower = q.toLowerCase();
  const citations = [];
  const done = project.candidates.filter((c) => c.score != null);
  const focus = pickFocus(project, candidateId);

  if (/risk|hiring risk|biggest risk/.test(lower)) {
    const lines = [];
    if (focus) {
      const misses = (focus.evidence || []).filter((e) => e.kind === "must" && !e.hit).map((e) => e.keyword);
      const yearsUnknown = !focus.parsed || focus.parsed.years == null;
      lines.push(`${focus.name} (rank ${focus.rank || "—"}, score ${focus.score == null ? "unscored" : focus.score}, ${verdictLabel(focus.verdict)}).`);
      lines.push(`Knockout: ${focus.knockout || "none"}.`);
      lines.push(`Missing must-haves: ${misses.join(", ") || "none"}.`);
      lines.push(`Unknown years: ${yearsUnknown ? "yes — not in resume" : (focus.parsed.years + " years")}.`);
      citations.push({ name: focus.name, note: focus.knockout || "no knockout" });
    }
    const rankedMiss = done.map((c) => ({
      c,
      n: (c.evidence || []).filter((e) => e.kind === "must" && !e.hit).length,
    })).sort((a, b) => b.n - a.n || (a.c.rank || 999) - (b.c.rank || 999));
    if (rankedMiss.length) {
      const worst = rankedMiss[0];
      lines.push("");
      lines.push(`Batch: most must-have misses among scored is ${worst.c.name} (${worst.n}).`);
      lines.push(rankedMiss.slice(0, 5).map((x) => `${x.c.name}: ${x.n} miss${x.n === 1 ? "" : "es"}`).join(" · "));
    }
    return { answer: lines.join("\n"), citations };
  }

  if (/outreach|decline|hold language/.test(lower)) {
    if (!focus) return { answer: "Open a candidate first.", citations };
    const d = focus.drafts || {};
    citations.push({ name: focus.name, note: verdictLabel(focus.verdict) });
    const want = /outreach/.test(lower) ? "outreach" : /decline/.test(lower) ? "decline" : "hold";
    return {
      answer: [
        `${focus.name} drafts (${want}):`,
        `Outreach: ${d.outreach || "—"}`,
        `Hold: ${d.hold || "—"}`,
        `Decline: ${d.decline || "—"}`,
      ].join("\n"),
      citations,
    };
  }

  if (/why .*score|why did .* score|explain the score/.test(lower)) {
    if (!focus || focus.score == null) return { answer: "No score yet for that candidate.", citations };
    const b = focus.scoreBreakdown || {};
    citations.push({ name: focus.name, note: `score ${focus.score}` });
    return {
      answer: [
        `${focus.name} scored ${focus.score} (${verdictLabel(focus.verdict)}).`,
        ...(focus.why || []),
        `Breakdown: must ${b.mustHits ?? "—"}/${b.mustTotal ?? "—"}, nice ${b.niceHits ?? "—"}/${b.niceTotal ?? "—"}, exp ${b.expScore ?? "—"}.`,
      ].join("\n"),
      citations,
    };
  }

  if (/who (has|knows|mentions)|anyone with|which candidate/.test(lower)) {
    const terms = lower.replace(/who (has|knows|mentions)|anyone with|which candidates?|listed|experience|in the (resume|shortlist)/g, " ")
      .split(/[^a-z0-9+.#]+/).filter((w) => w.length > 2 && !["the","and","with","for"].includes(w));
    const hits = [];
    for (const c of project.candidates) {
      const found = terms.filter((t) => haystackHas(c.raw, t));
      if (found.length) {
        hits.push(`${c.name} (${c.score ?? "unscored"}): ${found.join(", ")}`);
        citations.push({ name: c.name, note: found.join(", ") });
      }
    }
    if (!hits.length) {
      return { answer: `None of the ${project.candidates.length} resumes mention ${terms.slice(0, 4).join(", ") || "those terms"}. I will not infer it.`, citations };
    }
    return { answer: hits.join("\n"), citations };
  }

  if (/why .*(above|higher|rank|beat)|compare|versus|\bvs\b/.test(lower)) {
    const named = project.candidates.filter((c) => lower.includes(c.name.toLowerCase().split(" ")[0]));
    const pair = named.length >= 2 ? named.slice(0, 2) : [...done].sort((a, b) => a.rank - b.rank).slice(0, 2);
    if (pair.length < 2) return { answer: "Name two candidates on this desk. I only compare scored evidence.", citations };
    const [a, b] = pair;
    const miss = (c) => (c.evidence || []).filter((e) => e.kind === "must" && !e.hit).map((e) => e.keyword);
    const hit = (c) => (c.evidence || []).filter((e) => e.kind === "must" && e.hit).map((e) => e.keyword);
    citations.push({ name: a.name, note: `rank ${a.rank} score ${a.score}` }, { name: b.name, note: `rank ${b.rank} score ${b.score}` });
    return {
      answer: [
        `${a.name} is rank ${a.rank} at ${a.score}; ${b.name} is rank ${b.rank} at ${b.score}.`,
        `${a.name} must-have hits: ${hit(a).join(", ") || "none"}. Missing: ${miss(a).join(", ") || "none"}.`,
        `${b.name} must-have hits: ${hit(b).join(", ") || "none"}. Missing: ${miss(b).join(", ") || "none"}.`,
        "Ranking uses desk weights on extracted evidence only — unknown is not a hit.",
      ].join("\n"),
      citations,
    };
  }

  if (/shortlist|top|recommend|who should|interview/.test(lower)) {
    const top = [...done].sort((a, b) => a.rank - b.rank).slice(0, 3);
    const clear = done.filter((c) => !(c.evidence || []).some((e) => e.kind === "must" && !e.hit));
    top.forEach((c) => citations.push({ name: c.name, note: `rank ${c.rank} · ${c.score}` }));
    return {
      answer: [
        `${done.length} of ${project.candidates.length} resumes scored.`,
        `${clear.length} hit every listed must-have.`,
        top.length ? `Top: ${top.map((c) => `${c.rank}. ${c.name} (${c.score})`).join(" · ")}` : "No scores yet.",
        "I am a desk analyst, not a hiring decision. Status is yours.",
      ].join("\n"),
      citations,
    };
  }

  const terms = lower.split(/[^a-z0-9+.#]+/).filter((w) => w.length > 3);
  const hits = project.candidates.filter((c) => terms.some((t) => haystackHas(c.raw, t)));
  hits.forEach((c) => citations.push({ name: c.name, note: "mentioned in resume" }));
  if (!hits.length) {
    return { answer: "No resume on this desk supports that. Missing stays unknown — I will not invent a candidate fact.", citations };
  }
  return { answer: `Matching: ${hits.map((c) => `${c.name}${c.score != null ? " (" + c.score + ")" : ""}`).join(", ")}.`, citations };
}


  function blankCandidate(r, i) {
    return {
      id: uid("cand"),
      name: r.name || ("Candidate " + (i + 1)),
      raw: r.raw,
      filename: r.filename || null,
      parsed: parseResume(r.raw, r.name),
      score: null, rank: null, status: "screen", evidence: [], notes: "", scoredAt: null,
      interviewFeedback: [],
    };
  }

  function createProject({ name, jd, resumesText, mustHaves, niceToHaves, company }) {
    const parsedResumes = Array.isArray(resumesText) ? resumesText : splitResumes(resumesText || "");
    const mh = Array.isArray(mustHaves) && mustHaves.length ? mustHaves.map((s) => String(s).trim()).filter(Boolean) : extractMustHaves(jd);
    const nh = Array.isArray(niceToHaves) && niceToHaves.length ? niceToHaves.map((s) => String(s).trim()).filter(Boolean) : extractNiceToHaves(jd);
    return {
      id: uid("proj"),
      name: (name || "Untitled desk").trim() || "Untitled desk",
      role: (name || "Untitled desk").trim(),
      company: (company || "Desk").trim(),
      createdAt: nowIso(),
      jd: String(jd || "").trim(),
      mustHaves: mh,
      niceToHaves: nh,
      weights: { ...DEFAULT_WEIGHTS },
      screening: { status: "idle", progress: 0, total: parsedResumes.length },
      candidates: parsedResumes.map((r, i) => blankCandidate(r, i)),
      notes: "",
      activity: [],
      jdFeed: [],
      interviewLoop: [],
    };
  }

  root.SIQ = {
    DEFAULT_WEIGHTS, nowIso, uid, clone,
    parseResume, scoreCandidate, recomputeRanks, splitResumes,
    extractMustHaves, extractNiceToHaves, mergeUnique, splitCsv,
    createProject, blankCandidate, assistantAnswer, buildHiringMemo, verdictLabel,
    haystackHas: typeof haystackHas === "function" ? haystackHas : undefined,
    intel: root.SIQIntel || null,
  };
})(typeof window !== "undefined" ? window : globalThis);
