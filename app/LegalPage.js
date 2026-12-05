import SiteFooter from "./SiteFooter";

export const LAST_UPDATED = "December 5, 2026";
export const CONTACT_EMAIL = "finmodelapp@gmail.com";

export default function LegalPage({ title, children }) {
  return (
    <div className="account-shell">
      <div className="topbar">
        <a className="wordmark wordmark-link" href="/">FinModel</a>
        <a className="history-btn" href="/">← Back to workspace</a>
      </div>
      <main className="legal-main">
        <h1 className="account-title">{title}</h1>
        <p className="legal-updated">Last updated: {LAST_UPDATED}</p>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
