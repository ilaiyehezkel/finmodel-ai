import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { deleteAccountWithFiles } from "../../../../lib/storage";
import { deletePersonalRows } from "../../../../lib/accountData";
import { adminClient } from "../../../../lib/valuation/promiseStore";

// Permanently deletes the signed-in user's account: first their email
// signup, access list entries and saved AI answers, then stored files
// (via the Storage API, scoped to their own folder by RLS), then every
// database row and the auth user (public.delete_my_account()).
export async function POST() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const limited = rateLimited(user);
  if (limited) return limited;

  try {
    // Before the account goes: if this fails, they can still sign in and retry.
    await deletePersonalRows(adminClient(), user);
    await deleteAccountWithFiles(supabase, user.id);
  } catch {
    return NextResponse.json({ error: "Could not delete your account. Please try again." }, { status: 500 });
  }

  // The auth user is gone; clear the session cookies.
  await supabase.auth.signOut().catch(() => {});
  return NextResponse.json({ ok: true });
}
