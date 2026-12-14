// Each user's own view of a company's competitive advantage, in moat_views.
// Row Level Security lets users read and write only their own rows, and
// only while on the valuation allowlist. This is the one place FinModel
// uses the words "wide moat", "narrow moat" and "no moat": they are the
// user's labels for their own judgment, never FinModel's.

import { MOAT_TYPE_IDS } from "./moatContent.js";

export const TYPE_CHOICES = { none: "None", narrow: "Narrow", wide: "Wide" };
export const OVERALL_CHOICES = { none: "No moat", narrow: "Narrow moat", wide: "Wide moat" };
export const MAX_NOTE = 4000;

export function cleanMoatView(input) {
  const types = {};
  for (const id of MOAT_TYPE_IDS) if (Object.hasOwn(TYPE_CHOICES, input?.types?.[id])) types[id] = input.types[id];
  const overall = Object.hasOwn(OVERALL_CHOICES, input?.overall) ? input.overall : null;
  const note = String(input?.note ?? "").slice(0, MAX_NOTE);
  const tenKFiled = /^\d{4}-\d{2}-\d{2}$/.test(String(input?.tenKFiled || "")) ? input.tenKFiled : null;
  return { types, overall, note, tenKFiled };
}

export async function loadMoatView(supabase, cik) {
  const { data, error } = await supabase.from("moat_views").select("types, overall, note, ten_k_filed, updated_at").eq("cik", cik).maybeSingle();
  if (error) throw error;
  return data
    ? { types: data.types || {}, overall: data.overall, note: data.note || "", tenKFiled: data.ten_k_filed, updatedAt: data.updated_at }
    : { types: {}, overall: null, note: "", tenKFiled: null, updatedAt: null };
}

export async function saveMoatView(supabase, { cik, ticker, ...input }) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Please sign in to save your view.");
  const v = cleanMoatView(input);
  const updatedAt = new Date().toISOString();
  const { error } = await supabase.from("moat_views").upsert({
    user_id: user.id, cik, ticker, types: v.types, overall: v.overall, note: v.note, ten_k_filed: v.tenKFiled, updated_at: updatedAt,
  }, { onConflict: "user_id,cik" });
  if (error) throw error;
  return { ...v, updatedAt };
}

// True when a 10-K newer than the one the user's view was saved with is out.
export function viewOutdated(view, latestTenKFiled) {
  return !!(view?.updatedAt && latestTenKFiled && (!view.tenKFiled || latestTenKFiled > view.tenKFiled));
}

export const hasView = (v) => !!(v?.overall || Object.keys(v?.types || {}).length || v?.note);
