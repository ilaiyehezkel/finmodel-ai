"use client";

import { useMemo } from "react";
import { FitMarker } from "./FitBadge";
import { FIT_DISPLAY } from "../../../lib/valuation/content";
import { price } from "../../../lib/valuation/wording";
import { methodComparison } from "../../../lib/valuation/compare";

// "How this compares with the other methods": each method's base on the
// company's default assumptions, the one on the page in bold. One plain
// sentence when they're far apart; never which one is right.
export default function MethodCompare({ company, result, comparison = null }) {
  const cmp = useMemo(() => comparison || (company ? methodComparison(company, result) : null), [company, result, comparison]);
  if (!cmp || cmp.rows.length < 2) return null;
  return (
    <section className="mcompare" aria-label="How this compares with the other methods">
      <h2 className="section-label">How this compares with the other methods</h2>
      <ul className="mcompare-list">
        {cmp.rows.map((r) => (
          <li key={r.id} className={r.current ? "mcompare-row is-current" : "mcompare-row"}>
            <span className="mcompare-name">
              {r.fit && <span title={`${FIT_DISPLAY[r.fit.label].text}: ${r.fit.reason}`}><FitMarker label={r.fit.label} /></span>}
              {r.name}{r.current ? " (this page)" : ""}
            </span>
            <span className="mcompare-base num">{r.base != null ? price(r.base) : "no value"}</span>
          </li>
        ))}
        {cmp.price > 0 && (
          <li className="mcompare-row mcompare-price">
            <span className="mcompare-name">Closing price</span>
            <span className="mcompare-base num">{price(cmp.price)}</span>
          </li>
        )}
      </ul>
      <p className="muted mcompare-note">Middle (base) values on each method&apos;s default assumptions{result && !result.unavailable ? ", except this page's, which uses the assumptions shown here" : ""}.</p>
      {cmp.sentence && <p className="mcompare-note">{cmp.sentence}</p>}
    </section>
  );
}
