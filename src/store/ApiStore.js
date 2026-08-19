/* ApiStore — production store. Same interface as MemoryStore, but reads/writes
   through YOUR backend's HTTP API. The browser/agent never holds DB credentials;
   your service owns the database access.

   Implement these routes server-side:
     GET  {baseUrl}/contacts            -> { rows: [...], columns: [...] }
     POST {baseUrl}/contacts/merge      <- { records: [...] }     (apply cleaned set)
     POST {baseUrl}/contacts/escalated  <- { records: [...] }     (queue for a human)
     POST {baseUrl}/contacts/changelog  <- { ...log }             (audit trail)

   Swap MemoryStore -> ApiStore in src/index.js and the agent is unchanged. */

class ApiStore {
  constructor(opts = {}) {
    this.base = opts.baseUrl || process.env.API_BASE_URL || "http://localhost:8000/api";
    this.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (process.env.API_TOKEN) this.headers.Authorization = `Bearer ${process.env.API_TOKEN}`;
  }

  async load() {
    const res = await fetch(`${this.base}/contacts`, { headers: this.headers });
    if (!res.ok) throw new Error(`contacts load failed: ${res.status}`);
    const j = await res.json();
    const rows = j.rows ?? j;
    const columns = j.columns ?? Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
    return { rows, columns };
  }

  async _post(pathname, body) {
    const res = await fetch(`${this.base}${pathname}`, { method: "POST", headers: this.headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${pathname} failed: ${res.status}`);
    return res.json().catch(() => ({}));
  }

  async commit({ cleaned, escalated, log }) {
    await this._post("/contacts/merge", { records: cleaned });
    await this._post("/contacts/escalated", { records: escalated });
    await this._post("/contacts/changelog", log);
    return { written: this.base };
  }
}

export { ApiStore };
