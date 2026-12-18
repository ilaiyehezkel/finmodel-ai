import { computeCapTable, computePayoutTable, validateAssumptions } from "../capTable.js";
import { money, price, pct, mult, count } from "./format.js";
import { collectAll } from "./common.js";

export const kind = "capTable";
export const title = "Cap table";

export function context(raw) {
  const a = validateAssumptions(raw);
  const r = computeCapTable(a);
  const p = computePayoutTable(r);
  const first = r.rounds[0];
  const last = r.rounds[r.rounds.length - 1];
  return { a, r, p, first, last };
}

export function numbers(c) {
  return collectAll(c.a, c.r, c.p);
}

export const inputs = [
  { path: "optionPoolShares", label: "starting option pool", fmt: count },
  { path: "founders.0.shares", label: "first founder's shares", fmt: count },
  { path: "founders.1.shares", label: "second founder's shares", fmt: count },
  { path: "rounds.0.preMoney", label: "first round pre-money", fmt: money },
  { path: "rounds.0.investment", label: "first round investment", fmt: money },
  { path: "rounds.0.targetOptionPoolPct", label: "option pool target", fmt: pct },
  { path: "rounds.0.liquidationPreference", label: "liquidation preference", fmt: (v) => mult(v) },
  { path: "rounds.1.preMoney", label: "second round pre-money", fmt: money },
  { path: "rounds.1.investment", label: "second round investment", fmt: money },
  { path: "safes.0.amount", label: "SAFE amount", fmt: money },
  { path: "safes.0.cap", label: "SAFE valuation cap", fmt: money },
  { path: "safes.0.discount", label: "SAFE discount", fmt: pct },
];

const find = (list, pred) => (list || []).find(pred);

export function result(c) {
  const f = c.a.founders[0];
  const own = f ? find(c.r.finalOwnership, (h) => h.name === f.name) : null;
  return { label: `${f ? f.name : "the first founder"}'s final ownership`, value: own ? own.pct : null, fmt: pct };
}

function joinList(items) {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
}

export function steps(c) {
  const { a, r, p, first, last } = c;
  if (!first) return [];
  const f1 = a.founders[0];
  const f1Before = find(first.ownershipBefore, (h) => h.name === f1.name);
  const f1AfterFirst = find(first.ownershipAfter, (h) => h.name === f1.name);
  const f1Final = find(r.finalOwnership, (h) => h.name === f1.name);
  const investorFirst = find(first.ownershipAfter, (h) => h.name === `${first.name} investor`);
  const poolBefore = find(first.ownershipBefore, (h) => h.type === "pool");
  const poolAfter = find(first.ownershipAfter, (h) => h.type === "pool");
  const roundIn = a.rounds[0];
  const lastIn = a.rounds[a.rounds.length - 1];
  const shownFounders = a.founders.slice(0, 3).map((f) => `${f.name} with ${count(f.shares)} shares`);

  const list = [
    {
      id: "intro",
      title: "What a cap table is",
      rows: ["block.company", "block.founders"],
      body: () => ({
        lead: `A cap table lists who owns ${a.companyName} and how that changes each time the company raises money.`,
        assumptions: `${joinList(shownFounders)}${a.founders.length > 3 ? ", plus other founders" : ""}, and an option pool of ${count(a.optionPoolShares)} shares reserved for future employees.`,
        reasonable: "founders usually start with nearly all the shares, and a pool lets the company hire with stock options.",
        calculated: `Total shares = ${count(first.fullyDilutedSharesBefore)}. ${f1.name} owns ${count(f1.shares)} ÷ ${count(first.fullyDilutedSharesBefore)} = ${pct(f1Before.pct)}.`,
        matters: "ownership decides who gets what when the company is sold.",
      }),
      practice: () => ({
        question: `What percentage does ${f1.name} own before any funding? They have ${count(f1.shares)} of ${count(first.fullyDilutedSharesBefore)} shares.`,
        label: `${f1.name}'s starting ownership`,
        answer: f1Before.pct,
        unit: "pct",
        formula: `${count(f1.shares)} ÷ ${count(first.fullyDilutedSharesBefore)} = ${pct(f1Before.pct)}`,
      }),
      headline: () => [{ label: `${f1.name}'s starting ownership`, value: f1Before.pct, fmt: pct }],
    },
    {
      id: "pricing",
      title: `Pricing the ${first.name} round`,
      rows: ["block.rounds"],
      body: () => ({
        assumptions: `investors put in ${money(first.investment)} at a pre-money valuation of ${money(first.preMoney)}: what the company is worth just before the money arrives.`,
        reasonable: first.investment <= first.preMoney / 3
          ? "Selling a modest slice of the company per round is typical, leaving room for later rounds."
          : "That sells a large slice of the company in one round, which leaves less for later rounds.",
        calculated: `Post-money = ${money(first.preMoney)} + ${money(first.investment)} = ${money(first.postMoney)}. Price per share = ${money(first.postMoney)} ÷ ${count(first.fullyDilutedSharesAfter)} shares after the round = ${price(first.pricePerShare)}.`,
        matters: "the price per share decides how many shares each new dollar buys.",
      }),
      practice: () => ({
        question: `What is the post-money valuation? Pre-money is ${money(first.preMoney)} and investors put in ${money(first.investment)}.`,
        label: "the post-money valuation",
        answer: first.postMoney,
        unit: "money",
        formula: `${money(first.preMoney)} + ${money(first.investment)} = ${money(first.postMoney)}`,
      }),
      headline: () => [{ label: "the price per share", value: first.pricePerShare, fmt: price }],
    },
  ];

  if (roundIn.targetOptionPoolPct > 0) {
    list.push({
      id: "pool",
      title: "Topping up the option pool",
      rows: ["block.company", "block.rounds"],
      body: () => ({
        assumptions: `investors want the option pool to be ${pct(roundIn.targetOptionPoolPct)} of the company after the round.`,
        reasonable: "investors want enough options for hiring, and adding them before the round means existing owners absorb the dilution (the option pool shuffle).",
        calculated: first.optionPoolTopUpShares > 0
          ? `${count(first.optionPoolTopUpShares)} new pool shares are added, so the pool grows from ${count(poolBefore ? poolBefore.shares : 0)} to ${count(poolAfter.shares)} shares, ${pct(poolAfter.pct)} of the company.`
          : `the existing pool of ${count(poolBefore ? poolBefore.shares : 0)} shares already meets the target, so no shares are added.`,
        matters: "a bigger pool before the round lowers founders' ownership, not the new investors'.",
      }),
      practice: () => (first.optionPoolTopUpShares > 0 ? {
        question: `How many shares are in the pool after the top-up? It had ${count(poolBefore ? poolBefore.shares : 0)} and ${count(first.optionPoolTopUpShares)} are added.`,
        label: "the pool after the top-up",
        answer: poolAfter.shares,
        unit: "shares",
        formula: `${count(poolBefore ? poolBefore.shares : 0)} + ${count(first.optionPoolTopUpShares)} = ${count(poolAfter.shares)}`,
      } : null),
      headline: () => [{ label: "the option pool", value: poolAfter ? poolAfter.pct : null, fmt: pct }],
    });
  }

  if (a.safes.length) {
    const shown = first.safeConversions.slice(0, 2);
    list.push({
      id: "safes",
      title: "Converting the SAFEs",
      rows: ["block.safes"],
      body: () => ({
        assumptions: shown.map((sc) => {
          const safe = find(a.safes, (s) => s.name === sc.name);
          return `${sc.name} invested ${money(safe.amount)} with a ${money(safe.cap)} valuation cap and a ${pct(safe.discount)} discount`;
        }).join("; ") + (a.safes.length > 2 ? "; plus other SAFEs." : "."),
        reasonable: "SAFE investors took an early risk, so they get a lower price than new investors: the cap or the discount, whichever is better for them.",
        calculated: shown.map((sc) => `${sc.name} converts into ${count(sc.shares)} shares using the ${sc.method === "cap" ? "valuation cap" : "discount"}`).join("; ") + ".",
        matters: "a SAFE is money given now in return for shares later. Those shares appear at the first priced round and shrink everyone else's slice, so founders should expect them.",
      }),
      headline: () => [{ label: "shares issued to SAFEs", value: first.safeConversions.reduce((t, sc) => t + sc.shares, 0), fmt: count }],
    });
  }

  list.push({
    id: "investor",
    title: "New investor shares",
    rows: ["block.rounds"],
    body: () => ({
      assumptions: `no new ones: ${money(first.investment)} buys shares at ${price(first.pricePerShare)} each.`,
      reasonable: "founders own a smaller slice, but of a company that now has more cash and a higher value.",
      calculated: `New investor shares = ${money(first.investment)} ÷ ${price(first.pricePerShare)} = ${count(first.newInvestorShares)}, giving investors ${pct(investorFirst.pct)}. ${f1.name} goes from ${pct(f1Before.pct)} to ${pct(f1AfterFirst.pct)}.`,
      matters: "this drop in ownership is dilution, the price founders pay for raising money.",
    }),
    practice: () => ({
      question: `How many shares do the new investors get? They invest ${money(first.investment)} at ${price(first.pricePerShare)} per share.`,
      label: "new investor shares",
      answer: first.newInvestorShares,
      unit: "shares",
      formula: `${money(first.investment)} ÷ ${price(first.pricePerShare)} = ${count(first.newInvestorShares)}`,
    }),
    headline: () => [{ label: `${f1.name}'s ownership after ${first.name}`, value: f1AfterFirst.pct, fmt: pct }],
  });

  if (r.rounds.length > 1) {
    const later = r.rounds.slice(1, 4);
    list.push({
      id: "later",
      title: "Later rounds",
      rows: ["block.rounds"],
      body: () => ({
        assumptions: later.map((rd) => `${rd.name} raises ${money(rd.investment)} at ${money(rd.preMoney)} pre-money`).join("; ") +
          (r.rounds.length > 4 ? "; plus more rounds." : "."),
        reasonable: later.every((rd, i) => rd.pricePerShare >= (i === 0 ? first : later[i - 1]).pricePerShare)
          ? "Each round is priced higher than the last, which is what healthy growth looks like."
          : "At least one round is priced lower than the one before (a down round), which hurts existing owners.",
        calculated: later.map((rd) => `${rd.name} price per share = ${money(rd.postMoney)} ÷ ${count(rd.fullyDilutedSharesAfter)} = ${price(rd.pricePerShare)}`).join("; ") + ".",
        matters: "every round repeats the same math, and dilution adds up.",
      }),
      headline: () => [{ label: `the ${last.name} price per share`, value: last.pricePerShare, fmt: price }],
    });
  }

  const topHolders = [...r.finalOwnership].sort((x, y) => y.pct - x.pct).slice(0, 4);
  list.push({
    id: "final",
    title: "Final ownership and dilution",
    rows: ["block.final"],
    body: () => ({
      assumptions: `no new ones: this is everyone's share after ${last.name}.`,
      reasonable: "each round trades a slice of ownership for the cash to grow, so founders' share falls over time.",
      calculated: `${topHolders.map((h) => `${h.name} ${pct(h.pct)}`).join(", ")}. ${f1.name} went from ${pct(f1Before.pct)} to ${pct(f1Final.pct)}, which is ${count(f1Final.shares)} ÷ ${count(last.fullyDilutedSharesAfter)} shares.`,
      matters: "final ownership is what decides each person's share of a sale.",
    }),
    practice: () => ({
      question: `What is ${f1.name}'s final ownership? They have ${count(f1Final.shares)} of ${count(last.fullyDilutedSharesAfter)} shares.`,
      label: `${f1.name}'s final ownership`,
      answer: f1Final.pct,
      unit: "pct",
      formula: `${count(f1Final.shares)} ÷ ${count(last.fullyDilutedSharesAfter)} = ${pct(f1Final.pct)}`,
    }),
    headline: () => [{ label: `${f1.name}'s final ownership`, value: f1Final.pct, fmt: pct }],
  });

  const low = find(p.columns, (col) => col.multiple === 0.5) || p.columns[0];
  const high = find(p.columns, (col) => col.multiple === 5) || p.columns[p.columns.length - 1];
  const investorName = `${last.name} investor`;
  const payout = (col, name) => (find(col.payouts, (x) => x.name === name) || { payout: 0 }).payout;
  list.push({
    id: "payout",
    title: "Who gets paid at a sale",
    rows: ["block.payout"],
    body: () => ({
      assumptions: `${last.name} investors have a ${mult(lastIn.liquidationPreference)} liquidation preference: they can take their money back first instead of their share.`,
      reasonable: lastIn.liquidationPreference === 1
        ? "A 1x preference, getting their money back before others, is standard."
        : lastIn.liquidationPreference > 1
          ? "A preference above 1x is investor-friendly and less common."
          : "Without a preference, investors are paid like everyone else.",
      calculated: `If the company sells for ${money(low.exitValue)}, ${last.name} investors get ${money(payout(low, investorName))} and ${f1.name} gets ${money(payout(low, f1.name))}. At ${money(high.exitValue)}, ${last.name} investors get ${money(payout(high, investorName))} and ${f1.name} gets ${money(payout(high, f1.name))}.`,
      matters: "in a small sale, preferences can leave founders with far less than their ownership suggests.",
    }),
    headline: () => [{ label: `${f1.name}'s payout at ${money(high.exitValue)}`, value: payout(high, f1.name), fmt: money }],
  });

  return list;
}

export function summary(c) {
  const { a, r, first, last } = c;
  if (!first) return { bullets: [], next: "" };
  const f1 = a.founders[0];
  const f1Before = find(first.ownershipBefore, (h) => h.name === f1.name);
  const f1Final = find(r.finalOwnership, (h) => h.name === f1.name);
  const bullets = [
    `Post-money = pre-money + investment: ${money(first.preMoney)} + ${money(first.investment)} = ${money(first.postMoney)}.`,
    `Each round's price per share sets how many new shares investors get: ${price(first.pricePerShare)} in the ${first.name} round.`,
    `${f1.name} is diluted from ${pct(f1Before.pct)} to ${pct(f1Final.pct)} by ${last.name}.`,
    "Liquidation preferences mean investors can be paid first in a small sale.",
  ];
  return {
    bullets,
    next: "Add a SAFE or change the option pool target in the Model panel to see who gets diluted, or start a new chat and learn unit economics.",
  };
}
