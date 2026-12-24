// Versions of the legal documents. Bump a number when that document changes
// in a way users must agree to again: everyone whose stored version is lower
// sees the agreement screen on their next visit, and the API refuses their
// requests until they agree.
export const TERMS_VERSION = 1;
export const PRIVACY_VERSION = 1;
export const TERMS_UPDATED = "December 10, 2026";
export const PRIVACY_UPDATED = "December 19, 2026";
export const CONTACT_EMAIL = "finmodelapp@gmail.com";

// When to ask. Signed-in users can browse everything first (pages, company
// search, company data). The agreement is asked for the first time they
// click Use on a valuation method or send their first Modeling message, and
// these API routes refuse until they agree (403, code "agreement_required").
export const AGREEMENT_ROUTES = ["chat", "lesson", "valuation/assumptions"];
export const OPEN_ROUTES = ["valuation/search", "valuation/company", "valuation/tape", "valuation/report", "account/delete", "conversations/[id]"];

// "proceed" or "ask", from the agreement status: unknown | signedout | ok | needed.
// Signed-out users proceed (the sign-in prompts take over).
export function agreementStep(status) {
  return status === "needed" ? "ask" : "proceed";
}

// profile: { terms_version_accepted, privacy_version_accepted } or null.
export function needsAgreement(profile, versions = { terms: TERMS_VERSION, privacy: PRIVACY_VERSION }) {
  const t = Number(profile?.terms_version_accepted);
  const p = Number(profile?.privacy_version_accepted);
  return !(Number.isInteger(t) && t >= versions.terms && Number.isInteger(p) && p >= versions.privacy);
}

export const AGREEMENT_FIELDS = "terms_version_accepted, privacy_version_accepted, legal_accepted_at";
export const AGREEMENT_REQUIRED_ERROR = "Please agree to the Terms of Service and Privacy Policy to continue.";
