// Companies whose debt pays, in good part, for loans to their customers:
// makers with a finance arm (Caterpillar, Ford), timeshare sellers, home
// builders with a mortgage company. That debt counts as debt like any other,
// but what customers owe isn't added back, so the methods that subtract debt
// are less exact for them: "Use with caution" (fitAdjust.js, rule 5).
//
// Two ways to know:
//   1. The balance sheet's own debt lines (traits.balanceSheet.debtLines),
//      when they add up to 10% or more of total debt.
//   2. The list below, for debt that ordinary tags give as one total. Listed
//      when the debt that pays for customer loans is 10% or more of all debt,
//      or the finance arm is known and its debt isn't given separately. Each
//      from the company's own 10-Q or 10-K.
//
// Left out on purpose: dealers' floor plan loans (they pay for the dealer's
// own stock), sales of unpaid bills (trade receivables), utilities' storm and
// recovery bonds, project loans repaid from a plant or a data centre, and
// leasing companies that own what they rent out.
//
// debt and asOf: that debt in dollars and the balance sheet date, null when
// the filing doesn't give it separately. what: finishes "pays for ...".

export const CUSTOMER_LOAN_SHARE = 0.1;

const arm = (name, what, debt, asOf, evidence) => ({ name, what, debt, asOf, evidence });

export const FINANCE_ARMS = new Map([
  [1318605, arm("TSLA", "customers' vehicle loans and leases", 2.655e9, "2026-09-30", "automotive asset-backed notes $1,241M current + $1,414M later, of $9,523M of debt and finance leases")],
  [732712, arm("VZ", "customers' device payment plans", 30.1e9, "2026-09-30", "asset-backed debt $30.1B of $166.2B")],
  [51143, arm("IBM", "customers' loans and leases", 12.652e9, "2026-09-30", "Financing segment debt $12,652M of $70.8B")],
  [18230, arm("CAT", "customers' and dealers' equipment loans", 34.551e9, "2026-09-30", "Financial Products debt $4,855M + $8,144M + $21,552M of $45,201M")],
  [1571996, arm("DELL", "customers' loans and leases", 9.64e9, "2026-10-30", "Dell Financial Services debt $9,640M of $38.0B (principal)")],
  [315189, arm("DE", "customers' and dealers' equipment loans", null, null, "10-K 2026-11-01: financing receivables $43.6B, a further $5.7B securitized, of $105.6B of assets; securitization borrowings $5,503M alone are 9% of $61.2B of borrowings")],
  [1099590, arm("MELI", "loans to its users", 4.164e9, "2026-09-30", "collateralized debt $4,164M of $13,190M, from securitized loans to users")],
  [896878, arm("INTU", "loans to small businesses", 0.97e9, "2026-10-31", "secured revolving credit facilities $970M of $6,922M, secured by loans to customers")],
  [1467858, arm("GM", "customers' and dealers' vehicle loans and leases", 112.944e9, "2026-09-30", "GM Financial debt $112,944M of $128.7B")],
  [1645590, arm("HPE", "customers' loans and leases", null, null, "10-K 2026-10-31: Financial Services, financing receivables $10,302M against $18.6B of debt before finance leases, and asset-backed debt secured by them; the arm's whole debt isn't given")],
  [75362, arm("PCAR", "customers' and dealers' truck loans and leases", 14.959e9, "2026-09-30", "Financial Services commercial paper and bank loans $4,559M + term notes $10,400M; the truck business has no debt")],
  [37996, arm("F", "customers' and dealers' vehicle loans and leases", 139.393e9, "2026-09-30", "Ford Credit debt $49,159M + $90,234M of $163.1B")],
  [1512673, arm("XYZ", "loans to its users", 1.543e9, "2026-09-30", "warehouse funding facilities $447M + $1,096M beside $5,723M of other debt")],
  [1138118, arm("CBRE", "mortgage loans it makes and passes on", 0.936e9, "2026-09-30", "warehouse lines of credit $936M of $8,130M")],
  [882184, arm("DHI", "home buyers' mortgages", 1.372e9, "2026-09-30", "mortgage repurchase facilities $1,081M + $291M of $6,054M")],
  [822416, arm("PHM", "home buyers' mortgages", 0.383e9, "2026-09-30", "Financial Services debt $383M beside $1,809M of other debt")],
  [91440, arm("SNA", "customers' and franchisees' tool loans", 0.815e9, "2026-01-03", "$815M passed on to Financial Services of $1,203M of debt")],
  [1037976, arm("JLL", "mortgage loans it makes and passes on", 1.048e9, "2026-09-30", "warehouse facilities $1,048M beside $1,364M of other debt")],
  [920760, arm("LEN", "home buyers' mortgages", 1.584e9, "2026-08-31", "Financial Services notes and other debts $1,584M of $5,882M")],
  [1567094, arm("CNH", "customers' and dealers' equipment loans", 21.68e9, "2026-09-30", "Financial Services debt $21,680M of $25,478M")],

  // Under $10B.
  [1170010, arm("KMX", "customers' car loans", 15.694e9, "2026-08-31", "non-recourse notes payable $572M + $15,123M")],
  [1023128, arm("LAD", "customers' car loans", 2.746e9, "2026-09-30", "non-recourse notes payable $2,746M due after a year")],
  [350698, arm("AN", "customers' car loans", 2.587e9, "2026-09-30", "non-recourse debt $91M + $2,496M beside $3.7B of long-term debt")],
  [1361658, arm("TNL", "customers' timeshare loans", 2.025e9, "2026-09-30", "non-recourse vacation ownership debt $2,025M beside $4,041M of other debt")],
  [1674168, arm("HGV", "customers' timeshare loans", 2.891e9, "2026-09-30", "non-recourse debt $2,891M beside $4,885M of other debt")],
  [1524358, arm("VAC", "customers' timeshare loans", 2.422e9, "2026-09-30", "securitized debt $2,422M beside $2,977M of other debt")],
  [793952, arm("HOG", "customers' and dealers' motorcycle loans", null, null, "10-Q 2026-09-30: Harley-Davidson Financial Services funds loans with commercial paper $470M, asset-backed paper $243M and notes, of $2,339M")],
  [1770450, arm("XRX", "customers' equipment leases", 1.488e9, "2025-12-31", "$1,488M of $4,247M of debt supports finance assets (10-K)")],
  [1690680, arm("NMRK", "mortgage loans it makes and passes on", 1.309e9, "2026-09-30", "warehouse facilities $1,309M beside $878M of long-term debt")],
  [1617640, arm("ZG", "home buyers' mortgages", 0.392e9, "2026-09-30", "master repurchase agreements $392M, its only debt line")],
  [799292, arm("MHO", "home buyers' mortgages", 0.23e9, "2026-09-30", "financial service operations' notes payable $230M beside $697M of senior notes")],
  [1576940, arm("CCS", "home buyers' mortgages", 0.191e9, "2026-09-30", "mortgage repurchase facilities $191M of $1,813M")],
  [1808834, arm("PRG", "customers' purchase plans", 0.272e9, "2026-09-30", "funding debt $272M of $872M")],
  [1662991, arm("SEZL", "customers' payment plans", 0.102e9, "2026-09-30", "credit line secured by customers' loans $102M, its only debt line")],
]);

const ok = (v) => typeof v === "number" && Number.isFinite(v);

// A debt line that says it's repaid from customers' loans.
const CUSTOMER_LINE = /securiti[sz]ed (debt|notes|borrowing)|securiti[sz]ation (borrowing|notes|debt)|warehouse|timeshare|vacation ownership|financial services?\b|financial products|credit company|finance (company|subsidiar)|mortgage (company|operations|repurchase)|funding debt/i;
const NOT_CUSTOMER_LINE = /trade|accounts receivable|receivables? (facility|securiti[sz]ation)|debt for receivables|\bbonds?\b|floor ?plan|credit risk/i;
// Utilities' securitized debt is repaid from customers' bills, and property
// owners' from rents.
const NOT_LENDERS = new Set(["Utilities", "REITs"]);

// { what, debt, asOf, total } when a good part of the debt pays for loans to
// customers, else null. debt and asOf are null when not known.
export function customerLoans(c) {
  if (!c || c.is_financial) return null;
  const total = c.m?.total_debt;
  const known = FINANCE_ARMS.get(Number(c.cik));
  // Paid off: a company with no debt has none for customers' loans.
  if (total === 0) return null;
  const bs = c.traits?.balanceSheet;
  const lines = NOT_LENDERS.has(c.industry) ? [] : (bs?.debtLines || []).filter((l) => ok(l?.value) && CUSTOMER_LINE.test(l.label || "") && !NOT_CUSTOMER_LINE.test(l.label || ""));
  const read = lines.reduce((s, l) => s + l.value, 0);
  if (known) {
    // The balance sheet's own lines when they are newer than the list.
    if (known.debt && read > 0 && bs.date > known.asOf) return { what: known.what, debt: read, asOf: bs.date };
    return { what: known.what, debt: known.debt, asOf: known.asOf };
  }
  // Restaurant chains securitize franchise fees: the balance sheet must show
  // loans to customers as well (lib/market/statedDebt.js customerLoans).
  if (!(total > 0) || !(bs?.customerLoanDebt > 0) || !(read >= CUSTOMER_LOAN_SHARE * total)) return null;
  return { what: "loans to customers", debt: read, asOf: bs.date ?? c.m.balance_sheet_date ?? null };
}
