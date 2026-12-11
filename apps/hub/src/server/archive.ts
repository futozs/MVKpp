/**
 * Éves archívum: egy év minden mért adata egy zip-ben (mvk-2026.zip).
 *
 *   veh_ping/2026-08.csv …     minden GPS-pont, havonta
 *   stop_event/…, segment_run/…  megállóérkezések, szakaszidők, havonta
 *   trip_run.csv, incident.csv …  menetek, zavarok, gyűjtési napló (a szolgálati nap szerint)
 *   gtfs/…                      az évben használt menetrendek eredeti zip-je
 *   manifest.json               fájlonként sorszám és SHA-256
 *
 * Az időbélyegek UTC-ben vannak; a GPS-táblák havi és éves határa budapesti idő.
 *
 * Semmi nem veszhet el:
 *   - az archívum csak ellenőrzés után számít késznek (minden fájl újraolvasva,
 *     SHA-256 és sorszám egyezik, és a teljes évnél az adatbázis sorszáma is)
 *   - takarítani (a nagy táblák évét törölni az adatbázisból) csak teljes,
 *     ellenőrzött archívum után lehet, és csak ha az adatbázis még pontosan
 *     annyi sort tart, amennyi az archívumban van; magától soha nem fut
 *   - a visszatöltés ütközés nélkül beszúr (ON CONFLICT DO NOTHING), bármikor
 *     megismételhető, és semmit nem ír felül
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { dbContainer, dbParams, execArgs, pgEnv, psql, type Db } from "./backup.ts";
import { env } from "./env.ts";
import { HubError } from "./http.ts";
import type { Task } from "./tasks.ts";
import { openZipEntry, readZipEntries, ZipWriter, type ZipEntry } from "./zip.ts";

const TZ = "Europe/Budapest";

type TableSpec = { table: string; by: "ts" | "date" | "all"; col: string; monthly?: boolean; cleanup?: boolean };

/** A nagy (GPS- és mérési) táblák havonta, takaríthatók; a többi egyben, és mindig az adatbázisban marad. */
export const TABLES: TableSpec[] = [
  { table: "veh_ping", by: "ts", col: "ts", monthly: true, cleanup: true },
  { table: "stop_event", by: "ts", col: "ts", monthly: true, cleanup: true },
  { table: "segment_run", by: "ts", col: "ts", monthly: true, cleanup: true },
  { table: "advent_ping", by: "ts", col: "ts" },
  { table: "weather_hour", by: "ts", col: "hour" },
  { table: "trip_run", by: "date", col: "service_date" },
  { table: "incident", by: "date", col: "service_date" },
  { table: "cancelled_trip", by: "date", col: "service_date" },
  { table: "feed_health", by: "date", col: "service_date" },
  { table: "source_health", by: "date", col: "service_date" },
  { table: "service_day", by: "date", col: "service_date" },
  { table: "vehicle", by: "all", col: "vehicle_id" },
];

export type ManifestFile = { path: string; table: string | null; month: string | null; columns: string[]; rows: number; bytes: number; sha256: string };
export type Manifest = { format: 1; year: number; partial: boolean; createdAt: string; timezone: string; files: ManifestFile[] };

export type ArchiveMeta = {
  name: string;
  year: number;
  partial: boolean;
  createdAt: string;
  bytes: number;
  durationMs?: number;
  rows: Record<string, number>;
  verified?: { at: string; ok: boolean; error?: string };
  cleanedAt?: string;
  restoredAt?: string;
};

const NAME_RE = /^mvk-(\d{4})(?:-reszleges-[\dT-]{8,20})?\.zip$/;

function dir(): string {
  if (!existsSync(env.archiveDir)) mkdirSync(env.archiveDir, { recursive: true });
  return env.archiveDir;
}

export function archivePath(name: string): string {
  if (!NAME_RE.test(name)) throw new HubError(400, "érvénytelen archívumnév");
  const p = join(dir(), name);
  if (!existsSync(p)) throw new HubError(404, "nincs ilyen archívum");
  return p;
}

function readMeta(name: string): ArchiveMeta | null {
  try {
    return JSON.parse(readFileSync(join(dir(), `${name}.json`), "utf8")) as ArchiveMeta;
  } catch {
    return null;
  }
}

function writeMeta(meta: ArchiveMeta): void {
  writeFileSync(join(dir(), `${meta.name}.json`), JSON.stringify(meta, null, 2));
}

export function listArchives(): ArchiveMeta[] {
  if (!existsSync(env.archiveDir)) return [];
  return readdirSync(env.archiveDir)
    .filter((f) => NAME_RE.test(f))
    .map((f) => {
      const st = statSync(join(env.archiveDir, f));
      const year = Number(NAME_RE.exec(f)![1]);
      return { year, partial: f.includes("-reszleges-"), createdAt: st.mtime.toISOString(), rows: {}, ...readMeta(f), name: f, bytes: st.size };
    })
    .sort((a, b) => b.year - a.year || b.createdAt.localeCompare(a.createdAt));
}

export function deleteArchive(name: string): void {
  const meta = readMeta(name);
  if (meta?.cleanedAt && !meta.restoredAt) throw new HubError(409, "ennek az évnek a nagy táblái csak ebben az archívumban vannak meg  nem törölhető");
  const p = archivePath(name);
  rmSync(p);
  rmSync(`${p}.json`, { force: true });
}

// ── időhatárok ─────────────────────────────────────────────────────────

/** egy budapesti hónap eleje SQL-kifejezésként (a hónap 13 is lehet: a következő év január) */
const monthStart = (year: number, month: number) => `make_timestamptz(${year + Math.floor((month - 1) / 12)}, ${((month - 1) % 12) + 1}, 1, 0, 0, 0, '${TZ}')`;

function whereOf(t: TableSpec, year: number, month?: number): string {
  if (t.by === "all") return "true";
  if (t.by === "date") return `${t.col} >= make_date(${year}, 1, 1) AND ${t.col} < make_date(${year + 1}, 1, 1)`;
  const [from, to] = month ? [monthStart(year, month), monthStart(year, month + 1)] : [monthStart(year, 1), monthStart(year, 13)];
  return `${t.col} >= ${from} AND ${t.col} < ${to}`;
}

function budapestYearMonth(d = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit" }).formatToParts(d);
  return { year: Number(parts.find((p) => p.type === "year")?.value), month: Number(parts.find((p) => p.type === "month")?.value) };
}

// ── CSV-mérő: SHA-256, bájt és sor (a CSV idézőjelei között lévő sortörés nem új sor) ──

class CsvMeter extends Transform {
  readonly hash = createHash("sha256");
  bytes = 0;
  private lines = 0;
  private quoted = false;

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null, d?: Buffer) => void): void {
    this.hash.update(chunk);
    this.bytes += chunk.length;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (c === 0x22) this.quoted = !this.quoted;
      else if (c === 0x0a && !this.quoted) this.lines++;
    }
    cb(null, chunk);
  }

  /** adatsorok (a fejléc nélkül) */
  get rows(): number {
    return Math.max(0, this.lines - 1);
  }
}

// ── psql folyamok ──────────────────────────────────────────────────────

function psqlArgs(db: Db, extra: string[]): string[] {
  return ["psql", "-X", "-q", "-h", "127.0.0.1", "-U", db.user, "-d", db.name, "-v", "ON_ERROR_STOP=1", ...extra];
}

/** COPY … TO STDOUT CSV-ként; a `done` a psql kilépésekor teljesül (hibánál a stderr-rel). */
function copyOut(container: string, db: Db, query: string): { stream: Readable; done: Promise<void> } {
  const child = spawn("docker", execArgs(container, psqlArgs(db, ["-c", "SET TimeZone = 'UTC'", "-c", `COPY (${query}) TO STDOUT WITH (FORMAT csv, HEADER true)`])), { stdio: ["ignore", "pipe", "pipe"], env: pgEnv(db) });
  let err = "";
  child.stderr.on("data", (c: Buffer) => {
    err = (err + c.toString("utf8")).slice(-4000);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`psql COPY hiba (${code}): ${err.trim()}`))));
  });
  return { stream: child.stdout, done };
}

/** egy lekérdezés teljes kimenete (-At), memóriában: a menetrend-zip base64-ben ehhez kell */
function queryAll(container: string, db: Db, query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", execArgs(container, psqlArgs(db, ["-At", "-c", query])), { stdio: ["ignore", "pipe", "pipe"], env: pgEnv(db) });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out).toString("utf8")) : reject(new Error(`psql hiba (${code}): ${err.trim()}`))));
  });
}

const count = async (task: Task, container: string, db: Db, t: TableSpec, year: number) => Number(await psql(task, container, db, db.name, `SELECT count(*) FROM ${t.table} WHERE ${whereOf(t, year)}`, true));

async function columnsOf(task: Task, container: string, db: Db, table: string): Promise<string[]> {
  const out = await psql(task, container, db, db.name, `SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}'`, true);
  return out.trim().split(",").filter(Boolean);
}

// ── készítés ───────────────────────────────────────────────────────────

const README = (year: number, partial: boolean) => `MVK++ adatarchívum, ${year}${partial ? " (részleges: az év még nem zárult le)" : ""}

CSV-fájlok (UTF-8, vesszővel, fejléccel); minden időbélyeg UTC.
A GPS- és mérési táblák (veh_ping, stop_event, segment_run) havonta, budapesti hónapok szerint.
A többi a szolgálati nap (service_date) szerint egyben.
A gtfs mappában az évben használt menetrendek eredeti zip-je.
A manifest.json fájlonként a sorok számát és a SHA-256 ellenőrzőösszeget tartalmazza.
`;

export async function createArchive(task: Task, year: number): Promise<ArchiveMeta> {
  const now = budapestYearMonth();
  if (!Number.isInteger(year) || year < 2000 || year > now.year) throw new HubError(400, "érvénytelen év");
  const partial = year === now.year;
  const name = partial ? `mvk-${year}-reszleges-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 13)}.zip` : `mvk-${year}.zip`;
  if (!partial && existsSync(join(dir(), name))) throw new HubError(409, `${name} már megvan`);
  const db = dbParams();
  const container = await dbContainer();
  const file = join(dir(), name);
  const tmp = `${file}.part`;
  const t0 = Date.now();
  task.step(`archívum: ${name}`);

  const out = createWriteStream(tmp);
  const zip = new ZipWriter(out);
  const files: ManifestFile[] = [];
  const root = `mvk-${year}`;
  try {
    for (const t of TABLES) {
      const columns = await columnsOf(task, container, db, t.table);
      if (!columns.length) {
        task.log(`${t.table}: nincs ilyen tábla, kihagyva`);
        continue;
      }
      const lastMonth = partial ? now.month : 12;
      const parts = t.monthly ? Array.from({ length: lastMonth }, (_, i) => i + 1) : [undefined];
      for (const month of parts) {
        const where = whereOf(t, year, month);
        if (month && (await psql(task, container, db, db.name, `SELECT EXISTS (SELECT 1 FROM ${t.table} WHERE ${where})`, true)).trim() !== "t") continue;
        const mm = month ? `${year}-${String(month).padStart(2, "0")}` : null;
        const path = mm ? `${root}/${t.table}/${mm}.csv` : `${root}/${t.table}.csv`;
        const { stream, done } = copyOut(container, db, `SELECT ${columns.join(", ")} FROM ${t.table} WHERE ${where} ORDER BY ${t.col}`);
        const meter = new CsvMeter();
        await zip.add(path, stream.pipe(meter));
        await done;
        files.push({ path, table: t.table, month: mm, columns, rows: meter.rows, bytes: meter.bytes, sha256: meter.hash.digest("hex") });
        task.log(`${path}: ${meter.rows.toLocaleString("hu-HU")} sor, ${(meter.bytes / 1048576).toFixed(1)} MB`);
      }
    }

    const feedIds = (await queryAll(container, db, `SELECT DISTINCT f FROM service_day, unnest(array[feed_id, regional_feed_id]) AS f WHERE f IS NOT NULL AND ${whereOf({ table: "service_day", by: "date", col: "service_date" }, year)} ORDER BY 1`))
      .split("\n")
      .filter(Boolean)
      .map(Number);
    if (feedIds.length) {
      const meta = new CsvMeter();
      const { stream, done } = copyOut(container, db, `SELECT id, version, sha256, source, fetched_at, start_date, end_date, first_service, last_service, n_stops, n_routes, n_trips, n_stop_times, status FROM gtfs_feed WHERE id IN (${feedIds.join(",")}) ORDER BY id`);
      await zip.add(`${root}/gtfs/feeds.csv`, stream.pipe(meta));
      await done;
      files.push({ path: `${root}/gtfs/feeds.csv`, table: null, month: null, columns: [], rows: meta.rows, bytes: meta.bytes, sha256: meta.hash.digest("hex") });
      for (const id of feedIds) {
        const b64 = (await queryAll(container, db, `SELECT encode(zip, 'base64') FROM gtfs_feed WHERE id = ${id} AND zip IS NOT NULL`)).replace(/\s+/g, "");
        if (!b64) continue;
        const buf = Buffer.from(b64, "base64");
        const path = `${root}/gtfs/feed-${id}.zip`;
        await zip.add(path, buf);
        files.push({ path, table: null, month: null, columns: [], rows: 0, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
      }
      task.log(`menetrendek: ${feedIds.length} db`);
    }

    const manifest: Manifest = { format: 1, year, partial, createdAt: new Date().toISOString(), timezone: "UTC", files };
    await zip.add(`${root}/README.txt`, Buffer.from(README(year, partial)));
    await zip.add(`${root}/manifest.json`, Buffer.from(JSON.stringify(manifest, null, 2)));
    await zip.finish();
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    renameSync(tmp, file);
  } catch (e) {
    out.destroy();
    rmSync(tmp, { force: true });
    throw e;
  }

  const rows: Record<string, number> = {};
  for (const f of files) if (f.table) rows[f.table] = (rows[f.table] ?? 0) + f.rows;
  const meta: ArchiveMeta = { name, year, partial, createdAt: new Date().toISOString(), bytes: statSync(file).size, durationMs: Date.now() - t0, rows };
  writeMeta(meta);
  task.log(`kész: ${(meta.bytes / 1048576).toFixed(1)} MB, ${Math.round((Date.now() - t0) / 1000)} mp`);
  await verifyArchive(task, name);
  return readMeta(name) ?? meta;
}

// ── ellenőrzés ─────────────────────────────────────────────────────────

async function readManifest(file: string, entries: ZipEntry[]): Promise<Manifest> {
  const e = entries.find((x) => x.name.endsWith("/manifest.json"));
  if (!e) throw new Error("az archívumban nincs manifest.json");
  const parts: Buffer[] = [];
  for await (const c of openZipEntry(file, e)) parts.push(c as Buffer);
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as Manifest;
}

/**
 * Minden fájl újraolvasása: SHA-256 és sorszám a manifest szerint. A teljes
 * évnél, amíg az adatbázisban is megvan, a sorszámnak ott is egyeznie kell.
 */
export async function verifyArchive(task: Task, name: string): Promise<void> {
  const file = archivePath(name);
  const meta = readMeta(name);
  task.step(`ellenőrzés: ${name}`);
  try {
    const entries = await readZipEntries(file);
    const manifest = await readManifest(file, entries);
    const byName = new Map(entries.map((e) => [e.name, e]));
    for (const f of manifest.files) {
      const e = byName.get(f.path);
      if (!e) throw new Error(`hiányzik: ${f.path}`);
      const meter = new CsvMeter();
      await pipeline(openZipEntry(file, e), meter, async function* (src) {
        for await (const _ of src);
      });
      const sha = meter.hash.digest("hex");
      if (sha !== f.sha256) throw new Error(`eltérő SHA-256: ${f.path}`);
      if (f.table && meter.rows !== f.rows) throw new Error(`eltérő sorszám: ${f.path} (${meter.rows} ≠ ${f.rows})`);
    }
    task.log(`${manifest.files.length} fájl rendben (SHA-256 és sorszám)`);
    if (!manifest.partial && !meta?.cleanedAt) {
      const db = dbParams();
      const container = await dbContainer();
      for (const t of TABLES.filter((x) => x.cleanup)) {
        const inZip = manifest.files.filter((f) => f.table === t.table).reduce((a, f) => a + f.rows, 0);
        const inDb = await count(task, container, db, t, manifest.year);
        if (inDb !== inZip) throw new Error(`${t.table}: az adatbázisban ${inDb} sor van, az archívumban ${inZip}`);
      }
      task.log("az adatbázisban ugyanennyi GPS-, megálló- és szakaszsor van");
    }
    if (meta) writeMeta({ ...meta, verified: { at: new Date().toISOString(), ok: true } });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (meta) writeMeta({ ...meta, verified: { at: new Date().toISOString(), ok: false, error } });
    throw e;
  }
}

// ── takarítás ──────────────────────────────────────────────────────────

/**
 * A nagy táblák (GPS, megállóérkezés, szakaszidő) adott évének törlése az
 * adatbázisból. Csak teljes, most újraellenőrzött archívum után, és csak ha az
 * adatbázis pontosan annyi sort tart, amennyi az archívumban van. Az összesített
 * táblák (órás késések, napi szakaszidők) és a menetek megmaradnak.
 */
export async function cleanupYear(task: Task, name: string): Promise<void> {
  const meta = readMeta(name);
  if (!meta || meta.partial) throw new HubError(400, "takarítani csak teljes év archívuma után lehet");
  if (meta.cleanedAt && !meta.restoredAt) throw new HubError(409, "ez az év már ki van takarítva");
  await verifyArchive(task, name);
  const db = dbParams();
  const container = await dbContainer();
  for (const t of TABLES.filter((x) => x.cleanup)) {
    const [from, to] = [monthStart(meta.year, 1), monthStart(meta.year, 13)];
    task.step(`${t.table}: ${meta.year} törlése az adatbázisból`);
    await psql(task, container, db, db.name, `SELECT count(*) FROM drop_chunks('${t.table}', newer_than => ${from}, older_than => ${to})`, true);
    // a határon átnyúló darabokban maradt sorok (a hetes darabok nem az év határán kezdődnek)
    await psql(task, container, db, db.name, `DELETE FROM ${t.table} WHERE ${whereOf(t, meta.year)}`, true);
    const left = await count(task, container, db, t, meta.year);
    if (left !== 0) throw new Error(`${t.table}: ${left} sor maradt`);
    task.log(`${t.table}: ${(meta.rows[t.table] ?? 0).toLocaleString("hu-HU")} sor most csak az archívumban`);
  }
  writeMeta({ ...(readMeta(name) ?? meta), cleanedAt: new Date().toISOString(), restoredAt: undefined });
}

// ── visszatöltés ───────────────────────────────────────────────────────

/** Az archívum minden táblájának visszaírása; a már meglévő sorokat kihagyja. */
export async function restoreArchive(task: Task, name: string): Promise<void> {
  const file = archivePath(name);
  await verifyArchive(task, name);
  const entries = await readZipEntries(file);
  const manifest = await readManifest(file, entries);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const db = dbParams();
  const container = await dbContainer();
  for (const f of manifest.files) {
    if (!f.table || !f.columns.length) continue;
    const cols = f.columns.join(", ");
    const head = Buffer.from(
      `SET TimeZone = 'UTC';\nBEGIN;\nCREATE TEMP TABLE _restore (LIKE ${f.table} INCLUDING DEFAULTS) ON COMMIT DROP;\nCOPY _restore (${cols}) FROM STDIN WITH (FORMAT csv, HEADER true);\n`,
    );
    const tail = Buffer.from(`\\.\nINSERT INTO ${f.table} (${cols}) SELECT ${cols} FROM _restore ON CONFLICT DO NOTHING;\nCOMMIT;\n`);
    const entry = openZipEntry(file, byName.get(f.path)!);
    const input = Readable.from(
      (async function* () {
        yield head;
        yield* entry;
        yield tail;
      })(),
    );
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn("docker", execArgs(container, ["psql", "-X", "-h", "127.0.0.1", "-U", db.user, "-d", db.name, "-v", "ON_ERROR_STOP=1", "-f", "-"], true), { stdio: ["pipe", "pipe", "pipe"], env: pgEnv(db) });
      let text = "";
      child.stdout.on("data", (c: Buffer) => (text += c.toString("utf8")));
      child.stderr.on("data", (c: Buffer) => (text += c.toString("utf8")));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(text) : reject(new Error(`${f.path}: ${text.trim().slice(-2000)}`))));
      pipeline(input, child.stdin).catch((e: unknown) => {
        child.kill();
        reject(e);
      });
    });
    const inserted = Number(/INSERT 0 (\d+)/.exec(out)?.[1] ?? 0);
    task.log(`${f.path}: ${inserted.toLocaleString("hu-HU")} új sor (${(f.rows - inserted).toLocaleString("hu-HU")} már megvolt)`);
  }
  const meta = readMeta(name);
  if (meta) writeMeta({ ...meta, restoredAt: new Date().toISOString() });
}

/** Az előző év teljes archívuma, ha még nincs (január 2-től, az ütemezőből). */
export function archiveDue(): number | null {
  const now = budapestYearMonth();
  const day = Number(new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, day: "2-digit" }).format(new Date()));
  if (now.month !== 1 || day < 2) return null;
  const year = now.year - 1;
  return listArchives().some((a) => a.year === year && !a.partial) ? null : year;
}
