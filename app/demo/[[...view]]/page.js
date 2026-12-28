import { notFound } from "next/navigation";
import SiteHeader from "../../components/SiteHeader";
import SiteFooter from "../../SiteFooter";
import { DEMO_PATHS, demoView } from "../../../lib/valuation/demoCompanies";
import DemoPage from "../DemoPage";
import AAPL from "../snapshot/AAPL.json";
import COST from "../snapshot/COST.json";
import MSFT from "../snapshot/MSFT.json";

// The public demo: three companies, three sections, no sign-in. Everything
// shown comes from the saved files above (npm run demo:snapshot). There is
// no request, database read or AI call here, and every address is built
// ahead of time, so any other one is a 404 and nothing is looked up.
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => DEMO_PATHS.map((view) => ({ view }));

const SNAPSHOTS = { AAPL, COST, MSFT };

export function generateMetadata({ params }) {
  const v = demoView(params.view);
  return {
    title: v ? `${v.company.name} ${v.section.label} demo · FinModel AI` : "Demo · FinModel AI",
    description: "See FinModel with three real companies: Apple, Costco and Microsoft. No sign-in needed.",
  };
}

export default function Demo({ params }) {
  const v = demoView(params.view);
  if (!v) notFound();
  const { dcf, moat, management, ...about } = SNAPSHOTS[v.company.ticker];
  // Only the section on screen is sent to the browser.
  const part = { dcf, moat, management }[v.section.slug];
  return (
    <div className="page-shell surface surface--product" data-surface="product">
      <SiteHeader />
      <DemoPage company={v.company.slug} section={v.section.slug} about={about} part={part} />
      <SiteFooter />
    </div>
  );
}
