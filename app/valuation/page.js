import { Suspense } from "react";
import ValuationShell from "./components/ValuationShell";
import MethodsClient from "./MethodsClient";

export const metadata = { title: "Valuation · FinModel AI" };

// Editorial (light) until a company is picked, then the product surface.
export default function ValuationPage({ searchParams }) {
  return (
    <ValuationShell surface={searchParams?.ticker ? "product" : "editorial"} ticker={searchParams?.ticker}>
      <Suspense fallback={null}>
        <MethodsClient />
      </Suspense>
    </ValuationShell>
  );
}
