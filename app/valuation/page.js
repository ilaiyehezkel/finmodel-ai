import { Suspense } from "react";
import ValuationShell from "./components/ValuationShell";
import MethodsClient from "./MethodsClient";

export const metadata = { title: "Valuation · FinModel AI" };

export default function ValuationPage() {
  return (
    <ValuationShell>
      <Suspense fallback={null}>
        <MethodsClient />
      </Suspense>
    </ValuationShell>
  );
}
