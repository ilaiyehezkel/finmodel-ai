import SiteFooter from "./SiteFooter";
import SiteHeader from "./components/SiteHeader";
import { CONTACT_EMAIL } from "../lib/legal";

export { CONTACT_EMAIL };

export default function LegalPage({ title, version, updated, children }) {
  return (
    <div className="account-shell surface surface--editorial" data-surface="editorial">
      <SiteHeader />
      <main className="legal-main">
        <header className="legal-hero">
          <p className="eyebrow">Legal</p>
          <h1 className="display display--md" style={{ marginTop: 16 }}>{title}</h1>
          <p className="legal-updated" style={{ marginTop: 24 }}>Version {version} · Last updated: {updated}</p>
        </header>
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
