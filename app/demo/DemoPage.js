"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BETA_NOTICE } from "../../lib/valuationBeta";
import { DEMO_COMPANIES, DEMO_SECTIONS, demoHref } from "../../lib/valuation/demoCompanies";
import { closeDate, closingPriceLabel, money, price } from "../../lib/valuation/wording";
import { nyDate, tradingDaysSince } from "../../lib/market/tradingDays";
import { NarwhalCredit } from "../valuation/components/PriceSource";
import DemoDcf from "./DemoDcf";
import DemoMoat from "./DemoMoat";
import DemoManagement from "./DemoManagement";

const SECTION = { dcf: DemoDcf, moat: DemoMoat, management: DemoManagement };

// Everything on the page comes from the props (the saved snapshot).
export default function DemoPage({ company, section, about, part }) {
  const Section = SECTION[section];
  return (
    <main className="val-main demo">
      <header className="method-head">
        <div className="eyebrow">Demo, no sign-in needed</div>
        <h1 className="display display--md">See how FinModel looks at a company</h1>
        <p className="lead demo-intro">FinModel reads the reports companies file with the SEC, the US market regulator, and helps you work out what a business may be worth. The DCF estimates that from the cash the business may make. Moat shows what could protect it from rivals. Management shows whether its leaders did what they said. You decide what to make of it.</p>
      </header>

      <div className="beta-notice" role="note" aria-label="Beta notice"><p>{BETA_NOTICE}</p></div>

      <div className="demo-switch">
        <nav className="demo-companies" aria-label="Demo company">
          {DEMO_COMPANIES.map((c) => (
            <Link key={c.slug} href={demoHref(c.slug, section)} scroll={false} prefetch={false} className={`demo-company ${c.slug === company ? "is-on" : ""}`} aria-current={c.slug === company ? "page" : undefined}>
              {c.name} <span className="mono">{c.ticker}</span>
            </Link>
          ))}
        </nav>
        <nav className="demo-sections" aria-label="Demo section">
          {DEMO_SECTIONS.map((s) => (
            <Link key={s.slug} href={demoHref(company, s.slug)} scroll={false} prefetch={false} className={`demo-section ${s.slug === section ? "is-on" : ""}`} aria-current={s.slug === section ? "page" : undefined}>{s.label}</Link>
          ))}
        </nav>
        <p className="muted demo-covers">The demo covers these three companies only.</p>
      </div>

      {about.ready && part ? (
        <>
          <DemoFacts about={about} />
          <Section key={about.ticker} about={about} part={part} />
        </>
      ) : (
        <section className="plan-card" role="status">
          <h2 className="section-title">The demo&apos;s numbers are being prepared</h2>
          <p>We&apos;re updating the figures from the latest company reports. Please check back soon.</p>
          <p><a className="arrow-link" href="/about">How FinModel works <span aria-hidden="true">→</span></a></p>
        </section>
      )}
    </main>
  );
}

const shareCount = (n) => (!(n > 0) ? "—" : n >= 1e9 ? `${(n / 1e9).toFixed(2)} billion` : `${(n / 1e6).toFixed(1)} million`);

// The company, its closing price with the date, and how old each figure is.
function DemoFacts({ about }) {
  const { dates, figures } = about;
  // Worked out in the browser: the page itself is saved, so it can't know today.
  const [age, setAge] = useState(0);
  useEffect(() => setAge(tradingDaysSince(dates.priceDate, nyDate())), [dates.priceDate]);
  const owedAs = DEMO_COMPANIES.find((c) => c.ticker === about.ticker)?.owed ?? "dividend";
  const facts = [
    ["Debt", money(figures.debt), figures.financeLeases ? `Includes finance leases of ${money(figures.financeLeases.value)} as of ${closeDate(figures.financeLeases.asOf)}` : null],
    ["Cash and investments", money(figures.cash), figures.dividendsOwed ? `This is what's left after setting aside ${money(figures.dividendsOwed)} for a ${owedAs} ${about.name.split(" ")[0]} had promised shareholders but not yet paid on ${closeDate(dates.balanceSheetDate)}. That money was already owed, so it isn't counted.` : null],
    ["Free cash flow, 12 months", money(figures.freeCashFlow), "Cash left after running the business and investing in it"],
    ["Number of shares", shareCount(figures.shares), null],
  ];
  return (
    <section className="demo-facts" aria-label={`${about.name}: price and dates`}>
      <div className="demo-id">
        <h2 className="co-name">{about.name} <span className="co-ticker">{about.ticker}</span></h2>
        <p className="co-meta">{about.sector} · {about.industry}</p>
      </div>
      <div className="demo-price">
        <div className="demo-label">{closingPriceLabel(dates.priceDate)}</div>
        <div className="num demo-price-num">{price(about.price)}</div>
        <div className="co-asof">{age > 2 && <><span className="price-note">This closing price is {age} trading days old</span> · </>}<NarwhalCredit /></div>
      </div>
      <dl className="demo-figs">
        {facts.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd className="num">{value}</dd>{note && <dd className="demo-fig-note">{note}</dd>}</div>)}
      </dl>
      <p className="muted demo-dates"><strong>Snapshot saved on {closeDate(dates.snapshotDate)}.</strong> Corrected on {closeDate(dates.correctedDate)}. It doesn&apos;t update by itself. Debt and cash are from the balance sheet of {closeDate(dates.balanceSheetDate)}. Yearly figures cover the 12 months to {closeDate(dates.financialsThrough)}.</p>
    </section>
  );
}
