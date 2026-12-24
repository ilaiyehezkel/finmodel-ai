// "Report a problem" (every valuation, moat and management page). The
// message goes to public.problem_reports through /api/valuation/report and is
// listed on /admin/status. Nothing else is collected with it.

import { METHOD_BY_ID } from "./valuation/content.js";

export const REPORT_MAX_CHARS = 2000;
export const REPORT_MAX_BODY = 12_000;  // bytes, before parsing
export const REPORTS_PER_DAY = 20;      // per user, counted in the database

const text = (v) => (typeof v === "string" ? v.trim() : "");

// The browser's fields → a row to store, or { error } in plain words.
export function cleanReport(body) {
  const message = text(body?.message).replace(/\u0000/g, "");
  if (!message) return { error: "Please describe the problem first." };
  if (message.length > REPORT_MAX_CHARS) return { error: `Please keep it under ${REPORT_MAX_CHARS.toLocaleString("en-US")} characters.` };
  const page = text(body?.page).split(/[?#]/)[0];
  if (!/^\/valuation(\/[a-z0-9-]+)*\/?$/.test(page) || page.length > 200) return { error: "Something was wrong with that report. Please reload the page and try again." };
  const ticker = text(body?.ticker).toUpperCase().replace(/\./g, "-");
  if (ticker && !/^[A-Z0-9-]{1,20}$/.test(ticker)) return { error: "Please enter the company's ticker, such as AAPL, or leave it empty." };
  const method = text(body?.method);
  return { row: { page, ticker: ticker || null, method: Object.hasOwn(METHOD_BY_ID, method) ? method : null, message } };
}
