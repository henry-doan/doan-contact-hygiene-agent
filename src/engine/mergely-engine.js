/**
 * mergely-engine.js
 * ---------------------------------------------------------------------------
 * Pure entity-resolution engine. No React, no DOM, no file or network I/O.
 * Runs identically in the browser, in Node, or on a server in a batch job.
 *
 *   import { runDedupe, buildOutputs, autoRoles } from "./mergely-engine.js";
 *   const result = runDedupe(rows, roles, rules);
 *
 * `rows`  : array of plain record objects (from a file, an API, or a DB query)
 * `roles` : { name, firstName, lastName, email, phone, address, city, state,
 *             zip, country, id, updatedAt }  -> maps a role to a column name
 * `rules` : { global: { defaultStrategy, preferLatest, strictness },
 *             fields: { <role|column>: strategy } }
 * ---------------------------------------------------------------------------
 */

/* ---------- normalization ---------- */
export const normEmail = (s) => String(s ?? "").trim().toLowerCase();
export function normPhone(s) { return String(s ?? "").replace(/\D/g, ""); }
export const phoneKey = (s) => { const d = normPhone(s); return d.length >= 10 ? d.slice(-10) : d; };
const TITLES = new Set(["mr", "mrs", "ms", "dr", "prof", "mx", "sir"]);
export function nameTokens(s) {
  return String(s ?? "").toLowerCase().replace(/[.,]/g, " ").replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((t) => t && !TITLES.has(t));
}
export const nameKey = (s) => nameTokens(s).sort().join(" ");
const trimv = (s) => String(s ?? "").trim();

/* ---------- Jaro-Winkler ---------- */
function jaro(a, b) {
  if (a === b) return 1; if (!a.length || !b.length) return 0;
  const md = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array(a.length).fill(false), bm = new Array(b.length).fill(false);
  let m = 0;
  for (let i = 0; i < a.length; i++) { const lo = Math.max(0, i - md), hi = Math.min(i + md + 1, b.length); for (let j = lo; j < hi; j++) { if (bm[j] || a[i] !== b[j]) continue; am[i] = bm[j] = true; m++; break; } }
  if (!m) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < a.length; i++) { if (!am[i]) continue; while (!bm[k]) k++; if (a[i] !== b[k]) t++; k++; }
  t /= 2;
  return (m / a.length + m / b.length + (m - t) / m) / 3;
}
export function jaroWinkler(a, b) { const j = jaro(a, b); let p = 0; while (p < 4 && a[p] && a[p] === b[p]) p++; return j + p * 0.1 * (1 - j); }

/* ---------- thresholds & roles ---------- */
export const THRESH = { loose: { probable: 0.45, definite: 0.78 }, normal: { probable: 0.55, definite: 0.85 }, strict: { probable: 0.66, definite: 0.9 } };
export const ROLE_DEFS = [
  ["id", /^id$|_id$|^uuid$|^pk$/i], ["email", /e-?mail/i], ["phone", /phone|mobile|tel|cell/i],
  ["firstName", /first.?name|fname|given/i], ["lastName", /last.?name|lname|surname|family/i], ["name", /full.?name|^name$|contact|company/i],
  ["address", /address|street|addr/i], ["city", /city|town/i], ["state", /state|province|region/i], ["zip", /zip|postal|postcode/i], ["country", /country/i],
  ["updatedAt", /updated|modified|last.?seen|timestamp|date/i],
];
export function autoRoles(cols) {
  const roles = {}; const used = new Set();
  for (const [role, re] of ROLE_DEFS) { const c = cols.find((c) => re.test(c) && !used.has(c)); if (c) { roles[role] = c; used.add(c); } }
  return roles;
}
export function makeRoleOf(roles) { const inv = {}; Object.entries(roles).forEach(([role, col]) => { if (col) inv[col] = role; }); return (col) => inv[col] || "other"; }

/* ---------- matching + clustering ---------- */
function uf(n) { const p = Array.from({ length: n }, (_, i) => i); const find = (x) => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }; const union = (a, b) => { p[find(a)] = find(b); }; return { find, union }; }
export function scorePair(a, b) {
  let s = 0;
  const eMatch = a.e && b.e && a.e === b.e;
  const pMatch = a.p && b.p && a.p === b.p;
  if (eMatch) s += 0.6; if (pMatch) s += 0.5;
  if (a.nk && b.nk) s += jaroWinkler(a.nk, b.nk) * 0.4; else if (eMatch || pMatch) s += 0.15;
  return Math.min(1, s);
}
export function buildClusters(records, roles, thresholds) {
  const meta = records.map((r) => ({
    e: roles.email ? normEmail(r[roles.email]) : "",
    p: roles.phone ? phoneKey(r[roles.phone]) : "",
    nk: roles.name ? nameKey(r[roles.name]) : (roles.firstName || roles.lastName ? nameKey(`${r[roles.firstName] || ""} ${r[roles.lastName] || ""}`) : ""),
  }));
  const blocks = new Map();
  const addB = (k, i) => { if (!k) return; if (!blocks.has(k)) blocks.set(k, []); blocks.get(k).push(i); };
  meta.forEach((m, i) => { if (m.e) addB("e:" + m.e, i); if (m.p) addB("p:" + m.p, i); if (m.nk) addB("n:" + m.nk.slice(0, 4), i); });
  const u = uf(records.length); const edges = []; const seen = new Set();
  for (const idxs of blocks.values()) {
    if (idxs.length < 2 || idxs.length > 600) continue;
    for (let a = 0; a < idxs.length; a++) for (let b = a + 1; b < idxs.length; b++) {
      const i = idxs[a], j = idxs[b]; const key = i < j ? i + "_" + j : j + "_" + i;
      if (seen.has(key)) continue; seen.add(key);
      const sc = scorePair(meta[i], meta[j]);
      if (sc >= thresholds.probable) { u.union(i, j); edges.push({ i, j, sc }); }
    }
  }
  const groups = new Map();
  records.forEach((_, i) => { const r = u.find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const probableRoot = new Set();
  edges.forEach((e) => { if (e.sc < thresholds.definite) probableRoot.add(u.find(e.i)); });
  const clusters = []; const singletons = [];
  for (const [root, idxs] of groups) { if (idxs.length > 1) clusters.push({ indices: idxs, confidence: probableRoot.has(root) ? "probable" : "definite" }); else singletons.push(idxs[0]); }
  return { clusters, singletons, meta };
}

/* ---------- merge a cluster ---------- */
function normForCompare(role, v) { if (role === "email") return normEmail(v); if (role === "phone") return phoneKey(v); return trimv(v).toLowerCase(); }
function bestRepr(role, vals) {
  const nonEmpty = vals.filter((v) => trimv(v) !== ""); if (!nonEmpty.length) return "";
  if (role === "email") return normEmail(nonEmpty[0]);
  if (role === "phone") return nonEmpty.slice().sort((a, b) => normPhone(b).length - normPhone(a).length)[0];
  return nonEmpty.slice().sort((a, b) => trimv(b).length - trimv(a).length)[0];
}
export function mergeCluster(records, indices, roleOf, rules, roles) {
  let members = indices.map((i) => records[i]);
  if (rules.global.preferLatest && roles.updatedAt) members = members.slice().sort((x, y) => String(y[roles.updatedAt]).localeCompare(String(x[roles.updatedAt])));
  const cols = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
  const merged = {}; const pending = []; const log = []; const extraCols = [];
  for (const col of cols) {
    const role = roleOf(col);
    const vals = members.map((m) => m[col]);
    if (role === "id" || role === "updatedAt") { merged[col] = vals.find((v) => trimv(v) !== "") ?? ""; continue; }
    const distinct = new Map();
    vals.forEach((v) => { if (trimv(v) === "") return; const k = normForCompare(role, v); if (!distinct.has(k)) distinct.set(k, v); });
    const someEmpty = vals.some((v) => trimv(v) === "");
    if (distinct.size === 0) { merged[col] = ""; continue; }
    if (distinct.size === 1) {
      merged[col] = bestRepr(role, [...distinct.values()]);
      const original = vals.find((v) => trimv(v) !== "");
      if (someEmpty) log.push({ field: col, type: "filled", detail: `filled from another record -> "${merged[col]}"` });
      else if (trimv(original) !== trimv(merged[col])) log.push({ field: col, type: "normalized", detail: `unified formatting -> "${merged[col]}"` });
      continue;
    }
    const strat = rules.fields[role] || rules.fields[col] || rules.global.defaultStrategy;
    const origVals = [...distinct.values()];
    if (strat === "first") { merged[col] = bestRepr(role, [members.find((m) => trimv(m[col]) !== "")?.[col]]); log.push({ field: col, type: "resolved", detail: `conflict -> kept first ("${merged[col]}")` }); }
    else if (strat === "latest") { const lm = members.find((m) => trimv(m[col]) !== ""); merged[col] = lm ? lm[col] : origVals[0]; log.push({ field: col, type: "resolved", detail: `conflict -> kept latest ("${merged[col]}")` }); }
    else if (strat === "primarySecondary") { merged[col] = origVals[0]; merged[col + "_secondary"] = origVals.slice(1).join("; "); if (!extraCols.includes(col + "_secondary")) extraCols.push(col + "_secondary"); log.push({ field: col, type: "resolved", detail: `kept "${origVals[0]}" as primary, ${origVals.length - 1} as secondary` }); }
    else { pending.push({ field: col, role, values: origVals }); merged[col] = origVals[0]; }
  }
  const memberIds = roles.id ? indices.map((i) => records[i][roles.id]).filter((x) => x != null && x !== "") : indices.map((i) => i + 1);
  return { merged, pending, log, memberIndices: indices, memberIds, extraCols };
}

/* ---------- top-level orchestration ---------- */
export function runDedupe(rows, roles, rules) {
  const th = THRESH[rules.global.strictness] || THRESH.normal;
  const { clusters, singletons } = buildClusters(rows, roles, th);
  const roleOf = makeRoleOf(roles);
  const merged = clusters.map((c) => ({ ...c, ...mergeCluster(rows, c.indices, roleOf, rules, roles) }));
  const reviewItems = []; const autoMerged = [];
  merged.forEach((m) => { (m.confidence === "probable" || m.pending.length > 0 ? reviewItems : autoMerged).push(m); });
  return { clusters, singletons, autoMerged, reviewItems };
}

/**
 * buildOutputs — turn a dedupe result + review decisions into final datasets.
 * `reviews` items may carry { decision: 'merged'|'split'|'open', choices }.
 * Anything left 'open' (the default) goes to the unresolved set — which is
 * exactly the batch/server behavior: auto-merge what's safe, list the rest.
 */
export function buildOutputs(data, result, reviews) {
  const cols = [...data.columns]; const extra = new Set(); const cleaned = []; const unresolvedRows = [];
  result.singletons.forEach((i) => cleaned.push(data.rows[i]));
  result.autoMerged.forEach((m) => { m.extraCols.forEach((c) => extra.add(c)); cleaned.push(m.merged); });
  (reviews || []).forEach((r) => {
    const decision = r.decision || "open";
    if (decision === "merged") {
      const m = { ...r.merged };
      (r.pending || []).forEach((p) => { const ch = (r.choices || {})[p.field] || { value: p.values[0] }; if (ch.both) { m[p.field] = p.values[0]; m[p.field + "_secondary"] = p.values.slice(1).join("; "); extra.add(p.field + "_secondary"); } else m[p.field] = ch.value; });
      (r.extraCols || []).forEach((c) => extra.add(c)); cleaned.push(m);
    } else if (decision === "split") { r.indices.forEach((i) => cleaned.push(data.rows[i])); }
    else { r.indices.forEach((i) => unresolvedRows.push(data.rows[i])); }
  });
  const allCols = [...cols, ...[...extra].filter((c) => !cols.includes(c))];
  return { cleaned, unresolvedRows, allCols };
}
