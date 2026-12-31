import { governanceFor, provenanceFor, ratingFor, supplementFor, utcDate } from "./evidencePresentation";
import "./evidence.css";

export function GovernanceWorkspace({ assessment, sources }) {
  const view = governanceFor(assessment, sources);
  return (
    <div className="evidence-panel">
      <p className="section-label">Governance evidence</p>
      <h3>{view?.partial ? "Partial evidence" : "Assessment unavailable"}</h3>
      <p>{!view ? "This report has no usable governance assessment."
        : view.partial ? "The research identified relevant headlines. A headline match alone cannot establish that a claim applies to this issuer."
        : "The available research did not establish a governance assessment."} Missing evidence does not rule out governance risks.</p>
      {view?.leads.map(({ source, classification, subjects }) => (
        <article key={source.index} className="governance-lead">
          <span>{classification}</span>
          <h4>{subjects.join(" · ")}</h4>
          <a href={`#research-source-${source.index}`}><bdi>{source.title}</bdi> ↓</a>
        </article>
      ))}
      {view?.partial && !view.leads.length && <p>Source references unavailable.</p>}
      {view && (
        <details>
          <summary>Evidence limits and gaps</summary>
          <p>This review uses existing research only. Source reports lack independent verification.</p>
          {view.missing.length > 0 && <p><strong>Evidence unavailable</strong> · {view.missing.join(" and ")}</p>}
          {view.gaps.length > 0 && <p><strong>Topics without evidence</strong> · {view.gaps.join(", ")}</p>}
        </details>
      )}
    </div>
  );
}

function SourceCard({ source }) {
  return (
    <li id={`research-source-${source.index}`} tabIndex={-1}>
      <div className="source-meta">
        <span>{source.category}</span>
        {source.domain && <span>{source.domain}</span>}
      </div>
      <h4><bdi>{source.title}</bdi></h4>
      <div className="source-meta">
        <span>{source.published ? <>Published <time>{source.published}</time> UTC</> : "Publication date unavailable"}</span>
        <span>{source.freshness} at retrieval</span>
        <span>Announcement · {source.announcement}</span>
      </div>
      {source.href ? (
        <a href={source.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          Open source <span aria-hidden="true">↗</span>
          <span className="sr-only"> {source.index + 1} in a new tab · {source.title}</span>
        </a>
      ) : <small>Source link unavailable</small>}
    </li>
  );
}

function EvidenceNotes({ report }) {
  const financial = provenanceFor(report.financialData);
  const reasons = ratingFor(report.ratingAssessment);
  const supplement = supplementFor(report.supplementaryFinancialData);
  return (
    <div className="evidence-panel evidence-notes">
      <details>
        <summary>Financial provenance</summary>
        <p>{financial.primary ? "IndianAPI" : "Provider unavailable"} · {financial.verified ? "Issuer identity verified" : "Issuer identity unverified"}</p>
        {financial.retrieved && <p>Financial data retrieved {financial.retrieved}</p>}
        <p>Identity verification does not establish every accounting definition. Each statement shows its latest usable annual period.</p>
        <dl>{financial.periods.map(({ title, date, basis }) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{date ? <><time>{date}</time> · {basis}</> : "Unavailable"}</dd>
          </div>
        ))}</dl>
        {financial.primary && <p>For exchange-policy INR amounts, IndianAPI figures in crores are normalized to full rupees. The statements display them in crores and retain per-share units for earnings.</p>}
      </details>
      <details>
        <summary>Rating evidence</summary>
        {reasons ? (
          <>
            <p>Insufficient evidence for a recommendation.</p>
            {reasons.length > 0 && <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
          </>
        ) : <p>Rating evidence unavailable.</p>}
      </details>
      {supplement && (
        <details>
          <summary>Supplementary financial data</summary>
          <p>Yahoo Finance · {supplement}</p>
          <p>Supplementary figures are excluded from calculations. Their financial definitions are unverified, and the accounting basis, monetary scale and observation currency are unknown. Values are withheld.</p>
        </details>
      )}
    </div>
  );
}

export function ResearchEvidence({ report, sources }) {
  const retrieved = utcDate(report.externalResearch?.metadata?.retrievedAt);
  return (
    <div className="research-evidence">
      <EvidenceNotes report={report} />
      <h3>Sources consulted</h3>
      {sources.length ? (
        <>
          <p>Sources provide context for the report. Announcement labels describe the source material and do not independently confirm events or individual claims.</p>
          <p className="source-time">{retrieved ? `Research retrieved ${retrieved}` : "Retrieval time unavailable"}</p>
          {report.ratingAssessment?.coverage?.externalEvidence?.partialAcquisition === true &&
            <p>Only part of the external research was retrieved.</p>}
          <ol className="research-sources">
            {sources.map(source => <SourceCard key={source.index} source={source} />)}
          </ol>
        </>
      ) : <p>No usable external sources were supplied with this report.</p>}
    </div>
  );
}
