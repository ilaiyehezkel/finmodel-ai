import ValuationShell from "../components/ValuationShell";
import SavedClient from "./SavedClient";

export const metadata = { title: "Saved valuations · FinModel AI" };

export default function SavedPage() {
  return (
    <ValuationShell>
      <SavedClient />
    </ValuationShell>
  );
}
