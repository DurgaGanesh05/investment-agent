# Research capacity preflight

The research route validates its request before the controller performs a
read-only inspection on the same process-local limiter used for Groq dispatch.
The threshold is the 1,600-token analysis completion budget plus the existing
estimator's cost for a user message with empty content: currently 1,610 tokens.
The real analysis prompt is nonempty and can require substantially more.

Inspection only prunes expired entries; it creates no reservation. Rejection's
retry time is the earliest expiry at which this minimum fits the current
snapshot, not a promise that the eventual prompt will fit. Passing inspection
is not admission: acquisition can take time, capacity can be consumed or
expire, and the actual prompt still goes through the atomic dispatch reservation
and request-budget check. Requests rejected here have not yet resolved their
company, so a local 429 can precede a later company-resolution error. This
preflight is process-local and does not implement cancellation, waiting or
cross-process coordination.
