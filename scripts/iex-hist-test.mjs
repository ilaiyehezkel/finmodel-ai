// TEST ONLY: could IEX's free historical data (HIST, TOPS feed) replace
// Finnhub for closing prices? Nothing here is shown to users, nothing is
// stored, and no AI is called. Finnhub stays the price source.
//
//   node --env-file=.env.local scripts/iex-hist-test.mjs --dir=<folder> [--report=docs/iex-hist-test.md]
//   node --env-file=.env.local scripts/iex-hist-test.mjs --list=<urls.txt> [--report=...]
//   node scripts/iex-hist-test.mjs --self-test
//
// Input: TOPS files (*.pcap.gz) for the last 10 trading days, either in a
// folder or as a list of download links (one per line, from IEX's HIST page,
// which needs an IEX account). Files are streamed and decoded as they are
// read (gunzip → pcap/pcapng → Ethernet/IP/UDP → IEX-TP → TOPS); nothing is
// unzipped to disk.
//
// For each day and each of our tickers: the last regular-hours IEX trade
// (price and time). Then, for the top 100, 500, 1,000 and all companies by
// market value:
//   - coverage: an IEX trade every day, or missing at least one day;
//   - staleness on the last day: how old the latest IEX trade is;
//   - accuracy: IEX last trade vs the Finnhub close we store, on the day
//     that close is from (we keep only the latest Finnhub price, not a
//     history, so accuracy is measured on that one day);
//   - the 20 worst companies, and every company with no IEX trade at all,
//     with a likely reason.
// Pass bar per tier: ≥ 99% with an IEX trade no older than 1 trading day,
// median difference < 0.1%, 95th percentile < 0.5%.

import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { join, basename } from "node:path";

const args = process.argv.slice(2);
const opt = (k) => {
  const a = args.find((x) => x === `--${k}` || x.startsWith(`--${k}=`));
  return a == null ? null : a.includes("=") ? a.split("=").slice(1).join("=") : true;
};

// ── Decoding ─────────────────────────────────────────────────────

// TOPS 1.6 trade report (message type 0x54, 38 bytes):
//   type u8 | sale condition flags u8 | timestamp i64 ns since epoch |
//   symbol 8 ASCII (space padded) | size u32 | price i64 (4 decimals) | trade id i64
export const TRADE = 0x54;
export const FLAG = { iso: 0x80, extendedHours: 0x40, oddLot: 0x20, tradeThroughExempt: 0x10, singlePriceCross: 0x08 };

export function parseTrade(b, o = 0) {
  if (b[o] !== TRADE || b.length - o < 38) return null;
  return {
    flags: b[o + 1],
    ts: b.readBigInt64LE(o + 2),
    symbol: b.toString("latin1", o + 10, o + 18).trim(),
    size: b.readUInt32LE(o + 18),
    price: Number(b.readBigInt64LE(o + 22)) / 1e4,
  };
}

// IEX-TP segment: 40-byte header, then messages, each with a 2-byte length.
export function* tpMessages(p) {
  if (p.length < 40 || p[0] !== 1) return;
  const count = p.readUInt16LE(14);
  let o = 40;
  for (let i = 0; i < count && o + 2 <= p.length; i++) {
    const len = p.readUInt16LE(o);
    o += 2;
    if (o + len > p.length) return;
    yield p.subarray(o, o + len);
    o += len;
  }
}

// The UDP payload of an Ethernet frame (IPv4, optional VLAN tag), or null.
export function udpPayload(f) {
  let o = 12;
  let type = f.length >= 14 ? f.readUInt16BE(o) : 0;
  if (type === 0x8100) { o += 4; type = f.readUInt16BE(o); }
  o += 2;
  if (type !== 0x0800 || f.length < o + 20) return null;
  const ihl = (f[o] & 0x0f) * 4;
  if (f[o + 9] !== 17) return null;
  const u = o + ihl;
  if (f.length < u + 8) return null;
  const len = f.readUInt16BE(u + 4);
  return f.subarray(u + 8, Math.min(f.length, u + len));
}

// Packets from a pcap or pcapng stream, read block by block.
export async function* packets(stream) {
  let buf = Buffer.alloc(0);
  let format = null; // "pcap" | "pcapng"
  let le = true;
  let started = false;
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let o = 0;
    if (!started) {
      if (buf.length < 24) continue;
      const m = buf.readUInt32LE(0);
      if (m === 0x0a0d0d0a) format = "pcapng";
      else if (m === 0xa1b2c3d4 || m === 0xa1b23c4d) { format = "pcap"; le = true; o = 24; }
      else if (m === 0xd4c3b2a1 || m === 0x4d3cb2a1) { format = "pcap"; le = false; o = 24; }
      else throw new Error("Not a pcap or pcapng file.");
      started = true;
    }
    for (;;) {
      if (format === "pcap") {
        if (buf.length - o < 16) break;
        const incl = le ? buf.readUInt32LE(o + 8) : buf.readUInt32BE(o + 8);
        if (buf.length - o < 16 + incl) break;
        yield buf.subarray(o + 16, o + 16 + incl);
        o += 16 + incl;
      } else {
        if (buf.length - o < 12) break;
        const type = buf.readUInt32LE(o);
        if (type === 0x0a0d0d0a) le = buf.readUInt32LE(o + 8) === 0x1a2b3c4d;
        const total = le ? buf.readUInt32LE(o + 4) : buf.readUInt32BE(o + 4);
        if (total < 12) throw new Error("Bad pcapng block.");
        if (buf.length - o < total) break;
        if (type === 6) {
          const cap = le ? buf.readUInt32LE(o + 20) : buf.readUInt32BE(o + 20);
          yield buf.subarray(o + 28, o + 28 + cap);
        }
        o += total;
      }
    }
    buf = buf.subarray(o);
  }
}

// One TOPS file → Map(symbol → { price, ts, flags }), the last regular-hours
// trade of each symbol (extended-hours trades skipped). keep: a Set of IEX
// symbols to keep, or null for all.
export async function lastTrades(stream, keep = null, stats = { packets: 0, trades: 0 }) {
  const out = new Map();
  for await (const frame of packets(stream)) {
    stats.packets++;
    const p = udpPayload(frame);
    if (!p) continue;
    for (const m of tpMessages(p)) {
      if (m[0] !== TRADE) continue;
      const t = parseTrade(m);
      if (!t || t.flags & FLAG.extendedHours || !(t.price > 0)) continue;
      stats.trades++;
      if (keep && !keep.has(t.symbol)) continue;
      const prev = out.get(t.symbol);
      if (!prev || t.ts >= prev.ts) out.set(t.symbol, { price: t.price, ts: t.ts, flags: t.flags });
    }
  }
  return out;
}

// Our ticker (BRK-B) → IEX symbol (BRK.B).
export const iexSymbol = (ticker) => String(ticker).replace(/-/g, ".");

// ── Stats ────────────────────────────────────────────────────────

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// The likely reason a company has no IEX trade at all.
export function missingReason(c) {
  const ex = String(c.exchange || "");
  if (ex && !/^(nyse|nasdaq|cboe|iex|nyse american|nyse arca)/i.test(ex)) return `not on a US exchange (${ex}): likely OTC`;
  if (c.ads_ratio) return "ADR (shares traded as depositary receipts)";
  if (/-/.test(c.ticker) || (Array.isArray(c.share_classes) && c.share_classes.length > 1)) return "share class (symbol format or thin trading in this class)";
  if (String(c.sic) === "6726" || /business development|bdc/i.test(`${c.industry} ${c.name}`)) return "BDC (thinly traded)";
  if (!c.last_10k_filed) return "new listing (no 10-K yet)";
  return "no trade on IEX (thin trading, halted, or delisted)";
}

const pct = (v, d = 2) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const etDate = (tsNs) => new Date(Number(tsNs / 1000000n)).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ── Main ─────────────────────────────────────────────────────────

async function sources() {
  if (opt("dir")) {
    const dir = opt("dir");
    return readdirSync(dir).filter((f) => /\.pcap(ng)?(\.gz)?$/i.test(f)).sort()
      .map((f) => ({ name: f, bytes: statSync(join(dir, f)).size, open: () => createReadStream(join(dir, f)) }));
  }
  if (opt("list")) {
    const { readFileSync } = await import("node:fs");
    return readFileSync(opt("list"), "utf8").split(/\s+/).filter((u) => /^https:\/\//.test(u)).map((u) => ({
      name: basename(new URL(u).pathname), bytes: null,
      open: async () => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} for ${u}`); return Readable.fromWeb(r.body); },
    }));
  }
  throw new Error("Give --dir=<folder of TOPS .pcap.gz files> or --list=<file of download links>.");
}

async function loadCompanies() {
  const { adminClient } = await import("../lib/valuation/promiseStore.js");
  const db = adminClient(process.env);
  if (!db) throw new Error("Supabase isn't configured.");
  const page = async (table, cols) => {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select(cols).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  };
  const [cos, metrics, prices] = await Promise.all([
    page("companies", "cik,ticker,name,exchange,sic,industry,ads_ratio,share_classes,last_10k_filed"),
    page("company_metrics", "cik,market_cap"),
    page("prices", "cik,price,price_time"),
  ]);
  const cap = new Map(metrics.map((m) => [m.cik, m.market_cap]));
  const px = new Map(prices.map((p) => [p.cik, p]));
  return cos.map((c) => ({ ...c, marketCap: cap.get(c.cik) ?? null, finnhub: px.get(c.cik) ?? null }))
    .sort((a, b) => (b.marketCap ?? -1) - (a.marketCap ?? -1))
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

async function main() {
  const files = await sources();
  if (!files.length) throw new Error("No TOPS files found.");
  const companies = await loadCompanies();
  const keep = new Set(companies.map((c) => iexSymbol(c.ticker)));
  const days = [];
  for (const f of files) {
    const started = Date.now();
    const stats = { packets: 0, trades: 0, bytesIn: 0 };
    const raw = await f.open();
    raw.on?.("data", (c) => { stats.bytesIn += c.length; });
    const stream = /\.gz$/i.test(f.name) ? raw.pipe(createGunzip()) : raw;
    const trades = await lastTrades(stream, keep, stats);
    const any = [...trades.values()].reduce((m, t) => (t.ts > m ? t.ts : m), 0n);
    const date = f.name.match(/(20\d{6})/)?.[1]?.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3") || (any ? etDate(any) : f.name);
    const seconds = (Date.now() - started) / 1000;
    days.push({ date, trades, stats, seconds, bytes: f.bytes ?? stats.bytesIn });
    console.log(`${date}: ${trades.size} of our tickers traded on IEX; ${stats.trades} regular-hours trades; ${(stats.bytesIn / 1e9).toFixed(2)} GB read in ${seconds.toFixed(0)} s`);
  }
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  const last = days[days.length - 1];

  // Per company.
  const rows = companies.map((c) => {
    const sym = iexSymbol(c.ticker);
    const seen = days.map((d) => d.trades.get(sym) || null);
    const missed = seen.filter((x) => !x).length;
    // Age on the last day: trading days since the latest IEX trade (0 = traded that day).
    const lastIdx = seen.map((x, i) => (x ? i : -1)).filter((i) => i >= 0).pop();
    const age = lastIdx == null ? null : days.length - 1 - lastIdx;
    // Accuracy: on the day of the stored Finnhub close.
    let diff = null;
    let compareDay = null;
    if (c.finnhub) {
      const fd = new Date(c.finnhub.price_time).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const k = days.findIndex((d) => d.date === fd);
      const t = k >= 0 ? seen[k] : null;
      if (t) { diff = Math.abs(t.price - c.finnhub.price) / c.finnhub.price; compareDay = fd; }
    }
    return { ...c, sym, missed, age, diff, compareDay, iexLast: seen[days.length - 1]?.price ?? null };
  });

  const tiers = [["Top 100", 100], ["Top 500", 500], ["Top 1,000", 1000], [`All (${rows.length.toLocaleString()})`, Infinity]];
  const tierStats = tiers.map(([label, n]) => {
    const t = rows.filter((r) => r.rank <= n);
    const every = t.filter((r) => r.missed === 0).length;
    const miss = t.filter((r) => r.missed > 0);
    const fresh1 = t.filter((r) => r.age != null && r.age <= 1).length;
    const ages = { "1 day": 0, "2 to 5 days": 0, "more than 5 days": 0, never: 0 };
    for (const r of miss) {
      if (r.age == null) ages.never++;
      else if (r.age <= 1) ages["1 day"]++;
      else if (r.age <= 5) ages["2 to 5 days"]++;
      else ages["more than 5 days"]++;
    }
    const d = t.map((r) => r.diff).filter((v) => v != null).sort((a, b) => a - b);
    const median = quantile(d, 0.5);
    const p95 = quantile(d, 0.95);
    const pass = { coverage: fresh1 / t.length >= 0.99, median: median != null && median < 0.001, p95: p95 != null && p95 < 0.005 };
    return { label, n: t.length, every, missing: miss.length, fresh1, ages, compared: d.length, median, p95, worst: d[d.length - 1] ?? null, pass };
  });

  const worst = rows.filter((r) => r.diff != null).sort((a, b) => b.diff - a.diff).slice(0, 20);
  const never = rows.filter((r) => r.age == null).map((r) => ({ ...r, reason: missingReason(r) }));
  const SPOT = ["BRK-A", "BRK-B", "GOOG", "GOOGL"];
  const spot = SPOT.map((t) => rows.find((r) => r.ticker === t)).filter(Boolean);
  const notOurs = SPOT.filter((t) => !rows.some((r) => r.ticker === t));
  const adrs = rows.filter((r) => r.ads_ratio).slice(0, 15);
  const bdcs = rows.filter((r) => String(r.sic) === "6726").slice(0, 15);

  // Running cost.
  const gb = days.reduce((t, d) => t + d.bytes, 0) / 1e9;
  const secs = days.reduce((t, d) => t + d.seconds, 0);

  const L = [];
  L.push("# IEX HIST (TOPS) test: could free IEX prices replace Finnhub closes?", "");
  L.push("Test only. Nothing here is shown to users, Finnhub stays the price source, and no job runs it.", "");
  L.push(`Days read: ${days.map((d) => d.date).join(", ")} (${days.length}). Companies: ${rows.length.toLocaleString()}, ranked by market value.`, "");
  L.push("IEX price used: the last regular-hours trade on IEX each day (extended-hours trades skipped). Finnhub price: the close we store, which is only the latest day, so accuracy is measured on that day only.", "");
  L.push("## Results by tier", "");
  L.push("| Tier | IEX trade every day | Missing ≥ 1 day | Latest trade ≤ 1 day old | Compared | Median diff | 95th pct | Worst | Pass |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const s of tierStats) {
    const ok = s.pass.coverage && s.pass.median && s.pass.p95;
    L.push(`| ${s.label} | ${pct(s.every / s.n, 1)} | ${pct(s.missing / s.n, 1)} | ${pct(s.fresh1 / s.n, 1)} ${s.pass.coverage ? "✓" : "✗"} | ${s.compared} | ${pct(s.median, 3)} ${s.pass.median ? "✓" : "✗"} | ${pct(s.p95, 2)} ${s.pass.p95 ? "✓" : "✗"} | ${pct(s.worst, 1)} | ${ok ? "**pass**" : "**fail**"} |`);
  }
  L.push("", "Pass bar: at least 99% with an IEX trade no older than 1 trading day, median difference under 0.1%, 95th percentile under 0.5%.", "");
  L.push("## Staleness for companies that miss days", "", "Age of the latest IEX trade on the last day read.", "");
  L.push("| Tier | 1 day | 2 to 5 days | More than 5 days | Never |", "|---|---|---|---|---|");
  for (const s of tierStats) L.push(`| ${s.label} | ${s.ages["1 day"]} | ${s.ages["2 to 5 days"]} | ${s.ages["more than 5 days"]} | ${s.ages.never} |`);
  L.push("", "## The 20 largest differences", "", "| Rank | Ticker | Name | IEX | Finnhub | Diff |", "|---|---|---|---|---|---|");
  for (const r of worst) L.push(`| ${r.rank} | ${r.ticker} | ${r.name} | ${r.iexLast ?? "—"} | ${r.finnhub?.price} | ${pct(r.diff, 2)} |`);
  L.push("", `## Companies with no IEX trade on any day (${never.length})`, "", "| Rank | Ticker | Name | Likely reason |", "|---|---|---|---|");
  for (const r of never) L.push(`| ${r.rank} | ${r.ticker} | ${r.name} | ${r.reason} |`);
  L.push("", "## Spot checks", "");
  const kind = (r) => (r.ads_ratio ? "ADR" : String(r.sic) === "6726" ? "BDC" : /-/.test(r.ticker) || r.share_classes?.length > 1 ? "share class" : "spot check");
  for (const r of [...spot, ...adrs, ...bdcs]) L.push(`- ${r.ticker} (IEX ${r.sym}, ${kind(r)}): missed ${r.missed} of ${days.length} days; diff ${pct(r.diff, 2)}`);
  if (notOurs.length) L.push(`- Not in our company list, so not tested: ${notOurs.join(", ")}.`);
  L.push("", "## Running cost", "");
  L.push(`- Data read: ${gb.toFixed(1)} GB compressed for ${days.length} days (${(gb / days.length).toFixed(1)} GB a day).`);
  L.push(`- Time to stream and decode: ${(secs / 60).toFixed(1)} minutes in all, ${(secs / days.length / 60).toFixed(1)} a day, on this machine.`);
  L.push("- Storage: none. Files are streamed and decoded on the fly; only one price per ticker per day would be kept.");
  L.push("- A daily run would download one day's file and keep about 4,000 numbers. Download time depends on the connection.");
  const report = L.join("\n") + "\n";
  if (opt("report")) { writeFileSync(opt("report"), report); console.log(`\nReport written to ${opt("report")}`); }
  else console.log(`\n${report}`);
}

// ── Self-test: a tiny pcap with one IEX-TP packet, decoded end to end ──

async function selfTest() {
  const assert = (await import("node:assert/strict")).default;
  const trade = (sym, price, ts, flags = 0) => {
    const b = Buffer.alloc(38);
    b[0] = TRADE; b[1] = flags;
    b.writeBigInt64LE(BigInt(ts), 2);
    b.write(sym.padEnd(8, " "), 10, "latin1");
    b.writeUInt32LE(100, 18);
    b.writeBigInt64LE(BigInt(Math.round(price * 1e4)), 22);
    b.writeBigInt64LE(1n, 30);
    return b;
  };
  const msgs = [trade("AAPL", 190.12, 1e18), trade("AAPL", 190.5, 1e18 + 5), trade("AAPL", 191, 1e18 + 9, FLAG.extendedHours), trade("BRK.B", 451.25, 1e18)];
  const body = Buffer.concat(msgs.map((m) => { const l = Buffer.alloc(2); l.writeUInt16LE(m.length); return Buffer.concat([l, m]); }));
  const tp = Buffer.alloc(40); tp[0] = 1; tp.writeUInt16LE(0x8003, 2); tp.writeUInt16LE(body.length, 12); tp.writeUInt16LE(msgs.length, 14);
  const payload = Buffer.concat([tp, body]);
  const udp = Buffer.alloc(8); udp.writeUInt16BE(payload.length + 8, 4);
  const ip = Buffer.alloc(20); ip[0] = 0x45; ip[9] = 17;
  const eth = Buffer.alloc(14); eth.writeUInt16BE(0x0800, 12);
  const frame = Buffer.concat([eth, ip, udp, payload]);
  // pcap
  const gh = Buffer.alloc(24); gh.writeUInt32LE(0xa1b2c3d4, 0); gh.writeUInt32LE(1, 20);
  const rh = Buffer.alloc(16); rh.writeUInt32LE(frame.length, 8); rh.writeUInt32LE(frame.length, 12);
  const pcap = Buffer.concat([gh, rh, frame]);
  // Split into small chunks to test buffering across reads.
  const chunks = []; for (let i = 0; i < pcap.length; i += 7) chunks.push(pcap.subarray(i, i + 7));
  const a = await lastTrades(Readable.from(chunks), new Set(["AAPL", "BRK.B"]));
  assert.equal(a.get("AAPL").price, 190.5, "last regular-hours trade, extended hours skipped");
  assert.equal(a.get("BRK.B").price, 451.25);
  // pcapng
  const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  const block = (type, body2) => { const b = pad(body2); const h = Buffer.alloc(8); h.writeUInt32LE(type, 0); h.writeUInt32LE(b.length + 12, 4); const t = Buffer.alloc(4); t.writeUInt32LE(b.length + 12, 0); return Buffer.concat([h, b, t]); };
  const shb = Buffer.alloc(16); shb.writeUInt32LE(0x1a2b3c4d, 0); shb.writeUInt16LE(1, 4); shb.writeBigInt64LE(-1n, 8);
  const idb = Buffer.alloc(8); idb.writeUInt16LE(1, 0);
  const epbH = Buffer.alloc(20); epbH.writeUInt32LE(frame.length, 12); epbH.writeUInt32LE(frame.length, 16);
  const ng = Buffer.concat([block(0x0a0d0d0a, shb), block(1, idb), block(6, Buffer.concat([epbH, frame]))]);
  const b = await lastTrades(Readable.from([ng]), null);
  assert.equal(b.get("AAPL").price, 190.5);
  assert.equal(iexSymbol("BRK-B"), "BRK.B");
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.match(missingReason({ ticker: "X", exchange: "OTC" }), /OTC/);
  assert.match(missingReason({ ticker: "BRK-B", exchange: "NYSE", last_10k_filed: "2025-01-01" }), /share class/);
  console.log("Self-test passed: pcap and pcapng decoded, extended-hours trades skipped, symbols mapped.");
}

if (opt("self-test")) await selfTest();
else await main();
