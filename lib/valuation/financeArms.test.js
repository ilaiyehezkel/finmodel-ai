// Debt that pays for loans to customers (financeArms.js, fitAdjust.js rule 5).

import test from "node:test";
import assert from "node:assert/strict";
import { FINANCE_ARMS, customerLoans } from "./financeArms.js";
import { adjustFit, customerLoanReason, DEBT_METHODS } from "./fitAdjust.js";
import { hasForbiddenWords } from "./wording.js";

const label = (l) => ({ label: l, labelText: l, reason: "ok" });
const sheet = (lines, date = "2026-09-30") => ({ balanceSheet: { customerLoanDebt: 1e9, date, debtStatus: "read", debtLines: lines.map(([l, value]) => ({ label: l, value })) } });
const co = (over = {}) => ({ cik: 1, industry: "Hotels & Leisure", is_financial: false, m: { total_debt: 5399e6 }, traits: {}, ttm: {}, fy: [], stats: [], ...over });

test("customer-loan debt from the balance sheet's lines: 10% or more of total debt", () => {
  const vac = co({ traits: sheet([["Debt, net", 2977e6], ["Securitized debt, net (including $2,450 from VIEs)", 2422e6]]) });
  assert.deepEqual(customerLoans(vac), { what: "loans to customers", debt: 2422e6, asOf: "2026-09-30" });
  // Toll Brothers: $150M of $2,855M is 5%.
  assert.equal(customerLoans(co({ m: { total_debt: 2855.4e6 }, traits: sheet([["Loans payable", 962.6e6], ["Senior notes", 1742.8e6], ["Mortgage company loan facility", 150e6]]) })), null);
});

test("borrowing that isn't for customers' loans doesn't count", () => {
  for (const l of ["Floor plan notes payable", "Short-term borrowings-trade receivable securitization facility", "VIE Securitization Bonds, net", "Non-recourse debt, non-current", "Securitized Debt for Receivables - AEP Credit"]) {
    assert.equal(customerLoans(co({ traits: sheet([[l, 5e9]]) })), null, l);
  }
  assert.equal(customerLoans(co({ industry: "Utilities", traits: sheet([["Securitized long-term debt", 5e9]]) })), null);
});

test("listed finance arms: caution on the methods that subtract debt, never a Doesn't fit", () => {
  const vz = co({ cik: 732712, m: { total_debt: 166e9 } });
  const base = Object.fromEntries([...DEBT_METHODS, "pe", "ddm"].map((id) => [id, label("best")]));
  const fit = adjustFit(vz, base);
  for (const id of DEBT_METHODS) assert.equal(fit[id].label, "caution", id);
  assert.equal(fit.pe.label, "best");
  assert.equal(fit.ddm.label, "best");
  assert.match(fit["ev-ebitda"].reason, /^\$30\.10B of its debt \(September 30, 2026\) pays for customers' device payment plans\./);
  // Labels that were already lower stay; a caution gives both reasons.
  const low = adjustFit(vz, { "ev-ebitda": label("no"), "ev-sales": label("caution") });
  assert.equal(low["ev-ebitda"].label, "no");
  assert.match(low["ev-sales"].reason, /^ok \$30\.10B of its debt/);
  // An ordinary company, a lender and a listed company that now has no debt.
  assert.equal(adjustFit(co(), { "ev-ebitda": label("best") })["ev-ebitda"].label, "best");
  assert.equal(customerLoans({ ...vz, is_financial: true }), null);
  assert.equal(customerLoans({ ...vz, m: { total_debt: 0 } }), null);
});

test("a newer balance sheet's own lines replace the listed amount", () => {
  const vac = (date) => co({ cik: 1524358, traits: sheet([["Securitized debt, net", 2.6e9]], date) });
  assert.equal(customerLoans(vac("2026-12-31")).debt, 2.6e9);
  assert.equal(customerLoans(vac("2026-09-30")).debt, 2.422e9);
});

test("the list: evidence for each, a date with each amount, plain reasons", () => {
  for (const [cik, a] of FINANCE_ARMS) {
    assert.ok(Number.isInteger(cik) && a.name && a.what && a.evidence.length > 20, a.name);
    assert.equal(a.debt === null, a.asOf === null, a.name);
    assert.equal(hasForbiddenWords(customerLoanReason(a)), false, a.name);
  }
});

test("securitized debt without loans to customers on the balance sheet isn't theirs (restaurant chains)", () => {
  const traits = sheet([["Securitized debt, net", 2e9]], "2026-09-30");
  assert.ok(customerLoans(co({ m: { total_debt: 3e9 }, traits })));
  traits.balanceSheet.customerLoanDebt = 0;
  assert.equal(customerLoans(co({ m: { total_debt: 3e9 }, traits })), null);
});
