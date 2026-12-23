# Financial metric units

This inventory describes the current `calculateFinancialMetrics` public `current` object, its top-level aliases, and annual entries. Annual entries omit `peRatio`; banking-only fields exist only for banks. All calculated fields are finite numbers or `null`; `null` means unavailable, never zero. `fiscalDate`, `periodType`, `metricMetadata`, `historicalDataStatus` and `calculationGaps` are metadata, not numeric measures. The formulas retain their existing period, currency, scale, basis, denominator and sector checks. Applicable monetary currency is the verified compatible statement currency, which may be unknown; the IndianAPI exchange policy scales crores to full INR and does not establish provider-confirmed units.

| Field | Formula | Representation and display | Sector / eligibility |
| --- | --- | --- | --- |
| `netProfitMargin` | net income / revenue | Fraction; multiply by 100 for percent | Suppressed for banks |
| `grossProfitMargin` | gross profit / revenue × 100 | Already percent; do not multiply again | Suppressed for banks; revenue positive |
| `operatingProfitMargin` | operating income / revenue × 100 | Already percent | Suppressed for banks; revenue positive |
| `returnOnAssets` | net income / ending total assets | Fraction; multiply by 100 for percent | Corporate and bank, compatible period |
| `roeEndingEquity` | net income / ending shareholder equity × 100 | Already percent | Corporate and bank; equity positive |
| `liabilityToAssetRatio` | total liabilities / total assets | Fraction; display as ratio or multiply by 100 for percent | Corporate and bank |
| `debtToEquityRatio` | total debt / shareholder equity | Dimensionless ratio, typically shown as x | Suppressed for banks; nonnegative debt and positive equity |
| `currentRatio` | current assets / current liabilities | Dimensionless ratio, typically shown as x | Suppressed for banks; eligible annual BAL and positive liabilities |
| `workingCapital` | current assets − current liabilities | Full currency units; label currency and scale explicitly | Suppressed for banks; eligible annual BAL |
| `peRatio` | current exchange-bound price / EPS | Multiple, shown as x | Current only; positive price and EPS, matching currency and scale |
| `bankingOperatingIncome` | net interest income + non-interest income | Full currency units; label currency and scale | Banks only; compatible annual fields |
| `niiShare` | net interest income / banking operating income | Fraction; multiply by 100 for percent | Banks only; positive operating income |
| `nonInterestIncomeShare` | non-interest income / banking operating income | Fraction; multiply by 100 for percent | Banks only; positive operating income |

Financial data also includes full-currency statement amounts and market capitalization, per-share `price` and `eps`, and share counts such as `sharesOutstanding` and `dilutedShares`; none is a percentage. `sharesOutstandingAsOf` is an annual BAL fiscal date, not a live price time. Decimal/fraction ratios can be negative or exceed one; percentages are not guaranteed to be between zero and 100. The fact builder classifies fractional fields as ratios, pre-scaled margins and ROE as percentages, P/E as a multiple, and working capital and banking operating income as currency; the canonical prompt formatter applies the same conversion. Retired cash-flow ratios and growth metrics are not restored. Missing source data, invalid denominators, unsupported sectors or incompatible metadata yield `null`, not a fabricated value.

A discovered fact-builder mismatch classified equity `price` as total currency even when its verified metadata specified currency per share. The fact now uses the `perShare` type and requires matching per-share metadata; incorrect total-currency metadata is rejected. This changes fact eligibility, not the public price or metric formulas.
