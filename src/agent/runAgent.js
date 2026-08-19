/* The agent loop: call the model, run any tool calls it requests, feed the results
   back, repeat — until the model calls finish (or we hit the step cap). Model-agnostic:
   `callModel` is either the real Anthropic model or the offline mock. */

const initialTask = (session) => {
  const n = session.reviewItems.length;
  return (
    `The deterministic pass auto-merged ${session.autoMergedCount} safe duplicate cluster(s) and left ${n} cluster(s) that need your judgment. ` +
    `Review each one and record a decision. Start by calling list_review_items.`
  );
};

const shortInput = (input) => {
  const s = JSON.stringify(input);
  return s.length > 80 ? s.slice(0, 77) + "…" : s;
};

const runAgent = async ({ session, tools, callModel, system, maxSteps = 40, log = console.log }) => {
  const messages = [{ role: "user", content: initialTask(session) }];

  for (let step = 0; step < maxSteps; step++) {
    const r = await callModel({ system, tools: tools.definitions, messages });
    messages.push({ role: "assistant", content: r.assistantContent });
    if (r.text && r.text.trim()) log("  🤔 " + r.text.trim());

    if (!r.toolCalls.length) break; // model stopped without a tool call

    const results = [];
    for (const tc of r.toolCalls) {
      const out = await tools.execute(tc.name, tc.input);
      if (tc.name !== "list_review_items" && tc.name !== "inspect_record") {
        log(`     ↳ ${tc.name} ${shortInput(tc.input)}`);
      }
      results.push({ type: "tool_result", tool_use_id: tc.id, content: JSON.stringify(out) });
    }
    messages.push({ role: "user", content: results });

    if (session.finished) break;
  }

  return { summary: session.summary || "", decisions: session.decisions, steps: messages.length };
};

export { runAgent };
