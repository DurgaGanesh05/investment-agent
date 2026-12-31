import { lazy, Suspense, useState } from "react";
import { currentMetrics } from "./financialPresentation";

const FinancialCharts = lazy(() => import("./FinancialCharts").catch(() => ({
  default: () => <p role="status">The explorer could not load. Your financial statements remain available below.</p>
})));

export default function FinancialOverview({ report, display }) {
  const [open, setOpen] = useState(false);
  const cards = currentMetrics(report);
  return (
    <>
      <p className="finance-note">Current metrics · {display.partial ? "Partial financial coverage" : "Complete required fields"}
        {display.basis && <> · {display.basis}</>}</p>
      {cards.length ? (
        <dl className="metric-grid">
          {cards.map(({ label, formatted, display: figure }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd title={formatted} className={figure.length > 9 ? "long-figure" : undefined}>{figure}</dd>
            </div>
          ))}
        </dl>
      ) : <p>No eligible current metrics are available for this report.</p>}
      <p className="finance-note">Only available, applicable metrics are shown. Complete coverage of required fields can still leave gaps in ratios or reporting basis.</p>
      <button className="secondary-button explore-toggle" type="button" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
        {open ? "Close financial explorer" : "Explore annual figures"}
      </button>
      {open && (
        <Suspense fallback={<p role="status">Loading financial explorer…</p>}>
          <FinancialCharts report={report} />
        </Suspense>
      )}
    </>
  );
}
