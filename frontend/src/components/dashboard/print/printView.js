import { currentMetrics, statements, statementView } from "../financial/financialPresentation.js";
import { governanceFor, provenanceFor, ratingFor, sourcesFor, supplementFor, utcDate } from "../evidence/evidencePresentation.js";
import { valuationPresentation } from "../valuation/valuationPresentation.js";
import { reportPresentation } from "../reportPresentation.js";

// Slice only the column layout. Each statement keeps its own period inventory.
function tablesFor(data, key) {
  const view = statementView(data, key);
  if (!view) return [];
  const tables = [];
  const wide = view.rows.some(row => row.values.some(value => value?.length > 22));
  const width = wide ? 2 : 3;
  for (let start = 0; start < view.columns.length; start += width) {
    const end = start + width;
    tables.push({
      columns: view.columns.slice(start, end),
      rows: view.rows.map(row => ({ label: row.label, values: row.values.slice(start, end) })),
      omitted: view.omitted && end >= view.columns.length
    });
  }
  return tables;
}

export function printView(report, time) {
  const data = report.financialData;
  const sources = sourcesFor(report.externalResearch);
  const financial = provenanceFor(data);
  return {
    exported: utcDate(time),
    retrieved: utcDate(report.externalResearch?.metadata?.retrievedAt),
    display: reportPresentation(report),
    metrics: financial.primary ? currentMetrics(report) : [],
    statements: Object.entries(statements).map(([key,title]) => ({
      title, tables: financial.primary ? tablesFor(data,key) : []
    })),
    valuation: valuationPresentation(report),
    governance: governanceFor(report.governanceAssessment, sources),
    financial,
    reasons: ratingFor(report.ratingAssessment),
    supplement: supplementFor(report.supplementaryFinancialData),
    // Avoid embedding query credentials or fragments in a portable file.
    sources: sources.map(source => source.href && /[?#]/.test(source.href)
      ? { ...source, href: null } : source)
  };
}
