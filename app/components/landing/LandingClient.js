"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { usePreviewLoop, EASE } from "../motionKit";
import { ValuationPreview, ModelingPreview, BuildPreview, LearnPreview, LEARN_STEP_MS, SHOWCASE } from "./previews";
import EmailSignup from "./EmailSignup";

// Real tickers from the snapshot (the largest companies by market cap),
// without prices: market prices aren't shown on the public home page.
const TAPE = SHOWCASE.tickers.map((ticker) => ({ ticker }));

// One large choice panel with a real-data preview that plays on hover (or
// once when scrolled into view on touch screens).
function Panel({ n, total, title, tag, line, cta, href, onClick, period, Preview, previewProps }) {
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
        {tag && <span className="soon-tag">{tag}</span>}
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

// A smaller card inside the Modeling panel: Build or Learn, with its
// preview, linking straight into the workspace.
function ModeCard({ title, line, cta, href, period, Preview }) {
  const ref = useRef(null);
  const [hovered, setHovered] = useState(false);
  const loop = usePreviewLoop(ref, { hovered, period });
  return (
    <motion.a
      ref={ref}
      href={href}
      className="mode-card"
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
    >
      <span className="mode-card-title">{title}</span>
      <span className="mode-card-line">{line}</span>
      <span className="mode-card-preview">
        <Preview {...loop} />
      </span>
      <span className="choice-cta">{cta} <span aria-hidden="true">→</span></span>
    </motion.a>
  );
}

const BUILD_LINE = "Describe a business and get the full model instantly.";
const LEARN_LINE = "Build it one step at a time. Every number is explained as it appears, and you can try calculating it yourself.";

// The Modeling panel: a short intro, the model types, then the Build vs
// Learn choice as two cards (side by side, stacked on phones). The panel
// itself isn't a link, since the cards inside it are.
function ModelingPanel({ n, total }) {
  const ref = useRef(null);
  const [hovered, setHovered] = useState(false);
  const loop = usePreviewLoop(ref, { hovered, period: 4600 });
  return (
    <motion.div
      ref={ref}
      className="choice choice--modeling"
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, delay: 0.3 + (n - 1) * 0.06, ease: EASE }}
    >
      <span className="choice-top">
        <span className="counter">{String(n).padStart(2, "0")} / {String(total).padStart(2, "0")}</span>
      </span>
      <span className="choice-title">Modeling</span>
      <span className="choice-line">Describe a business in your own words and get a financial model of it.</span>
      <span className="choice-preview">
        <ModelingPreview {...loop} />
      </span>
      <div className="mode-cards">
        <ModeCard title="Build" line={BUILD_LINE} cta="Start in Build" href="/model?mode=build" period={3000} Preview={BuildPreview} />
        <ModeCard title="Learn" line={LEARN_LINE} cta="Start in Learn" href="/model?mode=learn" period={LEARN_STEP_MS * 8 + 1400} Preview={LearnPreview} />
      </div>
    </motion.div>
  );
}

// Headline that fades up one line at a time on load.
function Headline({ lines, long = false }) {
  return (
    <h1 className={long ? "display display--long" : "display"}>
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
  ["Pick a company", "Search for a US company. Ten years of figures from its yearly and quarterly reports load with it."],
  ["Choose a method", "Eleven ways to value it. Each one says how well it fits this company, and why."],
  ["See the range", "A low, middle and high value next to today's price. Every input links to the report it came from, and you can check it all in Excel."],
];

// Build vs Learn on the "How would you like to work?" step.
function ModeChoices({ build, learn }) {
  return (
    <div className="choices">
      <Panel
        n={1} total={2}
        title="Build"
        line={build}
        cta="Start in Build"
        href="/model?mode=build"
        period={3000}
        Preview={BuildPreview}
      />
      <Panel
        n={2} total={2}
        title="Learn"
        line={learn}
        cta="Start in Learn"
        href="/model?mode=learn"
        period={LEARN_STEP_MS * 8 + 1400}
        Preview={LearnPreview}
      />
    </div>
  );
}

// `valuationOpen` comes from the server (app/page.js): true only for people
// on the valuation allowlist. Everyone else sees Valuation as coming soon;
// its links still go to /valuation, which shows the coming-soon page.
export default function LandingClient({ valuationOpen = false }) {
  const [stage, setStage] = useState("home");
  const [authError, setAuthError] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("auth_error")) {
      setAuthError(true);
      window.history.replaceState(null, "", "/");
    }
    if (params.get("choose") === "modeling") setStage("modeling");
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
                  <Headline long={!valuationOpen} lines={valuationOpen ? ["What is a business", "worth, and why?"] : ["Build a financial model by describing a business."]} />
                  <motion.div className="hero-side" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.4, delay: 0.35 }}>
                    <p className="lead">
                      {valuationOpen
                        ? "Work out what US companies may be worth from their own reports, or build a financial model by describing a business in your own words. Every number shows where it came from."
                        : "Describe a business in your own words and get a full financial model. Every number shows where it came from. Valuation tools are coming soon."}
                    </p>
                    <div className="home-cta-row">
                      <button className="btn btn--primary" onClick={() => setStage("modeling")}>Build a model</button>
                      <a className="btn" href="/valuation">{valuationOpen ? "Value a company" : "Valuation (coming soon)"}</a>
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
                <div className="choices choices--stack">
                  {(valuationOpen ? ["valuation", "modeling"] : ["modeling", "valuation"]).map((key, i) => (key === "valuation" ? (
                    <Panel
                      key={key}
                      n={i + 1} total={2}
                      title="Valuation"
                      tag={valuationOpen ? null : "Coming soon"}
                      line="Estimate what a company on the stock market may be worth, with eleven common methods and its own reports."
                      cta="Open valuation"
                      href="/valuation"
                      period={4200}
                      Preview={ValuationPreview}
                      previewProps={{ tape: TAPE }}
                    />
                  ) : (
                    <ModelingPanel key={key} n={i + 1} total={2} />
                  )))}
                </div>
              </div>
            </section>

            <section className="band">
              <div className="wrap">
                <div className="hero hero--top">
                  <h2 className="display display--sm">
                    From a company&apos;s reports to a range of values, in three steps.
                    {!valuationOpen && <> <span className="soon-tag">Coming soon</span></>}
                  </h2>
                  <p className="lead">No spreadsheets to set up. FinModel reads the numbers, suggests the guesses a valuation needs with a source for each, and lets you change any of them.</p>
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

            <EmailSignup source="/" />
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
                <ModeChoices
                  build="Get the whole model at once, with every table filled in. You can change any number."
                  learn="Build it one step at a time, with each number explained as it appears."
                />
              </div>
            </section>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
