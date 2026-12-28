// Rows about a person that aren't linked to their account by ID, removed when
// they delete it (app/api/account/delete): the email updates list, the access
// lists, and saved AI answers made from what they typed. Server only, with the
// secret key: users can't touch these tables. `user` must come from
// supabase.auth.getUser(), never from the browser.

export const EMAIL_TABLES = ["email_signups", "valuation_allowlist", "admin_allowlist"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function deletePersonalRows(db, user) {
  if (!db) throw new Error("The database isn't set up.");
  if (!UUID.test(user?.id || "")) throw new Error("No signed-in user.");
  const email = String(user.email || "").trim().toLowerCase();
  if (email) {
    for (const table of EMAIL_TABLES) {
      const { error } = await db.from(table).delete().eq("email", email);
      if (error) throw error;
    }
  }
  const { error } = await db.from("ai_cache").delete().like("key", `%:u:${user.id}:%`);
  if (error) throw error;
}
