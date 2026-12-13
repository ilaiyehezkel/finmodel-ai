import { NextResponse } from "next/server";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { isAdmin } from "../../../../lib/admin/gate";
import { loadStatus } from "../../../../lib/admin/status";
import { adminClient } from "../../../../lib/valuation/promiseStore";

// Admin only: latest job runs, health checks and AI spend. The allowlist is
// checked first; only then are the service-role tables read.
export const dynamic = "force-dynamic";

export async function GET() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
  if (!(await isAdmin(supabase, user))) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const db = adminClient();
  if (!db) return NextResponse.json({ error: "Status isn't available right now." }, { status: 503 });
  try {
    return NextResponse.json(await loadStatus(db));
  } catch {
    return NextResponse.json({ error: "Couldn't load the status." }, { status: 500 });
  }
}
