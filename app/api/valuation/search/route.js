import { NextResponse } from "next/server";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { searchCompanies } from "../../../../lib/valuation/data";

// Company autocomplete over the companies table (ticker or name). Free.
export async function GET(req) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in to search companies." }, { status: 401 });
  const q = new URL(req.url).searchParams.get("q") || "";
  try {
    return NextResponse.json({ results: await searchCompanies(supabase, q) });
  } catch {
    return NextResponse.json({ error: "Search failed. Please try again." }, { status: 500 });
  }
}
