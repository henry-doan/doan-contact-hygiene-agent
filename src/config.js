/* Configuration, read from environment (use `node --env-file=.env`). */

const env = process.env;

const config = {
  apiKey: env.ANTHROPIC_API_KEY || "",
  model: env.MODEL || "claude-sonnet-4-5",
  dryRun: env.DRY_RUN !== "false", // safe default: don't write
  // Use the offline mock when explicitly asked, or whenever there's no API key.
  useMock: env.USE_MOCK === "true" || !env.ANTHROPIC_API_KEY,
  dataFile: env.DATA_FILE || "data/contacts.sample.csv",
  maxSteps: Number(env.MAX_STEPS || 40),
  strictness: env.STRICTNESS || "normal",
};

export { config };
