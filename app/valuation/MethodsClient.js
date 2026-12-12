"use client";

import { useSurface } from "../components/Surface";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { METHOD_BY_ID, FIT_NOTE } from "../../lib/valuation/content";
import { TOOL_TAGLINE } from "../../lib/valuation/wording";
import { methodAvailability } from "../../lib/valuation/compute";
import CompanySearch, { CommandPalette } from "./components/CompanySearch";
import CompanyStrip from "./components/CompanyStrip";
import { CompanySkeleton } from "./components/Skeleton";
import MethodRow from "./components/MethodRow";
import ManagementTeaser from "./components/ManagementTeaser";
import FitBadge from "./components/FitBadge";
import Disclaimer from "./components/Disclaimer";
import SignInPrompt from "./components/SignInPrompt";
import useSignedIn from "./components/useSignedIn";
import useCompany from "./components/useCompany";
import { EASE } from "../components/motionKit";

// Order of the numbered list.
export const LIST_ORDER = ["dcf", "reverse-dcf", "pe", "forward-pe", "cycle-pe", "ev-ebitda", "ev-sales", "ddm", "total-payout", "pb", "justified-pb"];
const GROUPS = [
  { label: "best", title: "Best fit" },
  { label: "caution", title: "Use with caution" },
  { label: "no", title: "Doesn't fit" },
];

// Methods screen. Before a company is chosen: every method as a numbered
// list. After: a company header strip, then the methods grouped by how well
// they suit the company's numbers. ?ticker= keeps the company across pages.
export default function MethodsClient() {
  const router = useRouter();
  const ticker = useSearchParams().get("ticker") || "";
  const { ready, user } = useSignedIn();
  const { company, error, loading } = useCompany(ticker, !!user);
  const q = ticker ? `?ticker=${encodeURIComponent(ticker)}` : "";
  const choose = (r) => router.push(`/valuation?ticker=${encodeURIComponent(r.ticker)}`);
  const number = (id) => LIST_ORDER.indexOf(id) + 1;
  useSurface(ticker ? "product" : "editorial");

  const ids = LIST_ORDER.filter((id) => !METHOD_BY_ID[id].financialOnly || !company || company.is_financial);
  // Rows stagger in 30ms apart across all groups; fit markers fade in after the last row.
  const rowOrder = Object.fromEntries(
    GROUPS.flatMap((g) => ids.filter((id) => (company?.fit?.[id]?.label || "caution") === g.label)).map((id, i) => [id, i]),
  );
  const fitDelay = ids.length * 0.03 + 0.3;

  return (
    <>
      <CommandPalette onSelect={choose} />
      {!company && ticker && loading && <CompanySkeleton />}
      {!company && !(ticker && loading) && (
        <section className="val-hero">
          <div className="hero">
            <motion.h1 className="display" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
              What might a company be worth?
            </motion.h1>
            <p className="lead">{TOOL_TAGLINE}</p>
          </div>
          <div style={{ marginTop: "clamp(32px, 5vw, 64px)" }}>
            {ready && !user ? <SignInPrompt /> : <CompanySearch size="hero" onSelect={choose} autoFocus={!ticker} />}
          </div>
          {error && <p className="val-error">{error}</p>}
        </section>
      )}

      {company && (
        <div className="co-wrap">
          <CompanyStrip company={company} onChange={() => router.push("/valuation")} extra={<><a className="text-btn" href={`/valuation/summary${q}`}>Summary of methods run</a><a className="text-btn" href={`/valuation/management${q}`}>Management</a></>} />
          <ManagementTeaser ticker={company.ticker} />
        </div>
      )}

      {!company && ticker && loading ? null : !company ? (
        <section className="mlist-wrap">
          <h2 className="section-label">Methods</h2>
          <ol className="mlist">
            {ids.map((id, i) => (
              <MethodRow
                key={id} index={i} n={number(id)} method={METHOD_BY_ID[id]} q={q}
                note={METHOD_BY_ID[id].financialOnly && !/banks and insurers/i.test(METHOD_BY_ID[id].summary) ? `${METHOD_BY_ID[id].summary} For banks and insurers.` : undefined}
              />
            ))}
          </ol>
        </section>
      ) : (
        <section className="mlist-wrap">
          <p className="fit-note">{FIT_NOTE}</p>
          {GROUPS.map((g) => {
            const inGroup = ids.filter((id) => (company.fit?.[id]?.label || "caution") === g.label);
            if (!inGroup.length) return null;
            return (
              <div key={g.label} className={`mgroup mgroup--${g.label}`}>
                <h2 className="mgroup-head"><FitBadge label={g.label} /><span className="mgroup-count">{inGroup.length}</span></h2>
                <ol className="mlist">
                  {inGroup.map((id, i) => {
                    const avail = methodAvailability(company, id);
                    const reason = company.fit?.[id]?.reason;
                    return (
                      <MethodRow
                        key={id} index={rowOrder[id]} n={number(id)} method={METHOD_BY_ID[id]} q={q}
                        fit={g.label} fitDelay={fitDelay}
                        note={!avail.ok && g.label !== "no" ? `${reason ? `${reason} ` : ""}Can't be calculated right now: ${avail.reason}` : reason}
                      />
                    );
                  })}
                </ol>
              </div>
            );
          })}
        </section>
      )}
      <Disclaimer />
    </>
  );
}
