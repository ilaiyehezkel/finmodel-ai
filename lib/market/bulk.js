// The SEC's bulk companyfacts file (one zip of over 1 GB with a JSON file
// per company). Streamed to disk, then read one company at a time with the
// system `unzip` tool, so it never has to fit in memory.

import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { URLS, padCik } from "./sec.js";

export async function downloadBulkCompanyFacts(sec, destPath) {
  const res = await sec.download(URLS.bulkCompanyFacts);
  if (!res || !res.body) throw new Error("Couldn't download the SEC bulk companyfacts file.");
  await pipeline(Readable.fromWeb(res.body), createWriteStream(destPath));
  return destPath;
}

// The company's companyfacts JSON from the zip, or null if it isn't there.
export function readCompanyFactsFromZip(zipPath, cik) {
  try {
    const buf = execFileSync("unzip", ["-p", zipPath, `CIK${padCik(cik)}.json`], {
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return buf.length ? JSON.parse(buf.toString("utf8")) : null;
  } catch {
    return null;
  }
}
