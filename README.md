# Doan Contact Hygiene Agent

An autonomous **Claude agent** that keeps a contact/customer database clean. It dedupes the
obviously-safe duplicates with deterministic code, then uses Claude (via tool-use, in a loop)
to make the **judgment calls** the rules can't safely make — deciding, per ambiguous cluster,
whether to **merge**, **keep separate**, or **escalate to a human** — and never destroys data.

It runs **offline out of the box** (a built-in mock model drives the loop with no API key),
so you can watch the whole thing work, then drop in your key for the real agent.

---

## Why this is an "agent" (not just a script)

The defining traits — a loop, real tools, and autonomy — are all here, but split sensibly:

- **Deterministic engine does the cheap, safe, high-volume work.** Normalizing emails/phones,
  blocking, fuzzy-matching, and auto-merging clusters that differ only by formatting or a
  filled-in blank — that's plain code (the tested Mergely engine). No LLM, no tokens, no risk.
- **The agent does the judgment.** Claude only ever sees the clusters the engine flagged as
  *uncertain*. In a tool-use loop it lists them, optionally inspects full records, and records a
  decision for each, guided by a strict no-data-loss policy. When it can't be sure, it escalates
  — escalating is always safe; a wrong merge is not.

This keeps cost bounded and the risky/repetitive parts deterministic, while using the model only
where reasoning actually adds value.

---

## What a run looks like

```
Engine: 8 duplicate group(s) found — 4 auto-merged (safe), 4 need judgment, 5 unique.

Agent working
  🤔 Listing the clusters the deterministic pass left for review.
     ↳ resolve_cluster rc1 escalate   (two distinct emails — needs a human)
     ↳ resolve_cluster rc3 merge      (address differs only by "St" vs "Street")
     ↳ resolve_cluster rc4 merge      (phone differs only by a missing area code)
  🤔 finish

in: 22   auto-merged: 4   agent-merged: 2   kept-separate: 0   escalated: 2
cleaned records out: 11   ·   escalated for humans: 4
```

Output (cleaned set, escalated set, and a full change log) is written to `out/`. In dry-run it's
a single `out/plan.json` proposal; nothing touches your data.

---

## Getting started

Requires Node 20+ (uses `--env-file` and `fetch`).

```bash
yarn install                 # or: npm install
cp .env.example .env

# Run it — with no API key it uses the offline mock model:
node src/index.js

# Run against real Claude: put ANTHROPIC_API_KEY in .env, then:
node --env-file=.env src/index.js     # (yarn dev)
```

By default `DRY_RUN=true` — the agent decides and reports but commits nothing. Set
`DRY_RUN=false` only when you're ready to write changes.

API key + model details: https://docs.claude.com/en/api/overview

---

## How it works (the pipeline)

```
 store.load()            src/store/*          rows + columns (CSV today, your API later)
        │
        ▼
 runDedupe()             src/engine/…         auto-merges SAFE clusters, queues UNCERTAIN ones
        │
        ▼
 runAgent()              src/agent/runAgent   tool-use loop over the uncertain clusters:
   ├─ list_review_items                         see the queue (members + conflicts)
   ├─ inspect_record                            pull a full record if needed
   └─ resolve_cluster  (merge | keep_separate | escalate, + field choices + reason)
        │
        ▼
 buildOutputs()          src/engine/…         cleaned set + escalated set + change log
        │
        ▼
 store.commit()          (only if DRY_RUN=false)
```

---

## Project structure — where things are

```
doan-contact-hygiene-agent/
├── package.json
├── .env.example            # config: API key, model, DRY_RUN, data file
├── data/
│   └── contacts.sample.csv # 22 messy rows covering every dedupe pattern
└── src/
    ├── index.js            # orchestration: load → dedupe → agent → finalize → report
    ├── config.js           # env-driven settings
    ├── engine/
    │   └── mergely-engine.js  # pure dedupe engine (normalize, cluster, merge, buildOutputs)
    ├── store/
    │   ├── MemoryStore.js     # CSV-backed dev store; "commits" to out/
    │   └── ApiStore.js        # production stub: reads/writes via YOUR backend HTTP API
    └── agent/
        ├── systemPrompt.js    # the agent's policy (when to merge / separate / escalate)
        ├── tools.js           # tool schemas + executor bound to the run's session
        ├── model.js           # real Claude (Anthropic SDK) + offline mock, one interface
        └── runAgent.js        # the tool-use loop
```

---

## Connecting your database

`MemoryStore` reads a CSV so you can try it immediately. For production, swap to `ApiStore`
(one line in `src/index.js`) and implement four routes on **your** backend — the agent never
holds DB credentials; your service owns the database:

```
GET  /api/contacts            -> { rows, columns }
POST /api/contacts/merge      <- { records }   (apply the cleaned set)
POST /api/contacts/escalated  <- { records }   (queue for a human)
POST /api/contacts/changelog  <- { ...log }    (audit trail)
```

## Running on a schedule

It's a plain Node entry point, so schedule it however you already run jobs: a cron entry
(`0 3 * * * cd /path && node --env-file=.env src/index.js`), a Kubernetes CronJob, a GitHub
Actions scheduled workflow, or a hosted scheduler. Keep `DRY_RUN=true` until you trust its
decisions on your real data.

---

## Safety model

- **Dry run by default** — no writes until you opt in.
- **No data loss** — a losing value is kept as secondary or the cluster is escalated; it's never
  silently dropped.
- **Escalation over guessing** — genuinely ambiguous clusters go to a human queue.
- **Bounded** — the agent only sees uncertain clusters, and the loop has a `MAX_STEPS` cap.

---

## Notes

- Code style: every function is a `const` arrow function with explicit semicolons.
- The mock model in `src/agent/model.js` is a deterministic stand-in for Claude's judgment so
  the project runs with no key — it is **not** a replacement; set `ANTHROPIC_API_KEY` for the
  real agent.
