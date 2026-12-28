import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

// Temporary: what Narwhal answers the live server for a made-up ticker (free).
// Needs a one-time token; the answer never holds the key. Removed after use.
export const dynamic = "force-dynamic";
export async function GET(req) {
  const given = createHash("sha256").update(req.headers.get("x-check") || "").digest("hex");
  if (given !== "515e85e354b55b3e861cdd80a51b752a35034ca9100552f5c803ef40e2954404") return NextResponse.json({ error: "Not found" }, { status: 404 });
  const key = process.env.NARWHAL_API_KEY || "";
  const shape = { set: !!key, length: key.length, trimmed: key === key.trim(), quoted: /^["']|["']$/.test(key), plain: /^[\x21-\x7e]+$/.test(key) };
  const tries = [];
  for (let i = 0; i < 2; i++) {
    const t = Date.now();
    try {
      const r = await fetch("https://api.narwhalapi.com/v1/equities/prices?ids=XNYS:ZZZZQX", { headers: { Authorization: `Bearer ${key}` }, cache: "no-store" });
      const headers = Object.fromEntries([...r.headers].filter(([n]) => /ratelimit|retry-after|narwhal/.test(n)));
      tries.push({ status: r.status, ms: Date.now() - t, headers, body: (await r.text()).split(key || "\u0000").join("[key]").slice(0, 600) });
    } catch (e) {
      tries.push({ failed: String(e?.cause?.code || e?.name || "error"), message: String(e?.message || "").split(key || "\u0000").join("[key]").slice(0, 200), ms: Date.now() - t });
    }
  }
  return NextResponse.json({ shape, tries });
}
