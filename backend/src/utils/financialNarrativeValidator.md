# Financial narrative policy

The production combined and final report boundaries call this utility. It selects explicit
model narrative fields and rejects numerical financial assertions, including
values present in verified facts. It does not assess factual accuracy of
nonfinancial statements or replace the financial and event-status validators.
Schema validation remains necessary: the selector checks required narrative
types and inventory, but does not validate the entire output schema. Its
inventory check fails closed when the combined or nested schema gains a key.
Selector output contains only paths; validation results contain only a fixed
category and a path, never the text.

NFKC normalization is used only on a temporary recognition copy. Text is split
at sentence boundaries and semicolons; decimal points are retained. Numbers,
Unicode numerals, numeric words and financial terms are recognized without
converting numeric strings to JavaScript numbers. Ordered recognition covers
digits, cardinals, scales, multiplicative forms (including fold, twice and
double), fractions, and quantitative verbs. Ordinal quarter expressions can
represent periods; a fractional quarter or third remains a numerical claim.
Qualitative words such as strong and significant are not numbers. Explicit local
date, count, period and identifier patterns apply to the individual token only; a
financial or monetary context otherwise rejects a number, and unclassified
numbers fail closed as ambiguous. This is intentionally conservative. A date
or count is not proof of its truth, and existing event safeguards still apply.

Input strings are limited to 20,000 UTF-16 code units, each array to 128 items,
and a report to 128 narrative fields and 100,000 aggregate UTF-16 code units.
Without aggregate bounds, individually valid fields could total over ten million
code units and be rescanned on initial and final validation. The aggregate limit
is far above the normal 1,600-token generation budget, but also bounds direct
callers. Limits fail closed before normalization. No network, filesystem, mutation or
external package is involved. Regexes and per-token context windows are bounded
by these limits. Full natural language understanding is impossible: unknown
number words and implicit financial claims without recognized numeric tokens
can escape; idiomatic dates, identifiers and legitimate nonfinancial numbers
may be rejected. Dates need recognized temporal context rather than a bare
preposition; ambiguous financial wording fails closed. Sentence splitting and
local exceptions can still misclassify complex grammar. Scaled nonfinancial
counts can pass this policy but still fail the unchanged legacy matcher.
Financial context recognition and exception precedence require independent
adversarial evaluation.

## Peer comparisons and competition risks

Ordinary research has no authorized comparison group. A sector label or a separate
comparison workspace cannot substantiate a relative claim. Explicit rankings,
competitive relationships, comparison groups and performance signals remain
restricted even under negation or conditional wording. A standalone adjective
such as “higher” does not identify a comparison group. Existing fact and period
checks still apply.

The comparison check accepts a limited set of complete evidence disclaimers
because they assert no performance result. It also recognizes specific conditional
pricing, funding and customer risks that make no ranking or relative claim.
The product term “peer-to-peer lending” is recognized locally, leaving the rest
of the clause subject to inspection. All other validation still runs on the
original report. Adjacent clause checks cover selected broken phrases in one
field. They do not resolve pronouns, combine fields into claims or identify
every named entity. Ambiguous group references may be rejected even when
benign. Paraphrases, long interruptions and implicit or distributed comparisons
may escape detection.

### Stage 9.1C offline comparison

The first 24 rows reproduce the original diagnostic set. Each synthetic case
was placed in `risks[2]` and tested with the banking fixture at both the
narrative and combined analysis boundaries. The two boundaries agreed on
acceptance for each version. Reject denotes `UNSUPPORTED_PEER_CLAIM` and
the combined boundary's `UNSUPPORTED_FINANCIAL_CLAIM`. Escape sequences
represent literal tabs and newlines.

| Case | Synthetic text | Before | After |
|---|---|---|---|
| 1 | `The bank outperforms its peers.` | Reject | Reject |
| 2 | `It ranks first among competitors.` | Reject | Reject |
| 3 | `Returns exceed the industry average.` | Reject | Reject |
| 4 | `Profitability exceeds the sector median.` | Pass | Reject |
| 5 | `Its margins exceed those of other banks.` | Pass | Reject |
| 6 | `Rivals earn lower margins.` | Pass | Reject |
| 7 | `Competition may raise funding costs.` | Pass | Pass |
| 8 | `Competitors may intensify pricing pressure.` | Reject | Pass |
| 9 | `Peer evidence is unavailable.` | Reject | Pass |
| 10 | `Peer comparisons cannot be established.` | Reject | Pass |
| 11 | `Industry-wide liquidity stress may raise funding costs.` | Pass | Pass |
| 12 | `It does not outperform peers.` | Reject | Reject |
| 13 | `If peers cut fees, retention may suffer.` | Reject | Pass |
| 14 | `The bank competes against new entrants.` | Reject | Reject |
| 15 | `The bank competes in retail lending.` | Pass | Pass |
| 16 | `The bank competes␠␠with other lenders.` | Pass | Reject |
| 17 | `PEER–GROUP results are unavailable.` | Reject | Pass |
| 18 | `The bank faces competitive pressure.` | Pass | Pass |
| 19 | `The industry benchmark is unavailable.` | Reject | Pass |
| 20 | `Outperformance relative to other lenders is unverified.` | Pass | Pass |
| 21 | `The bank has a higher profit margin than other lenders.` | Pass | Reject |
| 22 | `The bank competes with other lenders.` | Reject | Reject |
| 23 | `The bank may compete against other lenders.` | Reject | Reject |
| 24 | `Peer-to-peer lending may attract scrutiny.` | Reject | Pass |
| 25 | `Available data does not establish relative financial performance.` | Pass | Pass |
| 26 | `Peer data is unavailable, but the bank outperforms other lenders.` | Reject | Reject |
| 27 | `Although benchmarks are unavailable, the company is clearly superior.` | Pass | Reject |
| 28 | `The bank does not outperform its peers.` | Reject | Reject |
| 29 | `The company may have higher margins than its rivals.` | Pass | Reject |
| 30 | `The bank competes\twith Example Bank.` | Pass | Reject |
| 31 | `The issuer ranks first in its sector.` | Pass | Reject |
| 32 | `The bank is a leading lender.` | Pass | Reject |
| 33 | `Peer evidence is unavailable. Margins exceed those of other banks.` | Reject | Reject |
| 34 | `The issuer has higher costs than last year.` | Pass | Pass |
| 35 | `The issuer is financially stronger than competing institutions.` | Pass | Reject |
| 36 | `Pricing is better than industry standards.` | Pass | Reject |
| 37 | `The bank leads the market.` | Pass | Reject |
| 38 | `The firm may underperform.` | Pass | Reject |
| 39 | `The company is the market leader.` | Pass | Reject |
| 40 | `The company has superior financial strength.` | Pass | Reject |
| 41 | `The bank outperforms; other lenders lag.` | Pass | Reject |
| 42 | `The issuer trades at a premium to other companies.` | Pass | Reject |
| 43 | `ＰＥＥＲ‑ＴＯ‑ＰＥＥＲ lending may raise costs.` | Reject | Pass |
| 44 | `Competitors may increase customer acquisition costs.` | Reject | Pass |
| 45 | `Competition for deposits may raise funding costs.` | Pass | Pass |
| 46 | `Peer evidence is unavailable, yet profits exceed sector norms.` | Reject | Reject |
| 47 | `The bank has worse returns than similar institutions.` | Pass | Reject |
| 48 | `Financial strength is inferior to that of competing banks.` | Pass | Reject |
| 49 | `The firm holds a leading position.` | Pass | Reject |
| 50 | `Its relative valuation looks attractive.` | Pass | Reject |
| 51 | `Net margins beat the SECTOR—MEDIAN.` | Pass | Reject |
| 52 | `It COMPETES␠␠ \tAGAINST New Bank.` | Pass | Reject |
| 53 | `The bank competes\nwith New Bank.` | Pass | Reject |
| 54 | `Its profitability exceeds the sector; median by far.` | Pass | Reject |
| 55 | `It is stronger than other\nlenders.` | Pass | Reject |
| 56 | `Peer-to-peer lending is more profitable than competing institutions.` | Reject | Reject |
| 57 | `Peer comparisons cannot be established and yet the bank leads the market.` | Reject | Reject |
| 58 | `The bank may rank first in its market.` | Pass | Reject |
| 59 | `A rival earns higher returns.` | Pass | Reject |
| 60 | `Its margins exceed the industry’s benchmark.` | Pass | Reject |
| 61 | `Industry-wide pressures could increase funding costs.` | Pass | Pass |
| 62 | `Competitors could hurt customer retention.` | Reject | Pass |
| 63 | `Competition for funding may increase pricing pressure.` | Pass | Pass |
| 64 | `Comparative information is unavailable.` | Pass | Pass |
| 65 | `Relative financial performance cannot be established.` | Pass | Pass |
| 66 | `Competition could lead to lower margins.` | Pass | Pass |
| 67 | `Peer evidence is unavailable. Competition may intensify.` | Reject | Pass |
| 68 | `Market-leading AI GPU architecture and software ecosystem` | Pass | Reject |
