import SiteHeader from "../components/SiteHeader";
import SiteFooter from "../SiteFooter";
import { CONTACT_EMAIL } from "../../lib/legal";
import { BUILT_BY } from "./builtBy";

export const metadata = { title: "About · FinModel AI" };

const builtBy = (BUILT_BY.body || []).map((p) => String(p).trim()).filter(Boolean);

const SECTIONS = [
  {
    title: "What FinModel is",
    body: [
      "FinModel helps you learn to build financial models, and to estimate what companies on the US stock market may be worth.",
      "In Modeling, you describe a business in your own words and get a financial model of it. That can be a DCF (what its future cash is worth today), an LBO (buying it mostly with borrowed money), unit economics (whether each customer is worth what it costs to win) or a cap table (who owns how much). You get it all at once (Build) or one step at a time with each number explained (Learn).",
      "In Valuation, which is in beta and may not be open to you yet, you pick a company on the US stock market and apply common methods, such as discounted cash flow and price-to-earnings, to the numbers it reported.",
    ],
  },
  {
    title: "The goal",
    body: [
      "To make valuing a company understandable to anyone. Every result shows the inputs behind it, where each number came from, and which methods suit the company and why. You can follow each step yourself.",
    ],
  },
  {
    title: "How the data works",
    list: [
      "Company financials come straight from the filings companies submit to the SEC (the US Securities and Exchange Commission).",
      "Share prices come from a market data provider.",
      "Starting discount rates (what a company's money costs each year) come from industry data by Aswath Damodaran, a finance professor at NYU Stern (US, January 2026). They're adjusted for each company's debt. Thanks to Professor Damodaran for publishing it freely at pages.stern.nyu.edu/~adamodar.",
      "All the math is done by tested code, never by AI.",
      "AI only suggests assumptions, such as future growth rates, and you can edit every one of them.",
    ],
  },
  {
    title: "What it isn't",
    body: [
      "FinModel is not investment advice, and nothing it shows is a recommendation to buy, sell or hold anything. Estimates depend on assumptions about the future and can be wrong. Check the numbers yourself and talk to a qualified professional before making real financial decisions.",
    ],
  },
];

export default function AboutPage() {
  const sections = builtBy.length ? [...SECTIONS, { title: BUILT_BY.heading, body: builtBy }] : SECTIONS;
  return (
    <div className="page-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <main className="val-main about">
        <header className="about-hero">
          <div className="hero">
            <div>
              <p className="eyebrow">About</p>
              <h1 className="display" style={{ marginTop: 16 }}>Valuation you can follow, step by step.</h1>
            </div>
            <p className="lead">Real figures from company reports, tested math, and AI that only suggests guesses you can change.</p>
          </div>
        </header>
        <div className="learn-body">
          {sections.map((s, i) => (
            <section key={s.title} className="learn-section">
              <span className="learn-n counter">{String(i + 1).padStart(2, "0")} / {String(sections.length + 1).padStart(2, "0")}</span>
              <div className="learn-text">
                <h2 className="section-title">{s.title}</h2>
                {s.body?.map((p, j) => <p key={j} className="learn-para">{p}</p>)}
                {s.list && <ul className="learn-list">{s.list.map((p) => <li key={p}>{p}</li>)}</ul>}
              </div>
            </section>
          ))}
          <section className="learn-section">
            <span className="learn-n counter">{String(sections.length + 1).padStart(2, "0")} / {String(sections.length + 1).padStart(2, "0")}</span>
            <div className="learn-text">
              <h2 className="section-title">Contact</h2>
              <p className="learn-para">
                Email <a className="text-link" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>, the same address listed in
                our <a className="text-link" href="/privacy#contact">Privacy Policy</a>.
              </p>
            </div>
          </section>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
