// Rough Postgres storage estimate for the full universe, so it can be
// checked against the Supabase free plan's 500 MB before loading.
//
// Bytes per row = 24 (row header) + null bitmap + column data, plus primary
// key and index entries, plus about 15% for page overhead. When a sample run
// is available, the average number of periods, reported values and source
// filings per company come from the sample instead of the defaults.

const OVERHEAD = 1.15;
const MB = 1024 * 1024;

export function estimateStorage({ companies, sample = null, years = 1 }) {
  let periodsPerCompany = 21;   // 12 fiscal years + 8 quarters + TTM
  let valuesPerPeriod = 13;     // of 17 items; banks and small companies report fewer
  let derivedBytes = 150;
  let filingsPerCompany = 50;   // referenced 10-K/10-Q plus the last 20 filings

  if (sample?.length) {
    const periods = sample.flatMap((c) => c.extracted.periods);
    periodsPerCompany = periods.length / sample.length;
    const values = periods.flatMap((p) => Object.values(p.values).filter(Boolean));
    valuesPerPeriod = periods.length ? values.length / periods.length : valuesPerPeriod;
    const derivedPeriods = periods.map((p) => Object.values(p.values).filter((v) => v?.derived).length);
    // Each derived value stores how it was derived and its inputs (~140 bytes).
    derivedBytes = periods.length ? (derivedPeriods.reduce((a, b) => a + b, 0) / periods.length) * 140 : derivedBytes;
    const accns = sample.map((c) => new Set([
      ...periods.length ? c.extracted.periods.flatMap((p) => Object.values(p.values).filter(Boolean).map((v) => v.accn)) : [],
      ...(c.filings || []).map((f) => f.accession),
    ]).size);
    filingsPerCompany = accns.reduce((a, b) => a + b, 0) / sample.length;
  }

  // 8-Ks and new periodic filings added by nightly runs (about 15 a year).
  const filingsGrowth = 15 * years;

  const financialRow = 24 + 8 + 4 + 4 + 4 + 2 + 2 + valuesPerPeriod * (8 + 4 + 2) + derivedBytes + 32;
  const filingRow = 24 + 4 + 25 + 4 + 8 + 4 + 4 + 40 + 24;
  const companyRow = 24 + 4 + 8 + 40 + 8 + 2 + 30 + 30 + 4 + 1 + 4 * 6 + 1 + 8 + 4 + 4 + 2 + 8 + 3 * 30;
  const metricsRow = 24 + 4 + 8 + 22 * 8 + 8 + 16;
  const priceRow = 24 + 4 + 8 + 8 + 8 + 1 + 16;

  const byTable = {
    financials: (companies * periodsPerCompany * financialRow * OVERHEAD) / MB,
    filings: (companies * (filingsPerCompany + filingsGrowth) * filingRow * OVERHEAD) / MB,
    companies: (companies * companyRow * OVERHEAD) / MB,
    company_metrics: (companies * metricsRow * OVERHEAD) / MB,
    prices: (companies * priceRow * OVERHEAD) / MB,
    sector_stats: (100 * 8 * 120 * OVERHEAD) / MB,
    pipeline_runs: (400 * 6000 * years) / MB,
  };
  const totalMb = Object.values(byTable).reduce((a, b) => a + b, 0);
  return { byTable, totalMb, assumptions: { companies, periodsPerCompany, valuesPerPeriod, filingsPerCompany } };
}
