import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { isAdmin } from "../../../../lib/admin/gate";
import { adminClient } from "../../../../lib/valuation/promiseStore";
import { errorRates, VERDICTS } from "../../../../lib/valuation/accuracy";

// Admin only (public.admin_allowlist): the accuracy check of a sample of
// tracker judgments.
//   GET  ?sample=name        sample names, the items with their promise,
//                            evidence and review, and error rates.
//   POST { sampleId, verdict, note }   saves or changes one review.
// The allowlist is checked first; only then are the service-role tables read.
export const dynamic = "force-dynamic";

async function gate() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { res: NextResponse.json({ error: "Please sign in." }, { status: 401 }) };
  const limited = rateLimited(user);
  if (limited) return { res: limited };
  if (!(await isAdmin(supabase, user))) return { res: NextResponse.json({ error: "Not found." }, { status: 404 }) };
  const db = adminClient();
  if (!db) return { res: NextResponse.json({ error: "Not available right now." }, { status: 503 }) };
  return { user, db };
}

const JUDGMENT_COLS = "id, promise_id, ticker, tracker_version, computed_at, category, metric_label, item, source_label, filing_url, date_made, quote, target_text, deadline_period_end, status, confidence, confidence_basis, actual_text, actual_value, unit, result_public_date, evidence, note";

export async function GET(req) {
  const g = await gate();
  if (g.res) return g.res;
  const { db } = g;
  try {
    const { data: names, error: e1 } = await db.from("accuracy_samples").select("sample_name, created_at").order("created_at", { ascending: false }).limit(5000);
    if (e1) return NextResponse.json({ error: "The accuracy tables don't exist yet. Apply 20261218000000_promise_dataset.sql." }, { status: 503 });
    const samples = [...new Set((names || []).map((r) => r.sample_name))];
    const name = new URL(req.url).searchParams.get("sample") || samples[0];
    if (!name) return NextResponse.json({ samples, sample: null, items: [], rates: errorRates([]) });
    const { data: items, error: e2 } = await db.from("accuracy_samples").select("id, position, ticker, category, metric, status, confidence, judgment_id").eq("sample_name", name).order("position");
    if (e2) throw e2;
    const ids = items.map((i) => i.id);
    const jids = items.map((i) => i.judgment_id);
    const judgments = new Map();
    for (let i = 0; i < jids.length; i += 200) {
      const { data, error } = await db.from("tracker_judgments").select(JUDGMENT_COLS).in("id", jids.slice(i, i + 200));
      if (error) throw error;
      for (const j of data) judgments.set(j.id, j);
    }
    const reviews = new Map();
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db.from("accuracy_reviews").select("sample_id, verdict, note, reviewed_at").in("sample_id", ids.slice(i, i + 200));
      if (error) throw error;
      for (const r of data) reviews.set(r.sample_id, r);
    }
    const out = items.map((i) => ({ ...i, judgment: judgments.get(i.judgment_id) || null, review: reviews.get(i.id) || null }));
    const rates = errorRates(out.map((i) => ({ category: i.category, confidence: i.confidence, status: i.status, verdict: i.review?.verdict || null })));
    return NextResponse.json({ samples, sample: name, items: out, rates });
  } catch {
    return NextResponse.json({ error: "Couldn't load the sample." }, { status: 500 });
  }
}

export async function POST(req) {
  const g = await gate();
  if (g.res) return g.res;
  const body = await req.json().catch(() => null);
  const sampleId = Number(body?.sampleId);
  const verdict = String(body?.verdict || "");
  const note = String(body?.note ?? "").slice(0, 2000);
  if (!Number.isInteger(sampleId) || sampleId <= 0 || !VERDICTS[verdict]) return NextResponse.json({ error: "Invalid review." }, { status: 400 });
  const { error } = await g.db.from("accuracy_reviews").upsert({ sample_id: sampleId, verdict, note, reviewer: g.user.id, reviewed_at: new Date().toISOString() }, { onConflict: "sample_id" });
  if (error) return NextResponse.json({ error: "Couldn't save the review." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
