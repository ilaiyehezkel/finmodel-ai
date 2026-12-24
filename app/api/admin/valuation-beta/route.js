import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { isAdmin } from "../../../../lib/admin/gate";
import { adminClient } from "../../../../lib/valuation/promiseStore";

// Admin only: turns the valuation beta on or off. POST { open: true | false }.
// The database row is the only copy of the setting, so the next request from
// anyone sees the change. Answers with what the database now holds.
export const dynamic = "force-dynamic";

export async function POST(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  const limited = rateLimited(user);
  if (limited) return limited;
  if (!(await isAdmin(supabase, user))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const body = await req.json().catch(() => null);
  if (typeof body?.open !== "boolean") return NextResponse.json({ error: "Say whether the beta should be on or off." }, { status: 400 });
  const failed = () => NextResponse.json({ error: "The switch didn't change. Check that migration 20261228000000_valuation_beta.sql is applied, or use the SQL below." }, { status: 503 });
  const db = adminClient();
  if (!db) return failed();
  try {
    const { data, error } = await db.from("valuation_settings")
      .update({ beta_open: body.open, updated_at: new Date().toISOString() }).eq("id", 1).select("beta_open, updated_at").maybeSingle();
    if (error || !data || data.beta_open !== body.open) return failed();
    return NextResponse.json({ beta: { open: data.beta_open, updatedAt: data.updated_at } });
  } catch {
    return failed();
  }
}
