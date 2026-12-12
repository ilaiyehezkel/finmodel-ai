// Each user's own notes on a company's management, and their view of it
// (strong, mixed or weak), in management_views. Row Level Security lets
// users read and write only their own rows, and only while on the
// valuation allowlist.

export const VIEW_LABELS = { strong: "Strong", mixed: "Mixed", weak: "Weak" };
export const MAX_NOTES = 4000;
export const MAX_PROMISE_NOTE = 1000;

export function cleanView(input) {
  const view = Object.hasOwn(VIEW_LABELS, input?.view) ? input.view : null;
  const notes = String(input?.notes ?? "").slice(0, MAX_NOTES);
  const promiseNotes = {};
  for (const [k, v] of Object.entries(input?.promiseNotes || {})) {
    const text = String(v ?? "").trim().slice(0, MAX_PROMISE_NOTE);
    if (text && /^[\w:.-]{1,80}$/.test(k)) promiseNotes[k] = text;
  }
  return { view, notes, promiseNotes };
}

export async function loadView(supabase, cik) {
  const { data, error } = await supabase.from("management_views").select("view, notes, promise_notes, updated_at").eq("cik", cik).maybeSingle();
  if (error) throw error;
  return data ? { view: data.view, notes: data.notes || "", promiseNotes: data.promise_notes || {}, updatedAt: data.updated_at } : { view: null, notes: "", promiseNotes: {} };
}

export async function saveView(supabase, { cik, ticker, ...input }) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Please sign in to save notes.");
  const v = cleanView(input);
  const { error } = await supabase.from("management_views").upsert({
    user_id: user.id, cik, ticker, view: v.view, notes: v.notes, promise_notes: v.promiseNotes, updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,cik" });
  if (error) throw error;
  return v;
}
