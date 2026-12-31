import { useEffect, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { printView } from "./printView";
import "./print.css";

function Statements({ statements }) {
  return <>
    <h2>Financial statements</h2>
    <p>Annual period ends. INR cr means crore rupees. Unavailable cells lack usable values or verified units. Reporting bases may differ across periods.</p>
    {statements.map(({title,tables}) => <section key={title}>
      {!tables.length && <p><strong>{title}</strong> · No usable annual observations with confirmed units.</p>}
      {tables.map(({columns,rows,omitted},i) => <div key={i}>
        <table>
          <thead><tr>
            <th scope="col">{title}{i > 0 && " (continued)"}</th>
            {columns.map(({date,basis},j) => <th scope="col" key={j}>{date}<small>{basis}</small></th>)}
          </tr></thead>
          <tbody>{rows.map(({label,values}) => <tr key={label}>
            <th scope="row">{label}</th>
            {values.map((value,j) => <td key={j}>{value?.replaceAll(" ","\u00a0") ?? "Unavailable"}</td>)}
          </tr>)}</tbody>
        </table>
        {omitted && <p>Some periods lacked usable statement data or compatible metadata and were omitted.</p>}
      </div>)}
    </section>)}
  </>;
}

function Valuation({ view: { notice, rows, metric } }) {
  return <>
    <h2>Valuation evidence</h2>
    <p><strong>{notice ? "Assessment unavailable" : "Unclassified"}</strong> · {notice ??
      "A price-to-earnings multiple alone cannot establish fair value or relative value."}</p>
    {!metric && <p>No verified market price observation is presented.</p>}
    {metric && <div className="paper-entry">
      <strong>Observed P/E {metric.multiple}</strong> · Market price INR {metric.price} per share · Annual EPS INR {metric.eps} per share
      <p>Market price observation · {metric.timestamp}</p>
      <p>IndianAPI · Earnings year ended {metric.end} · {metric.basis}</p>
    </div>}
    {rows?.map(row => <div className="paper-entry" key={row.title}>
      <strong>{row.title} · {row.status}</strong>
      <p>Requires {row.needs}. {row.limits}</p>
    </div>)}
  </>;
}

function Analysis({ report }) {
  const assessment = report.fundamentalAssessment;
  const sections = [
    ["Fundamental assessment", [["Business quality",assessment.businessQuality],["Competitive advantage",assessment.competitiveAdvantage],["Financial health",assessment.financialHealth]]],
    ["Strengths and risks", [["Strengths",report.strengths],["Risks",report.risks]]],
    ["Catalysts and concerns", [["Catalysts",report.keyCatalysts],["Concerns",report.keyConcerns]]],
    ["Bull and bear cases", [["Bull case",report.bullCase],["Bear case",report.bearCase]]]
  ];
  return <>
    {sections.map(([heading,items]) => <section key={heading}>
      <h2>{heading}</h2>
      {items.map(([label,value]) => <div key={label}>
        <h3>{label}</h3>
        {Array.isArray(value) ? <ul>{value.map((item,i) => <li key={i}>{item}</li>)}</ul> : <p>{value}</p>}
      </div>)}
    </section>)}
    <h2>Analytical reasoning</h2>
    <p>{report.reasoning}</p>
  </>;
}

function Evidence({ view, partial }) {
  const { governance, financial, reasons, supplement, sources, retrieved } = view;
  return <>
    <h2>Governance assessment</h2>
    <p>{governance?.partial ? "Partial evidence. Headline matches do not establish that claims apply to the issuer." :
      "Assessment unavailable."} Reports lack independent verification. Missing evidence does not rule out governance risks.</p>
    {governance?.leads.map(({classification,subjects,source}) =>
      <div className="paper-entry" key={source.index}>
        <strong>{classification} · {subjects.join(", ")}</strong>
        <p><bdi>{source.title}</bdi> · {source.announcement}</p>
      </div>)}
    {governance?.partial && !governance.leads.length && <p>Source references unavailable.</p>}
    {!!governance?.missing.length && <p>Evidence unavailable · {governance.missing.join(", ")}</p>}
    {!!governance?.gaps.length && <p>Topics without evidence · {governance.gaps.join(", ")}</p>}
    <section className="paper-provenance">
    <h2>Financial provenance</h2>
    <p>{financial.primary ? "IndianAPI" : "Provider unavailable"} · Issuer identity {financial.verified ? "verified" : "unverified"} · Financial data retrieved {financial.retrieved ?? "at an unknown time"}</p>
    <p>Identity verification does not establish every accounting definition. Latest usable annual periods follow.</p>
    <ul>{financial.periods.map(({title,date,basis}) =>
      <li key={title}>{title} · {date ? date + " · " + basis : "Unavailable"}</li>)}</ul>
    {financial.primary && <p>Exchange-policy INR amounts are normalized from crores to rupees. Statements display crores and retain per-share units for earnings.</p>}
    </section>
    <h2>Rating eligibility and limitations</h2>
    <p>{reasons ? "Insufficient evidence for a recommendation." : "Rating evidence unavailable."}</p>
    {!!reasons?.length && <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
    <h2>Supplementary data limitations</h2>
    <p>{supplement ? "Yahoo Finance · " + supplement + ". Financial definitions are unverified. Accounting basis, scale and observation currency are unknown. Supplementary values are withheld and excluded from calculations." :
      "No supported supplementary evidence supplied."}</p>
    <h2>Sources consulted</h2>
    <p>Research retrieval · {retrieved ?? "Time unavailable"}</p>
    {partial && <p>Only part of the external research was retrieved.</p>}
    {sources.length ? <p>Freshness refers to retrieval time. Announcement labels describe source material and do not independently confirm events or individual claims.</p> :
      <p>No usable external sources supplied.</p>}
    {sources.map(s => <div className="paper-entry" key={s.index}>
      <strong>{s.category} · {s.announcement}</strong>
      <p><bdi>{s.title}</bdi></p>
      <p>{s.published ? "Published " + s.published + " UTC" : "Publication date unavailable"} · {s.freshness} · {" "}
        {s.href ? <a href={s.href} rel="noopener noreferrer">{s.domain}</a> : "Source link unavailable"}</p>
    </div>)}
  </>;
}

function Paper({ report, time }) {
  const view = printView(report,time);
  const { display, metrics } = view;
  // A fixed footer can overlap the next page in Chromium. Use the page margin
  // box and allow only bounded listing characters in the generated CSS string.
  const listing = /^[A-Za-z0-9.&_-]{1,32}$/.test(report.ticker) ? " · " + report.ticker : "";
  return <article className="research-paper">
    <style>{`@page issuer-report { @bottom-left { content:"INSIGHT INVESTOR${listing}"; } }`}</style>
    <header>
      <div><strong>Insight Investor</strong><span>Exported {view.exported}</span></div>
      <h1>{report.company}</h1>
      <p>{display.exchange && display.exchange + " · "}{report.ticker} · {report.industry}</p>
      <p>Recommendation · <strong>{display.rating}</strong> {display.insufficient && "(Insufficient evidence)"} · Confidence · {display.confidence}</p>
    </header>
    <h2>Executive summary</h2>
    <p>{report.overview}</p>
    <h3>Investment thesis</h3>
    <p>{report.investmentThesis}</p>
    <h2>Financial overview</h2>
    <p><strong>{display.partial ? "Partial financial data" : "Complete financial data"}</strong>
      {display.period && " · Period ending " + display.period} · {display.basis ?? "Unknown reporting basis"}</p>
    {display.partial && <p>{report.financialData.company.issuerType === "CORPORATE" &&
      report.financialData.financials.cashAndEquivalents === null
      ? "Cash and cash-equivalent information is unavailable for this provider dataset."
      : "Some optional fields or consolidation details are unavailable. Dependent measures may be omitted."}</p>}
    {typeof report.notice === "string" && report.notice && <p>{report.notice}</p>}
    {metrics.length ? <dl>{metrics.map(({label,display}) =>
      <div key={label}><dt>{label}</dt><dd>{display}</dd></div>)}</dl> : <p>No eligible current metrics.</p>}
    <Statements statements={view.statements} />
    <Valuation view={view.valuation} />
    <Analysis report={report} />
    <Evidence view={view} partial={report.ratingAssessment?.coverage?.externalEvidence?.partialAcquisition === true} />
  </article>;
}

export default function ReportExport({ report }) {
  const [time, setTime] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const close = () => setTime(null);
    window.addEventListener("afterprint", close);
    return () => window.removeEventListener("afterprint", close);
  }, []);
  function print() {
    // Mount synchronously while the user's print gesture is active.
    setFailed(false);
    flushSync(() => setTime(new Date().toISOString()));
    try {
      window.print();
    } catch {
      setTime(null);
      setFailed(true);
    }
  }
  return <>
    <button type="button" className="secondary-button export-action" onClick={print}>
      <span aria-hidden="true">↓</span> Print / Save as PDF
    </button>
    {failed && <p role="alert">Printing is unavailable in this browser.</p>}
    {time && createPortal(<Paper report={report} time={time} />, document.body)}
  </>;
}
