/** Minimális HTTP-router node:http fölött (a worker API-ja kicsi, nem kell keretrendszer). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

export type Req = IncomingMessage & { path: string; query: URLSearchParams; params: Record<string, string>; body?: Buffer; ip: string };
export type Handler = (req: Req, res: ServerResponse) => Promise<unknown> | unknown;

type Route = { method: string; path: string; pattern: RegExp; keys: string[]; handler: Handler };

export class Router {
  private routes: Route[] = [];

  on(method: string, path: string, handler: Handler) {
    const keys: string[] = [];
    const src = path
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\/:(\w+)/g, (_, k) => {
        keys.push(k);
        return "/([^/]+)";
      })
      .replace(/\\\*$|\*$/, "(.*)");
    this.routes.push({ method, path, pattern: new RegExp(`^${src}$`), keys, handler });
    return this;
  }
  get(p: string, h: Handler) {
    return this.on("GET", p, h);
  }
  post(p: string, h: Handler) {
    return this.on("POST", p, h);
  }
  all(p: string, h: Handler) {
    return this.on("*", p, h);
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    for (const r of this.routes) {
      if (r.method !== "*" && r.method !== method && !(method === "HEAD" && r.method === "GET")) continue;
      const m = r.pattern.exec(path);
      if (!m) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      if (r.keys.length < m.length - 1) params["*"] = m[m.length - 1] ?? "";
      return { route: r, params };
    }
    return null;
  }
}

export function readBody(req: IncomingMessage, limit = 1_000_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("túl nagy kérés"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function sendJson(req: IncomingMessage, res: ServerResponse, status: number, data: unknown, extraHeaders: Record<string, string> = {}) {
  const body = Buffer.from(JSON.stringify(data));
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", ...extraHeaders };
  if (body.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    const gz = gzipSync(body, { level: 5 });
    headers["content-encoding"] = "gzip";
    headers.vary = "accept-encoding";
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  res.writeHead(status, headers);
  res.end(body);
}

/**
 * Egyszer szerializált válasz: a sok egyidejű pollozó ugyanazt a puffert kapja,
 * a gzip is csak egyszer fut, és az ETag-gel a változatlan válasz 304 lesz.
 */
export class Prepared {
  readonly body: Buffer;
  readonly etag: string;
  private z: Buffer | null = null;
  constructor(data: unknown) {
    this.body = Buffer.from(JSON.stringify(data));
    this.etag = `W/"${createHash("sha1").update(this.body).digest("base64url").slice(0, 22)}"`;
  }
  gz(): Buffer {
    return (this.z ??= gzipSync(this.body, { level: 5 }));
  }
}

/**
 * Állapothoz kötött válaszok: amíg a forrás (pl. a tick snapshotja vagy a feed) ugyanaz
 * az objektum, a kulcs válasza kész; a régi forrással együtt a válaszai is felszabadulnak.
 */
export class PreparedMemo<S extends object> {
  private bySource = new WeakMap<S, Map<string, Prepared>>();
  get(source: S, key: string, build: () => unknown): Prepared {
    let byKey = this.bySource.get(source);
    if (!byKey) this.bySource.set(source, (byKey = new Map()));
    let p = byKey.get(key);
    if (!p) byKey.set(key, (p = new Prepared(build())));
    return p;
  }
}

export function sendPrepared(req: IncomingMessage, res: ServerResponse, p: Prepared, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", etag: p.etag, vary: "accept-encoding", ...extraHeaders };
  const inm = req.headers["if-none-match"];
  if (inm && inm.split(",").some((t) => t.trim() === p.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (p.body.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    headers["content-encoding"] = "gzip";
    res.writeHead(200, headers);
    res.end(p.gz());
    return;
  }
  res.writeHead(200, headers);
  res.end(p.body);
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
