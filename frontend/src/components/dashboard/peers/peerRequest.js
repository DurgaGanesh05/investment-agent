import { describeResearchError } from "../../../utils/researchErrorMessage.js";
import { failures, peerBody, presentMetrics, validComparison } from "./peerContract.js";

function errorMessage(error) {
  const { title, retryAfter } = describeResearchError(error);
  const code = error?.response?.data?.code;
  if (error?.response?.status === 429) {
    const limit = code === "RATE_LIMIT_EXCEEDED" ? "Provider rate limit reached" : "Request limit reached";
    return limit + (retryAfter ? '. Try again manually in ' + retryAfter + ' seconds.' : '. Try again manually later.');
  }
  if (title === "Research timed out") return "Comparison timed out. You can try again manually.";
  if (typeof code === "string" && Object.hasOwn(failures,code)) return failures[code];
  return title === "Research unavailable" ? "Comparison unavailable. Your report is unchanged." : title;
}

export function createPeerRequest(client, report, publish) {
  let active = null;
  function invalidate() {
    const previous = active;
    active = null;
    previous?.abort();
  }
  return {
    invalidate,
    cancel() {
      if (!active) return;
      invalidate();
      publish({ message: "Stopped waiting. Provider work may continue and capacity is not refunded." });
    },
    async submit(inputs) {
      if (active) return;
      const body = peerBody(report, inputs);
      if (!body) return publish({ error: "Enter one to three distinct peers, excluding the primary. Use 1–100 characters without control characters." });
      const controller = new AbortController();
      active = controller;
      publish({ pending: true });
      try {
        const { data } = await client.post("/peer-comparison", body, { signal: controller.signal });
        if (active !== controller) return;
        if (!validComparison(data, report, body)) {
          publish({ error: "Comparison could not be verified. Your report is unchanged." });
          return;
        }
        publish({ peers: data.peers.map(({input,identity,status,reason,candidates}) =>
          ({input,identity,status,reason,candidates})), metrics: presentMetrics(data) });
      } catch (error) {
        if (active === controller) publish({ error: errorMessage(error) });
      } finally {
        if (active === controller) active = null;
      }
    }
  };
}
