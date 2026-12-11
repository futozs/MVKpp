/**
 * Kétszintű gyorsítótár: a folyamat memóriája (L1) + Redis (L2, pl. Upstash).
 *
 * `REDIS_URL` (redis:// vagy rediss://) megadásával a web és a worker közös,
 * újraindítást túlélő gyorsítótárat kap; nélküle minden a memóriában marad.
 * A Redis kiesése sosem hiba: ilyenkor egyszerűen újraszámolunk.
 *
 * Egyidejű kérések ugyanarra a kulcsra egyetlen számítást várnak meg
 * (single-flight), a nagy értékek gzip-pel tömörítve kerülnek a Redisbe.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { Redis } from "ioredis";

const PREFIX = "mvk:v3:";
/** Redis mellett a memória csak rövid ideig tart  a közös forrás a Redis. */
const L1_MAX_TTL_S = 15;
const L1_MAX_ENTRIES = 2000;
const COMPRESS_FROM_BYTES = 2048;
/** ennél nagyobb (tömörített) értéket nem küldünk a Redisbe (Upstash-kérésméret) */
const MAX_REDIS_BYTES = 4 * 1024 * 1024;
const ERROR_LOG_INTERVAL_MS = 60_000;

const RAW = 0;
const GZIP = 1;

export function encodeValue(value: unknown): Buffer | null {
  const json = JSON.stringify(value);
  if (json === undefined) return null;
  const raw = Buffer.from(json);
  if (raw.length < COMPRESS_FROM_BYTES) return Buffer.concat([Buffer.from([RAW]), raw]);
  return Buffer.concat([Buffer.from([GZIP]), gzipSync(raw, { level: 4 })]);
}

export function decodeValue(buf: Buffer): unknown {
  const body = buf.subarray(1);
  return JSON.parse((buf[0] === GZIP ? gunzipSync(body) : body).toString("utf8"));
}

/**
 * `fresh`/`staleExp` csak a stale-while-revalidate kulcsoknál: eddig friss az érték, és
 * eddig adható még vissza lejártan (miközben a háttérben újraszámolódik).
 */
type Entry = { exp: number; value: Promise<unknown>; fresh?: number; staleExp?: number; settled?: boolean };
/** a stale-while-revalidate érték a Redisben: meddig friss (ms) és maga az érték */
type Envelope = { t: number; v: unknown };
const SWR_PREFIX = "swr:";

export type CacheStatus = {
  backend: "redis" | "memory";
  redis: string;
  memoryEntries: number;
  hits: number;
  staleHits: number;
  redisHits: number;
  misses: number;
  errors: number;
  skippedLarge: number;
};

export class TieredCache {
  private readonly l1 = new Map<string, Entry>();
  private readonly redis: Redis | null;
  private readonly stats = { hits: 0, staleHits: 0, redisHits: 0, misses: 0, errors: 0, skippedLarge: 0 };
  /** a háttérben épp újraszámolt stale-while-revalidate kulcsok */
  private readonly refreshing = new Set<string>();
  private lastErrorLog = 0;

  constructor(url: string | null) {
    this.redis = url ? this.connect(url) : null;
  }

  private connect(url: string): Redis {
    const r = new Redis(url, {
      // Nem kapcsolódva a parancsok azonnal hibát adnak (nem várakoznak) → újraszámolás.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 5000,
      commandTimeout: 1000,
      retryStrategy: (n) => Math.min(n * 500, 10_000),
    });
    r.on("error", (e) => this.fail(e));
    return r;
  }

  private fail(e: unknown) {
    this.stats.errors++;
    const now = Date.now();
    if (now - this.lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLog = now;
    // A kapcsolati szöveget (benne a jelszóval) sosem írjuk ki.
    console.warn(`[cache] Redis nem elérhető, memóriából dolgozunk: ${e instanceof Error ? e.message : String(e)}`);
  }

  private ready(): Redis | null {
    return this.redis?.status === "ready" ? this.redis : null;
  }

  /**
   * Érték a kulcson; ha nincs (vagy lejárt), `fn` kiszámolja és `ttlS` másodpercig eltesszük.
   * `staleS` > 0: a lejárt érték még ennyi ideig azonnal visszajön, és a háttérben számolódik
   * újra (stale-while-revalidate)  így a drága lekérdezést sosem egy látogató várja meg.
   */
  cached<T>(key: string, ttlS: number, fn: () => Promise<T>, staleS = 0): Promise<T> {
    const now = Date.now();
    const hit = this.l1.get(key);
    if (hit && hit.exp > now) {
      this.stats.hits++;
      return hit.value as Promise<T>;
    }
    if (staleS > 0) {
      if (hit?.settled && (hit.fresh ?? 0) <= now && (hit.staleExp ?? 0) > now) {
        this.stats.staleHits++;
        this.revalidate(key, ttlS, staleS, fn);
        return hit.value as Promise<T>;
      }
      return this.loadSwr(key, ttlS, staleS, fn) as Promise<T>;
    }
    const l1Ttl = this.redis ? Math.min(ttlS, L1_MAX_TTL_S) : ttlS;
    const value = this.load(key, ttlS, fn);
    this.l1.set(key, { exp: now + l1Ttl * 1000, value });
    value.catch(() => {
      if (this.l1.get(key)?.value === value) this.l1.delete(key);
    });
    if (this.l1.size > L1_MAX_ENTRIES) this.prune(now);
    return value;
  }

  /**
   * Napokra bontott gyorsítótár: minden nap külön kulcs (`prefix:nap`), a
   * hiányzó napok egyetlen `fetch` hívással jönnek, és napra bontva mentődnek.
   * Így egy hosszabb időszak lekérése a már ismert napokat nem számolja újra.
   */
  async cachedDays<R>(prefix: string, days: readonly string[], ttlS: (day: string) => number, fetch: (missing: string[]) => Promise<Map<string, R[]>>): Promise<Map<string, R[]>> {
    const out = new Map<string, R[]>();
    const missing: string[] = [];
    const now = Date.now();
    await Promise.all(
      days.map(async (d) => {
        const key = `${prefix}:${d}`;
        const hit = this.l1.get(key);
        if (hit && hit.exp > now) {
          this.stats.hits++;
          out.set(d, (await hit.value) as R[]);
          return;
        }
        const v = await this.get(key);
        if (v !== undefined) {
          this.stats.redisHits++;
          out.set(d, v as R[]);
          this.l1.set(key, { exp: now + Math.min(ttlS(d), L1_MAX_TTL_S) * 1000, value: Promise.resolve(v) });
        } else missing.push(d);
      }),
    );
    if (missing.length) {
      this.stats.misses += missing.length;
      const got = await fetch(missing.sort());
      for (const d of missing) {
        const rows = got.get(d) ?? [];
        out.set(d, rows);
        const key = `${prefix}:${d}`;
        this.l1.set(key, { exp: now + Math.min(ttlS(d), this.redis ? L1_MAX_TTL_S : ttlS(d)) * 1000, value: Promise.resolve(rows) });
        void this.set(key, rows, ttlS(d));
      }
      if (this.l1.size > L1_MAX_ENTRIES) this.prune(now);
    }
    return out;
  }

  private l1TtlMs(ttlS: number): number {
    return (this.redis ? Math.min(ttlS, L1_MAX_TTL_S) : ttlS) * 1000;
  }

  private loadSwr(key: string, ttlS: number, staleS: number, fn: () => Promise<unknown>): Promise<unknown> {
    const now = Date.now();
    const entry: Entry = { exp: now + this.l1TtlMs(ttlS), value: Promise.resolve(undefined), settled: false };
    entry.value = (async () => {
      const env = await this.getEnvelope(key);
      if (env) {
        this.stats.redisHits++;
        entry.fresh = env.t;
        entry.staleExp = env.t + staleS * 1000;
        if (env.t <= Date.now()) {
          this.stats.staleHits++;
          this.revalidate(key, ttlS, staleS, fn);
        }
        return env.v;
      }
      this.stats.misses++;
      const v = await fn();
      entry.fresh = Date.now() + ttlS * 1000;
      entry.staleExp = entry.fresh + staleS * 1000;
      void this.setEnvelope(key, { t: entry.fresh, v }, ttlS + staleS);
      return v;
    })();
    entry.value.then(
      () => (entry.settled = true),
      () => {
        if (this.l1.get(key) === entry) this.l1.delete(key);
      },
    );
    this.l1.set(key, entry);
    if (this.l1.size > L1_MAX_ENTRIES) this.prune(now);
    return entry.value;
  }

  /** Háttér-újraszámolás kulcsonként egyszerre egy; hibánál a régi érték marad, a következő kérés újrapróbál. */
  private revalidate(key: string, ttlS: number, staleS: number, fn: () => Promise<unknown>) {
    if (this.refreshing.has(key)) return;
    this.refreshing.add(key);
    fn()
      .then((v) => {
        const now = Date.now();
        const fresh = now + ttlS * 1000;
        this.l1.set(key, { exp: now + this.l1TtlMs(ttlS), value: Promise.resolve(v), fresh, staleExp: fresh + staleS * 1000, settled: true });
        return this.setEnvelope(key, { t: fresh, v }, ttlS + staleS);
      })
      .catch((e: unknown) => console.warn(`[cache] háttér-újraszámolás sikertelen (${key}): ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => this.refreshing.delete(key));
  }

  private async getEnvelope(key: string): Promise<Envelope | undefined> {
    const v = await this.get(SWR_PREFIX + key);
    if (typeof v !== "object" || v === null || !("t" in v) || !("v" in v) || typeof v.t !== "number") return undefined;
    return { t: v.t, v: v.v };
  }

  private setEnvelope(key: string, env: Envelope, ttlS: number): Promise<void> {
    return this.set(SWR_PREFIX + key, env, ttlS);
  }

  private async load<T>(key: string, ttlS: number, fn: () => Promise<T>): Promise<T> {
    const fromRedis = await this.get(key);
    if (fromRedis !== undefined) {
      this.stats.redisHits++;
      return fromRedis as T;
    }
    this.stats.misses++;
    const v = await fn();
    void this.set(key, v, ttlS);
    return v;
  }

  private async get(key: string): Promise<unknown> {
    const r = this.ready();
    if (!r) return undefined;
    try {
      const buf = await r.getBuffer(PREFIX + key);
      return buf ? decodeValue(buf) : undefined;
    } catch (e) {
      this.fail(e);
      return undefined;
    }
  }

  private async set(key: string, value: unknown, ttlS: number): Promise<void> {
    const r = this.ready();
    if (!r) return;
    try {
      const buf = encodeValue(value);
      if (!buf) return;
      if (buf.length > MAX_REDIS_BYTES) {
        this.stats.skippedLarge++;
        return;
      }
      await r.set(PREFIX + key, buf, "EX", Math.max(1, Math.round(ttlS)));
    } catch (e) {
      this.fail(e);
    }
  }

  private prune(now: number) {
    for (const [k, x] of this.l1) if (x.exp <= now) this.l1.delete(k);
    // Ha még mindig sok: a legrégebben betett elemek mennek.
    for (const k of this.l1.keys()) {
      if (this.l1.size <= L1_MAX_ENTRIES * 0.8) break;
      this.l1.delete(k);
    }
  }

  status(): CacheStatus {
    return {
      backend: this.redis ? "redis" : "memory",
      redis: this.redis?.status ?? "off",
      memoryEntries: this.l1.size,
      ...this.stats,
    };
  }

  async close(): Promise<void> {
    if (this.redis) await this.redis.quit().catch(() => this.redis?.disconnect());
  }
}

// Egy folyamatban egy példány  a Next fejlesztői újratöltései se nyissanak új kapcsolatot.
const holder = globalThis as { __mvkCache?: TieredCache };

export function sharedCache(): TieredCache {
  return (holder.__mvkCache ??= new TieredCache(process.env.REDIS_URL?.trim() || null));
}

export const cached = <T>(key: string, ttlS: number, fn: () => Promise<T>, staleS = 0): Promise<T> => sharedCache().cached(key, ttlS, fn, staleS);
export const cachedDays = <R>(prefix: string, days: readonly string[], ttlS: (day: string) => number, fetch: (missing: string[]) => Promise<Map<string, R[]>>) =>
  sharedCache().cachedDays(prefix, days, ttlS, fetch);
export const cacheStatus = (): CacheStatus => sharedCache().status();
export const closeCache = (): Promise<void> => holder.__mvkCache?.close() ?? Promise.resolve();
