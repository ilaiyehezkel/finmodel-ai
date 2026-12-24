import { Suspense } from "react";
import ValuationShell from "../components/ValuationShell";
import ManagementClient from "./ManagementClient";

export const metadata = { title: "Management promise tracker · FinModel AI" };

// What a company's management said it would do in its SEC filings, and
// whether it happened. Behind the valuation access check (app/valuation/layout.js).
export default function ManagementPage({ searchParams }) {
  return (
    <ValuationShell ticker={searchParams?.ticker}>
      <Suspense fallback={null}>
        <ManagementClient />
      </Suspense>
    </ValuationShell>
  );
}
