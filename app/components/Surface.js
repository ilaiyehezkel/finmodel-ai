"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

// Two surfaces: "editorial" (light) and "product" (charcoal). Each page shell
// carries `surface surface--<kind>` and data-surface. Moving from one to the
// other crossfades the background over 400ms:
//   • within a page (picking a company on /valuation), the shell's class
//     changes and CSS transitions background and text color;
//   • across pages, <html data-prev-surface> holds the previous page's
//     surface (from sessionStorage on a full load, see SURFACE_SCRIPT), and
//     a CSS keyframe fades the new page in from the other surface's colors.

export const SURFACE_KEY = "fm-surface";
// Runs before first paint (inline in <head>), so the fade starts at once.
export const SURFACE_SCRIPT = `try{var s=sessionStorage.getItem("${SURFACE_KEY}");if(s==="editorial"||s==="product")document.documentElement.setAttribute("data-prev-surface",s)}catch(e){}`;

const FADE_MS = 450;

function currentSurface() {
  return document.querySelector("[data-surface]")?.getAttribute("data-surface") || null;
}

// After each navigation, once the fade has played, remember this page's
// surface for the next one.
export function SurfaceMemory() {
  const path = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    const t = setTimeout(() => {
      const s = currentSurface();
      if (!s) return;
      document.documentElement.setAttribute("data-prev-surface", s);
      try { sessionStorage.setItem(SURFACE_KEY, s); } catch {}
    }, FADE_MS);
    return () => clearTimeout(t);
  }, [path, search]);
  return null;
}

// Switch the surface of the current page shell (e.g. when a company is picked).
export function useSurface(kind) {
  useEffect(() => {
    const el = document.querySelector("[data-surface]");
    if (!el || el.getAttribute("data-surface") === kind) return;
    el.classList.remove("surface--editorial", "surface--product");
    el.classList.add(`surface--${kind}`);
    el.setAttribute("data-surface", kind);
    const t = setTimeout(() => {
      document.documentElement.setAttribute("data-prev-surface", kind);
      try { sessionStorage.setItem(SURFACE_KEY, kind); } catch {}
    }, FADE_MS);
    return () => clearTimeout(t);
  }, [kind]);
}
