import { notFound } from "next/navigation";
import SiteHeader from "../../components/SiteHeader";
import { getSupabaseServerClient } from "../../../lib/supabase/server";
import { isAdmin } from "../../../lib/admin/gate";
import StatusClient from "./StatusClient";

export const metadata = { title: "Status · FinModel AI", robots: { index: false, follow: false } };

// Admin only (public.admin_allowlist): everyone else gets a 404 for the page
// itself, and /api/admin/status checks again for the data.
export const dynamic = "force-dynamic";
export default async function StatusPage() {
  const supabase = getSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!(await isAdmin(supabase, user))) notFound();
  return (
    <>
      <SiteHeader />
      <main className="page-shell" style={{ maxWidth: 1000, margin: "0 auto", padding: "24px 16px" }}>
        <StatusClient />
      </main>
    </>
  );
}
