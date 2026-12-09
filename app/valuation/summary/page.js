import { Suspense } from "react";
import ValuationShell from "../components/ValuationShell";
import SummaryClient from "./SummaryClient";

export const metadata = { title: "Valuation summary · FinModel AI" };

export default function SummaryPage() {
  return (
    <ValuationShell>
      <Suspense fallback={null}>
        <SummaryClient />
      </Suspense>
    </ValuationShell>
  );
}
