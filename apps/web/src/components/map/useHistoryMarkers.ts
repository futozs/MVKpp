import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { Popup } from "maplibre-gl";
import type { Route } from "@/types";
import { delayAt, routeAtPoint, WINDOW_SEC, windowStartOf, type HistoryWindow, type VehicleTrack } from "./historyData";
import { motionOf, sampleTrack, type Sample } from "./historySampler";
import { delayLabel, delayTone } from "@/components/transit/DelayBar";
import type { FocusPose } from "./gl/follow";
import { safeHex } from "./vehicleIcon";
import { displayVehicleId, vehicleModeOf } from "@/lib/modes";
import type { AtlasEntry, BadgeSpec } from "./gl/badges";
import type { LiveMapHandle } from "./gl/LiveMap";
import { hits, toSprite } from "./gl/vehicles";

/** Betöltés közben a régi kép halványan marad, nem ugrik el semmi. */
const STALE_ALPHA = 0.35;
/** A nyitott buborék szövegét ennél sűrűbben nem írjuk újra. */
const POPUP_REFRESH_MS = 250;
/** érintéskor ekkora ráhagyással találja el a járművet (px) */
const HIT_SLOP = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? 8 : 3;

export interface HistoryMarkerOptions {
  routeByShort: Map<string, Route>;
  isVisible: (vehicleId: string, routeShort: string | null) => boolean;
  isTracked: (vehicleId: string) => boolean;
  showIds: boolean;
  /** a kamera ezt a járművet követi (a követő rajzolja, itt kimarad) */
  followId: string | null;
  onFollow: (vehicleId: string | null, routeShort: string | null, at: FocusPose | null) => void;
  /** a követett jármű helye képkockánként */
  poseRef: MutableRefObject<FocusPose | null>;
}

export interface RenderResult {
  /** Van-e betöltött adat a kurzor ablakára. */
  ready: boolean;
  visible: number;
}

interface PopupRefs {
  delay: HTMLElement;
  speed: HTMLElement;
}

interface VehicleState {
  id: string;
  key: string;
  badge: AtlasEntry | null;
  label: AtlasEntry | null;
  gen: number;
  spec: BadgeSpec;
  labelText: string | null;
  hint: number;
  windowStart: number;
  route: string | null;
  sample: Sample;
  track: VehicleTrack;
}

function el(tag: string, css: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.style.cssText = css;
  if (text != null) node.textContent = text;
  return node;
}

function row(label: string, value: HTMLElement): HTMLElement {
  const line = el("div", "display:flex;justify-content:space-between;gap:12px");
  line.append(el("span", "", label), value);
  return line;
}

function buildPopup(vehicleId: string, route: Route | undefined, routeShort: string | null, following: boolean, onFollow: () => void): { root: HTMLElement; refs: PopupRefs } {
  const root = el("div", "min-width:200px");

  const head = el("div", "display:flex;align-items:center;gap:9px;margin-bottom:10px");
  head.append(
    el(
      "span",
      `display:inline-flex;align-items:center;justify-content:center;min-width:40px;height:26px;padding:0 8px;border-radius:8px;font-weight:800;font-size:14px;background:#${safeHex(route?.color, "1FB574")};color:#${safeHex(route?.text, "FFFFFF")}`,
      routeShort ?? "?",
    ),
    el("span", "font-family:var(--font-mono);font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;color:hsl(var(--foreground))", displayVehicleId(vehicleId)),
  );

  const refs: PopupRefs = {
    delay: el("strong", "font-weight:700"),
    speed: el("span", "color:hsl(var(--foreground))"),
  };
  const grid = el("div", "font-family:var(--font-mono);font-size:12px;font-variant-numeric:tabular-nums;color:hsl(var(--muted-foreground));display:grid;gap:3px");
  grid.append(row("Késés", refs.delay), row("Sebesség", refs.speed));

  const btn = el(
    "button",
    "margin-top:10px;width:100%;height:32px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid hsl(var(--primary)/0.35);background:hsl(var(--primary)/0.12);color:hsl(var(--primary))",
    following ? "Követés vége" : "Követés",
  );
  btn.setAttribute("type", "button");
  btn.addEventListener("click", onFollow);

  root.append(head, grid, btn);
  return { root, refs };
}

function fillPopup(refs: PopupRefs, t: number, sample: Sample | null, track: VehicleTrack | null): void {
  const delay = track ? delayAt(track, t) : null;
  refs.delay.textContent = delay == null ? "nincs adat" : delayLabel(delay);
  refs.delay.className = delayTone(delay);
  if (!sample) return;
  const { speedKmh } = motionOf(sample);
  refs.speed.textContent = speedKmh == null ? "" : `~${Math.round(speedKmh)} km/h`;
}

/**
 * A visszajátszott járművek: ugyanazon a GPU-rétegen, ugyanazokkal a csempékkel, mint
 * az élő nézet. A helyük képkockánként a mintavételből jön; a térkép csak akkor rajzol
 * újra, amikor a kurzor halad.
 */
export function useHistoryMarkers(liveRef: RefObject<LiveMapHandle | null>, getWindow: (start: number) => HistoryWindow | undefined, options: HistoryMarkerOptions): (t: number) => RenderResult {
  const statesRef = useRef(new Map<string, VehicleState>());
  /** a kirajzolandók (alulról felfelé), a legutóbbi render szerint */
  const drawRef = useRef<VehicleState[]>([]);
  const alphaRef = useRef(1);
  const optionsRef = useRef(options);
  const getWindowRef = useRef(getWindow);
  const openRef = useRef<{ id: string; refs: PopupRefs; popup: Popup; at: number } | null>(null);
  const lastRef = useRef<RenderResult>({ ready: false, visible: 0 });
  const lastT = useRef(0);

  useEffect(() => {
    optionsRef.current = options;
    getWindowRef.current = getWindow;
  });

  useEffect(() => {
    const live = liveRef.current;
    const map = live?.map();
    if (!live || !map) return;
    const states = statesRef.current;

    const project = (s: VehicleState) => map.project([s.sample.lon, s.sample.lat]);
    const onClick = (x: number, y: number): boolean => {
      const draw = drawRef.current;
      for (let i = draw.length - 1; i >= 0; i--) {
        const s = draw[i];
        if (!s.badge || !hits(s.badge, project(s), x, y, HIT_SLOP)) continue;
        openRef.current?.popup.remove();
        const route = s.route ? optionsRef.current.routeByShort.get(s.route) : undefined;
        const { onFollow, followId } = optionsRef.current;
        const following = followId === s.id;
        const { root, refs } = buildPopup(s.id, route, s.route, following, () => {
          onFollow(following ? null : s.id, s.route, { lat: s.sample.lat, lon: s.sample.lon, heading: motionOf(s.sample).bearing });
          popup.remove();
        });
        fillPopup(refs, lastT.current, s.sample, s.track);
        const popup = live.popup().setLngLat([s.sample.lon, s.sample.lat]).setDOMContent(root).addTo(map);
        const entry = { id: s.id, refs, popup, at: performance.now() };
        openRef.current = entry;
        popup.on("close", () => {
          if (openRef.current === entry) openRef.current = null;
        });
        return true;
      }
      return false;
    };

    const remove = live.addSprites((_t, labels, badges) => {
      const atlas = live.atlas();
      if (!atlas) return;
      const alpha = alphaRef.current;
      for (const s of drawRef.current) {
        if (s.gen !== atlas.generation || !s.badge) {
          s.badge = atlas.badge(s.spec);
          s.label = s.labelText ? atlas.label(s.labelText, s.spec.tracked) : null;
          s.gen = atlas.generation;
        }
        const p: [number, number, number] = [s.sample.lon, s.sample.lat, 0];
        if (s.label) labels.push(toSprite(p, s.label, alpha));
        badges.push(toSprite(p, s.badge, alpha));
      }
    }, onClick);

    return () => {
      remove();
      openRef.current?.popup.remove();
      openRef.current = null;
      states.clear();
      drawRef.current = [];
    };
  }, [liveRef]);

  return useCallback(
    (t: number): RenderResult => {
      const live = liveRef.current;
      const map = live?.map();
      if (!live || !map) return lastRef.current;
      lastT.current = t;

      const start = windowStartOf(t);
      const current = getWindowRef.current(start);
      if (!current) {
        if (alphaRef.current !== STALE_ALPHA) {
          alphaRef.current = STALE_ALPHA;
          map.triggerRepaint();
        }
        lastRef.current = { ready: false, visible: lastRef.current.visible };
        return lastRef.current;
      }
      alphaRef.current = 1;

      const prev = getWindowRef.current(start - WINDOW_SEC);
      const next = getWindowRef.current(start + WINDOW_SEC);
      const { routeByShort, isVisible, isTracked, showIds, followId, poseRef } = optionsRef.current;
      let pose: FocusPose | null = null;
      const states = statesRef.current;
      const draw: VehicleState[] = [];
      const tracked: VehicleState[] = [];

      for (const [id, track] of current.tracks) {
        const existing = states.get(id);
        const hint = existing && existing.windowStart === start ? existing.hint : -1;
        const sample = sampleTrack(track, t, hint, prev?.tracks.get(id), next?.tracks.get(id));
        if (!sample) continue;
        // A vonal a kurzornál lévő pontból jön: ablakon belül is válthat.
        const ref = sample.a ?? sample.b;
        const routeShort = ref ? routeAtPoint(ref.track, ref.i) : track.route;
        if (!isVisible(id, routeShort)) continue;

        const isTr = isTracked(id);
        const route = routeShort ? routeByShort.get(routeShort) : undefined;
        const key = `${routeShort}|${route?.color}|${route?.text}|${isTr}|${showIds}`;
        let state = existing;
        if (!state || state.key !== key) {
          const mode = vehicleModeOf({ id }, route?.type);
          state = {
            id,
            key,
            badge: null,
            label: null,
            gen: -1,
            spec: { text: route?.short ?? routeShort ?? "?", bg: safeHex(route?.color, "1FB574"), fg: safeHex(route?.text, "FFFFFF"), mode, tracked: isTr, estimated: false },
            labelText: showIds || isTr ? displayVehicleId(id) : null,
            hint: -1,
            windowStart: start,
            route: routeShort,
            sample,
            track,
          };
          states.set(id, state);
        }
        state.track = track;
        state.hint = sample.index;
        state.windowStart = start;
        state.route = routeShort;
        state.sample = sample;
        if (id === followId) {
          pose = { lat: sample.lat, lon: sample.lon, heading: motionOf(sample).bearing };
          continue;
        }
        (isTr ? tracked : draw).push(state);
      }
      poseRef.current = pose;
      drawRef.current = [...draw, ...tracked];
      map.triggerRepaint();

      const open = openRef.current;
      if (open) {
        const s = states.get(open.id);
        if (s && drawRef.current.includes(s)) open.popup.setLngLat([s.sample.lon, s.sample.lat]);
        if (performance.now() - open.at >= POPUP_REFRESH_MS) {
          open.at = performance.now();
          fillPopup(open.refs, t, s?.sample ?? null, s?.track ?? null);
        }
      }

      lastRef.current = { ready: true, visible: drawRef.current.length };
      return lastRef.current;
    },
    [liveRef],
  );
}
