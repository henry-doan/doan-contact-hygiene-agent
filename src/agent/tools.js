/* Tool definitions (Anthropic tool-use schema) and an executor bound to the session.
   The session holds the data, the engine result, and the agent's recorded decisions. */

const definitions = [
  {
    name: "list_review_items",
    description: "List the duplicate clusters the deterministic pass could not resolve confidently. Returns each cluster's id, confidence, member records (key fields), and any conflicting fields. Call this first.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "inspect_record",
    description: "Fetch the full, untrimmed record for a given id, when the summary in list_review_items isn't enough to decide.",
    input_schema: {
      type: "object",
      properties: { record_id: { type: "string", description: "The id of the record to inspect." } },
      required: ["record_id"],
    },
  },
  {
    name: "resolve_cluster",
    description: "Record a decision for one cluster.",
    input_schema: {
      type: "object",
      properties: {
        cluster_id: { type: "string", description: "The cluster id from list_review_items." },
        action: { type: "string", enum: ["merge", "keep_separate", "escalate"], description: "What to do with the cluster." },
        field_resolutions: {
          type: "object",
          description: "Only for action=merge with conflicts. Map each conflicting field name to either { value: <chosen value> } or { keep_both: true } to store the rest as secondary.",
          additionalProperties: {
            type: "object",
            properties: { value: { type: "string" }, keep_both: { type: "boolean" } },
          },
        },
        reason: { type: "string", description: "A short explanation of the decision." },
      },
      required: ["cluster_id", "action", "reason"],
    },
  },
  {
    name: "finish",
    description: "Call when every cluster has a decision. Provide a one-paragraph summary of what you did and why.",
    input_schema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
    },
  },
];

const makeTools = (session) => {
  const cols = session.columns;
  const keyFields = ["full_name", "name", "email", "phone", "company", "city", "street", "state"].filter((f) => cols.includes(f));
  const idField = session.roles.id || cols[0];
  const pick = (row) => Object.fromEntries(keyFields.map((f) => [f, row[f]]));
  const findRow = (rid) => session.rows.find((r) => String(r[idField]) === String(rid));

  const normalizeFR = (fr) => {
    const out = {};
    Object.entries(fr || {}).forEach(([field, v]) => {
      out[field] = { value: v?.value, keepBoth: !!(v?.keep_both ?? v?.keepBoth) };
    });
    return out;
  };

  const execute = async (name, input) => {
    if (name === "list_review_items") {
      return session.reviewItems.map((it) => ({
        cluster_id: it.id,
        confidence: it.confidence,
        members: it.memberIndices.map((i) => ({ id: session.rows[i][idField], ...pick(session.rows[i]) })),
        conflicts: (it.pending || []).map((p) => ({ field: p.field, role: p.role, values: p.values })),
      }));
    }
    if (name === "inspect_record") {
      const r = findRow(input.record_id);
      return r ? r : { error: "record not found: " + input.record_id };
    }
    if (name === "resolve_cluster") {
      const it = session.reviewItems.find((x) => x.id === input.cluster_id);
      if (!it) return { error: "unknown cluster_id: " + input.cluster_id };
      session.decisions[it.id] = { action: input.action, fieldResolutions: normalizeFR(input.field_resolutions), reason: input.reason || "" };
      return { ok: true, cluster_id: it.id, recorded: input.action };
    }
    if (name === "finish") {
      session.finished = true;
      session.summary = input.summary || "";
      return { ok: true };
    }
    return { error: "unknown tool: " + name };
  };

  return { definitions, execute };
};

export { makeTools };
