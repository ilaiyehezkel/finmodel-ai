// The email updates list (home page form → app/api/signup/route.js).
// Checks happen here so they can be tested without a server.

// A plain, practical email check: one @, a dot in the domain, no spaces,
// at most 254 characters.
const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

// → the cleaned email (trimmed, lower case), or null if it doesn't look valid.
export function cleanEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

// The page the form was on: a site path like "/" or "/about", else "/".
export function cleanSource(value) {
  if (typeof value !== "string") return "/";
  const s = value.trim();
  return /^\/[A-Za-z0-9\-_/]{0,99}$/.test(s) ? s : "/";
}

// The hidden field people never see. Bots that fill every field fill it.
export const HONEYPOT_FIELD = "website";
export function isBot(body) {
  const v = body?.[HONEYPOT_FIELD];
  return typeof v === "string" ? v.trim() !== "" : v != null && v !== false;
}

// The same answer whether the address is new or already on the list, so
// the form never tells anyone which addresses are signed up.
export const SIGNUP_OK = { ok: true, message: "Thanks. We'll email you when new features launch." };
export const SIGNUP_INVALID = "Please enter a valid email address.";
