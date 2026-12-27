// Makers of DRAM and NAND memory chips. Memory is sold at market prices that
// swing with supply, so margins go from losses to record highs within a few
// years (Micron: a loss in fiscal 2023; Sandisk: a 26% loss in fiscal 2023 and
// a 73% operating margin over the 12 months to October 2026). They follow the
// cycle rule whatever their stored history says: averages over a full cycle,
// or no DCF when fewer than 7 years are available (Sandisk was split off
// from Western Digital in 2025).
export const MEMORY_MAKERS = new Map([
  [723125, "MU: Micron, DRAM and NAND"],
  [2023554, "SNDK: Sandisk, NAND"],
]);
export const isMemoryMaker = (c) => MEMORY_MAKERS.has(Number(c?.cik));

// Not a cycle, though the figures look like one: the swings in sales or
// margins come from the company changing what it is (checked in its filings,
// 2026-12-24), so an average over those years describes no business that
// exists. They start from the last 12 months like other companies.
export const NOT_A_CYCLE = new Map([
  [4281, "HWM: sales fell when Arconic split in two (2017 and 2020), then with the 2020 halt in air travel"],
  [789570, "MGM: owned its casino buildings until 2022 and rents them now, so older margins are before $2.3B a year of rent; 2019 to 2023 also hold gains on selling them"],
  [31791, "RVTY: PerkinElmer sold half of itself in 2023, and 2020 to 2022 hold Covid test sales"],
  [1123360, "GPN: merged with TSYS (2019) and Worldpay (2026) and sold businesses in between"],
]);

// The first fiscal year whose sales describe the company as it is now, after
// a spin-off or a sale of a large part of it (from its filings, 2026-12-24).
export const COMPARABLE_SINCE = new Map([
  [1666700, { year: 2023, why: "DD: recast without the electronics business split off in 2025; 2016 to 2022 are DowDuPont and the old DuPont" }],
  [106040, { year: 2023, why: "WDC: recast without Sandisk, split off in 2025" }],
  [935703, { year: 2023, why: "DLTR: recast without Family Dollar, sold in 2025" }],
  [40545, { year: 2022, why: "GE: recast without GE HealthCare (2023) and GE Vernova (2024)" }],
  [101829, { year: 2018, why: "RTX: recast without Otis and Carrier, split off in 2020" }],
]);
