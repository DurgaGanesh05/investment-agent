import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { offlineNeuronDb, today } from "./fixtures/offlineNeuronDb.js";
import { createNeuronStore } from "../src/services/cloudflareNeuronStore.js";
import { reconcileUsage } from "../src/services/cloudflareNeuronLimiter.js";

const reserve = (store = createNeuronStore()) => store.reserve({}, 3213, 1600);
const usage = { prompt_tokens: 3021, completion_tokens: 601, total_tokens: 3622 };
const DAY = 86400000;
function setup(t, opening = 0, path) {
  const ledger = offlineNeuronDb(t, opening, path);
  t.mock.method(globalThis, "fetch", (...args) => ledger.query(...args));
  return ledger;
}

test("two real SQLite writers race for the final reservation, only one wins", async t => {
  const dir = mkdtempSync(join(tmpdir(), "neuron-"));
  const path = join(dir, "race.db");
  const ledger = setup(t, 5788, path);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sample = await reserve();
  await sample.release();
  const { sql, params } = ledger.calls[0];
  const gate = new SharedArrayBuffer(4);
  const race = () => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData: d } = require("node:worker_threads");
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(d.path);
      db.exec("PRAGMA busy_timeout=3000");
      db.function("unixepoch", () => BigInt(d.params[1])*86400n);
      const stmt = db.prepare(d.sql);
      const gate = new Int32Array(d.gate);
      Atomics.add(gate,0,1);
      Atomics.notify(gate,0);
      Atomics.wait(gate,0,1,3000);
      const rows = stmt.all(Object.fromEntries(d.params.map((p,i) => ["?"+(i+1),p])));
      db.close();
      parentPort.postMessage(rows.length);
    `, { eval: true, workerData: { sql, path, gate, params: [randomUUID(), ...params.slice(1)] } });
    worker.once("message",resolve);
    worker.once("error",reject);
  });
  assert.deepEqual((await Promise.all([race(),race()])).sort(), [0,1]);
  assert.equal(ledger.available(),0);
  assert.equal(ledger.rows().filter(row => row.state === "pending").length,1);
});

test("one Neuron over remaining allowance is refused", async t => {
  const db = setup(t,5789);
  assert.equal(await reserve(),null);
  assert.equal(db.rows().length,0);
});

test("committed charge survives repeated independent same-day restarts", async t => {
  const db = setup(t,5600);
  const first = await reserve();
  await first.settle("137.10",usage);
  for (let i=0;i<3;i++) {
    const next = await reserve();
    assert.equal(db.available(),50);
    await next.release();
  }
  assert.equal(db.available(),262);
  assert.equal(db.rows()[0].amount,138);
  assert.throws(() => db.db.exec("DELETE FROM cf_neurons_v1"));
});

test("only initialization authorizes spending, including after database recreation", async t => {
  const empty = setup(t,null);
  assert.equal(await reserve(),null);
  t.mock.method(Date,"now",()=> (todayAtStart+1)*DAY);
  assert.equal(await reserve(),null);
  assert.equal(empty.rows().length,0);
});
const todayAtStart = today();

test("stale pending work blocks new processes across midnight until reliable late usage", async t => {
  const db = setup(t);
  let now = (todayAtStart+1)*DAY-1;
  t.mock.method(Date,"now",()=>now);
  const hold = await reserve();
  assert.equal(await reserve(),null);
  now++;
  assert.equal(await reserve(),null);
  await hold.settle("137.10",usage);
  assert.equal(db.available(),5862);
  const next = await reserve();
  assert.ok(next);
  await next.release();
  now+=DAY;
  assert.equal(db.available(),6000);
});

test("duplicate reservation, inconsistent parameters, wrong-day settlement and conflict", async t => {
  const db = setup(t);
  const hold = await reserve();
  const replay = async (call,index,value) => {
    const { sql, params } = db.calls[call];
    const copy = [...params];
    if (index !== undefined) copy[index] = value;
    const res = db.query("/query",{method:"POST",redirect:"error",body:JSON.stringify({sql,params:copy})});
    return (await res.json()).result[0].results;
  };
  await hold.settle("137.10",usage);
  assert.deepEqual(await replay(0),[]);
  assert.deepEqual(await replay(0,2,"211"),[]);
  assert.deepEqual(await replay(1,1,String(today()-1)),[]);
  assert.deepEqual(await replay(1,2,"211"),[]);
  assert.deepEqual(await replay(1,0,randomUUID()),[]);
  await hold.settle("137.10",usage);
  assert.equal(db.rows().length,1);
  assert.equal(db.available(),5862);
  await assert.rejects(hold.release(),{code:"UPSTREAM_ERROR"});
  assert.equal(db.rows()[0].amount,138);
  assert.equal(db.rows()[0].state,"uncertain");
  assert.equal(await reserve(),null);
});

for (const [name, header, tokens, amount] of [
  ["missing",null,null,212], ["missing usage","137.10",null,212],
  ["missing header",null,usage,212], ["invalid header","-1",usage,212],
  ["negative","137.10",{...usage,completion_tokens:-1},212],
  ["nonfinite","137.10",{...usage,prompt_tokens:Infinity},212],
  ["contradictory","280",usage,280], ["bad details","137.10",{...usage,completion_tokens_details:1},212]
]) {
  test("indeterminate " + name + " remains quarantined across days", async t => {
    const db = setup(t);
    const hold = await reserve();
    await hold.settle(header,tokens);
    assert.equal(db.rows()[0].amount,amount);
    assert.equal(db.rows()[0].state,"uncertain");
    assert.equal(await reserve(),null);
    t.mock.method(Date,"now",()=> (todayAtStart+1)*DAY);
    assert.equal(await reserve(),null);
  });
}

test("known overrun of the application ceiling is recorded exactly once", async t => {
  const db = setup(t,5788);
  const hold = await reserve();
  const tokens = {prompt_tokens:5900,completion_tokens:1600,total_tokens:7500};
  await hold.settle("296.82",tokens);
  await hold.settle("296.82",tokens);
  assert.equal(db.rows()[0].amount,297);
  assert.equal(db.rows()[0].state,"settled");
  assert.equal(await reserve(),null);
});

test("valid optional reasoning detail does not double count", () => {
  assert.deepEqual(reconcileUsage(212,"137.10",{...usage,completion_tokens_details:{reasoning_tokens:400}}),
    {state:"settled",amount:138});
});

for (const code of [3036,3040]) {
  test("provider refusal " + code + " controls the correct UTC period",async t=>{
    setup(t);
    const hold = await reserve();
    await hold.settle(null,null,code);
    const next = await reserve();
    assert.equal(Boolean(next),code===3040);
    if (next) await next.release();
    t.mock.method(Date,"now",()=> (todayAtStart+1)*DAY);
    assert.ok(await reserve());
  });
}

for (const [phase,committed] of [["reserve",false],["reserve",true],["settle",false],["settle",true]]) {
  test(phase+" interrupted, committed="+committed, async t=>{
    const db = setup(t);
    const hold = phase==="settle" ? await reserve() : null;
    const original = db.query;
    db.query = (...args) => {
      if (committed) original(...args);
      throw new Error("private transport details");
    };
    await assert.rejects(hold ? hold.settle("137.10",usage) : reserve(),{code:"UPSTREAM_ERROR"});
    db.query = original;
    const restarted = await reserve();
    const pending = phase === "settle" ? !committed : committed;
    assert.equal(Boolean(restarted), !pending);
    if (phase==="settle" && committed) assert.equal(db.rows()[0].amount,138);
  });
}

test("schema drift or corrupted billing state fails closed", async t => {
  const db = setup(t);
  db.db.exec("PRAGMA ignore_check_constraints=ON");
  db.db.prepare("INSERT INTO cf_neurons_v1 VALUES (?,?,1,'settled',-1,?)").run(randomUUID(),today(),today());
  assert.equal(await reserve(),null);
  db.db.exec("DROP TRIGGER cf_neurons_no_delete; DELETE FROM cf_neurons_v1 WHERE state='settled'");
  assert.equal(await reserve(),null);
  db.db.exec("DROP TABLE cf_neurons_v1");
  await assert.rejects(reserve(),{code:"UPSTREAM_ERROR"});
});
