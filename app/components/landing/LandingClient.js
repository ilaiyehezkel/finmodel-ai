"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePreviewLoop, EASE } from "../motionKit";
import { ValuationPreview, ModelingPreview, BuildPreview, LearnPreview, LEARN_STEP_MS, SHOWCASE } from "./previews";

// Real tickers from the snapshot (the largest companies by market cap).
// Signed-in visitors also get stored prices from /api/valuation/tape.
const SNAPSHOT_TAPE = SHOWCASE.tickers.map((ticker) => ({ ticker, price: null }));

// One large choice panel with a real-data preview that plays on hover (or
// once when scrolled into view on touch screens).
function Panel({ n, total, title, line, cta, href, onClick, period, Preview, previewProps }) {
  const ref = useRef(null);
  const [hovered, setHovered] = useState(false);
  const loop = usePreviewLoop(ref, { hovered, period });
  const Tag = href ? motion.a : motion.button;
  return (
    <Tag
      ref={ref}
      href={href}
      onClick={onClick}
      type={href ? undefined : "button"}
      className="choice"
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      whileHover={{ y: -4 }}
      transition={{ duration: 0.35, delay: 0.3 + (n - 1) * 0.06, ease: EASE }}
    >
      <span className="choice-top">
        <span className="counter">{String(n).padStart(2, "0")} / {String(total).padStart(2, "0")}</span>
      </span>
      <span className="choice-title">{title}</span>
      <span className="choice-line">{line}</span>
      <span className="choice-preview">
        <Preview {...loop} {...previewProps} />
      </span>
      <span className="choice-cta">{cta} <span aria-hidden="true">→</span></span>
    </Tag>
  );
}

// Headline that fades up one line at a time on load.
function Headline({ lines }) {
  return (
    <h1 className="display">
      {lines.map((l, i) => (
        <motion.span
          key={l} className="hl-line"
          initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.08 + i * 0.12, ease: EASE }}
        >
          {l}
        </motion.span>
      ))}
    </h1>
  );
}

const HOW = [
  ["Pick a company", "Search US-listed companies that file with the SEC. Ten years of 10-K and 10-Q figures load with each one."],
  ["Choose a method", "Eleven methods, each labeled for how well it fits this company, with a plain-English reason."],
  ["See the range", "Low, base and high values beside today's price, every input traceable to a filing, and an Excel file to check it."],
];

export default function LandingClient() {
  const [stage, setStage] = useState("home");
  const [tape, setTape] = useState(SNAPSHOT_TAPE);
  const [authError, setAuthError] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("auth_error")) {
      setAuthError(true);
      window.history.replaceState(null, "", "/");
    }
    if (params.get("choose") === "modeling") setStage("modeling");
    fetch("/api/valuation/tape").then((r) => r.json())
      .then((d) => d.tape?.some((t) => Number.isFinite(t.price)) && setTape(d.tape))
      .catch(() => {});
  }, []);

  return (
    <main className="landing">
      <AnimatePresence mode="wait">
        {stage === "home" ? (
          <motion.div key="home" exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
            <section className="home-hero">
              <div className="wrap">
                {authError && <p className="landing-notice" role="alert">Sign-in didn&apos;t complete. Please try again.</p>}
                <div className="hero">
                  <Headline lines={["What is a business", "worth, and why?"]} />
                  <motion.div className="hero-side" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.4, delay: 0.35 }}>
                    <p className="lead">Value US public companies from their SEC filings, or build a financial model by describing a company in plain English. Every number shows where it came from.</p>
                    <div className="home-cta-row">
                      <a className="btn btn--primary" href="/valuation">Value a company</a>
                      <button className="btn" onClick={() => setStage("modeling")}>Build a model</button>
                    </div>
                  </motion.div>
                </div>
              </div>
            </section>

            <section className="band" style={{ paddingTop: 0 }}>
              <div className="wrap">
                <div className="panels-head">
                  <h2 className="section-title">Two ways in</h2>
                  <span className="muted">Shown with real data: {SHOWCASE.company.name}</span>
                </div>
                <div className="choices">
                  <Panel
                    n={1} total={2}
                    title="Valuation"
                    line="Estimate what a public company may be worth with eleven common methods, using its SEC filings."
                    cta="Open valuation"
                    href="/valuation"
                    period={4200}
                    Preview={ValuationPreview}
                    previewProps={{ tape }}
                  />
                  <Panel
                    n={2} total={2}
                    title="Modeling"
                    line="Build DCF, LBO, unit economics and cap table models by describing a company in plain English."
                    cta="Choose how to build"
                    onClick={() => setStage("modeling")}
                    period={4600}
                    Preview={ModelingPreview}
                  />
                </div>
              </div>
            </section>

            <section className="band">
              <div className="wrap">
                <div className="hero hero--top">
                  <h2 className="display display--sm">From filing to fair range in three steps.</h2>
                  <p className="lead">No spreadsheets to set up. FinModel reads the numbers, proposes assumptions with sources, and lets you change any of them.</p>
                </div>
                <ol className="steps" style={{ marginTop: "clamp(32px, 5vw, 56px)" }}>
                  {HOW.map(([h, p], i) => (
                    <li key={h}>
                      <span className="counter">{String(i + 1).padStart(2, "0")} / {String(HOW.length).padStart(2, "0")}</span>
                      <h3>{h}</h3>
                      <p>{p}</p>
                    </li>
                  ))}
                </ol>
                <div style={{ marginTop: 40 }}>
                  <a className="arrow-link" href="/about">How FinModel works <span aria-hidden="true">→</span></a>
                </div>
              </div>
            </section>
          </motion.div>
        ) : (
          <motion.div key="modeling" exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
            <section className="home-hero">
              <div className="wrap">
                <button className="landing-back" onClick={() => setStage("home")}>← Back</button>
                <div className="hero" style={{ marginTop: 28 }}>
                  <Headline lines={["How would you", "like to work?"]} />
                  <p className="lead">You can switch between Build and Learn at any time in the workspace.</p>
                </div>
              </div>
            </section>
            <section className="band" style={{ paddingTop: 0 }}>
              <div className="wrap">
                <div className="choices">
                  <Panel
                    n={1} total={2}
                    title="Build"
                    line="Get the full model instantly, with every table filled in and every assumption editable."
                    cta="Start in Build"
                    href="/model?mode=build"
                    period={3000}
                    Preview={BuildPreview}
                  />
                  <Panel
                    n={2} total={2}
                    title="Learn"
                    line="Build it step by step, with each number explained as it appears."
                    cta="Start in Learn"
                    href="/model?mode=learn"
                    period={LEARN_STEP_MS * 8 + 1400}
                    Preview={LearnPreview}
                  />
                </div>
              </div>
            </section>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
