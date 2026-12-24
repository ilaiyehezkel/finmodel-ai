import { NextResponse } from "next/server";
import { valuationGate } from "../../../../lib/valuationGate";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { adminClient } from "../../../../lib/valuation/promiseStore";
import { cleanReport, REPORT_MAX_BODY, REPORTS_PER_DAY } from "../../../../lib/problemReports";

// "Report a problem": stores the page, company, method and message for the
// owner (/admin/status). Written with the secret key; users can't read or
// write the table. No company data is loaded or returned, so the company is
// only a label here.
export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to report a problem." }, { status: 401 });
  const { blocked: notAllowed } = await valuationGate(supabase, user);
  if (notAllowed) return notAllowed;
  const raw = Number(req.headers.get("content-length")) > REPORT_MAX_BODY ? null : await req.text().catch(() => null);
  if (raw === null || raw.length > REPORT_MAX_BODY) return NextResponse.json({ error: "That report is too long. Please shorten it." }, { status: 413 });
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Something was wrong with that request. Please try again." }, { status: 400 });
  }
  const { row, error } = cleanReport(body);
  if (error) return NextResponse.json({ error }, { status: 400 });
  // Counted only for a complete report, so a typo doesn't use one up.
  const limited = rateLimited(user, "report");
  if (limited) return limited;
  const unavailable = () => NextResponse.json({ error: "Reports can't be saved right now. Please try again later." }, { status: 503 });
  const db = adminClient();
  if (!db) return unavailable();
  try {
    const since = new Date(Date.now() - 86400_000).toISOString();
    const sent = await db.from("problem_reports").select("id", { count: "exact" }).eq("user_id", user.id).gte("created_at", since).limit(1);
    if (sent.error) return unavailable();
    if ((sent.count ?? 0) >= REPORTS_PER_DAY) {
      return NextResponse.json({ error: `You've sent ${REPORTS_PER_DAY} reports in the last day. Please try again tomorrow.` }, { status: 429 });
    }
    const saved = await db.from("problem_reports").insert({ ...row, user_id: user.id });
    if (saved.error) return unavailable();
    return NextResponse.json({ ok: true });
  } catch {
    return unavailable();
  }
}
