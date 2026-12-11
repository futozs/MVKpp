/**
 * A saját hibagyűjtés (app_error) a hubnak: lista szűrőkkel, egy hiba részletei a napi
 * előfordulással, és a kezelés (megoldva / újranyitás / törlés).
 */
import { sql, sqlOne } from "@mvk/db";

export type ErrorStatus = "open" | "resolved" | "all";
export type ErrorRow = {
  fingerprint: string;
  source: string;
  level: string;
  kind: string;
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  resolvedAt: string | null;
  today: number;
  /** az utolsó 14 nap előfordulása, a legrégebbitől (ma az utolsó) */
  days: number[];
};

const DAYS = 14;
const SOURCES = new Set(["worker", "web", "client", "hub"]);

export async function listErrors(opts: { status: ErrorStatus; source: string | null; level: string | null; limit: number }): Promise<ErrorRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.status === "open") where.push("e.resolved_at IS NULL");
  if (opts.status === "resolved") where.push("e.resolved_at IS NOT NULL");
  if (opts.source && SOURCES.has(opts.source)) where.push(`e.source = $${params.push(opts.source)}`);
  if (opts.level === "error" || opts.level === "warn") where.push(`e.level = $${params.push(opts.level)}`);
  params.push(opts.limit);
  return sql<ErrorRow>(
    `WITH today AS (SELECT (now() AT TIME ZONE 'Europe/Budapest')::date AS d)
     SELECT e.fingerprint, e.source, e.level, e.kind, e.message, e.count,
            e.first_seen AS "firstSeen", e.last_seen AS "lastSeen", e.resolved_at AS "resolvedAt",
            COALESCE((SELECT n FROM app_error_day x, today WHERE x.fingerprint = e.fingerprint AND x.day = today.d), 0)::int AS today,
            ARRAY(SELECT COALESCE(x.n, 0)::int
                    FROM today, generate_series(today.d - ${DAYS - 1}, today.d, interval '1 day') AS s(day)
                    LEFT JOIN app_error_day x ON x.fingerprint = e.fingerprint AND x.day = s.day::date
                   ORDER BY s.day) AS days
       FROM app_error e
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY e.resolved_at IS NOT NULL, e.last_seen DESC
      LIMIT $${params.length}`,
    params,
  );
}

export async function errorDetail(fp: string) {
  return sqlOne<{ stack: string | null; context: Record<string, unknown> | null; message: string }>(
    `SELECT stack, context, message FROM app_error WHERE fingerprint = $1`,
    [fp],
  );
}

export async function errorSummary(): Promise<{ open: number; openErrors: number; today: number }> {
  const r = await sqlOne<{ open: number; open_errors: number; today: number }>(
    `SELECT count(*) FILTER (WHERE resolved_at IS NULL)::int AS open,
            count(*) FILTER (WHERE resolved_at IS NULL AND level = 'error')::int AS open_errors,
            COALESCE((SELECT sum(n) FROM app_error_day WHERE day = (now() AT TIME ZONE 'Europe/Budapest')::date), 0)::int AS today
       FROM app_error`,
  );
  return { open: r?.open ?? 0, openErrors: r?.open_errors ?? 0, today: r?.today ?? 0 };
}

export async function setResolved(fp: string, resolved: boolean): Promise<boolean> {
  const rows = await sql(`UPDATE app_error SET resolved_at = ${resolved ? "now()" : "NULL"} WHERE fingerprint = $1 RETURNING 1`, [fp]);
  return rows.length > 0;
}

/** Az összes nyitott (szűrt) hiba megoldottnak jelölése: egy javítás után egy mozdulattal. */
export async function resolveAll(source: string | null): Promise<number> {
  const rows = await sql(
    `UPDATE app_error SET resolved_at = now() WHERE resolved_at IS NULL ${source && SOURCES.has(source) ? "AND source = $1" : ""} RETURNING 1`,
    source && SOURCES.has(source) ? [source] : [],
  );
  return rows.length;
}

export async function deleteError(fp: string): Promise<boolean> {
  const rows = await sql(`DELETE FROM app_error WHERE fingerprint = $1 RETURNING 1`, [fp]);
  return rows.length > 0;
}
