import { test } from "node:test";
import assert from "node:assert/strict";
import { comparesWithNonLenders, withNonLenders, nonLenderStats, NON_LENDERS } from "./nonLenders.js";
import { resolveBenchmark } from "../market/sectors.js";

const sector = { level: "sector", group_name: "Financials", metric: "revenue_growth", median: 0.106, n: 577 };
const small = { level: "industry", group_name: "Transaction & Payment Processing", metric: "revenue_growth", median: 0.148, n: 3 };
const ma = { sector: "Financials", industry: "Transaction & Payment Processing", is_financial: false };

test("a payments company is compared with financial companies that don't lend or insure; banks keep the sector", async () => {
  assert.equal(comparesWithNonLenders(ma, [sector, small]), true);
  assert.equal(comparesWithNonLenders({ ...ma, is_financial: true }, [sector, small]), false, "a bank or insurer");
  assert.equal(comparesWithNonLenders({ ...ma, sector: "Industrials" }, [sector, small]), false);
  assert.equal(comparesWithNonLenders(ma, [sector, { ...small, n: 9 }]), false, "its own industry is big enough");
  const rows = [...Array(9)].map((_, i) => ({ is_financial: false, company_metrics: { revenue_growth: i / 100, revenue_ttm: 100, fcf_ttm: 10 } }));
  rows.push({ is_financial: true, company_metrics: [{ revenue_growth: 5 }] });
  const stats = withNonLenders([sector, small], rows);
  const b = resolveBenchmark(stats, ma, "revenue_growth");
  assert.deepEqual([b.group_name, b.median, b.n], [NON_LENDERS, 0.04, 9]);
  assert.equal(resolveBenchmark(stats, ma, "fcf_margin").median, 0.1);
  // Too few of them: the sector as before.
  assert.equal(resolveBenchmark(withNonLenders([sector, small], rows.slice(0, 5)), ma, "revenue_growth").n, 577);
  // Nothing is read for a bank.
  const none = { from() { throw new Error("not read"); } };
  assert.deepEqual(await nonLenderStats(none, { ...ma, is_financial: true }, [sector, small]), [sector, small]);
});
