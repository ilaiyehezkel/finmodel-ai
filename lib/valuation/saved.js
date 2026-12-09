// Saving valuations and summaries to saved_valuations (RLS: own rows only).

import { toSavedRow, toSavedSummaryRow } from "./compute.js";

export async function saveResult(supabase, result) {
  if (!result || result.unavailable) throw new Error("There's no result to save.");
  const { data, error } = await supabase.from("saved_valuations").insert(toSavedRow(result)).select("id, created_at").single();
  if (error) throw error;
  return data;
}

export async function saveSummary(supabase, { ticker, companyName, results, price }) {
  if (!results?.length) throw new Error("Run at least one method before saving a summary.");
  const { data, error } = await supabase.from("saved_valuations")
    .insert(toSavedSummaryRow(ticker, companyName, results, price)).select("id, created_at").single();
  if (error) throw error;
  return data;
}

export async function listSaved(supabase) {
  const { data, error } = await supabase.from("saved_valuations")
    .select("id, ticker, method, inputs, results, notes, created_at").order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  return data || [];
}

export async function deleteSaved(supabase, id) {
  const { error } = await supabase.from("saved_valuations").delete().eq("id", id);
  if (error) throw error;
}

// Recent runs per company, kept in the browser so the summary view can show
// every method the user has run on that company (latest run per method).
export const RUNS_KEY = (ticker) => `finmodel.valuationRuns.${String(ticker).toUpperCase()}`;

export function addRun(runs, result) {
  return [...runs.filter((r) => r.method !== result.method), result];
}
