import { Suspense } from "react";
import ValuationShell from "../components/ValuationShell";
import MoatClient from "./MoatClient";

export const metadata = { title: "Moat · FinModel AI" };

// Evidence for and against a durable competitive advantage, from the
// company's figures and 10-K filings. Behind the valuation access check
// (app/valuation/layout.js).
export default function MoatPage({ searchParams }) {
  return (
    <ValuationShell ticker={searchParams?.ticker}>
      <Suspense fallback={null}>
        <MoatClient />
      </Suspense>
    </ValuationShell>
  );
}
