"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

function Links() {
  const path = usePathname();
  const ticker = useSearchParams().get("ticker");
  const q = ticker ? `?ticker=${encodeURIComponent(ticker)}` : "";
  const items = [
    { href: `/valuation${q}`, label: "Methods", on: path === "/valuation" || path.startsWith("/valuation/use") || path.startsWith("/valuation/learn") },
    { href: `/valuation/summary${q}`, label: "Summary", on: path.startsWith("/valuation/summary") },
    { href: `/valuation/management${q}`, label: "Management", on: path.startsWith("/valuation/management") },
    { href: `/valuation/moat${q}`, label: "Moat", on: path.startsWith("/valuation/moat") },
    { href: "/valuation/saved", label: "Saved", on: path.startsWith("/valuation/saved") },
  ];
  return (
    <nav className="sub-nav" aria-label="Valuation pages">
      {items.map((i) => (
        <a key={i.label} href={i.href} className={`sub-nav-link ${i.on ? "is-on" : ""}`} aria-current={i.on ? "page" : undefined}>{i.label}</a>
      ))}
      <span className="soon-tag">Beta</span>
    </nav>
  );
}

// Section links under the global header.
export default function ValuationNav() {
  return <Suspense fallback={<nav className="sub-nav" />}><Links /></Suspense>;
}
