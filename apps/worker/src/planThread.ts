/**
 * A tervező szál kezelése a fő szál felől. Ha a szál hibázik vagy túl lassú,
 * a hívó a fő szálon számol tovább: a tervezés sosem áll le a szál miatt.
 */
import { Worker } from "node:worker_threads";
import { log } from "./log.ts";
import type { Journey, JourneyQuery, Net, NetBase } from "./planCore.ts";
import type { PlanReply, PlanRequest } from "./planWorker.ts";

const TIMEOUT_MS = 20_000;

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (r: PlanReply) => void; timer: NodeJS.Timeout }>();

function drop(reason: string) {
  const w = worker;
  worker = null;
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.resolve({ id, ok: false, error: reason });
  }
  pending.clear();
  if (w) void w.terminate();
}

function thread(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./planWorker.ts", import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
  w.unref();
  w.on("message", (r: PlanReply) => {
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    clearTimeout(p.timer);
    p.resolve(r);
  });
  w.on("error", (e) => {
    log.warn("planner", `a tervező szál hibája: ${e.message}`);
    if (worker === w) drop(e.message);
  });
  w.on("exit", () => {
    if (worker === w) drop("a tervező szál kilépett");
  });
  worker = w;
  return w;
}

type Body<T extends PlanRequest["t"]> = Omit<Extract<PlanRequest, { t: T }>, "id">;

function ask<T extends PlanRequest["t"]>(msg: Body<T>): Promise<PlanReply> {
  const w = thread();
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      log.warn("planner", `a tervező szál nem válaszolt ${TIMEOUT_MS / 1000} mp alatt: újraindul`);
      drop("időtúllépés");
      resolve({ id, ok: false, error: "időtúllépés" });
    }, TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    w.postMessage({ ...msg, id });
  });
}

/** a hálózat összekötése a szálban (ott meg is marad a kereséshez); null: számold a fő szálon */
export async function linkInThread(key: string, base: NetBase): Promise<Pick<Net, "stopPatterns" | "foot"> | null> {
  const r = await ask<"link">({ t: "link", key, base });
  if (r.ok) return r.value as Pick<Net, "stopPatterns" | "foot">;
  log.warn("planner", `hálózat a fő szálon: ${r.error ?? "ismeretlen hiba"}`);
  return null;
}

/** a keresés a szálban; null: számold a fő szálon */
export async function journeysInThread(key: string, net: Net, q: JourneyQuery): Promise<Journey[] | null> {
  let r = await ask<"plan">({ t: "plan", key, q });
  // a szál újraindult vagy már kidobta ezt a napot: a hálózattal együtt még egyszer
  if (!r.ok && r.missing) r = await ask<"plan">({ t: "plan", key, q, net: { ...net, day: null } });
  if (r.ok) return r.value as Journey[];
  log.warn("planner", `keresés a fő szálon: ${r.error ?? "ismeretlen hiba"}`);
  return null;
}
