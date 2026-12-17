"use client";

import useCachedJson from "./useCachedJson";

// Loads one company from /api/valuation/company; a saved copy shows at once
// on a repeat visit. { company, error, loading }
export default function useCompany(ticker, enabled = true) {
  const url = ticker ? `/api/valuation/company?ticker=${encodeURIComponent(ticker)}` : null;
  const { data, error, loading } = useCachedJson(url, { enabled, cacheKey: `company.${ticker}`, errorText: "Couldn't load the company." });
  return { company: data?.company || null, error, loading: loading && !data };
}
