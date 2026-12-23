# Rating and coverage policy

V1-E publishes a deterministic eligibility decision for successful `POST /research` reports. The decision uses the verified primary financial snapshot, the existing valuation assessment, and attributable research results for coverage. It adds no provider requests and leaves financial calculations independent of the rating decision.

## Eligibility

The current result is `INSUFFICIENT_EVIDENCE` with a null rating. This happens even when financial coverage is complete. A directional or neutral rating would require a defensible, sector-appropriate decision policy and eligible evidence for applying it. The current evidence supplies neither a compatible valuation benchmark nor a validated method for turning the observed fundamentals into an investment decision. There are no Invest, Hold or Avoid outcomes under this policy and no five-level scale or score thresholds. Insufficient evidence is its own state.

P/E is a price-to-latest-annual-EPS observation when the existing eligibility checks pass. The separate peer endpoint excludes P/E from benchmarking because quote timing and earnings definitions are not comparable. Its other eligible medians summarize a user-selected sample. They do not establish fair value or an investment signal. The current inputs do not support any new relative or intrinsic calculation. Banks retain the existing sector interpretation and require an eligible bank valuation approach. Corporate valuation methods with sector exclusions stay excluded. Yahoo observations, governance allegations, peer comparisons and external announcements are not rating inputs.

## Public contract

Successful reports expose `ratingAssessment` with `status`, nullable `rating`, `methodology`, `issuerType`, reason codes and independent coverage indicators.

| Coverage indicator | Meaning |
| --- | --- |
| `coverage.financial` | Existing complete, partial or incomplete financial status, missing required fields and statement alignment. Unverified or mismatched primary identity yields unavailable coverage. |
| `coverage.externalEvidence` | Unavailable or attributed only. Includes result counts by provider-assigned freshness and whether existing acquisition was partial. A fresh or officially sourced report does not make its underlying claims verified. |
| `coverage.valuation` | Unavailable or observation only. A usable annual P/E can provide observation coverage. Benchmark availability is false under the current policy. |
| `status` and `reasons` | Rating eligibility and its blockers. These are policy outcomes, independent of evidence counts. |

The legacy `recommendation` and `confidence` keys are present with null values. The backend publishes no probability, model conviction percentage or performance claim. Existing Groq schema fields serve as internal placeholders and are discarded before assembling the report. The bounded narrative guard rejects common direct investment advice patterns at both model validation boundaries. The qualitative report remains available with accepted incomplete financial snapshots. Existing identity and incompatibility errors retain their original handling.

The frontend must adopt this contract before serving these reports through the current UI. Its current validator requires a directional or neutral string and a numeric confidence value. Coverage indicators describe available data and should be presented alongside the methodology and risks of loss, delayed observations and incomplete evidence.
