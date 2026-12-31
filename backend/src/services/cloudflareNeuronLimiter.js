const cost = (input, output) => (input * 31818 + output * 68182) / 1_000_000;
const positiveCount = n => Number.isSafeInteger(n) && n > 0;

export function reconcileUsage(reserved, header, usage) {
  const reported = typeof header === "string" && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : 0;
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const details = usage?.completion_tokens_details;
  const reasoning = details?.reasoning_tokens;
  const validDetails = details === undefined ||
    (details !== null && typeof details === "object" && !Array.isArray(details));
  const computed = cost(positiveCount(input) ? input : 0, positiveCount(output) ? output : 0);
  const consistent = validDetails && reported > 0 && Number.isFinite(reported) &&
    positiveCount(input) && positiveCount(output) && positiveCount(usage?.total_tokens) &&
    usage.total_tokens === input + output &&
    (reasoning === undefined || (Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= output)) &&
    Math.abs(reported - computed) <= 0.01;
  // Never credit a discrepancy. Even one credible higher reading can exhaust capacity.
  const amount = Math.ceil(Math.max(reported, computed, consistent ? 0 : reserved));
  return { amount: Number.isSafeInteger(amount) ? amount : Number.MAX_SAFE_INTEGER,
    state: consistent && Number.isSafeInteger(amount) ? "settled" : "uncertain" };
}

export function reserveAmount(input, output) {
  if (!positiveCount(input) || !positiveCount(output)) return null;
  const reserved = Math.ceil(cost(input, output));
  return reserved <= 6000 ? reserved : null;
}
