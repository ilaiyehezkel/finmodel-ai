import SiteHeader from "./components/SiteHeader";

export const metadata = { title: "Page not found · FinModel AI", robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main className="page-shell" style={{ maxWidth: 720, margin: "0 auto", padding: "48px 16px" }}>
        <h1>Page not found</h1>
        <p className="muted">This page doesn&apos;t exist or isn&apos;t available to your account.</p>
        <p><a className="text-link" href="/">Back to the home page</a></p>
      </main>
    </>
  );
}
