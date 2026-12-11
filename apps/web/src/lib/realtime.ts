/**
 * Valós idejű kapcsolat a szerverrel (WebSocket).
 *
 * Egyetlen megosztott kapcsolat az egész appnak; a komponensek témákra
 * iratkoznak fel (`vehicles`, `stop:SP85`, `trip:…`, `runs:20261029`, `sync`).
 * A szerver küldi az adatot, amint változik  nincs pollozás. Ha a kapcsolat
 * megszakad, növekvő várakozással újracsatlakozik és visszaállítja a
 * feliratkozásokat; amíg nincs kapcsolat, a hookok pollozó tartalékra váltanak.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type Msg = { t: string; [k: string]: unknown };
type Listener = (m: Msg) => void;

function wsUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_WS_URL;
  if (explicit) return explicit;
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/ws`;
}

let serverOffsetS = 0;
/** nő, valahányszor a szerver órája megérkezik (kapcsolódáskor) */
let clockVersion = 0;

/** A szerver órája most (unix mp)  a kapcsolódáskor kapott „hello” alapján. */
export function serverNow(): number {
  return Date.now() / 1000 + serverOffsetS;
}

function gunzipText(buf: ArrayBuffer): Promise<string> {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<Listener>>();
  /** témánként az utolsó teljes állapot (`data`): egy később csatlakozó komponens azonnal megkapja */
  private lastState = new Map<string, Msg>();
  private globalListeners = new Set<Listener>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private statusListeners = new Set<() => void>();
  private auth: { token: string; deviceId: string } | null = null;
  /** az utolsó szerverüzenet ideje (ms)  ébredéskor ebből látjuk, él-e még a kapcsolat */
  private lastMsgAt = 0;
  connected = false;

  private ensure() {
    if (typeof window === "undefined") return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    if (this.timer) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      this.schedule();
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    let inbox: Promise<void> = Promise.resolve();
    ws.onopen = () => {
      this.retry = 0;
      this.setConnected(true);
      // A nagy üzeneteket a szerver egyszer tömöríti (gzip, bináris keret), és úgy küldi mindenkinek.
      if (typeof DecompressionStream !== "undefined") ws.send(JSON.stringify({ t: "caps", gz: true }));
      if (this.auth) ws.send(JSON.stringify({ t: "auth", token: this.auth.token, deviceId: this.auth.deviceId }));
      const topics = [...this.listeners.keys()];
      if (topics.length) ws.send(JSON.stringify({ t: "sub", topics }));
    };
    ws.onmessage = (e) => {
      this.lastMsgAt = Date.now();
      // a kibontás azonnal indul, a feldolgozás az érkezés sorrendjében marad
      const text = typeof e.data === "string" ? Promise.resolve(e.data) : gunzipText(e.data as ArrayBuffer);
      inbox = inbox.then(() => text).then((t) => this.dispatch(t), () => {});
    };
    ws.onclose = () => {
      // Egy már lecserélt (újraélesztett) kapcsolat késve érkező lezárása ne bontsa az élőt.
      if (this.ws !== ws) return;
      this.setConnected(false);
      this.ws = null;
      if (this.listeners.size || this.globalListeners.size) this.schedule();
    };
    ws.onerror = () => ws.close();
  }

  private dispatch(raw: string) {
    let m: Msg;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    // A szerver órája (pl. egy visszajátszott napon a kliensétől eltér): a „hello”-ból.
    if (m.t === "hello" && typeof m.now === "number") {
      serverOffsetS = m.now - Date.now() / 1000;
      clockVersion++;
      for (const l of this.statusListeners) l();
    }
    for (const l of this.globalListeners) l(m);
    const topic = topicOf(m);
    if (!topic) return;
    if ("data" in m) this.lastState.set(topic, m);
    for (const l of this.listeners.get(topic) ?? []) l(m);
  }

  private schedule() {
    if (this.timer) return;
    const delay = Math.min(15_000, 500 * 2 ** this.retry++) + Math.random() * 400;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ensure();
    }, delay);
  }

  private setConnected(v: boolean) {
    if (this.connected === v) return;
    this.connected = v;
    for (const l of this.statusListeners) l();
  }

  subscribe(topic: string, l: Listener): () => void {
    let set = this.listeners.get(topic);
    const fresh = !set;
    if (!set) this.listeners.set(topic, (set = new Set()));
    set.add(l);
    this.ensure();
    if (fresh && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "sub", topics: [topic] }));
    const last = fresh ? undefined : this.lastState.get(topic);
    if (last) queueMicrotask(() => set.has(l) && l(last));
    return () => {
      const s = this.listeners.get(topic);
      if (!s) return;
      s.delete(l);
      if (!s.size) {
        this.listeners.delete(topic);
        this.lastState.delete(topic);
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "unsub", topics: [topic] }));
      }
    };
  }

  onAny(l: Listener): () => void {
    this.globalListeners.add(l);
    this.ensure();
    return () => this.globalListeners.delete(l);
  }

  /** Bejelentkezett felhasználó: a szerver a többi eszközön mentett változásokról szól. */
  authenticate(token: string | null, deviceId: string) {
    this.auth = token ? { token, deviceId } : null;
    if (token && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "auth", token, deviceId }));
  }

  onStatus(l: () => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  /** Visszatéréskor (háttérből előtérbe) azonnal újracsatlakozunk. */
  wake() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.retry = 0;
    // Alvás vagy hálózatváltás után a böngésző még „nyitottnak” mutathat egy rég halott kapcsolatot:
    // megpingeljük, és ha nem jön válasz, bontjuk (az újracsatlakozás teljes állapotot hoz).
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const sentAt = Date.now();
      try {
        ws.send(JSON.stringify({ t: "ping" }));
      } catch {
        /* a bontás alább */
      }
      setTimeout(() => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN && this.lastMsgAt < sentAt) ws.close();
      }, WAKE_PROBE_MS);
      return;
    }
    this.ensure();
  }
}

/** ébredéskor ennyi időn belül várunk választ a pingre (ms) */
const WAKE_PROBE_MS = 3000;

function topicOf(m: Msg): string | null {
  // A szerver a témát is küldi (a módos témáknál, pl. `vehicles@tram,bus,rail`, ez dönt).
  if (typeof m.topic === "string") return m.topic;
  switch (m.t) {
    case "vehicles":
      return "vehicles";
    case "stop":
      return `stop:${m.id as string}`;
    case "trip":
      return `trip:${m.id as string}`;
    case "runs":
      return `runs:${m.date as string}`;
    case "sync":
      return "sync";
    case "parking":
      return "parking";
    default:
      return null;
  }
}

export const realtime = new RealtimeClient();

if (typeof window !== "undefined") {
  const wake = () => document.visibilityState === "visible" && realtime.wake();
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", () => realtime.wake());
  window.addEventListener("pageshow", (e) => (e as PageTransitionEvent).persisted && realtime.wake());
}

/**
 * Megérkezett-e (újra) a szerver órája: a „mai nap” ehhez igazodhat  az első
 * rendereléskor még csak a készülék órája ismert.
 */
export function useServerClockVersion(): number {
  return useSyncExternalStore(
    (cb) => realtime.onStatus(cb),
    () => clockVersion,
    () => 0,
  );
}

/** Él-e a valós idejű kapcsolat. */
export function useRealtimeConnected(): boolean {
  return useSyncExternalStore(
    (cb) => realtime.onStatus(cb),
    () => realtime.connected,
    () => false,
  );
}

/**
 * Feliratkozás egy témára. A `handler` minden üzenetre lefut; a legfrissebb
 * függvényt használja (nem kell useCallback).
 */
export function useTopic(topic: string | null, handler: (m: Msg) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!topic) return;
    return realtime.subscribe(topic, (m) => ref.current(m));
  }, [topic]);
}

/**
 * Pollozó tartalék: csak akkor fut, ha nincs élő WebSocket-kapcsolat.
 * Így a felület akkor sem áll le, ha egy hálózat (pl. céges proxy) blokkolja a WS-t.
 */
export function useFallbackPoll(fn: () => void, ms: number, enabled = true) {
  const connected = useRealtimeConnected();
  const ref = useRef(fn);
  ref.current = fn;
  const [grace, setGrace] = useState(true);
  useEffect(() => {
    // Az első pár másodpercben megvárjuk, hogy felépül-e a kapcsolat.
    const t = setTimeout(() => setGrace(false), 2500);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!enabled || connected || grace) return;
    ref.current();
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
  }, [connected, enabled, grace, ms]);
}
