import { NextResponse } from "next/server";
import { rateLimited } from "../../../../lib/rateLimitResponse";
import { getSupabaseServerClient } from "../../../../lib/supabase/server";
import { deleteConversationWithFiles } from "../../../../lib/storage";

// Deletes one of the signed-in user's conversations, its messages, and any
// files stored for it in the user-files bucket.
export async function DELETE(_req, { params }) {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const limited = rateLimited(user);
  if (limited) return limited;

  try {
    const { found } = await deleteConversationWithFiles(supabase, user.id, params.id);
    if (!found) {
      return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    }
  } catch {
    return NextResponse.json({ error: "Could not delete that conversation. Please try again." }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
