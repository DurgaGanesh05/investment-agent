import { AppError } from "./appError.js";

export const safeJsonParse = (value, fallback = null) => {
  if (typeof value !== "string") {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const invalidModelJson = () =>
  new AppError("AI service response was not valid JSON.", 502, "JSON_EXTRACTION_FAILED");

// Inspect the original tokens before decoding an extracted object. JSON.parse
// remains the syntax authority; only decoded member names need per-object sets.
export const parseModelObject = source => {
  const objects = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "{") objects.push(new Set());
    else if (source[i] === "}") objects.pop();
    else if (source[i] === '"') {
      const start = i;
      while (++i < source.length && source[i] !== '"') {
        if (source[i] === "\\") i++;
      }
      let next = i + 1;
      while (next < source.length && /\s/.test(source[next])) next++;
      if (source[next] !== ":" || !objects.length) continue;
      const key = safeJsonParse(source.slice(start, i + 1));
      if (key === null) return null;
      const keys = objects.at(-1);
      if (keys.has(key)) throw invalidModelJson();
      keys.add(key);
    }
  }
  const parsed = safeJsonParse(source);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
};

export const extractFirstJsonObject = (text) => {
  if (typeof text !== "string" || !text.trim()) {
    throw new AppError("AI service returned an empty response.", 502, "JSON_EXTRACTION_FAILED");
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  // A fence inside a JSON string is data, not a competing report. Preserve
  // fenced extraction when surrounding prose contains unrelated braces.
  const candidate = start >= 0 && end > start ? text.slice(start, end + 1) : null;
  if (candidate && (!fenced || start < fenced.index)) {
    const parsed = parseModelObject(candidate);
    if (parsed) return parsed;
  }
  if (fenced) {
    const parsed = parseModelObject(fenced[1].trim());
    if (parsed) return parsed;
    if (candidate && start > fenced.index) {
      const fallback = parseModelObject(candidate);
      if (fallback) return fallback;
    }
  }
  throw invalidModelJson();
};
