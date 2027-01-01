"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { getSupabaseBrowserClient } from "../../lib/supabase/client";
import { clearCache, DRAFT_KEY } from "../../lib/clientCache";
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
const LOGOS = [["logo", 165.5, 40], ["icon", 40, 40]];

// The logo is a link home. A click draws its two lines again (globals.css,
// .site-logo.is-drawing) while the browser is already loading the page: the
// animation never holds the click back. On the landing page it scrolls to the
// top instead.
function LogoLink({ path }) {
  const ref = useRef(null);
  const onClick = (e) => {
    const el = ref.current;
    el.classList.remove("is-drawing");
    void el.offsetWidth; // start again on every click
    el.classList.add("is-drawing");
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // opens elsewhere: this page stays
    if (path !== "/") return;
    e.preventDefault();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
  };
  // Not removed when it ends: the hover animation would then play after it.
  const onPointerLeave = () => ref.current.classList.remove("is-drawing");
  return (
    <a ref={ref} className="site-logo" href="/" aria-label="FinModel, home" onClick={onClick} onPointerLeave={onPointerLeave}>
      {LOGOS.map(([kind, width, height]) => (
        <span key={kind} className={`site-logo-${kind}`}>
          <img className="on-light" src={`/finmodel-${kind}-light.svg`} alt="" width={width} height={height} draggable={false} />
          <img className="on-dark" src={`/finmodel-${kind}-dark.svg`} alt="" width={width} height={height} draggable={false} />
        </span>
      ))}
    </a>
  );
}

// Global header: logo (home), the three sections, then History, account
// and sign out. On narrow screens everything after the logo collapses
// into a menu. Pages that already track the signed-in user (the workspace)
// pass it in; every other page lets the header load it. `onLeave` runs on any
// click in the header, before the page changes: the workspace saves then.
export default function SiteHeader({ user: userProp, authReady: readyProp, onSignOut, onHistory, onLeave }) {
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
    try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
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
    <header className={`site-header ${open ? "is-open" : ""}`} onClickCapture={onLeave}>
      <LogoLink path={path} />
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
