import { createServer, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PreparedMemo, sendPrepared } from "../src/http/router.ts";

describe("PreparedMemo", () => {
  it("builds once per source and key, and again for a new source", () => {
    const memo = new PreparedMemo<object>();
    let builds = 0;
    const a = {};
    const b = {};
    const p1 = memo.get(a, "k", () => ({ n: ++builds }));
    expect(memo.get(a, "k", () => ({ n: ++builds }))).toBe(p1);
    expect(memo.get(a, "other", () => ({ n: ++builds })).etag).not.toBe(p1.etag);
    memo.get(b, "k", () => ({ n: ++builds }));
    expect(builds).toBe(3);
    // the old source keeps its answer while it is alive (v2 and v3 catalogs alternate)
    expect(memo.get(a, "k", () => ({ n: ++builds }))).toBe(p1);
  });
});

describe("sendPrepared", () => {
  const memo = new PreparedMemo<object>();
  const src = {};
  const data = { vehicles: Array.from({ length: 200 }, (_, i) => ({ id: `v${i}`, lat: 48.1, lon: 20.78 })) };
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = createServer((req, res) => sendPrepared(req, res, memo.get(src, "k", () => data), { "cache-control": "no-store" }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    if (typeof addr !== "object" || !addr) throw new Error("no address");
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("sends the same JSON as JSON.stringify, gzipped when asked", async () => {
    const res = await fetch(base, { headers: { "accept-encoding": "identity" } });
    expect(await res.text()).toBe(JSON.stringify(data));
    expect(res.headers.get("cache-control")).toBe("no-store");

    const raw = await new Promise<Buffer>((resolve) => {
      import("node:http").then(({ get }) =>
        get(base, { headers: { "accept-encoding": "gzip" } }, (r) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => resolve(Buffer.concat(chunks)));
        }),
      );
    });
    expect(gunzipSync(raw).toString()).toBe(JSON.stringify(data));
  });

  it("answers 304 to a matching If-None-Match", async () => {
    const first = await fetch(base);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^W\/"/);
    const again = await fetch(base, { headers: { "if-none-match": `"x", ${etag}` } });
    expect(again.status).toBe(304);
  });
});
