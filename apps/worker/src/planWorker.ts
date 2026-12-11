/** A tervező szál: a hálózat összekötése és a RAPTOR-keresés itt fut, a motor szála közben szabad. */
import { parentPort } from "node:worker_threads";
import { journeys, linkNet, type JourneyQuery, type Net, type NetBase } from "./planCore.ts";

export type PlanRequest =
  | { id: number; t: "link"; key: string; base: NetBase }
  | { id: number; t: "plan"; key: string; q: JourneyQuery; net?: Net };
export type PlanReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; missing?: true; error?: string };

/** ugyanannyi hálózat, mint a fő szál gyorsítótárában */
const nets = new Map<string, Net>();
const keep = (key: string, net: Net) => {
  nets.delete(key);
  nets.set(key, net);
  if (nets.size > 4) nets.delete(nets.keys().next().value!);
};

parentPort!.on("message", (m: PlanRequest) => {
  try {
    if (m.t === "link") {
      const link = linkNet(m.base);
      keep(m.key, { ...m.base, ...link });
      parentPort!.postMessage({ id: m.id, ok: true, value: link } satisfies PlanReply);
      return;
    }
    if (m.net) keep(m.key, m.net);
    const net = nets.get(m.key);
    if (!net) {
      parentPort!.postMessage({ id: m.id, ok: false, missing: true } satisfies PlanReply);
      return;
    }
    parentPort!.postMessage({ id: m.id, ok: true, value: journeys(net, m.q) } satisfies PlanReply);
  } catch (e) {
    parentPort!.postMessage({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies PlanReply);
  }
});
