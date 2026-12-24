// Power companies whose electricity mostly goes out at market prices, not
// at rates a regulator sets to cover their costs plus a return. They are
// filed under electric services (SIC 4911, 4931) like regulated utilities,
// and Damodaran's Power group is mostly regulated utilities (cost of capital
// 5.0%), whose steady income these companies don't have. His US market
// average (without financials) is used instead, adjusted for their own debt
// as for every company. No group of his covers them, and the average doesn't
// claim a precision there isn't.
//
// In the list: companies whose 10-K says their generation or retail supply
// is sold in competitive markets and that own no sizeable regulated utility.
// Not in it: utilities with a smaller market-price business (PEG, NEE, AEP),
// and owners of plants with long fixed-price contracts (Ormat, Clearway).

export const MARKET_POWER = new Map([
  [1013871, "NRG: NRG Energy"],
  [1692819, "VST: Vistra"],
  [1868275, "CEG: Constellation Energy"],
  [1622536, "TLN: Talen Energy"],
  [788965, "HNRG: Hallador Energy, a coal plant and mines"],
  [1528356, "GNE: Genie Energy, retail supply"],
]);
export const sellsAtMarketPrices = (c) => MARKET_POWER.has(Number(c?.cik));
