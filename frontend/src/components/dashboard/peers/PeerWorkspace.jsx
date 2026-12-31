import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import api from "../../../services/api";
import { failures } from "./peerContract";
import { createPeerRequest } from "./peerRequest";
import "./peers.css";

function Results({ state, edit, ticker }) {
  const count = state.metrics.filter(m => m.count).length;
  const [selected, select] = useState(() => state.metrics.find(m => m.count)?.label ?? state.metrics[0].label);
  const metric = state.metrics.find(m => m.label === selected);
  const { base, median } = metric;
  const summary = count > 0
    ? (count === 1 ? "One measure available for comparison" : count + " measures available for comparison")
    : state.peers.some(p => p.identity) ? "No comparable measures available" : "No peers available";
  return (
    <div className="peer-results">
      <p role="status">{summary}</p>
      <ul>
        {state.peers.map((p,i) => (
          <li key={p.input}>
            <strong>{p.identity?.name ?? p.input}</strong>
            <span>{p.identity ? p.identity.ticker + " · Data retrieved" : failures[p.reason]}</span>
            {p.candidates?.map((c,j) => c.ticker && (
              <button key={j} type="button" className="secondary-button" onClick={() => edit(i,c.ticker,true)}>
                Use {c.ticker} {c.canonicalName}
              </button>
            ))}
          </li>
        ))}
      </ul>
      <label className="section-label" htmlFor="peer-measure">Financial measure</label>
      <select id="peer-measure" className="search-input" value={selected} onChange={e => select(e.target.value)}>
        {state.metrics.map(m => <option key={m.label} value={m.label}>{m.label}{m.count ? "" : " · Unavailable"}</option>)}
      </select>
      <p className="peer-selected">{metric.label}{!base && " · Unavailable"}</p>
      {base && <p className="peer-meta">As of {base.periodEnd} · {base.basis === "CONSOLIDATED" ? "Consolidated" : "Standalone"} ·
        {base.unit === "CURRENCY" ? " INR, full units" : " Ratio, INR inputs"} · IndianAPI</p>}
      {metric.hold && <p>{metric.hold}</p>}
      <dl>
        {base && <div><dt>{ticker} · Primary</dt><dd>{base.value}</dd></div>}
        {metric.rows.map((r,i) => <div key={i}><dt>{r.name}</dt>
          <dd className={r.value === null ? "peer-reason" : undefined}>{r.value ?? r.reason}</dd></div>)}
        {median != null && <div className="peer-median"><dt>Median of eligible user-selected peers</dt><dd>{median}</dd></div>}
      </dl>
      {metric.count === 1 && <p>A median requires at least two comparable peers.</p>}
      <p className="peer-note">This manually selected sample may not represent the industry. It provides no fair value or investment signal.</p>
    </div>
  );
}

export default function PeerWorkspace({report, ref}) {
  const [inputs, setInputs] = useState([""]);
  const [state, publish] = useState({});
  const form = useRef(null);
  const focusInput = useRef(null);
  useLayoutEffect(() => {
    if (focusInput.current !== null) {
      form.current.querySelectorAll("input")[focusInput.current]?.focus();
      focusInput.current = null;
    }
  }, [inputs]);
  const request = useMemo(() => createPeerRequest(api, report, publish), [report]);
  useImperativeHandle(ref, () => ({invalidate: request.invalidate}), [request]);
  useLayoutEffect(() => request.invalidate, [request]);

  function change(next, focus) {
    setInputs(next);
    publish({});
    focusInput.current = focus ?? null;
  }
  function edit(i,value,focus) {
    change(inputs.map((s,j) => i === j ? value : s), focus ? i : null);
  }
  return (
    <div className="peer-workspace">
      <form ref={form} onSubmit={e => { e.preventDefault(); request.submit(inputs); }}>
        <div className="peer-primary">
          <span className="section-label">Primary · Offline verification</span>
          <strong>{report.company}</strong>
          <span>{report.ticker}</span>
        </div>
        {inputs.map((value,i) => (
          <div className="peer-input" key={i}>
            <label htmlFor={'peer-' + i}>Peer {i+1}</label>
            <input id={'peer-' + i} className="search-input" value={value} disabled={state.pending}
              placeholder="Company or ticker" autoComplete="off" onChange={e => edit(i,e.target.value)} />
            {inputs.length > 1 && <button type="button" disabled={state.pending} aria-label={'Remove peer ' + (i+1)}
              onClick={() => change(inputs.filter((_,j) => i !== j), Math.max(0,i-1))}>Remove</button>}
          </div>
        ))}
        {inputs.length < 3 && <button className="peer-add" type="button" disabled={state.pending}
          onClick={() => change([...inputs,""],inputs.length)}>+ Add peer</button>}
        <p className="peer-note">Each admitted comparison uses four shared financial units, even if cancelled.</p>
        {state.pending ? <>
          <p role="status">Waiting for comparison…</p>
          <button type="button" className="secondary-button" onClick={request.cancel}>Cancel comparison</button>
        </> : <button className="primary-button" type="submit">Compare selected companies</button>}
      </form>
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
      {state.metrics && <Results state={state} edit={edit} ticker={report.ticker} />}
    </div>
  );
}
