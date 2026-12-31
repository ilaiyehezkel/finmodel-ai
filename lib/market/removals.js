// Which stored companies a full weekly run takes out of the list, and which
// it added. "Removed" companies are hidden, never deleted (lib/market/held.js).
//
// Removed only on evidence: the company is no longer on the SEC's list of
// NYSE, Nasdaq and Texas Stock Exchange listings, or the run read its filings
// and excluded it (now foreign, a fund, no financial data). A company whose
// processing or save failed is kept as it is, whatever the error. One already
// hidden (`heldBefore`) isn't counted again.
export function universeChanges({ existing, included, excluded, failed, listed, heldBefore = new Set() }) {
  const had = new Set(existing.map((c) => c.cik));
  const inRun = new Set(included.map((c) => c.cik));
  const broke = new Set(failed.map((c) => c.cik));
  const out = new Map(excluded.map((c) => [c.cik, c.reason]));
  const onList = new Set(listed.map((c) => c.cik));
  const removed = [], kept = [];
  for (const c of existing) {
    if (inRun.has(c.cik)) continue;
    if (heldBefore.has(c.cik)) continue;
    if (broke.has(c.cik)) { kept.push({ cik: c.cik, ticker: c.ticker }); continue; }
    if (out.has(c.cik)) removed.push({ cik: c.cik, ticker: c.ticker, reason: out.get(c.cik) });
    else if (!onList.has(c.cik)) removed.push({ cik: c.cik, ticker: c.ticker, reason: "no longer on the SEC's list of NYSE, Nasdaq and Texas Stock Exchange listings" });
    else kept.push({ cik: c.cik, ticker: c.ticker });
  }
  const added = included.filter((c) => !had.has(c.cik) && !broke.has(c.cik)).map((c) => ({ cik: c.cik, ticker: c.ticker }));
  return { removed, added, kept };
}

// Saves a batch; when it fails, each company by itself, so one the database
// refuses doesn't keep the others from being saved. Returns the failures.
export async function saveEach(batch, save) {
  try {
    await save(batch);
    return [];
  } catch (first) {
    if (batch.length === 1) return [{ company: batch[0], err: first }];
  }
  const failed = [];
  for (const c of batch) {
    try { await save([c]); } catch (err) { failed.push({ company: c, err }); }
  }
  return failed;
}
