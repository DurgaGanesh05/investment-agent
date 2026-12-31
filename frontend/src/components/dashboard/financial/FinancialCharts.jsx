import { useLayoutEffect, useRef, useState } from "react";
import { chartFields, chartSeries } from "./chartEligibility";
import { barLayout, exactUnit, figureLabel, figureUnit, measureGroups, periodSelection } from "./chartPresentation";
import { basisLabel } from "./financialPresentation";
import "./financialCharts.css";

function AnnualBars({ points, field, selected, select }) {
  const layout = barLayout(points.map(p => p.value));
  if (!layout) return null;
  return (
    <>
      <div className="figure-bars" role="group" aria-label={field.label + " by fiscal year end"}>
        <div className="figure-axis" aria-hidden="true">
          <span>Year end</span><span>Vertical line at zero</span><span>{figureUnit(field)}</span>
        </div>
        {points.map((point, i) => (
          <button key={point.date} type="button" aria-pressed={point === selected} onClick={() => select(point.date)}>
            <time>{point.date}</time>
            <svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
              <path d="M1 10H99" stroke="var(--color-line)" vectorEffect="non-scaling-stroke" />
              <rect x={layout.bars[i].start} width={layout.bars[i].width} y="5" height="10" fill="currentColor" />
              <path d={`M${layout.zero} 0v20`} stroke="var(--color-muted)" vectorEffect="non-scaling-stroke" />
            </svg>
            <span>{figureLabel(point, field)}</span>
          </button>
        ))}
      </div>
      <details className="figure-values">
        <summary>Exact normalized values</summary>
        <table>
          <caption className="sr-only">{field.label} · {basisLabel(selected.basis)}</caption>
          <thead><tr><th scope="col">Year end</th><th scope="col">{exactUnit(field)}</th></tr></thead>
          <tbody>{points.map(p => (
            <tr key={p.date} aria-current={p === selected ? "true" : undefined}>
              <th scope="row">{p.date}</th><td>{String(p.value)}</td>
            </tr>
          ))}</tbody>
        </table>
      </details>
    </>
  );
}

function Observation({ field, series, selection, select }) {
  const { points, mode, omitted, reason } = series;
  const { point, previous, next } = selection;
  if (!point) return (
    <div className="figure-note" role="status">
      <h4>{field.label} unavailable</h4>
      <p>{reason}</p>
    </div>
  );
  return (
    <>
      {points.length > 1 && (
        <div className="figure-period">
          <span id="period-label">Fiscal year ending</span>
          <button type="button" aria-label="Previous fiscal period" disabled={!previous}
            onClick={() => select(previous.date)}>←</button>
          <select aria-labelledby="period-label" value={point.date} onChange={e => select(e.target.value)}>
            {points.map(p => <option key={p.date}>{p.date}</option>)}
          </select>
          <button type="button" aria-label="Next fiscal period" disabled={!next}
            onClick={() => select(next.date)}>→</button>
        </div>
      )}
      <div className="figure-detail" aria-live="polite" aria-atomic="true">
        <div>
          <h4>{field.label}</h4>
          <strong>{figureLabel(point, field)}</strong>
          <small>{figureUnit(field)}</small>
        </div>
        <div>
          <time>{point.date}</time>
          <div>Annual · {basisLabel(point.basis)}</div>
        </div>
      </div>
      {mode === "COMPARABLE" ? (
        <AnnualBars points={points} field={field} selected={point} select={select} />
      ) : (
        <div className="figure-note">
          <h4>Individual annual figures</h4>
          <p>{reason} {omitted && "Periods with insufficient evidence are omitted."}</p>
        </div>
      )}
    </>
  );
}

export default function FinancialCharts({ report }) {
  const explorer = useRef(null);
  useLayoutEffect(() => {
    // Scroll only once the content is ready, and respect navigation during the import.
    const trigger = explorer.current.previousElementSibling;
    if (trigger?.matches(".explore-toggle:focus")) trigger.scrollIntoView({ block: "start" });
  }, []);
  const fields = chartFields(report.financialData.company.issuerType);
  const [{ key, date }, setSelection] = useState({ key: fields[0].key });
  const field = fields.find(f => f.key === key);
  const series = chartSeries(report, key);
  const selection = periodSelection(series.points, date);
  const partial = [report.financialData.metadata.completeness.status, report.resolution.financialDataStatus].includes("PARTIAL");
  return (
    <section ref={explorer} className="figure-explorer" aria-label="Financial explorer">
      <header>
        <h3>Annual figures</h3>
        <label>Financial measure
          <select id="figure-field" value={key}
            onChange={e => setSelection({ key: e.target.value, date: selection.point?.date })}>
            {measureGroups(fields).map(([title, group]) => (
              <optgroup key={title} label={title}>
                {group.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
      </header>
      <Observation field={field} series={series} selection={selection}
        select={date => setSelection({ key, date })} />
      <footer>
        <span>Source · {report.financialData.metadata.source === "IndianAPI" ? "IndianAPI" : "Unsupported source"}</span>
        <span>{partial ? "Partial coverage" : "Complete required fields"}
          {series.points.length > 0 && <> · {series.points.length} available {series.points.length === 1 ? "period" : "periods"}</>}
        </span>
      </footer>
    </section>
  );
}
