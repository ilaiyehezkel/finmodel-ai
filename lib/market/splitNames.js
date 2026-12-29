// Names read from a filing's tags come as one word ("LinkedInCorporationMember")
// and are split at the capitals. That breaks names written with a capital
// inside ("Linked in corporation", "I phone", "Top Build"). joinedName() puts
// them back together. Used for parts of a business (lib/valuation/segments.js)
// and for bought companies (./deals.js), both when a filing is read and when
// a name stored earlier is shown.

const JOINED = [
  "LinkedIn", "YouTube", "GitHub", "WhatsApp", "PayPal", "FedEx", "QuickBooks", "TurboTax", "DoorDash", "MasterCard", "BrokerTec", "MedTech",
  "iPhone", "iPad", "iMac", "eBay", "McLane", "McDonald's", "McKesson", "McCormick", "UnitedHealth", "BlackRock", "AbbVie", "DuPont",
  "TopBuild", "SkyWater", "FirstFleet", "BlueHalo", "SilverBow", "LivePerson", "ExoTerra", "WildFire", "TubeBuddy", "NHanced", "emotion3D",
  "ConnectAndSell", "VodafoneZiggo", "SeaTrepid", "NewPoint", "PotlatchDeltic", "GmbH",
];
// "LinkedIn" → /\bLinked\s?In\b/i, "iPhone" → /\bi\s?Phone\b/i. Only a name
// that was split or lost its capitals changes. The parts are taken where the
// splitting puts a space: before a capital, and between a digit and a capital.
const RULES = JOINED.map((name) => {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").split(" ").map((p) => p.replace(/'/g, "['’]?"));
  return [new RegExp(`\\b${parts.join("\\s?")}\\b`, "gi"), name];
});
// Real words when apart, so these are only joined when the tag was split.
const DIGITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const SPELLED = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine)(?: (?:zero|one|two|three|four|five|six|seven|eight|nine)){2,}\b/gi;
const PROPER = ["Berkshire Hathaway", "Burlington Northern Santa Fe", "Pilot Travel Centers"].map((n) => [new RegExp(`\\b${n}\\b`, "gi"), n]);

const ENTITIES = { amp: "&", nbsp: " ", quot: "\"", apos: "'", lt: "<", gt: ">" };
export const plainText = (s) => String(s)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&(amp|nbsp|quot|apos|lt|gt);/gi, (_, n) => ENTITIES[n.toLowerCase()])
  .replace(/\s+/g, " ").trim();

export function joinedName(name) {
  if (typeof name !== "string" || !name) return name;
  let s = plainText(name).replace(SPELLED, (m) => m.toLowerCase().split(" ").map((w) => DIGITS[w]).join(""));
  for (const [re, to] of [...RULES, ...PROPER]) s = s.replace(re, to);
  // The legal form at the end isn't part of how people write the name.
  const short = s.replace(/[\s,]+(?:corporation|corp|incorporated|inc|company|l\s?l\s?c|plc|ltd|limited|pty|b v)\.?$/i, "").trim();
  return short.length >= 2 ? short : s;
}
