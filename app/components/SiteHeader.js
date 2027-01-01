"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { getSupabaseBrowserClient } from "../../lib/supabase/client";
import { clearCache } from "../../lib/clientCache";
import { signInWithGoogle, displayName, avatarUrl } from "../../lib/supabase/auth";

// Main sections. `match` decides which one is highlighted for a path.
export const SECTIONS = [
  { label: "Valuation", href: "/valuation", match: (p) => p.startsWith("/valuation") },
  { label: "Modeling", href: "/?choose=modeling", match: (p) => p.startsWith("/model") },
  { label: "About", href: "/about", match: (p) => p.startsWith("/about") },
];

export function currentSection(path) {
  return SECTIONS.find((s) => s.match(path || ""))?.label || null;
}

// The logo files in /public. CSS shows one of the four (globals.css,
// .site-logo): light or dark by the page's surface, and on narrow screens the
// icon alone.
const LOGOS = [["logo", 116, 28], ["icon", 32, 32]];

// Global header: logo (home), the three sections, then History, account
// and sign out. On narrow screens everything after the logo collapses
// into a menu. Pages that already track the signed-in user (the workspace)
// pass it in; every other page lets the header load it.
export default function SiteHeader({ user: userProp, authReady: readyProp, onSignOut, onHistory }) {
  const controlled = userProp !== undefined;
  const [own, setOwn] = useState({ user: null, ready: false });
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const current = currentSection(path);

  useEffect(() => {
    if (controlled) return;
    const supabase = getSupabaseBrowserClient();
    supabase.auth.getUser().then(({ data }) => setOwn({ user: data.user ?? null, ready: true }));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => setOwn({ user: session?.user ?? null, ready: true }));
    return () => sub.subscription.unsubscribe();
  }, [controlled]);

  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const user = controlled ? userProp : own.user;
  const ready = controlled ? readyProp : own.ready;

  const signOut = async () => {
    clearCache(window.localStorage);
    if (onSignOut) return onSignOut();
    await getSupabaseBrowserClient().auth.signOut();
    window.location.href = "/";
  };

  const history = () => {
    setOpen(false);
    if (onHistory) onHistory();
    else window.location.href = "/model?history=1";
  };

  return (
    <header className={`site-header ${open ? "is-open" : ""}`}>
      <a className="site-logo" href="/">
        {LOGOS.map(([kind, width, height]) => (
          <span key={kind} className={`site-logo-${kind}`}>
            <img className="on-light" src={`/finmodel-${kind}-light.svg`} alt="FinModel" width={width} height={height} />
            <img className="on-dark" src={`/finmodel-${kind}-dark.svg`} alt="FinModel" width={width} height={height} />
          </span>
        ))}
      </a>
      <button
        className="site-menu-btn"
        aria-expanded={open}
        aria-controls="site-menu"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? "Close" : "Menu"}
      </button>
      <div className="site-menu" id="site-menu">
        <nav className="site-sections" aria-label="Main">
          {SECTIONS.map((s) => (
            <a
              key={s.label}
              href={s.href}
              className={`site-section ${current === s.label ? "is-on" : ""}`}
              aria-current={current === s.label ? "page" : undefined}
            >
              {s.label}
            </a>
          ))}
        </nav>
        <div className="site-header-right" aria-label="Account" role="group">
          <button className="site-link" onClick={history}>History</button>
          {ready && (user ? (
            <>
              <a className="site-avatar" href="/account" title={`Account: ${displayName(user)}`} aria-label="Account">
                {avatarUrl(user)
                  ? <img src={avatarUrl(user)} alt="" referrerPolicy="no-referrer" />
                  : <span>{displayName(user).charAt(0).toUpperCase()}</span>}
                <span className="site-avatar-label">Account</span>
              </a>
              <button className="site-link" onClick={signOut}>Sign out</button>
            </>
          ) : (
            <button className="site-link site-link--strong" onClick={() => signInWithGoogle(window.location.pathname + window.location.search)}>Sign in</button>
          ))}
        </div>
      </div>
    </header>
  );
}
