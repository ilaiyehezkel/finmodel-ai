// "How this compares with the other methods": every method's base on the
// company's default assumptions (no AI), next to the one being viewed. When
// the bases are far apart, one plain sentence says methods can disagree
// because they answer different questions. Never which one is right, and
// never a recommendation.

import { METHODS } from "./content.js";
import { runDefault } from "./runChecks.js";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// Bases this far apart (highest ÷ lowest) count as disagreeing a lot.
export const DISAGREE_RATIO = 2;

export const DISAGREE_SENTENCE =
  "These methods answer different questions: a DCF asks what the cash the business may produce is worth today, peer multiples ask what similar companies cost, and dividend and payout models ask what the cash paid to shareholders is worth. So they can give very different numbers for the same company.";

// rows: [{ id, name, base, fit, current, note }] in the method list's order.
// `current` is the result on the page (it may use edited or AI assumptions),
// used in place of the default for its own method.
export function methodComparison(c, current = null) {
  if (!c) return null;
  const rows = [];
  for (const meta of METHODS) {
    if (meta.id === "reverse-dcf") continue; // a growth rate, not a value per share
    let r = null;
    if (current?.method === meta.id) r = current;
    else {
      try { r = runDefault(c, meta.id); } catch { r = null; }
    }
    if (!r) continue;
    const fit = c.fit?.[meta.id] ?? null;
    const base = !r.unavailable && ok(r.base) ? r.base : null;
    // Methods that don't apply to this company (no fit label, or "Doesn't
    // fit" with no number) are left out unless it's the one on the page;
    // ones that apply but give no value stay, as "—".
    const isCurrent = current?.method === meta.id;
    // A fit reason that points at the result's own warning box: that box isn't
    // beside this table, so the warning itself is given.
    const flag = !isCurrent && /"Check this result"/.test(fit?.reason || "") ? r.flags?.[0]?.message : null;
    const shown = flag ? { ...fit, reason: flag.replace(/^Check this result: /, "").replace(/^./, (x) => x.toUpperCase()) } : fit;
    if (base === null && !isCurrent && (!fit || fit.label === "no")) continue;
    rows.push({ id: meta.id, name: meta.name, base, fit: shown, current: current?.method === meta.id });
  }
  const bases = rows.map((r) => r.base).filter((v) => ok(v) && v > 0);
  const spread = bases.length >= 2 ? Math.max(...bases) / Math.min(...bases) : null;
  const disagree = ok(spread) && spread >= DISAGREE_RATIO;
  return { rows, price: c.price ?? null, spread, disagree, sentence: disagree ? DISAGREE_SENTENCE : null };
}
