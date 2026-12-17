// Progress lines for long AI runs, streamed as newline-delimited JSON:
//   {"progress":"Reading the fiscal 2025 annual report"}
//   ...
//   {"done":true,"status":200,"body":{...}}
// The status and body in the last line are what the plain JSON response
// would have been, so callers handle both the same way.

export const NDJSON = "application/x-ndjson";

// Server: run `work(progress)` and stream its progress lines, then its
// result. `work` returns { status, body }.
export function progressResponse(work) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => { try { controller.enqueue(enc.encode(`${JSON.stringify(obj)}\n`)); } catch { /* client left */ } };
      let last = "";
      const progress = (text) => { if (text && text !== last) { last = text; send({ progress: String(text).slice(0, 200) }); } };
      try {
        const { status = 200, body } = await work(progress);
        send({ done: true, status, body });
      } catch {
        send({ done: true, status: 500, body: { error: "Something went wrong. Please try again." } });
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": NDJSON, "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}

// Browser: read either a streamed or a plain JSON response.
// Returns { status, ok, body }; calls onProgress(text) for each line.
export async function readProgress(res, onProgress = () => {}) {
  if (!String(res.headers.get("content-type") || "").includes(NDJSON) || !res.body) {
    const body = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, body };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let final = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.progress) onProgress(msg.progress);
      if (msg.done) final = msg;
    }
    if (done) break;
  }
  if (!final) return { status: 502, ok: false, body: { error: "The connection closed before the read finished. Please try again." } };
  return { status: final.status, ok: final.status >= 200 && final.status < 300, body: final.body || {} };
}
