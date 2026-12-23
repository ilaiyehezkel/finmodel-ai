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
