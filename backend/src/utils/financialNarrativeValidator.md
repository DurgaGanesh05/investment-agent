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
