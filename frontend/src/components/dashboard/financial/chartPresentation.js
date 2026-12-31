import { formatMetric } from "./financialPresentation.js";

export function figureLabel(point, field) {
  return field.unit ? formatMetric(point.value, field.unit) : point.display;
}

// Scale first so even opposite finite extremes cannot overflow the domain.
export function barLayout(values) {
  if (values.length < 2 || values.length > 5 || !values.every(Number.isFinite)) return null;
  const scale = Math.max(...values.map(Math.abs)) || 1;
  const normalized = values.map(v => v / scale);
  const low = Math.min(0, ...normalized);
  const high = Math.max(0, ...normalized);
  const x = v => 1 + 98 * (v - low) / (high - low || 1);
  const zero = x(0);
  return {
    zero,
    bars: normalized.map(v => ({ start: Math.min(x(v), zero), width: Math.abs(x(v) - zero) }))
  };
}

export function measureGroups(fields) {
  const groups = new Map();
  for (const field of fields) {
    let group;
    if (field.statement === "incomeStatement") {
      group = field.sector === "BANK" ? "Banking income and expenses" : "Income and earnings";
    } else if (field.statement === "balanceSheet") group = "Balance sheet";
    else if (field.statement === "cashFlowStatement") group = "Cash flow";
    else if (field.sector === "BANK") group = "Banking income shares";
    else if (["liabilityToAssetRatio", "debtToEquityRatio"].includes(field.key)) group = "Leverage";
    else group = "Profitability and returns";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(field);
  }
  return [...groups];
}

export function periodSelection(points, date) {
  const index = points.findIndex(p => p.date === date);
  const current = index < 0 ? points.length - 1 : index;
  return { point: points[current], previous: points[current - 1], next: points[current + 1] };
}

export function figureUnit(field) {
  if (field.unit === "multiple") return "Multiple (×)";
  if (field.unit) return "Percent (%)";
  return field.key === "eps" ? "INR per share" : "INR · crore rupees";
}

export function exactUnit(field) {
  if (field.unit === "ratio") return "Fraction";
  if (field.unit === "percent") return "Percentage points";
  if (field.unit || field.key === "eps") return figureUnit(field);
  return "INR";
}
