// Pipelines and midstream companies: they move, process, store or export
// oil and gas for fees. Their pipelines are written down over decades while
// staying in service, so depreciation makes net income understate the cash
// there is for dividends, much as it does for REITs. Their dividends are
// compared with operating cash flow minus capital spending as well as with
// net income (traits.js midstreamCash, fit.js ddmChecks).
//
// The group: SIC 4600-4699 (pipelines) and 4922 (natural gas transmission),
// less a refiner filed there, plus companies filed under gas utilities or
// exploration whose business is midstream. Local gas utilities stay out.
// Only the dividend rules use this; peer groups don't change.

const EXCLUDED = new Map([
  [1915657, "DINO: HF Sinclair, a refiner"],
]);
const INCLUDED = new Map([
  [1039684, "OKE: ONEOK, gas and liquids pipelines (SIC 4923)"],
  [3570, "LNG: Cheniere Energy, gas export terminals (SIC 4924)"],
  [1383650, "CQP: Cheniere Energy Partners, gas export terminal and pipeline (SIC 4924)"],
  [2007855, "VG: Venture Global, gas export terminals (SIC 4924)"],
  [1612720, "NEXT: NextDecade, gas export terminal (SIC 4923)"],
  [1888447, "EE: Excelerate Energy, floating gas import terminals (SIC 4924)"],
  [1176334, "MMLP: Martin Midstream Partners, terminals and transport (SIC 4924)"],
  [1789832, "HESM: Hess Midstream, gathering and processing (SIC 1311)"],
]);

export function isMidstream({ cik, sic } = {}) {
  const k = Number(cik), s = Number(sic);
  if (EXCLUDED.has(k)) return false;
  return INCLUDED.has(k) || (s >= 4600 && s <= 4699) || s === 4922;
}
export const MIDSTREAM_LISTED = { INCLUDED, EXCLUDED };
