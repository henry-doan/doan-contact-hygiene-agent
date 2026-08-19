/* MemoryStore — loads contacts from a CSV file and "commits" by writing result
   files to ./out. Good for development and for seeing the agent work end-to-end. */

import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";

class MemoryStore {
  constructor(file) {
    this.file = file;
    this.rows = [];
    this.columns = [];
  }

  async load() {
    const txt = fs.readFileSync(this.file, "utf8");
    const res = Papa.parse(txt, { header: true, skipEmptyLines: true });
    this.rows = res.data;
    this.columns = res.meta.fields || Object.keys(this.rows[0] || {});
    return { rows: this.rows, columns: this.columns };
  }

  async commit({ cleaned, escalated, log, columns }) {
    const dir = "out";
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "cleaned.csv"), Papa.unparse(cleaned, { columns }));
    fs.writeFileSync(path.join(dir, "escalated.csv"), Papa.unparse(escalated, { columns }));
    fs.writeFileSync(path.join(dir, "changelog.json"), JSON.stringify(log, null, 2));
    return { written: dir };
  }
}

export { MemoryStore };
