"use client";

import XLSXStyle from "xlsx-js-style";
import { buildValuationWorkbook, buildSummaryWorkbook } from "../../../lib/valuation/excel";

const safe = (s) => String(s).replace(/[^A-Za-z0-9-]+/g, "_");

export function downloadResult(result) {
  const { wb } = buildValuationWorkbook(result);
  XLSXStyle.writeFile(wb, `FinModel_${safe(result.methodName)}_${safe(result.ticker)}.xlsx`);
}

export function downloadSummary(summary) {
  const { wb } = buildSummaryWorkbook(summary);
  XLSXStyle.writeFile(wb, `FinModel_Valuation_Summary_${safe(summary.ticker)}.xlsx`);
}
