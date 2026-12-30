// Company names as people write them. The SEC stores the legal name of the
// registrant, often in capitals with a legal form and a state or "NEW"
// marker: "COSTCO WHOLESALE CORP /NEW" → "Costco Wholesale",
// "HECLA MINING CO/DE/" → "Hecla Mining", "The Hartford Insurance Group,
// Inc." → "The Hartford Insurance Group".
//
//   1. Markers after a slash go: "/NEW", "/DE/", "/MD", "/NV".
//   2. Trailing legal forms go (Inc, Corp, Corporation, Co, Company, Ltd,
//      Limited, PLC, LLC, LP, L.P., N.V., S.A., AG, SE, Holdings Inc keeps
//      "Holdings"), with the comma or "&" before them.
//   3. A name written all in capitals is put in title case. Short words
//      with no vowel (AT&T, NVR, CSX), words with a digit or "&" and a few
//      known spellings (JPMorgan, eBay, McDonald's) keep their form; small
//      words (of, and, the) are lower case inside the name.
// A name already in mixed case keeps its own capitals.

const LEGAL = /(?:[\s,]+(?:&\s*)?(?:inc|incorporated|corp|corporation|co|company|ltd|limited|plc|llc|l\.?l\.?c|lp|l\.?p|n\.?v|public(?=\s+(?:ltd|limited|plc|co)\b)|public(?=$)|s\.?a|ag|se|sa|nv)\.?)+$/i;
const SMALL = new Set(["of", "and", "the", "for", "in", "on", "at", "to", "a", "an", "de"]);
const KNOWN = new Map(Object.entries({
  JPMORGAN: "JPMorgan", EBAY: "eBay", MCDONALDS: "McDonald's", IBM: "IBM", UNITEDHEALTH: "UnitedHealth",
  EXXON: "Exxon", PAYPAL: "PayPal", FEDEX: "FedEx", BLACKROCK: "BlackRock", NEXTERA: "NextEra",
  CROWDSTRIKE: "CrowdStrike", SALESFORCE: "Salesforce", LINKEDIN: "LinkedIn", YOUTUBE: "YouTube",
  ACI: "ACI", WEX: "WEX", ABBVIE: "AbbVie", DUPONT: "DuPont", HCA: "HCA", AES: "AES", KLA: "KLA", EQT: "EQT", CME: "CME", EOG: "EOG", USA: "USA", US: "US",
}));

function titleWord(w, i) {
  const upper = w.toUpperCase();
  if (KNOWN.has(upper.replace(/[^A-Z]/g, "")) && /^[A-Z']+$/.test(upper)) return KNOWN.get(upper.replace(/[^A-Z]/g, ""));
  if (/[0-9&]/.test(w) || /\./.test(w)) return w;
  if (w.length <= 4 && !/[AEIOUY]/.test(upper)) return w;
  const lower = w.toLowerCase();
  if (i > 0 && SMALL.has(lower)) return lower;
  return lower.replace(/(^|[-'’(])([a-z])/g, (_, p, c) => p + c.toUpperCase()).replace(/(['’])S$/, "$1s").replace(/^Mc([a-z])/, (_, c) => `Mc${c.toUpperCase()}`);
}

export function displayName(raw) {
  if (typeof raw !== "string" || !raw.trim()) return raw ?? null;
  let s = raw.trim().replace(/\s*\\[A-Z]{2,3}\\\s*$/i, "").replace(/\s*\/\s*(Delaware|Maryland|Nevada|New)?\s*$/i, "").replace(/\s*\/\s*[A-Z]{2,3}\/?\s*$/i, "").replace(/\s*\/NEW\/?\s*$/i, "").trim();
  const stripped = s.replace(LEGAL, "").replace(/[\s,&]+$/, "").trim();
  if (stripped) s = stripped;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters && letters === letters.toUpperCase()) s = s.split(/\s+/).map(titleWord).join(" ");
  return s;
}
