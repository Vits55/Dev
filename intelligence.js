/* Browser mirror of lib/intelligence.js */
(function (root) {
const ROLE_RE = /\b((?:staff|principal|senior|lead|junior|associate|intern)?\s*(?:software|backend|frontend|full[\s-]?stack|platform|infra(?:structure)?|sre|devops|data|ml|mobile|android|ios|security|product)?\s*(?:engineer|developer|architect|manager|director|vp|cto|tech\s*lead|swe|sde)(?:\s*[IVX0-9]+)?)\b/gi;

const DOMAIN_MAP = [
  { re: /\b(fintech|payments?|ledger|clearing|trading|banking|card\s*network)\b/i, label: "fintech" },
  { re: /\b(infra(?:structure)?|platform|devops|sre|kubernetes|multi-?cluster)\b/i, label: "infra" },
  { re: /\b(consumer|marketplace|e-?commerce|retail|growth)\b/i, label: "consumer" },
  { re: /\b(ads?|advertising|adtech|programmatic)\b/i, label: "adtech" },
  { re: /\b(health\s*tech|clinical|pharma|medical)\b/i, label: "healthtech" },
  { re: /\b(gaming|game\s*eng)\b/i, label: "gaming" },
  { re: /\b(saas|b2b|enterprise\s*software)\b/i, label: "saas" },
  { re: /\b(crypto|web3|blockchain)\b/i, label: "crypto" },
  { re: /\b(security|appsec|infosec)\b/i, label: "security" },
  { re: /\b(ml|machine\s*learning|ai\b|llm)\b/i, label: "ml" },
];

const STACK_TERMS = [
  "Go", "Golang", "Python", "Java", "TypeScript", "JavaScript", "Rust", "C++", "Kotlin", "Swift",
  "Kubernetes", "K8s", "Docker", "Kafka", "Postgres", "PostgreSQL", "Redis", "gRPC", "GraphQL",
  "AWS", "GCP", "Azure", "Terraform", "Spark", "React", "Node", "Spring", "Django", "Elasticsearch",
  "Prometheus", "Grafana", "OpenTelemetry", "CI/CD", "Linux",
];

const SENIORITY_PATTERNS = [
  { re: /\b(principal|staff|distinguished)\b/i, level: "staff+", signal: "staff/principal title" },
  { re: /\b(tech\s*lead|engineering\s*manager|em\b|director|head of)\b/i, level: "lead", signal: "leadership title" },
  { re: /\b(senior|sr\.?)\b/i, level: "senior", signal: "senior title" },
  { re: /\b(team of\s*(\d+)|managed\s*(\d+)|led\s*(\d+)\s*(engineers?|people|ics?))\b/i, level: "lead", signal: "team-size ownership" },
  { re: /\b(mentored|coached)\b/i, level: "senior", signal: "mentorship" },
  { re: /\b(owned|owner of|end-to-end ownership)\b/i, level: "senior", signal: "ownership language" },
];

function sentenceAt(text, index) {
  const start = Math.max(text.lastIndexOf("\n", index), text.lastIndexOf(".", index), 0);
  let end = text.length;
  const dot = text.indexOf(".", index + 1);
  const nl = text.indexOf("\n", index + 1);
  if (dot >= 0) end = Math.min(end, dot);
  if (nl >= 0) end = Math.min(end, nl);
  return text.slice(start, end);
}

function isNegatedSentence(sent) {
  return /\b(no|not|without|never|none|isn't|isnt|lacking|lack of)\b/i.test(sent);
}

function clipQuote(s, max = 160) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1) + "…";
}

function findQuote(text, re) {
  const m = String(text || "").match(re);
  if (!m) return null;
  const idx = m.index || 0;
  const sent = sentenceAt(text, idx);
  if (isNegatedSentence(sent) && !/must|required/i.test(sent)) {
    return { quote: clipQuote(sent), negated: true, match: m[0] };
  }
  return { quote: clipQuote(sent || m[0]), negated: false, match: m[0] };
}

function extractRoles(text) {
  const roles = [];
  const seen = new Set();
  let m;
  const re = new RegExp(ROLE_RE.source, "gi");
  while ((m = re.exec(text))) {
    const title = m[1].replace(/\s+/g, " ").trim();
    const key = title.toLowerCase();
    if (seen.has(key) || title.length < 5) continue;
    seen.add(key);
    const around = text.slice(Math.max(0, m.index - 40), Math.min(text.length, m.index + title.length + 80));
    const dates = around.match(/((?:20\d{2}|19\d{2})\s*[-–—to]+\s*(?:20\d{2}|19\d{2}|present|current|now))/i);
    roles.push({
      title,
      tenure: dates ? dates[1].replace(/\s+/g, " ") : null,
      quote: clipQuote(sentenceAt(text, m.index)),
    });
    if (roles.length >= 8) break;
  }
  return roles;
}

function extractStack(text) {
  const out = [];
  const lower = text.toLowerCase();
  for (const term of STACK_TERMS) {
    const t = term.toLowerCase();
    let idx = -1;
    if (t.length <= 3) {
      const re = new RegExp(`(?:^|[^a-z0-9])${t.replace("+", "\\+")}(?:[^a-z0-9]|$)`, "i");
      const m = text.match(re);
      idx = m ? m.index : -1;
    } else {
      idx = lower.indexOf(t);
    }
    if (idx < 0) continue;
    const sent = sentenceAt(text, idx);
    if (isNegatedSentence(sent)) {
      out.push({ skill: term, quote: clipQuote(sent), negated: true });
    } else {
      out.push({ skill: term, quote: clipQuote(sent), negated: false });
    }
  }
  return out.slice(0, 16);
}

function extractDomains(text) {
  const hits = [];
  for (const d of DOMAIN_MAP) {
    const q = findQuote(text, d.re);
    if (q && !q.negated) hits.push({ label: d.label, quote: q.quote });
  }
  return hits.slice(0, 4);
}

function extractSeniority(text) {
  const signals = [];
  let level = "ic";
  for (const p of SENIORITY_PATTERNS) {
    const q = findQuote(text, p.re);
    if (!q || q.negated) continue;
    signals.push({ level: p.level, signal: p.signal, quote: q.quote });
    if (p.level === "staff+" || (p.level === "lead" && level !== "staff+")) level = p.level;
    else if (p.level === "senior" && level === "ic") level = "senior";
  }
  return { level, signals: signals.slice(0, 5) };
}

function extractEducation(text, jdText) {
  const edu = [];
  const patterns = [
    { re: /\b(ph\.?d|doctorate)\b[^.\n]{0,60}/i, label: "PhD" },
    { re: /\b(m\.?s\.?|msc|master'?s)[^.\n]{0,60}/i, label: "Master's" },
    { re: /\b(b\.?s\.?|bsc|bachelor'?s|b\.?tech)[^.\n]{0,60}/i, label: "Bachelor's" },
    { re: /\b(aws\s+certified|cka|ckad|pmp|cissp)[^.\n]{0,40}/i, label: "Cert" },
  ];
  const jdWantsEdu = /\b(degree|bachelor|master|phd|computer\s*science|cs\b)\b/i.test(jdText || "");
  for (const p of patterns) {
    const m = text.match(p.re);
    if (m) edu.push({ label: p.label, quote: clipQuote(m[0]), relevant: jdWantsEdu || p.label === "Cert" });
  }
  return jdWantsEdu ? edu : edu.filter((e) => e.relevant).slice(0, 3);
}

function extractAchievements(text) {
  const ach = [];
  const re = /([^.!\n]{10,120}?\b(?:\d+\s*%|\d+x|\d+\s*(?:ms|rps|qps|tb|gb|million|billion|k\b)|reduced|improved|cut|grew|scaled)[^.!\n]{0,80})/gi;
  let m;
  while ((m = re.exec(text))) {
    const quote = clipQuote(m[1]);
    if (quote.length < 20) continue;
    if (isNegatedSentence(quote)) continue;
    ach.push({ quote, metric: true });
    if (ach.length >= 5) break;
  }
  return ach;
}

function detectRedFlags(text, roles) {
  const flags = [];
  // Job hop: many short stints
  const yearSpans = [...String(text).matchAll(/(20\d{2})\s*[-–—]\s*(20\d{2}|present|current)/gi)];
  let shortStints = 0;
  for (const m of yearSpans) {
    const a = Number(m[1]);
    const b = /present|current/i.test(m[2]) ? new Date().getFullYear() : Number(m[2]);
    if (b - a <= 1) shortStints += 1;
  }
  if (shortStints >= 3) {
    flags.push({ kind: "job_hop", label: "Multiple short stints (≤1y) on timeline", quote: null });
  }
  // Gaps: year jump > 2 without coverage
  const years = yearSpans.map((m) => Number(m[1])).sort((a, b) => a - b);
  for (let i = 1; i < years.length; i++) {
    if (years[i] - years[i - 1] >= 3) {
      flags.push({ kind: "gap", label: `Possible timeline gap around ${years[i - 1]}–${years[i]}`, quote: null });
      break;
    }
  }
  // Negated skills claimed nearby
  const negSkill = text.match(/\b(?:no|not|without|never)\s+(?:production\s+)?(kubernetes|k8s|kafka|on-call|distributed|go|golang|python|java)\b/i);
  if (negSkill) {
    flags.push({
      kind: "negated_skill",
      label: `Negated skill language: ${negSkill[0]}`,
      quote: clipQuote(sentenceAt(text, negSkill.index || 0)),
    });
  }
  // Contradictory years
  const yearClaims = [...text.matchAll(/(\d+)\s*\+?\s*years?/gi)].map((m) => Number(m[1]));
  if (yearClaims.length >= 2) {
    const max = Math.max(...yearClaims);
    const min = Math.min(...yearClaims);
    if (max - min >= 8 && max >= 10) {
      flags.push({ kind: "contradiction", label: `Inconsistent year claims (${min}y vs ${max}y)`, quote: null });
    }
  }
  if (roles.length >= 6 && shortStints >= 2) {
    flags.push({ kind: "hop_pattern", label: "Dense role list with short tenures", quote: null });
  }
  return flags.slice(0, 6);
}

function basicParse(raw, fallbackName) {
  const text = String(raw || "");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const name = fallbackName || (lines[0] || "Unknown candidate");
  let years = null;
  const yearMatch = text.match(/(\d+)\s*\+?\s*years?/i);
  if (yearMatch) years = Number(yearMatch[1]);
  let location = null;
  const locLine = lines.find((l) =>
    /·|•/.test(l) && /(bengaluru|bangalore|seattle|hyderabad|mexico|berlin|london|paris|tokyo|remote|city|sf|nyc|ist|india|usa)/i.test(l)
  );
  if (locLine) {
    const parts = locLine.split(/·|•/).map((p) => p.trim());
    const locPart = parts.find((p) =>
      /(bengaluru|bangalore|seattle|hyderabad|mexico|berlin|london|paris|tokyo|remote|city|sf|nyc|ist|india|usa)/i.test(p)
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

function enrichProfile(raw, fallbackName, jdText) {
  const base = basicParse(raw, fallbackName);
  const text = String(raw || "");
  const roles = extractRoles(text);
  if (!base.current && roles[0]) base.current = roles[0].title;
  const stack = extractStack(text);
  const domains = extractDomains(text);
  const seniority = extractSeniority(text);
  const education = extractEducation(text, jdText);
  const achievements = extractAchievements(text);
  const redFlags = detectRedFlags(text, roles);
  const positiveStack = stack.filter((s) => !s.negated);
  const negatedStack = stack.filter((s) => s.negated);
  return {
    ...base,
    roles,
    stack: positiveStack,
    negatedSkills: negatedStack,
    domains,
    seniority,
    education,
    achievements,
    redFlags,
    summaryLine: [
      base.current || (roles[0] && roles[0].title) || "Role unknown",
      base.years != null ? `${base.years}y` : null,
      seniority.level !== "ic" ? seniority.level : null,
      domains[0] ? domains[0].label : null,
      base.location || null,
    ].filter(Boolean).join(" · "),
  };
}

function splitCsvList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || "").split(/[,\n;]/).map((x) => x.trim()).filter(Boolean);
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

function removeMatching(list, kill) {
  const killSet = new Set((kill || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean));
  if (!killSet.size) return Array.isArray(list) ? list.slice() : [];
  return (list || []).filter((x) => !killSet.has(String(x).toLowerCase()));
}

/**
 * Parse free-text HM feedback into structured brief mutations.
 */
function parseHmFeedback(note, { mustHaves = [], niceToHaves = [], antiRequirements = [], weights = null } = {}) {
  const text = String(note || "").trim();
  const learned = {
    mustHaves: [],
    niceToHaves: [],
    antiRequirements: [],
    killNice: [],
    killMust: [],
    weightHints: [],
    calibrations: [],
    rawSignals: [],
  };
  if (!text) return learned;

  function cleanToken(t) {
    return String(t || "")
      .replace(/^(and|or|the|a|an)\s+/i, "")
      .replace(/[.;:,]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function sectionAfter(labelRe) {
    const m = text.match(labelRe);
    if (!m) return "";
    let rest = text.slice(m.index + m[0].length);
    const stop = rest.search(/\b(?:Must-haves?|Nice-to-haves?|Anti[- ]requirements?|Deal[- ]breakers?|Hard\s*no)\s*:|\b(?:No\s+[a-z]|Avoid\s+[a-z]|Systems\s+design\s*>|Like\s+[A-Z]|Reject\s+|Must\s+be\s+)/i);
    if (stop >= 0) rest = rest.slice(0, stop);
    return rest.split(/\n/)[0].trim();
  }

  const mustChunk = sectionAfter(/must[- ]haves?\s*:\s*/i);
  if (mustChunk) learned.mustHaves.push(...splitCsvList(mustChunk).map(cleanToken));
  const niceChunk = sectionAfter(/nice[- ]to[- ]haves?\s*:\s*/i);
  if (niceChunk) learned.niceToHaves.push(...splitCsvList(niceChunk).map(cleanToken));
  const antiChunk = sectionAfter(/(?:anti[- ]requirements?|deal[- ]breakers?|hard\s*no)\s*:\s*/i);
  if (antiChunk) learned.antiRequirements.push(...splitCsvList(antiChunk).map(cleanToken));

  for (const m of text.matchAll(/\bmust\s+be\s+(?:in\s+)?([A-Za-z][A-Za-z0-9+.#-]{1,24})/gi)) {
    learned.mustHaves.push(cleanToken(m[1]));
  }
  for (const m of text.matchAll(/\b(?:needs?|requires?)\s+([a-z][a-z0-9+.#\s-]{2,40})/gi)) {
    let v = cleanToken(m[1]);
    // Prefer multi-word skill phrases: "production Kafka" → Kafka
    const parts = v.split(/\s+/);
    if (parts.length >= 2 && /^(production|strong|solid|deep|hands-on)$/i.test(parts[0])) {
      v = parts.slice(1).join(" ");
    }
    v = cleanToken(v).split(/\s+/).slice(0, 3).join(" ");
    if (!v || /^(to|the|a|an|more|less|production)$/i.test(v)) continue;
    v = v.replace(/\b(stories|experience|skills?|background)\b/gi, "").replace(/\s+/g, " ").trim();
    if (!v) continue;
    learned.mustHaves.push(v);
  }

  for (const m of text.matchAll(/\b(?:no|avoid)\s+([a-z][a-z0-9+.#-]{2,24})\b/gi)) {
    const v = cleanToken(m[1]);
    if (/^(more|less|longer|idea|thanks|need|one|must|nice|ownership|production)$/i.test(v)) continue;
    // "no ownership" is a lack-signal, not an anti-hire for ownership itself
    const around = text.slice(Math.max(0, (m.index || 0) - 2), (m.index || 0) + m[0].length + 8);
    if (/no\s+ownership|lacks?\s+ownership/i.test(around)) continue;
    learned.antiRequirements.push(v);
  }

  for (const m of text.matchAll(/\b(?:drop|kill|remove|depriorit(?:ize|ise))\s+([A-Za-z][A-Za-z0-9+.#-]{1,24})(?:\s+from\s+nice[- ]to[- ]haves?)?/gi)) {
    learned.killNice.push(cleanToken(m[1]));
  }

  if (/\bsystems?\s*design\b/i.test(text) && /\bleetcode|coding\s*rounds?\b/i.test(text)) {
    learned.weightHints.push({ prefer: "systems design", over: "leetcode", note: "systems design > leetcode" });
  }
  if (/\bculture\b/i.test(text) && /\bbrand\b/i.test(text)) {
    learned.weightHints.push({ prefer: "culture", over: "brand names", note: "culture > brand names" });
  }
  // skip bare ">" pairs already covered by multi-word hints above

  for (const m of text.matchAll(/\b(?:like|similar to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b([^.!\n]{0,60})/g)) {
    learned.calibrations.push({ type: "positive", name: m[1], note: clipQuote(("like " + m[1] + (m[2] || "")).trim()) });
  }
  for (const m of text.matchAll(/\b(?:reject|avoid|pass on)\s+([A-Z][a-z]+)?-?\s*style\s+[^.!\n]{5,60}/gi)) {
    learned.calibrations.push({ type: "negative", name: m[1] || "pattern", note: clipQuote(m[0]) });
  }
  if (/\b(?:no ownership|lacks? ownership|ownership concerns?)\b/i.test(text)) {
    learned.calibrations.push({ type: "negative", name: "ownership", note: "ownership concern" });
    learned.mustHaves.push("ownership");
  }
  if (/\b(IST|India|Bengaluru|Bangalore|Hyderabad)\b/i.test(text) && /\b(must|need|only|prefer|timezone|time zone|be in)\b/i.test(text)) {
    learned.mustHaves.push("IST timezone");
  }

  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((x) => {
      const k = String(x).toLowerCase().trim();
      if (!k || k.length > 40 || seen.has(k)) return false;
      // drop tokens that look like leftover sentence fragments
      if (/\b(nice-to-haves?|must-haves?|systems|leetcode|like)\b/i.test(k) && k.includes(" ")) return false;
      seen.add(k);
      return true;
    });
  };
  // Prefer longer timezone label over bare IST
  if (learned.mustHaves.some((x) => /ist timezone/i.test(x))) {
    learned.mustHaves = learned.mustHaves.filter((x) => String(x).toLowerCase() !== "ist");
  }
  learned.mustHaves = dedupe(learned.mustHaves).slice(0, 10);
  learned.niceToHaves = dedupe(learned.niceToHaves).slice(0, 10);
  learned.antiRequirements = dedupe(learned.antiRequirements).slice(0, 10);
  learned.killNice = dedupe(learned.killNice).slice(0, 10);
  learned.killMust = dedupe(learned.killMust).slice(0, 10);

  if (weights && learned.weightHints.length) {
    learned.suggestedWeights = {
      mustHave: Math.min(80, (Number(weights.mustHave) || 60) + 5),
      niceToHave: Math.max(10, (Number(weights.niceToHave) || 25) - 3),
      experience: Number(weights.experience) || 15,
    };
  }
  learned.rawSignals = [
    ...learned.mustHaves.map((x) => "must:" + x),
    ...learned.antiRequirements.map((x) => "anti:" + x),
    ...learned.weightHints.map((w) => w.note),
    ...learned.calibrations.map((c) => c.type + ":" + c.name),
  ].slice(0, 12);
  return learned;
}

function applyLearnedToProject(project, learned, { source = "hm" } = {}) {
  const before = {
    must: (project.mustHaves || []).slice(),
    nice: (project.niceToHaves || []).slice(),
    anti: (project.antiRequirements || []).slice(),
    weights: { ...(project.weights || {}) },
  };
  project.mustHaves = mergeUnique(project.mustHaves, learned.mustHaves || []);
  project.niceToHaves = mergeUnique(project.niceToHaves, learned.niceToHaves || []);
  if (learned.killNice && learned.killNice.length) {
    project.niceToHaves = removeMatching(project.niceToHaves, learned.killNice);
  }
  if (learned.killMust && learned.killMust.length) {
    project.mustHaves = removeMatching(project.mustHaves, learned.killMust);
  }
  project.antiRequirements = mergeUnique(project.antiRequirements || [], learned.antiRequirements || []);
  // Anti-requirements also become must-miss style bars stored separately; scorer checks them as knockouts
  if (learned.suggestedWeights) {
    project.weights = { ...project.weights, ...learned.suggestedWeights };
  }
  project.calibrations = project.calibrations || [];
  for (const c of learned.calibrations || []) {
    project.calibrations.unshift({ ...c, ts: new Date().toISOString(), source });
  }
  project.calibrations = project.calibrations.slice(0, 20);

  project.rubricVersion = (project.rubricVersion || 1) + 1;
  project.rubricLearned = project.rubricLearned || [];
  const chips = [];
  for (const m of learned.mustHaves || []) chips.push({ kind: "must", label: m, source });
  for (const a of learned.antiRequirements || []) chips.push({ kind: "anti", label: a, source });
  for (const k of learned.killNice || []) chips.push({ kind: "kill-nice", label: k, source });
  for (const w of learned.weightHints || []) chips.push({ kind: "weight", label: w.note, source });
  for (const c of learned.calibrations || []) chips.push({ kind: "cal", label: `${c.type}: ${c.name}`, source });
  project.rubricLearned.unshift({
    ts: new Date().toISOString(),
    version: project.rubricVersion,
    source,
    chips,
    signals: learned.rawSignals || [],
  });
  project.rubricLearned = project.rubricLearned.slice(0, 24);

  const after = {
    must: project.mustHaves.slice(),
    nice: (project.niceToHaves || []).slice(),
    anti: (project.antiRequirements || []).slice(),
  };
  return { before, after, chips, version: project.rubricVersion };
}

function profileToStrengths(profile, evidenceHits) {
  const strengths = [];
  for (const e of evidenceHits || []) {
    strengths.push({ label: e.keyword || e.label, quote: e.snippet || e.quote || "" });
  }
  for (const a of (profile.achievements || []).slice(0, 3)) {
    strengths.push({ label: "Metric", quote: a.quote });
  }
  for (const s of (profile.stack || []).slice(0, 4)) {
    if (strengths.some((x) => String(x.label).toLowerCase() === s.skill.toLowerCase())) continue;
    strengths.push({ label: s.skill, quote: s.quote });
  }
  return strengths.slice(0, 8);
}

function profileToWatchOuts(profile, niceUnknown) {
  const watch = [];
  for (const f of profile.redFlags || []) watch.push(f.label + (f.quote ? ` — “${f.quote}”` : ""));
  for (const n of profile.negatedSkills || []) watch.push(`Negated on resume: ${n.skill} — “${n.quote}”`);
  if (profile.years == null) watch.push("Years of experience unknown — not in resume");
  if (!profile.location) watch.push("Location unknown — not in resume");
  if (!profile.current) watch.push("Current role unknown — not in resume");
  for (const kw of niceUnknown || []) watch.push(`Nice-to-have unknown: ${kw}`);
  return watch.slice(0, 10);
}

function buildSmarterQuestions(project, candidate, mustMisses, yearsUnknown, niceUnknown) {
  const qs = [];
  const probes = project.interviewProbes || [];
  for (const p of probes.slice(0, 3)) {
    qs.push(p);
  }
  for (const kw of mustMisses || []) {
    qs.push(`Walk me through production ${kw} at your last shop — what failed and how you recovered.`);
  }
  const anti = project.antiRequirements || [];
  for (const a of anti.slice(0, 2)) {
    qs.push(`HM bar: confirm you are not ${a} — what's the concrete evidence on your side?`);
  }
  const cals = (project.calibrations || []).filter((c) => c.type === "negative").slice(0, 2);
  for (const c of cals) {
    qs.push(`HM flagged “${c.note}” — how would you show the opposite on this team?`);
  }
  if (yearsUnknown) {
    qs.push("Walk me through tenure on your last two roles — dates, scope, and what you owned versus inherited.");
  }
  const flags = (candidate.parsed && candidate.parsed.redFlags) || [];
  for (const f of flags.slice(0, 2)) {
    qs.push(`Resume watch-out: ${f.label}. Can you walk me through that timeline or claim?`);
  }
  for (const kw of (niceUnknown || []).slice(0, 2)) {
    qs.push(`Have you used ${kw} in production, or should we treat that as unknown for this screen?`);
  }
  if (qs.length < 3) {
    qs.push("What production incident did you lead, and what changed after the postmortem?");
    qs.push("Which system did you personally design the failure modes for?");
  }
  // Dedupe
  const seen = new Set();
  const out = [];
  for (const q of qs) {
    const k = q.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(q);
    if (out.length >= 6) break;
  }
  return out;
}

function checkAntiRequirements(raw, antiList) {
  const hits = [];
  for (const anti of antiList || []) {
    const a = String(anti).toLowerCase().trim();
    if (!a) continue;
    // If anti is "agencies" and resume mentions agency/contract shop patterns
    if (/agency|agencies/.test(a) && /\b(agency|staffing\s*firm|body\s*shop)\b/i.test(raw)) {
      hits.push(anti);
      continue;
    }
    // Location/timezone antis are informational — don't auto-knock unless explicit mismatch hard to detect
    if (/ist|timezone|bengaluru|india/.test(a)) continue;
    // Generic: if resume positively claims the anti thing as identity
    const re = new RegExp(`\\b${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "i");
    if (re.test(raw) && !isNegatedSentence(sentenceAt(raw, (raw.toLowerCase().search(a))))) {
      // Only treat as hit for short concrete tokens
      if (a.split(/\s+/).length <= 3 && a.length <= 24) hits.push(anti);
    }
  }
  return hits;
}


  root.SIQIntel = {
    enrichProfile, basicParse, parseHmFeedback, applyLearnedToProject,
    profileToStrengths, profileToWatchOuts, buildSmarterQuestions,
    checkAntiRequirements, mergeUnique, removeMatching, splitCsvList, clipQuote,
  };
})(typeof window !== "undefined" ? window : globalThis);
