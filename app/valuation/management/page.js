import { Suspense } from "react";
import ValuationShell from "../components/ValuationShell";
import ManagementClient from "./ManagementClient";

export const metadata = { title: "Management promise tracker · FinModel AI" };

// What a company's management said it would do in its SEC filings, and
// whether it happened. Behind the valuation allowlist (app/valuation/layout.js).
export default function ManagementPage() {
  return (
    <ValuationShell>
      <Suspense fallback={null}>
        <ManagementClient />
      </Suspense>
    </ValuationShell>
  );
}
