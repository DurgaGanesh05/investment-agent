import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const schema = readFileSync(new URL("../../migrations/001_cloudflare_neurons.sql", import.meta.url), "utf8");
export const today = () => Math.floor(Date.now() / 86400000);

export function offlineNeuronDb(t, opening = 0, path = ":memory:") {
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.function("unixepoch", () => BigInt(Math.floor(Date.now() / 1000)));
  db.exec(schema);
  if (opening !== null) db.prepare("INSERT INTO cf_neurons_v1 VALUES ('opening-v1',?,0,'opening',?,?)")
    .run(today(), opening, today());
  const calls = [];
  function query(url, options) {
    assert.ok(url.endsWith("/query"));
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    const { sql, params } = JSON.parse(options.body);
    assert.ok(params.every(p => typeof p === "string"));
    calls.push({ sql, params });
    // Node treats numbered SQLite parameters as named parameters.
    const bindings = Object.fromEntries(params.map((v,i) => ["?" + (i+1),v]));
    const results = db.prepare(sql).all(bindings);
    return Response.json({ success: true, errors: [], result: [{ success: true, results, meta: { changes: results.length } }] });
  }
  function rows() { return db.prepare("SELECT * FROM cf_neurons_v1 WHERE state <> 'opening'").all(); }
  function available() {
    const entries = db.prepare("SELECT * FROM cf_neurons_v1 WHERE day=? OR closed_day=? OR state='pending'").all(today(), today());
    return entries.some(e => e.state === "quota") ? 0 :
      Math.max(0, 6000 - entries.reduce((sum, e) => sum + (e.amount ?? e.reserved), 0));
  }
  return { db, query, calls, rows, available };
}
