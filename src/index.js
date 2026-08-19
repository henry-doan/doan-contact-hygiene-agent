/* Entry point. Ties the pieces together:
     1. load contacts from the store
     2. deterministic dedupe (engine) — auto-merges the safe clusters
     3. hand the uncertain clusters to the Claude agent (tool-use loop)
     4. finalize → cleaned set + escalated set + change log
     5. report; commit only when DRY_RUN=false */

import { config } from "./config.js";
import { MemoryStore } from "./store/MemoryStore.js";
// import { ApiStore } from "./store/ApiStore.js"; // <- swap in for a real backend
import { runDedupe, buildOutputs, autoRoles } from "./engine/mergely-engine.js";
import { makeTools } from "./agent/tools.js";
import { SYSTEM_PROMPT } from "./agent/systemPrompt.js";
import { createAnthropicModel, mockModel } from "./agent/model.js";
import { runAgent } from "./agent/runAgent.js";

const rule = (s) => console.log("\n" + s + "\n" + "─".repeat(s.length));

const main = async () => {
  rule("Doan Contact Hygiene Agent");
  console.log(`mode: ${config.useMock ? "MOCK model (offline)" : "Claude " + config.model}   ·   ${config.dryRun ? "DRY RUN (no writes)" : "LIVE (will commit)"}`);

  // 1. load
  const store = new MemoryStore(config.dataFile);
  // const store = new ApiStore();   // production: reads/writes via your backend
  const { rows, columns } = await store.load();
  const roles = autoRoles(columns);
  console.log(`\nLoaded ${rows.length} contacts. Detected roles: ${Object.entries(roles).map(([r, c]) => `${r}=${c}`).join(", ")}`);

  // 2. deterministic dedupe
  const rules = { global: { defaultStrategy: "smart", preferLatest: false, strictness: config.strictness }, fields: {} };
  const result = runDedupe(rows, roles, rules);
  result.reviewItems.forEach((it, i) => (it.id = "rc" + (i + 1)));
  console.log(
    `Engine: ${result.clusters.length} duplicate group(s) found — ` +
      `${result.autoMerged.length} auto-merged (safe), ${result.reviewItems.length} need judgment, ${result.singletons.length} unique.`
  );

  if (!result.reviewItems.length) {
    console.log("\nNothing ambiguous to review. The deterministic pass handled everything.");
  }

  // 3. agent
  const session = { rows, columns, roles, result, reviewItems: result.reviewItems, decisions: {}, autoMergedCount: result.autoMerged.length, finished: false, summary: "" };
  const tools = makeTools(session);
  const callModel = config.useMock ? mockModel() : await createAnthropicModel(config);

  if (result.reviewItems.length) {
    rule("Agent working");
    await runAgent({ session, tools, callModel, system: SYSTEM_PROMPT, maxSteps: config.maxSteps });
  }

  // 4. finalize — map the agent's decisions onto the engine review items
  const reviews = session.reviewItems.map((it) => {
    const d = session.decisions[it.id];
    if (!d || d.action === "escalate") return { ...it, decision: "open" };
    if (d.action === "keep_separate") return { ...it, decision: "split" };
    const choices = {};
    (it.pending || []).forEach((p) => {
      const fr = (d.fieldResolutions || {})[p.field];
      if (fr && fr.keepBoth) choices[p.field] = { both: true };
      else choices[p.field] = { value: fr && fr.value != null ? fr.value : p.values[0], both: false };
    });
    return { ...it, decision: "merged", choices };
  });
  const { cleaned, unresolvedRows, allCols } = buildOutputs({ rows, columns }, result, reviews);

  const counts = {
    merged: reviews.filter((r) => r.decision === "merged").length,
    separated: reviews.filter((r) => r.decision === "split").length,
    escalated: reviews.filter((r) => r.decision === "open").length,
  };

  // 5. report
  rule("Decisions");
  session.reviewItems.forEach((it) => {
    const d = session.decisions[it.id] || { action: "escalate", reason: "(no decision — escalated by default)" };
    const ids = it.memberIndices.map((i) => rows[i][roles.id]).join(", ");
    console.log(`  ${it.id} [${d.action}]  records ${ids}\n        ${d.reason}`);
  });

  rule("Summary");
  if (session.summary) console.log(session.summary + "\n");
  console.log(`in: ${rows.length}   auto-merged: ${result.autoMerged.length}   agent-merged: ${counts.merged}   kept-separate: ${counts.separated}   escalated: ${counts.escalated}`);
  console.log(`cleaned records out: ${cleaned.length}   ·   escalated for humans: ${unresolvedRows.length}`);

  const log = {
    timestamp: new Date().toISOString(),
    model: config.useMock ? "mock" : config.model,
    dryRun: config.dryRun,
    summary: session.summary,
    counts: { ...counts, autoMerged: result.autoMerged.length, in: rows.length, out: cleaned.length },
    autoMerges: result.autoMerged.map((m) => ({ kept: m.memberIds[0], mergedFrom: m.memberIds, changes: m.log })),
    agentDecisions: session.reviewItems.map((it) => ({ cluster: it.id, members: it.memberIndices.map((i) => rows[i][roles.id]), ...(session.decisions[it.id] || { action: "escalate" }) })),
  };

  if (config.dryRun) {
    const fs = await import("node:fs");
    fs.mkdirSync("out", { recursive: true });
    fs.writeFileSync("out/plan.json", JSON.stringify(log, null, 2));
    console.log(`\nDRY RUN — wrote the proposed plan to out/plan.json. Nothing was committed. Set DRY_RUN=false to apply.`);
  } else {
    const res = await store.commit({ cleaned, escalated: unresolvedRows, log, columns: allCols });
    console.log(`\nCommitted via ${store.constructor.name} → ${res.written}`);
  }
};

main().catch((e) => {
  console.error("\nAgent run failed:", e.message);
  process.exit(1);
});
