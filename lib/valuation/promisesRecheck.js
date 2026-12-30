// One switch for hiding the management tracker's results while they are
// checked again. While it is true, the signed-in Management page shows
// RECHECK_TEXT in place of every promise result and the track record score,
// the tracker's API sends no result and starts no run, and the nightly
// pre-read skips the tracker. Saved results in the database are not touched.
// The public demo has its own saved files and the admin pages still show
// results. To turn it off, change true to false.
export const PROMISES_RECHECK = true;

export const RECHECK_TEXT = "We're rechecking these results.";

// What the tracker's API answers instead of a result: null when the switch is
// off. Reading gets an empty result; asking for a run is refused, so nothing
// is spent.
export function recheckReply(method, on = PROMISES_RECHECK) {
  if (!on) return null;
  return method === "POST"
    ? { status: 503, body: { result: null, stale: false, error: RECHECK_TEXT } }
    : { status: 200, body: { result: null, stale: false } };
}

// The saved result the page may show.
export const shownResult = (data, on = PROMISES_RECHECK) => (on ? null : data?.result || null);

// The Management page's number strip, with the track record score blanked.
export function recheckTiles(tiles, on = PROMISES_RECHECK) {
  if (!on) return tiles;
  return tiles.map((t) => (t.id === "score" ? { id: t.id, label: t.label, value: "—", grade: null, detail: RECHECK_TEXT } : t));
}
