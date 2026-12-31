import { validateResearchResult } from "./researchResultValidation.js";
import { describeResearchError, INVALID_RESEARCH_RESPONSE_MESSAGE } from "./researchErrorMessage.js";

export function createResearchRequest(client, publish) {
  let active = null;

  function abort() {
    const previous = active;
    active = null;
    previous?.abort();
  }

  async function submit(name) {
    const company = name.trim();
    if (!company || active) return;
    const controller = new AbortController();
    active = controller;
    publish({ status: "pending", company, startedAt: performance.now() });
    try {
      const { data } = await client.post("/research", { company }, { signal: controller.signal });
      if (active !== controller) return;
      const validation = validateResearchResult(data);
      if (!validation.valid) {
        console.warn("Research response validation failed:", validation.rule);
        throw new Error(INVALID_RESEARCH_RESPONSE_MESSAGE);
      }
      publish({ status: "success", result: data });
    } catch (error) {
      if (active === controller) publish({ status: "error", company, error: describeResearchError(error) });
    } finally {
      if (active === controller) active = null;
    }
  }

  return {
    submit,
    abort,
    cancel() {
      if (!active) return;
      abort();
      publish({ status: "cancelled" });
    },
    reset() {
      abort();
      publish({ status: "idle" });
    }
  };
}
