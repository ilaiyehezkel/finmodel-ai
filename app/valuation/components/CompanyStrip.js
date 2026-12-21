"use client";

import { motion } from "framer-motion";
import Sparkline from "./Sparkline";
import { AnimatedNumber, EASE } from "../../components/motionKit";
import { money, price as fmtPrice, pct } from "../../../lib/valuation/wording";
import { PriceDateNote, priceLabel } from "./PriceSource";
import { dataNotes } from "../../../lib/valuation/dataNotes";

const ok = (v) => typeof v === "number" && Number.isFinite(v);

export function companySeries(fy = []) {
  const rows = fy.slice(-10);
  return {
    revenue: rows.map((r) => ({ year: r.fiscal_year, value: ok(r.revenue) ? r.revenue : null })),
    margin: rows.map((r) => ({ year: r.fiscal_year, value: ok(r.operating_income) && r.revenue > 0 ? r.operating_income / r.revenue : null })),
    fcf: rows.map((r) => ({ year: r.fiscal_year, value: ok(r.operating_cash_flow) && ok(r.capex) ? r.operating_cash_flow - Math.abs(r.capex) : null })),
  };
}

// Name, ticker, sector and industry, the previous trading day's close (Narwhal
// API) with its date and the required "Data by Narwhal API" link, market
// cap, and 10-year sparklines of revenue, operating margin and free cash flow.
export default function CompanyStrip({ company, onChange, extra }) {
  const s = companySeries(company.fy);
  return (
    <motion.section className="co-strip" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
      <div className="co-id">
        <div className="co-name-row">
          <h2 className="co-name">{company.name}</h2>
          <span className="co-ticker">{company.ticker}</span>
        </div>
        <div className="co-meta">{company.sector} · {company.industry}{company.is_financial ? " · Bank or insurer" : ""}</div>
        {dataNotes(company).map((n) => (
          <details key={n.text} className="co-meta co-note">
            <summary>{n.text}</summary>
            <p>{n.detail}</p>
          </details>
        ))}
        <div className="co-actions">
          {onChange && <button className="text-btn" onClick={onChange}>Change company</button>}
          {extra}
        </div>
      </div>
      <dl className="co-figs">
        <div>
          <dt>{priceLabel(company)}</dt>
          <dd className="num num--lg">{Number.isFinite(company.price) ? <AnimatedNumber value={company.price} from={0} duration={0.6} format={fmtPrice} /> : fmtPrice(company.price)}</dd>
          <dd className="co-asof"><PriceDateNote company={company} /></dd>
        </div>
        <div>
          <dt>Market cap</dt>
          <dd className="num num--lg">{money(company.m?.market_cap)}</dd>
        </div>
      </dl>
      <div className="co-sparks">
        <Sparkline label="Revenue" points={s.revenue} format={(v) => money(v)} />
        <Sparkline label="Operating margin" points={s.margin} format={(v) => pct(v)} />
        <Sparkline label="Free cash flow" points={s.fcf} format={(v) => money(v)} />
      </div>
    </motion.section>
  );
}
