/**
 * Saját hibagyűjtés: a worker, a web, a hub és a böngésző hibái az `app_error` táblába
 * kerülnek (a rendszer-hub „Hibák” oldala mutatja), külső szolgáltatás nélkül.
 *
 * Ugyanaz a hiba egy sor: az ujjlenyomat a forrásból, a fajtából, a számoktól és
 * azonosítóktól megtisztított üzenetből és (szerveren) a legfelső saját veremkeretből áll.
 * A rögzítés nem vár az adatbázisra: a folyamat memóriájában gyűlik, és pár másodpercenként
 * egyetlen írással megy ki, így egy hibázó ciklus sem terheli az adatbázist.
 */
import { createHash } from "node:crypto";
import { getPool } from "./index.ts";

export type ErrorSource = "worker" | "web" | "client" | "hub";
export type ErrorLevel = "error" | "warn";
export type ErrorReport = {
  source: ErrorSource;
  level: ErrorLevel;
  kind: string;
  message: string;
  stack?: string | null;
  context?: Record<string, unknown> | null;
};

const MAX_MESSAGE = 1000;
const MAX_STACK = 8000;
const MAX_CONTEXT = 4000;
const MAX_PENDING = 500;
const FLUSH_MS = 3000;

/** A számok, azonosítók és címek nélküli üzenet: így a „menet 4512” és a „menet 4513” egy hiba. */
export function normalizeMessage(msg: string): string {
  return msg
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\d+(\.\d+)?/g, "#")
    .trim()
    .slice(0, 300);
}

/** A legfelső keret, ami nem a node belseje: fájl (sor nélkül) és függvény. */
export function topFrame(stack: string | null | undefined): string {
  if (!stack) return "";
  for (const line of stack.split("\n").slice(1)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!m || m[2].startsWith("node:") || m[2].includes("node_modules")) continue;
    return `${m[1] ?? ""}@${m[2].replace(/^.*\/(apps|packages)\//, "$1/")}`;
  }
  return "";
}

export function fingerprintOf(r: Pick<ErrorReport, "source" | "level" | "kind" | "message" | "stack">): string {
  // A böngésző kódja buildenként újra van tömörítve (más fájl- és függvénynevek): ott csak az üzenet számít.
  const frame = r.source === "client" ? "" : topFrame(r.stack);
  return createHash("sha1").update([r.source, r.level, r.kind, normalizeMessage(r.message), frame].join("|")).digest("hex").slice(0, 24);
}

type Pending = { r: ErrorReport; n: number; at: Date };
const g = globalThis as { __mvkErrors?: { pending: Map<string, Pending>; timer: NodeJS.Timeout | null } };
const state = (g.__mvkErrors ??= { pending: new Map(), timer: null });

function clip(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function contextJson(c: Record<string, unknown> | null | undefined): string | null {
  if (!c) return null;
  try {
    const s = JSON.stringify(c);
    return s.length > MAX_CONTEXT ? JSON.stringify({ truncated: s.slice(0, MAX_CONTEXT) }) : s;
  } catch {
    return null;
  }
}

/** Egy hiba feljegyzése; azonnal visszatér, az írás a háttérben, kötegelve történik. */
export function recordError(r: ErrorReport): void {
  if (!process.env.DATABASE_URL) return;
  const fp = fingerprintOf(r);
  const cur = state.pending.get(fp);
  if (cur) {
    cur.n++;
    cur.r = r;
    cur.at = new Date();
  } else if (state.pending.size < MAX_PENDING) {
    state.pending.set(fp, { r, n: 1, at: new Date() });
  }
  if (!state.timer) {
    state.timer = setTimeout(() => void flushErrors(), FLUSH_MS);
    state.timer.unref();
  }
}

/** A gyűjtött hibák kiírása (leálláskor és tesztben közvetlenül is hívható). */
export async function flushErrors(): Promise<void> {
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  if (!state.pending.size) return;
  const batch = [...state.pending.entries()];
  state.pending.clear();
  const cols = {
    fp: [] as string[], source: [] as string[], level: [] as string[], kind: [] as string[], message: [] as string[],
    stack: [] as (string | null)[], context: [] as (string | null)[], n: [] as number[], at: [] as Date[],
  };
  for (const [fp, p] of batch) {
    cols.fp.push(fp);
    cols.source.push(p.r.source);
    cols.level.push(p.r.level);
    cols.kind.push(p.r.kind.slice(0, 120));
    cols.message.push(clip(p.r.message, MAX_MESSAGE) ?? "");
    cols.stack.push(clip(p.r.stack, MAX_STACK));
    cols.context.push(contextJson(p.r.context));
    cols.n.push(p.n);
    cols.at.push(p.at);
  }
  try {
    // Közvetlenül a poolon, nem a `sql()`-on át: egy hibás írás ne indítson újabb hibanaplót.
    await getPool().query(
      `WITH x AS (
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[], $8::int[], $9::timestamptz[])
           AS t(fp, source, level, kind, message, stack, context, n, at)
       ), up AS (
         INSERT INTO app_error (fingerprint, source, level, kind, message, stack, context, count, first_seen, last_seen)
         SELECT fp, source, level, kind, message, stack, context, n, at, at FROM x
         ON CONFLICT (fingerprint) DO UPDATE SET
           count = app_error.count + EXCLUDED.count,
           last_seen = EXCLUDED.last_seen,
           message = EXCLUDED.message,
           stack = COALESCE(EXCLUDED.stack, app_error.stack),
           context = COALESCE(EXCLUDED.context, app_error.context),
           resolved_at = NULL
         RETURNING fingerprint
       )
       INSERT INTO app_error_day (fingerprint, day, n)
       SELECT x.fp, (x.at AT TIME ZONE 'Europe/Budapest')::date, x.n FROM x JOIN up ON up.fingerprint = x.fp
       ON CONFLICT (fingerprint, day) DO UPDATE SET n = app_error_day.n + EXCLUDED.n`,
      [cols.fp, cols.source, cols.level, cols.kind, cols.message, cols.stack, cols.context, cols.n, cols.at],
    );
  } catch (e) {
    process.stderr.write(`[errors] a hibák kiírása sikertelen: ${e instanceof Error ? e.message : String(e)}\n`);
  }
}
