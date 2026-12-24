import { Suspense } from "react";
import { notFound } from "next/navigation";
import ValuationShell from "../../components/ValuationShell";
import UseClient from "./UseClient";
import { METHOD_BY_ID } from "../../../../lib/valuation/content";

export function generateMetadata({ params }) {
  const m = METHOD_BY_ID[params.method];
  return { title: `${m ? m.name : "Method"} · Valuation · FinModel AI` };
}

export default function UsePage({ params, searchParams }) {
  if (!METHOD_BY_ID[params.method]) notFound();
  return (
    <ValuationShell ticker={searchParams?.ticker}>
      <Suspense fallback={null}>
        <UseClient method={params.method} />
      </Suspense>
    </ValuationShell>
  );
}
