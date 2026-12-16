// A hard stop on total AI spend for one script run. aiCall refuses to make a
// call once this process has spent AI_RUN_CAP_USD (see lib/ai/index.js).
// Default: twice the estimate plus $0.50, at least $1; --max-spend=N sets it.
export function setRunCap(estimateUsd, argv = process.argv, env = process.env) {
  const flag = argv.find((a) => a.startsWith("--max-spend="));
  const given = flag ? Number(flag.split("=")[1]) : NaN;
  const cap = Number.isFinite(given) && given >= 0 ? given : Math.max(1, 2 * (estimateUsd || 0) + 0.5);
  env.AI_RUN_CAP_USD = String(Math.round(cap * 100) / 100);
  return Number(env.AI_RUN_CAP_USD);
}
