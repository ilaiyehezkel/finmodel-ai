import SiteFooter from "../../SiteFooter";

// Top bar and footer shared by every valuation page.
export default function ValuationShell({ children }) {
  return (
    <div className="account-shell">
      <div className="topbar">
        <a className="wordmark wordmark-link" href="/">FinModel</a>
        <nav className="topbar-right">
          <a className="history-btn" href="/valuation">Methods</a>
          <a className="history-btn" href="/valuation/saved">Saved</a>
          <a className="history-btn" href="/">← Workspace</a>
        </nav>
      </div>
      <main className="val-main">{children}</main>
      <SiteFooter />
    </div>
  );
}
