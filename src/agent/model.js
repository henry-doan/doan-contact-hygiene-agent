/* Two interchangeable "models". Both return:
     { assistantContent, text, toolCalls: [{ id, name, input }] }
   `assistantContent` is the raw block array to append as the assistant turn. */

/* ---- Real model: Claude via the Anthropic SDK ----
   Lazy-imports the SDK so the offline mock path needs nothing installed. */
const createAnthropicModel = async (config) => {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey: config.apiKey });
  return async ({ system, tools, messages }) => {
    const resp = await client.messages.create({
      model: config.model,
      max_tokens: 1024,
      system,
      tools,
      messages,
    });
    const toolCalls = resp.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input }));
    const text = resp.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    return { assistantContent: resp.content, text, toolCalls };
  };
};

/* ---- Offline mock model ----
   Drives the exact same tool-use loop with a deterministic policy, so the whole
   agent runs with no API key and no cost. It is a STAND-IN for Claude's judgment,
   not a replacement — swap in the real model by setting ANTHROPIC_API_KEY. */
const readLastToolResult = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    const tr = m.content.find((b) => b.type === "tool_result");
    if (tr) {
      try {
        return JSON.parse(tr.content);
      } catch {
        return null;
      }
    }
  }
  return null;
};

const longer = (a, b) => (String(b).replace(/\D/g, "").length > String(a).replace(/\D/g, "").length ? b : a);

const decide = (item) => {
  const conflicts = item.conflicts || [];
  if (!conflicts.length) {
    return { action: "merge", reason: "Same entity by shared email/phone; no field conflicts to resolve." };
  }
  const email = conflicts.find((c) => c.role === "email");
  const phone = conflicts.find((c) => c.role === "phone");
  const addr = conflicts.find((c) => c.role === "address" || /street|address/i.test(c.field));
  if (email) {
    return { action: "escalate", reason: `Two distinct email addresses (${email.values.join(" vs ")}); cannot tell which is current — needs a human.` };
  }
  if (phone) {
    const best = phone.values.reduce((a, b) => longer(a, b));
    return { action: "merge", field_resolutions: { [phone.field]: { value: best } }, reason: "Phone differs only by a missing area code; keeping the most complete number." };
  }
  if (addr) {
    const best = addr.values.reduce((a, b) => (String(b).length > String(a).length ? b : a));
    return { action: "merge", field_resolutions: { [addr.field]: { value: best } }, reason: "Address differs only by abbreviation; keeping the fuller form." };
  }
  return { action: "escalate", reason: "Ambiguous conflict; escalating to be safe." };
};

const mockModel = () => {
  let phase = "start";
  let queue = [];
  let idx = 0;
  const block = (name, input, text) => {
    const content = [];
    if (text) content.push({ type: "text", text });
    content.push({ type: "tool_use", id: "m_" + name + "_" + idx, name, input });
    const toolCalls = [{ id: content[content.length - 1].id, name, input }];
    return { assistantContent: content, text: text || "", toolCalls };
  };

  return async ({ messages }) => {
    if (phase === "start") {
      phase = "listing";
      return block("list_review_items", {}, "Listing the clusters the deterministic pass left for review.");
    }
    if (phase === "listing") {
      queue = readLastToolResult(messages) || [];
      phase = "resolving";
    }
    if (phase === "resolving") {
      if (idx >= queue.length) {
        const text = "Reviewed every queued cluster: merged the format/area-code/abbreviation cases, kept distinct people separate, and escalated the genuine email conflicts.";
        return block("finish", { summary: text }, text);
      }
      const item = queue[idx++];
      const d = decide(item);
      const input = { cluster_id: item.cluster_id, action: d.action, reason: d.reason };
      if (d.field_resolutions) input.field_resolutions = d.field_resolutions;
      return block("resolve_cluster", input, `${item.cluster_id}: ${d.action} — ${d.reason}`);
    }
    return block("finish", { summary: "Done." }, "Done.");
  };
};

export { createAnthropicModel, mockModel };
