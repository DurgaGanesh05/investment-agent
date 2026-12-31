import test from "node:test";
import assert from "node:assert/strict";
import { comparePeers } from "../../backend/src/services/peerComparisonService.js";
import { demo } from "./peerFixtures.js";
import { validComparison, peerBody, presentMetrics } from "../src/components/dashboard/peers/peerContract.js";
import { createPeerRequest } from "../src/components/dashboard/peers/peerRequest.js";

const valid = ({data,report,body}) => validComparison(data,report,body);
const view = (data,label) => presentMetrics(data).find(m => m.label === label);
function rejects(...changes) {
  for (const change of changes) {
    const example = demo();
    change(example.data,example.data.metrics.workingCapital,example.data.primary.observations.workingCapital);
    assert.equal(valid(example),false,String(change));
  }
}

test("manual peer input trims and bounds each identifier and rejects duplicate and primary aliases", () => {
  const {report} = demo();
  for (const peers of [[],[""],[" a ","a"],["example.ns"],["Example Industries"],["A\x80B"],
    ["A\x00B"],["a".repeat(101)],["a","b","c","d"],[null]]) assert.equal(peerBody(report,peers),null);
  assert.deepEqual(peerBody(report,[" a ","b","c"]),{company:report.ticker,peers:["a","b","c"]});
  assert.ok(peerBody(report,["a".repeat(100)]));
});

test("offline corporate demo preserves signed and zero amounts and a server median without reordering", () => {
  const example = demo();
  const before = structuredClone(example);
  assert.ok(valid(example));
  const m = view(example.data,"Working capital");
  assert.deepEqual(m.rows.map(r=>r.value),[0,-10]);
  assert.equal(m.median,-5);
  assert.equal(m.base.value,10);
  assert.deepEqual(example,before);
  const one = demo("CORPORATE",false,["NORTH.NS"]);
  assert.ok(valid(one));
  assert.equal(view(one.data,"Working capital").median,null);
});

test("offline bank demo shows only liabilities to assets and withholds income benchmarks", () => {
  const example = demo("BANK");
  assert.ok(valid(example));
  assert.deepEqual(presentMetrics(example.data).filter(m=>m.count).map(m=>m.label),["Liabilities / assets"]);
  assert.equal(example.data.metrics.niiShare.sampleSize,2);
  assert.equal(view(example.data,"Net interest income share").median,null);
});

test("adapter-compatible missing basis and reporting boundaries withhold finite values", () => {
  for (const type of ["BANK","CORPORATE"]) {
    const example = demo(type,true);
    assert.ok(valid(example));
    assert.ok(Number.isFinite(example.data.primary.observations.liabilityToAssetRatio.value));
    assert.ok(presentMetrics(example.data).every(m=>!m.base && m.median == null && m.rows.every(r=>r.value===null)));
    assert.match(view(example.data,"Liabilities / assets").rows[0].reason,/basis/);
    assert.match(view(example.data,"Return on assets").rows[0].reason,/period/);
  }
});

test("matching income dates do not attest duration or revenue continuity, P/E is blocked", () => {
  const {data} = demo();
  assert.equal(data.metrics.netProfitMargin.sampleSize,2);
  const margin = view(data,"Net profit margin");
  assert.match(margin.hold,/duration.*Revenue/);
  assert.equal(margin.base,null);
  assert.equal(margin.median,null);
  rejects(d=>d.primary.observations.peRatio.reason=null,
    d=>d.primary.observations.netProfitMargin.periodStart=null,
    d=>d.primary.observations.returnOnAssets.periodStart="2027-01-01");
});

test("mixed and unknown issuers never contribute comparisons", () => {
  const example = demo();
  const {primary} = example.data;
  const bank = demo("BANK").data.peers[0];
  const unknown = example.data.peers[1];
  unknown.identity.issuerType="UNKNOWN";
  for (const row of Object.values(unknown.observations)) {
    if (row.reason==="SECTOR_INAPPLICABLE") row.reason="METRIC_UNAVAILABLE";
  }
  example.data=comparePeers(primary,[bank,unknown]);
  assert.ok(valid(example));
  assert.ok(presentMetrics(example.data).every(m=>!m.count));
  rejects(d=>d.peers[0].identity.issuerType="UNKNOWN",d=>d.peers[0].identity.issuerTypeBasis=null);
});

test("primary identity and every peer are bound to the original submission", () => {
  rejects(d=>d.primary.identity.name="Different",d=>d.primary.identity.ticker="OTHER.NS",
    d=>d.primary.source="Yahoo", d=>d.peers.reverse(), d=>d.peers[0].status="OK",
    d=>d.peers[0].identity.name=d.primary.identity.name,
    (_,m)=>m.comparisons[0].peerIndex=1,(_,m)=>m.comparisons[1].status="RANKED",
    d=>d.limitations=[],d=>d.selection="AUTO",d=>delete d.metrics.peRatio,
    d=>d.metrics.price={},d=>d.primary.observations.workingCapital.ref="other");
});

test("invalid units, basis, dates, values and contradictory exclusion reasons are rejected", () => {
  rejects((d,m,o)=>o.unit="PERCENT",(d,m,o)=>o.currency="USD",(d,m,o)=>o.scale="UNKNOWN",
    (d,m,o)=>o.basis=null,(d,m,o)=>o.periodEnd="2025-02-29",(d,m,o)=>o.periodStart="2024-01-01",
    (d,m,o)=>o.value=Infinity,(d,m,o)=>o.value=null,(d,m,o)=>o.reason="INVALID_DENOMINATOR",
    d=>d.primary.observations.currentRatio.value=-1,(_,m)=>m.comparisons[0].reason="UNKNOWN");
});

test("independent fiscal dates stay associated with their own balance metrics", () => {
  const example = demo();
  const {primary,peers} = example.data;
  for (const c of [primary,...peers]) {
    for (const k of ["workingCapital","currentRatio"]) c.observations[k].periodEnd="2026-03-31";
  }
  peers[1].observations.currentRatio.periodEnd="2024-03-31";
  example.data=comparePeers(primary,peers);
  assert.ok(valid(example));
  assert.equal(view(example.data,"Working capital").base.periodEnd,"2026-03-31");
  assert.equal(view(example.data,"Current ratio").rows[1].value,null);
  assert.equal(view(example.data,"Liabilities / assets").base.periodEnd,"2025-03-31");
});

test("benchmarks require exact members, method, provenance, sample count and matching units", () => {
  rejects((_,m)=>m.benchmark=null,(_,m)=>m.sampleSize=1,(_,m)=>m.benchmarkReason="UNKNOWN",
    (d,m)=>m.benchmark.tickers[0]=d.primary.identity.ticker,(_,m)=>m.benchmark.tickers.fill("NORTH.NS"),
    (_,m)=>m.benchmark.value=NaN,(_,m)=>m.benchmark.method="AVG",
    ...["periodStart","periodEnd","unit","basis","currency","scale","source"].map(f=>
      (_,m)=>m.benchmark[f]="OTHER"));
});

test("partial, ambiguous and entirely unavailable peer outcomes retain order", () => {
  for (const peers of [["Missing"],["Missing","Multiple"],["NORTH.NS","Multiple","Missing"]]) {
    const example = demo("CORPORATE",false,peers);
    assert.ok(valid(example));
    const m = view(example.data,"Working capital");
    assert.equal(m.count,Number(peers.includes("NORTH.NS")));
    assert.equal(m.median,null);
    assert.equal(m.rows.at(-1).value,null);
  }
});

function harness() {
  const {report,body,data} = demo();
  const calls=[], states=[];
  const request=createPeerRequest({post(path,payload,{signal}) {
    const deferred=Promise.withResolvers();
    calls.push({...deferred,path,payload,signal});
    return deferred.promise;
  }},report,s=>states.push(s));
  return {request,calls,states,report,body,data};
}

test("opening does nothing, invalid input costs nothing, duplicate submissions produce one POST", async () => {
  const {request,calls,states,body,data}=harness();
  await request.submit([""]);
  assert.equal(calls.length,0);
  const done=request.submit(body.peers);
  await request.submit(body.peers);
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,"/peer-comparison");
  assert.deepEqual(calls[0].payload,body);
  calls[0].resolve({data});
  await done;
  assert.ok(states.at(-1).metrics);
});

test("cancel, replacement and unmount invalidate the transport before late success or error", async () => {
  const {request,calls,states,body,data}=harness();
  const first=request.submit(body.peers);
  request.cancel();
  assert.ok(calls[0].signal.aborted);
  const second=request.submit(body.peers);
  calls[0].resolve({data});
  await first;
  assert.ok(states.at(-1).pending);
  request.invalidate();
  assert.ok(calls[1].signal.aborted);
  calls[1].reject(new Error("late"));
  await second;
  assert.equal(states.length,3);
});

test("local failures preserve original report and never retry or expose untrusted messages", async () => {
  for (const timing of [7,0,-1,"10",undefined,999999]) {
    const {request,calls,states,body,report}=harness();
    const before=structuredClone(report);
    const done=request.submit(body.peers);
    calls[0].reject({response:{status:429,data:{code:"RATE_LIMIT_EXCEEDED",message:"private",retryAfterSeconds:timing}}});
    await done;
    assert.equal(calls.length,1);
    assert.deepEqual(report,before);
    const {error}=states.at(-1);
    assert.match(error,/Provider/);
    assert.doesNotMatch(error,/private/);
    assert.equal(error.includes("seconds"),timing===7);
  }
});

test("network, deadline and malformed responses stay within comparison state", async () => {
  for (const [failure,pattern] of [[{code:"ERR_NETWORK"},/Connection/],
    [{response:{data:{code:"REQUEST_TIMEOUT"}}},/timed out/],[null,/verified/]]) {
    const {request,calls,states,body}=harness();
    const done=request.submit(body.peers);
    if (failure) calls[0].reject(failure);
    else calls[0].resolve({data:{}});
    await done;
    assert.match(states.at(-1).error,pattern);
    assert.equal(calls.length,1);
  }
});

test("three eligible peers preserve server membership without displaying a sorted ticker list", () => {
  const example=demo("CORPORATE",false,["NORTH.NS","MERIDIAN.NS","EVER.NS"]);
  assert.ok(valid(example));
  const m=view(example.data,"Working capital");
  assert.equal(m.count,3);
  assert.equal(m.median,0);
  assert.deepEqual(m.rows.map(r=>r.name),example.body.peers);
});

test("a finite balance value from an excluded peer remains hidden alongside a valid peer", () => {
  const example=demo();
  const {primary,peers}=example.data;
  peers[1].observations.liabilityToAssetRatio.reason="INVALID_DENOMINATOR";
  example.data=comparePeers(primary,peers);
  assert.ok(valid(example));
  const m=view(example.data,"Liabilities / assets");
  assert.equal(m.rows[1].value,null);
  assert.equal(m.rows[0].value,0.5);
  assert.equal(m.median,null);
});
