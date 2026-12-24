import { Suspense } from "react";
import ValuationShell from "../components/ValuationShell";
import SummaryClient from "./SummaryClient";

export const metadata = { title: "Valuation summary · FinModel AI" };

export default function SummaryPage({ searchParams }) {
  return (
    <ValuationShell ticker={searchParams?.ticker}>
      <Suspense fallback={null}>
        <SummaryClient />
      </Suspense>
    </ValuationShell>
  );
}
