// Decides which engine handles a chat request, based on the latest user
// message. Shared by the chat route and tests.

function lastUserText(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  return (lastUser?.content || "").toLowerCase();
}

export function isDCFRequest(messages) {
  const t = lastUserText(messages);
  return /\bdcf\b/.test(t) || t.includes("discounted cash flow");
}

export function isLBORequest(messages) {
  const t = lastUserText(messages);
  return /\blbo\b/.test(t) || t.includes("leveraged buyout");
}

export function isUnitEconomicsRequest(messages) {
  const t = lastUserText(messages);
  return t.includes("unit economics") || (/\bltv\b/.test(t) && /\bcac\b/.test(t)) || t.includes("cac payback");
}

export function isCapTableRequest(messages) {
  const t = lastUserText(messages);
  return t.includes("cap table") || t.includes("capitalization table");
}

// "dcf" | "lbo" | "unitEconomics" | "capTable" | "general" — same priority
// order the chat route uses.
export function routeFor(messages) {
  if (isDCFRequest(messages)) return "dcf";
  if (isLBORequest(messages)) return "lbo";
  if (isUnitEconomicsRequest(messages)) return "unitEconomics";
  if (isCapTableRequest(messages)) return "capTable";
  return "general";
}
