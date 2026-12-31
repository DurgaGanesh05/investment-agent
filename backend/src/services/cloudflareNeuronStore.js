import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { AppError } from "../utils/appError.js";
import { waitForSignal } from "../utils/requestDeadline.js";
import { readEnvelope } from "../utils/cloudflareEnvelope.js";
import { reconcileUsage, reserveAmount } from "./cloudflareNeuronLimiter.js";

// Engineering budget for each D1 round trip, pending deployed measurements.
export const ACCOUNTING_MS = 1500;
const dayNow = () => Math.floor(Date.now() / 86400000);
const unavailable = () => new AppError("AI accounting unavailable.", 502, "UPSTREAM_ERROR");

// One conditional write. A pending row must belong to a live, same-day call
// in this process. No lease expiry, startup credit, or analytics-based credit.
const reserveSQL = `
  INSERT INTO cf_neurons_v1(op, day, reserved, state)
  SELECT ?1, unixepoch()/86400, CAST(?3 AS INTEGER), 'pending'
  WHERE unixepoch()/86400 = CAST(?2 AS INTEGER)
    AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='cf_neurons_v1'
      AND name IN ('cf_neurons_identity','cf_neurons_no_delete'))=2
    AND EXISTS (SELECT 1 FROM cf_neurons_v1 WHERE op='opening-v1'
      AND state='opening' AND reserved=0 AND closed_day=day AND day<=unixepoch()/86400
      AND amount BETWEEN 0 AND 6000)
    AND NOT EXISTS (SELECT 1 FROM cf_neurons_v1 WHERE
      state NOT IN ('opening','released','settled','temporary','quota','pending')
      OR day<0 OR day>unixepoch()/86400 OR closed_day>unixepoch()/86400 OR closed_day<day
      OR (state<>'opening' AND (reserved NOT BETWEEN 1 AND 6000 OR length(op)<>36))
      OR (state='pending')<>(amount IS NULL) OR (state='pending')<>(closed_day IS NULL)
      OR amount<0 OR (state='released' AND amount<>0)
      OR (state IN ('settled','temporary','quota') AND amount=0)
      OR (state='pending' AND (day<>unixepoch()/86400 OR op NOT IN (SELECT value FROM json_each(?4))))
      OR (state='quota' AND closed_day=unixepoch()/86400))
    AND COALESCE((SELECT SUM(COALESCE(amount,reserved)) FROM cf_neurons_v1
      WHERE day=unixepoch()/86400 OR closed_day=unixepoch()/86400),0) + CAST(?3 AS INTEGER) <= 6000
  ON CONFLICT(op) DO NOTHING
  RETURNING op, day, reserved, state`;

// Replays retain the first close day. Contradictory settlements quarantine
// the ledger and keep the greater exposure, never a second additive charge.
const settleSQL = `
  UPDATE cf_neurons_v1 SET
    state = CASE WHEN state='pending' OR (state=?4 AND amount=CAST(?5 AS INTEGER))
                 THEN ?4 ELSE 'uncertain' END,
    amount = MAX(COALESCE(amount,0),CAST(?5 AS INTEGER)),
    closed_day = COALESCE(closed_day,unixepoch()/86400)
  WHERE op=?1 AND day=CAST(?2 AS INTEGER) AND reserved=CAST(?3 AS INTEGER)
    AND state<>'opening' AND day<=unixepoch()/86400
  RETURNING op, day, reserved, state, amount, closed_day`;

async function mutate(config, sql, params, signal) {
  const expires = performance.now() + ACCOUNTING_MS;
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), ACCOUNTING_MS);
  const check = () => {
    if (combined.aborted || performance.now() >= expires) throw unavailable();
  };
  async function query() {
    check();
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${config.account}/d1/database/${config.database}/query`, {
        method: "POST", redirect: "error", signal: combined,
        headers: { Authorization: `Bearer ${config.databaseToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sql, params: params.map(String) })
      });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw unavailable();
    }
    const data = await readEnvelope(response, check, 16384);
    const result = data?.result?.[0];
    if (data?.success !== true || !Array.isArray(data.errors) || data.errors.length ||
        !Array.isArray(data.result) || data.result.length !== 1 || result?.success !== true ||
        result.error || !Array.isArray(result.results) || result.results.length > 1) throw unavailable();
    // meta.changes is only a rough indication. Require the actual RETURNING row.
    if (!result.results.length) return null;
    const row = result.results[0];
    if (row?.op !== params[0] || row.day !== params[1] || row.reserved !== params[2]) throw unavailable();
    return row;
  }
  try {
    const result = await waitForSignal(query(), combined);
    check();
    return result;
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

export function createNeuronStore() {
  const active = new Set();
  return {
    async reserve(config, input, output, signal) {
      const reserved = reserveAmount(input, output);
      if (!reserved) throw unavailable();
      const day = dayNow();
      const op = randomUUID();
      const key = [op, day, reserved];
      const owners = [...active];
      const row = await mutate(config, reserveSQL, [...key, JSON.stringify(owners)], signal);
      if (!row) return null;
      if (row.state !== "pending") throw unavailable();
      const forget = () => active.delete(op);
      async function close(state, amount) {
        forget();
        const result = await mutate(config, settleSQL, [...key, state, amount]);
        if (result?.state !== state || result.amount !== amount ||
            !Number.isSafeInteger(result.closed_day) || result.closed_day < day) throw unavailable();
      }
      const release = () => close("released", 0);
      if (dayNow() !== day || owners.some(owner => !active.has(owner))) {
        await release();
        throw unavailable();
      }
      active.add(op);
      return {
        day, release, forget,
        async settle(header, usage, code) {
          const { state, amount } = reconcileUsage(reserved, header, usage);
          if (code === 3036) return close("quota", amount);
          if (code === 3040) return close("temporary", amount);
          return close(state, amount);
        }
      };
    }
  };
}
