import { parseModelObject } from "./json.js";
import { AppError } from "./appError.js";

const invalid = () => new AppError("AI service returned an invalid response.", 502, "JSON_EXTRACTION_FAILED");

export async function readEnvelope(response, observe, limit = 128 * 1024) {
  if (Number(response.headers.get("content-length")) > limit || !response.body) {
    await response.body?.cancel();
    throw invalid();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw invalid();
    chunks.push(chunk);
  }
  observe();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  const parsed = parseModelObject(text);
  observe();
  return parsed;
}
