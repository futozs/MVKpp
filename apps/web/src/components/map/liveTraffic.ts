import { useEffect, useState } from "react";
import { API_BASE } from "@/lib/apiBase";
import { serverNow, useFallbackPoll, useTopic } from "@/lib/realtime";
import { escapeHtml } from "./vehicleIcon";
import { trafficColor } from "./trafficColor";

/** a forgalom-réteg frissítése WebSocket nélkül (ms) */
const TRAFFIC_POLL_MS = 30_000;

export type TrafficSegment = { fromId: string; toId: string; from: string; to: string; routes: string[]; path: [number, number][]; ratio: number; excessS: number; n: number; stuck: number; level: number; lastTs: number };

/** Élő forgalom: a most torlódott szakaszok (a szerver küldi, ha változik); kikapcsolva üres. */
export function useLiveTraffic(enabled: boolean): TrafficSegment[] {
  const [segments, setSegments] = useState<TrafficSegment[]>([]);
  useEffect(() => setSegments([]), [enabled]);
  useTopic(enabled ? "traffic" : null, (m) => setSegments((m.data as { segments: TrafficSegment[] }).segments));
  useFallbackPoll(
    () =>
      fetch(`${API_BASE}/engine/traffic/live`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<{ segments: TrafficSegment[] }>) : null))
        .then((d) => d && setSegments(d.segments))
        .catch(() => {
          /* a következő kör újrapróbálja */
        }),
    TRAFFIC_POLL_MS,
    enabled,
  );
  return enabled ? segments : [];
}

/** A lassító buborékja: mennyire lassú, és miből tudjuk. */
export function trafficPopupHtml(seg: TrafficSegment): string {
  const mins = Math.floor(seg.excessS / 60);
  const secs = String(seg.excessS % 60).padStart(2, "0");
  const ago = Math.max(0, Math.round((serverNow() - seg.lastTs) / 60));
  const evidence = [seg.n ? `${seg.n} átért busz` : "", seg.stuck ? `${seg.stuck} most bent ragadt` : ""].filter(Boolean).join(", ");
  const level = seg.level >= 0.75 ? "Erős lassító" : seg.level >= 0.4 ? "Lassító" : "Enyhe lassító";
  return `
    <div style="min-width:200px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <span style="width:10px;height:10px;border-radius:999px;background:${trafficColor(seg.level)}"></span>
        <strong style="font-size:13px">${level}</strong>
      </div>
      <div style="font-size:12.5px;font-weight:600">${escapeHtml(seg.from)} → ${escapeHtml(seg.to)}</div>
      <div style="margin-top:4px;font-size:12px;color:hsl(var(--muted-foreground))">
        <b style="color:hsl(var(--foreground));font-family:var(--font-mono)">${String(seg.ratio).replace(".", ",")}×</b> lassabb a szokásosnál
        (<span style="font-family:var(--font-mono)">+${mins}:${secs}</span>)
      </div>
      <div style="margin-top:4px;font-size:11px;color:hsl(var(--muted-foreground))">${escapeHtml(evidence)} · ${ago ? `${ago} perce` : "most"} · ${escapeHtml(seg.routes.slice(0, 6).join(", "))}</div>
    </div>`;
}
