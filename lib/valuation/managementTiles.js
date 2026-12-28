// The coloured strip on the Management page (and the public demo): the track
// record score in its own bands, then business numbers.

import { trackScore } from "./promises.js";
import { returnTile, leverageTile, shareChange5y, scoreGrade, gradePercentile, RULES } from "./grades.js";
import { resolveBenchmark } from "../market/sectors.js";

export function managementTiles(c, result) {
  const score = result ? trackScore(result.promises, { asOf: result.asOf }) : null;
  const fcf = c.m && Number.isFinite(c.m.fcf_ttm) && c.m.revenue_ttm > 0 ? c.m.fcf_ttm / c.m.revenue_ttm : null;
  const fcfBench = resolveBenchmark(c.stats || [], c, "fcf_margin");
  const sc = shareChange5y(c);
  return [
    { id: "score", label: "Track record score", value: score?.enough ? `${score.score} / 100` : "—", grade: score?.enough ? scoreGrade(score.band) : null, word: score?.enough ? score.band : undefined, detail: score?.enough ? "How many promises they kept. Big and recent ones count more." : result ? "Not enough promises with a result yet." : "The tracker hasn't run yet.", rule: RULES.scoreBands },
    returnTile({ ret: c.m?.roic, hurdle: c.is_financial ? c.discount?.costOfEquity : c.discount?.wacc, isFinancial: !!c.is_financial, period: "last 12 months" }),
    { id: "fcf", label: "Free cash flow margin", value: fcf === null ? "—" : `${(fcf * 100).toFixed(1)}%`, grade: gradePercentile(fcf, fcfBench), detail: fcfBench ? `Similar companies: ${(fcfBench.median * 100).toFixed(1)}%.` : "No comparison yet.", rule: `Free cash flow is the cash left after paying for running and investing in the business. This is that cash as a share of sales. ${RULES.peerPercentile(fcfBench ? `similar companies (${fcfBench.group_name}, ${fcfBench.n} companies)` : "similar companies")}` },
    leverageTile(c),
    { id: "shares", label: "Number of shares, 5 years", value: sc ? `${sc.value >= 0 ? "+" : "−"}${Math.abs(sc.value * 100).toFixed(1)}%` : "—", grade: null, detail: sc ? (sc.value < -0.005 ? `Fewer shares than in ${sc.from}, so each share owns a bigger slice.` : sc.value > 0.005 ? `More shares than in ${sc.from}, so each share owns a smaller slice.` : `About the same number of shares as in ${sc.from}.`) : "Not enough history.", rule: "Shown for context, not graded. Buying back shares and issuing new ones are covered in Cash and insiders." },
  ].filter((t) => !(c.is_financial && t.id === "fcf"));
}
