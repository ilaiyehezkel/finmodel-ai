// Runs every method on a loaded company with the history-based defaults
// (no AI, free) and gathers every red flag: the company's data checks and
// each result's own. Used when a company is opened (the flags are logged to
// /admin/status) and by scripts/check-valuations.mjs.

import { METHODS } from "./content.js";
import {
  methodAvailability, runComparison, runCyclePe, runDcf, runReverseDcf, runForwardPe, runDdm, runTotalPayout, runJustifiedPb, COMPARISON, flaggedFit,
} from "./compute.js";
import { defaultsFor } from "./assumptions.js";

const RUN = { dcf: runDcf, "reverse-dcf": runReverseDcf, "forward-pe": runForwardPe, ddm: runDdm, "total-payout": runTotalPayout, "justified-pb": runJustifiedPb };
const KIND = { dcf: "dcf", "reverse-dcf": "dcf", "forward-pe": "dcf", ddm: "ddm", "total-payout": "total-payout", "justified-pb": "justified-pb" };

export function runDefault(c, id) {
  const avail = methodAvailability(c, id);
  if (!avail.ok) return { method: id, unavailable: true, reason: avail.reason, hiddenBy: avail.flag ?? null };
  if (COMPARISON[id]) return runComparison(c, id);
  if (id === "cycle-pe") return runCyclePe(c);
  if (RUN[id]) return RUN[id](c, { ...defaultsFor(KIND[id], c), source: "history" });
  return null;
}

// Methods whose result carries a "Check this result" flag are never "Best
// fit". Run last, on the final labels (data.js attachChecks).
export function cautionFlagged(c) {
  if (!c.fit || !(c.price > 0)) return c.fit;
  const out = { ...c.fit };
  for (const id of Object.keys(out)) {
    if (out[id]?.label !== "best") continue;
    let r = null;
    try { r = runDefault(c, id); } catch { r = null; }
    if (r?.flags?.length) out[id] = flaggedFit();
  }
  return out;
}

// { results, flags }: flags are { method, code, severity, message, details };
// method "" for the company's data checks (they list the methods they touch).
export function checkCompany(c) {
  const results = [];
  const flags = (c.checks || []).map((f) => ({ ...f, method: "", details: { ...(f.details || {}), methods: f.methods } }));
  for (const meta of METHODS) {
    let r;
    try {
      r = runDefault(c, meta.id);
    } catch (e) {
      r = { method: meta.id, unavailable: true, reason: `error: ${String(e?.message || e).slice(0, 200)}` };
      flags.push({ method: meta.id, code: "method_error", severity: "hide", message: `The method failed to run: ${r.reason}`, details: null });
    }
    if (!r) continue;
    results.push(r);
    for (const f of r.flags || []) {
      if (f.methods && !f.methods.includes(meta.id)) continue;
      // Data flags are logged once, above.
      if ((c.checks || []).some((d) => d.code === f.code)) continue;
      flags.push({ ...f, method: meta.id });
    }
  }
  return { results, flags };
}
