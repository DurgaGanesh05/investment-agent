import { valuationPresentation } from "./valuationPresentation";
import "./valuation.css";

function EarningsEvidence({ metric }) {
  return (
    <div className="valuation-evidence">
      <dl>
        <div>
          <dt>Observed P/E</dt>
          <dd>{metric.multiple}</dd>
          <small>Latest annual earnings</small>
        </div>
        <div>
          <dt>Market price</dt>
          <dd>INR {metric.price}</dd>
          <small>Per share · {metric.timestamp}</small>
        </div>
        <div>
          <dt>Annual EPS</dt>
          <dd>INR {metric.eps}</dd>
          <small>Year ended <time>{metric.end}</time></small>
        </div>
      </dl>
      <p>IndianAPI · Verified issuer · {metric.basis}</p>
    </div>
  );
}

export default function ValuationWorkspace({ report }) {
  const { notice, rows, metric } = valuationPresentation(report);
  return (
    <div className="valuation">
      <div className="valuation-summary">
        <p className="section-label">Valuation classification</p>
        <h3>{notice ? "Assessment unavailable" : "Unclassified"}</h3>
        <p>{notice ?? (metric
          ? "The report includes a price-to-earnings multiple. Without a compatible benchmark, it cannot establish relative value."
          : "None of the applicable methods has enough verified evidence to classify this company’s valuation.")}</p>
        {metric && <EarningsEvidence metric={metric} />}
      </div>
      {rows && (
        <>
          <h3>Method availability</h3>
          {rows.map(row => (
            <details key={row.title}>
              <summary>
                <span>{row.title}</span>
                <span>{row.status}</span>
              </summary>
              <p><strong>Requires </strong>{row.needs}.</p>
              <p>{row.limits}</p>
            </details>
          ))}
        </>
      )}
    </div>
  );
}
