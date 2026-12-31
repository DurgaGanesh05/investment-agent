import ReportExport from "./print/ReportExport";
import { lazy, Suspense } from "react";
import { GovernanceWorkspace, ResearchEvidence } from "./evidence/ResearchEvidence";
import { sourcesFor } from "./evidence/evidencePresentation";
import ValuationWorkspace from "./valuation/ValuationWorkspace";
import FinancialOverview from "./financial/FinancialOverview";
import FinancialStatementWorkspace from "./financial/FinancialStatementWorkspace";
import { useDashboardMotion } from "../../motion/useScopedMotion";
import DashboardNavigation from "./DashboardNavigation";
import { reportPresentation } from "./reportPresentation";

// Explicit offline build only. Keep the workspace out of ordinary production output.
const PeerWorkspace = import.meta.env.MODE === "offline-peers" &&
  import.meta.env.VITE_API_URL === "http://127.0.0.1:49731" &&
  ["localhost", "127.0.0.1"].includes(window.location.hostname)
  ? lazy(() => import("./peers/PeerWorkspace").catch(() => ({
      default: () => <p role="status">Comparison unavailable. Your report is still available.</p>
    })))
  : null;

const sections = [
  { id: "summary", title: "Executive summary" },
  { id: "financial-overview", title: "Financial overview" },
  { id: "statements", title: "Financial statements" },
  { id: "valuation", title: "Valuation" },
  { id: "fundamentals", title: "Fundamental assessment" },
  { id: "drivers", title: "Strengths & risks" },
  { id: "outlook", title: "Catalysts & concerns" },
  { id: "scenarios", title: "Bull & bear cases" },
  { id: "reasoning", title: "Reasoning" },
  { id: "governance", title: "Governance" },
  { id: "evidence", title: "Research evidence" },
  ...(PeerWorkspace ? [{ id: "peer-comparison", title: "Peer comparison" }] : [])
];

function ReportSection({ section, layout, children }) {
  return (
    <section aria-labelledby={section.id} className="report-section">
      <h2 id={section.id} tabIndex={-1}>{section.title}</h2>
      {layout ? <div className={`analysis-grid ${layout}`}>{children}</div> : children}
    </section>
  );
}

function CompanyHeader({ report, display }) {
  return (
    <header className="issuer">
      <div>
        <p className="section-label">{display.exchange && <span className="listing-exchange">{display.exchange}</span>}{report.ticker}</p>
        <h1 tabIndex={-1}>{report.company}</h1>
        <p className="text-muted">{report.industry}</p>
        <ReportExport report={report} />
      </div>
      <dl className="report-rating">
        <div>
          <dt>Recommendation</dt>
          <dd data-rating={report.recommendation}>{display.rating}</dd>
          {display.insufficient && <small>Insufficient evidence</small>}
        </div>
        <div><dt>Confidence</dt><dd>{display.confidence}</dd></div>
      </dl>
    </header>
  );
}

function DataCoverageNotice({ report, display }) {
  const { financialData, notice } = report;
  const cashMissing = financialData.company.issuerType === "CORPORATE" &&
    financialData.financials.cashAndEquivalents === null;
  return (
    <aside className="coverage" aria-label="Financial coverage">
      <strong className={display.partial ? "text-accent" : "text-positive"}>
        {display.partial ? "Partial Financial Data" : "Complete Financial Data"}
      </strong>
      {display.partial && <p>{cashMissing
        ? "Cash and cash-equivalent information is unavailable for this provider dataset."
        : "Some optional financial fields or consolidation details are unavailable for this provider dataset; dependent metrics were not performed."}</p>}
      <div className="coverage-details">
        {display.source && <span>Source · {display.source}</span>}
        {display.period && <span>Period ending · {display.period}</span>}
        {display.basis && <span>{display.basis === "Unknown reporting basis" ? display.basis : `Reporting basis · ${display.basis}`}</span>}
      </div>
      {typeof notice === "string" && notice && <p>{notice}</p>}
    </aside>
  );
}

function Narrative({ title, children }) {
  return (
    <div className="report-narrative">
      <h3>{title}</h3>
      {Array.isArray(children)
        ? <ul>{children.map((item, index) => <li key={index}>{item}</li>)}</ul>
        : <p>{children}</p>}
    </div>
  );
}

export default function ResearchDashboard({ report, onReset, comparison, children }) {
  const container = useDashboardMotion();
  const display = reportPresentation(report);
  const sources = sourcesFor(report.externalResearch);
  const assessment = report.fundamentalAssessment;
  return (
    <article className="research-dashboard" ref={container}>
      <CompanyHeader report={report} display={display} />
      <div className="report-layout">
        <DashboardNavigation sections={sections} container={container} />
        <div className="report-body">
          <ReportSection section={sections[0]}>
            <Narrative title="Overview">{report.overview}</Narrative>
            <Narrative title="Investment thesis">{report.investmentThesis}</Narrative>
            <DataCoverageNotice report={report} display={display} />
          </ReportSection>
          <ReportSection section={sections[1]}>
            <FinancialOverview report={report} display={display} />
          </ReportSection>
          <ReportSection section={sections[2]}>
            <FinancialStatementWorkspace data={report.financialData} />
          </ReportSection>
          <ReportSection section={sections[3]}>
            <ValuationWorkspace report={report} />
          </ReportSection>
          <ReportSection section={sections[4]} layout="assessment-grid">
            <Narrative title="Business quality">{assessment.businessQuality}</Narrative>
            <Narrative title="Competitive advantage">{assessment.competitiveAdvantage}</Narrative>
            <Narrative title="Financial health">{assessment.financialHealth}</Narrative>
          </ReportSection>
          <ReportSection section={sections[5]} layout="drivers-grid">
            <Narrative title="Strengths">{report.strengths}</Narrative>
            <Narrative title="Risks">{report.risks}</Narrative>
          </ReportSection>
          <ReportSection section={sections[6]} layout="outlook-grid">
            <Narrative title="Key catalysts">{report.keyCatalysts}</Narrative>
            <Narrative title="Key concerns">{report.keyConcerns}</Narrative>
          </ReportSection>
          <ReportSection section={sections[7]} layout="scenarios-grid">
            <Narrative title="Bull case">{report.bullCase}</Narrative>
            <Narrative title="Bear case">{report.bearCase}</Narrative>
          </ReportSection>
          <ReportSection section={sections[8]}>
            <div className="research-conclusion">
              <p>{report.reasoning}</p>
              {display.insufficient && <p className="rating-note">Unrated · Insufficient evidence for a recommendation</p>}
            </div>
          </ReportSection>
          <ReportSection section={sections[9]}>
            <GovernanceWorkspace assessment={report.governanceAssessment} sources={sources} />
          </ReportSection>
          <ReportSection section={sections[10]}>
            <ResearchEvidence report={report} sources={sources} />
          </ReportSection>
          {PeerWorkspace && (
            <ReportSection section={sections[11]}>
              <Suspense fallback={<p role="status">Opening comparison workspace…</p>}>
                <PeerWorkspace key={report.ticker} report={report} ref={comparison} />
              </Suspense>
            </ReportSection>
          )}
          <div className="report-actions">
            <button type="button" className="secondary-button" onClick={onReset}>Analyze Another Company</button>
            {children}
          </div>
        </div>
      </div>
    </article>
  );
}
