/**
 * A böngészőben történt hibák fogadása a saját hibagyűjtésbe (a rendszer-hub „Hibák” oldala).
 * Kicsi, korlátozott jel: üzenet, verem, az oldal útvonala; IP-cím és felhasználó nem kerül bele.
 */
import { recordError } from "@mvk/db/errors";
import { dispatch, json, route, type Route } from "./http.ts";
import { browserOf, clientKey, platformOf } from "./usage.ts";

const MAX_BODY_BYTES = 16 * 1024;
const PER_IP_PER_MIN = 20;
const KINDS = new Set(["error", "unhandledrejection", "render"]);

const perIp = new Map<string, { n: number; reset: number }>();

function limited(ip: string, now: number): boolean {
  const b = perIp.get(ip);
  if (!b || now > b.reset) {
    perIp.delete(ip);
    perIp.set(ip, { n: 1, reset: now + 60_000 });
    if (perIp.size > 5000) perIp.delete(perIp.keys().next().value as string);
    return false;
  }
  b.n++;
  return b.n > PER_IP_PER_MIN;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.slice(0, max) : null);

const routes: Route[] = [
  route("POST", "/v3/errors", async (req) => {
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json({ ok: false }, 413);
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json({ ok: false }, 413);
    if (limited(clientKey(req), Date.now())) return new Response(null, { status: 204 });
    let b: unknown;
    try {
      b = JSON.parse(text);
    } catch {
      return json({ ok: false }, 400);
    }
    if (typeof b !== "object" || b === null) return json({ ok: false }, 400);
    const r: { kind?: unknown; message?: unknown; stack?: unknown; path?: unknown; view?: unknown } = b;
    const kind = typeof r.kind === "string" && KINDS.has(r.kind) ? r.kind : null;
    const message = str(r.message, 1000);
    if (!kind || !message) return json({ ok: false }, 400);
    const ua = req.headers.get("user-agent") ?? "";
    recordError({
      source: "client",
      level: "error",
      kind,
      message,
      stack: str(r.stack, 8000),
      context: { path: str(r.path, 200), view: str(r.view, 40), platform: platformOf(ua), browser: browserOf(ua) },
    });
    return new Response(null, { status: 204 });
  }),
];

export const handleErrors = (req: Request) => dispatch(routes, req);
