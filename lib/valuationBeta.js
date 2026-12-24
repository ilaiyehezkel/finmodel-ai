// What the site says about the valuation beta. The text follows the switch
// (public.valuation_settings) and the visitor, so nobody is told they can
// use it when they can't. Used by the home page and the coming-soon page.

export const BETA_NOTICE = "Beta: numbers can be wrong. Check the company's filing before relying on them. This is not investment advice.";

// { access, open, signedIn } from lib/valuationPage.js →
//   "open"    this visitor can use valuation now
//   "signin"  the beta is on, but they need to sign in first
//   "soon"    not available to them
export function betaView({ access = "none", open = false, signedIn = false } = {}) {
  if (access === "full" || access === "beta") return "open";
  return open === true && !signedIn ? "signin" : "soon";
}

export const LANDING_COPY = {
  open: {
    headline: ["What is a business", "worth, and why?"],
    lead: "Work out what US companies may be worth from their own reports, or build a financial model by describing a business in your own words. Every number shows where it came from. Valuation is in beta and covers S&P 500 companies for now.",
    button: "Value a company (beta)",
    tag: "Beta",
    cta: "Open valuation",
    pick: "Search for an S&P 500 company. Ten years of figures from its yearly and quarterly reports load with it.",
  },
  signin: {
    headline: ["What is a business", "worth, and why?"],
    lead: "Work out what US companies may be worth from their own reports, or build a financial model by describing a business in your own words. Every number shows where it came from. Valuation is in beta: sign in to use it with S&P 500 companies.",
    button: "Value a company (beta, sign in)",
    tag: "Beta",
    cta: "Sign in to open valuation",
    pick: "Search for an S&P 500 company. Ten years of figures from its yearly and quarterly reports load with it.",
  },
  soon: {
    headline: ["Build a financial model by describing a business."],
    lead: "Describe a business in your own words and get a full financial model. Every number shows where it came from. Valuation tools are in private beta and aren't open to everyone yet.",
    button: "Valuation (beta coming soon)",
    tag: "Beta coming soon",
    cta: "About the valuation beta",
    pick: "Search for a US company. Ten years of figures from its yearly and quarterly reports load with it.",
  },
};

export const COMING_SOON_COPY = {
  signin: {
    title: "Valuation is in beta.",
    lead: "Sign in to estimate what S&P 500 companies may be worth from their SEC filings. Other companies are coming soon to the beta. Numbers can be wrong, so check the company's filing before relying on them.",
  },
  soon: {
    title: "Valuation is coming soon.",
    lead: "The tools for estimating what public companies may be worth from their SEC filings are in private beta, and aren't open to everyone yet. In the meantime, you can build DCF, LBO, unit economics and cap table models in Modeling.",
  },
};
