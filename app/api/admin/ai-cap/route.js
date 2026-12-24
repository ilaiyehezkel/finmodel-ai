import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { isAdmin } from "../../../../lib/admin/gate";
import { monthSpend } from "../../../../lib/ai";
import { MONTHLY_CAP_MAX_USD } from "../../../../lib/ai/config";
import { adminClient } from "../../../../lib/valuation/promiseStore";

// Admin only: changes the monthly AI spending cap for everyone together.
// POST { capUsd: 0 to MONTHLY_CAP_MAX_USD, confirmed?: true }. Raising it
// needs `confirmed`, checked against the saved cap, so an old page can't
// raise it by accident. The next AI call uses the new cap. Answers with what
// the database now holds.
export const dynamic = "force-dynamic";

const wholeCents = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const limited = rateLimited(user);
  if (limited) return limited;
  if (!(await isAdmin(supabase, user))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const body = await req.json().catch(() => null);
  const cap = body?.capUsd;
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0 || cap > MONTHLY_CAP_MAX_USD || !wholeCents(cap)) {
    return NextResponse.json({ error: `Enter an amount from $0 to $${MONTHLY_CAP_MAX_USD.toLocaleString("en-US")}, in dollars and cents.` }, { status: 400 });
  }
  const failed = () => NextResponse.json({ error: "The cap didn't change. Check that migration 20261229000000_ai_monthly_cap.sql is applied." }, { status: 503 });
  const db = adminClient();
  if (!db) return failed();
  try {
    const now = await monthSpend({ db });
    if (cap > now.capUsd && body.confirmed !== true) {
      return NextResponse.json({ error: `The cap is $${now.capUsd.toFixed(2)} now. Confirm that you want to raise it.`, needsConfirm: true, aiMonth: now }, { status: 409 });
    }
    const { data, error } = await db.from("ai_settings")
      .upsert({ id: 1, monthly_cap_usd: cap, updated_at: new Date().toISOString() }).select("monthly_cap_usd, updated_at").maybeSingle();
    if (error || !data || Math.abs(data.monthly_cap_usd - cap) > 0.001) return failed();
    return NextResponse.json({ aiMonth: { ...now, capUsd: data.monthly_cap_usd, updatedAt: data.updated_at } });
  } catch {
    return failed();
  }
}
