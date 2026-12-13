import SiteHeader from "../../components/SiteHeader";
import StatusClient from "./StatusClient";

export const metadata = { title: "Status · FinModel AI", robots: { index: false, follow: false } };

// Admin only (public.admin_allowlist). The page shell is public, but its
// data comes from /api/admin/status, which returns 404 to everyone else.
export default function StatusPage() {
  return (
    <>
      <SiteHeader />
      <main className="page-shell" style={{ maxWidth: 1000, margin: "0 auto", padding: "24px 16px" }}>
        <StatusClient />
      </main>
    </>
  );
}
