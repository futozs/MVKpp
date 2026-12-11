import type { LiveVehicle } from "@/types";
import { boardVehicle } from "@/components/ride/RideLayer";
import { displayVehicleId, isRegionalId } from "@/lib/modes";
import { popupIcon, type PopupIcon } from "./popupIcons";
import { currentTempC } from "@/hooks/useWeather";
import { vehicleDelay } from "./filter/filterState";
import { escapeHtml, safeHex } from "./vehicleIcon";
import { serverNow } from "@/lib/realtime";
import { fleetModelShort, fleetTypeOf, fleetTypeTitle, type FleetBody, type FleetType } from "@mvk/core/transit/fleetTypes";

/** A becsült (nem GPS) helyzet magyarázata a buborékban. */
function estimateNote(raw: LiveVehicle): string | null {
  if (!raw.estimated) return null;
  if (raw.silentSince) return `jel nélkül ${Math.max(1, Math.round((serverNow() - raw.silentSince) / 60))} perce, becsült helyzet`;
  if (raw.id.startsWith("~")) return "jel nélküli menet, becsült helyzet";
  return "menetrendből becsült helyzet";
}

type Feature = { icon: PopupIcon; label: string; tone: "ok" | "info" | "warn" | "off" | "heat"; struck?: boolean; hint?: string };

/** e fölött a klíma számít, e alatt a fűtés (°C); a kettő között egyik sem érdekes */
const AC_FROM_C = 22;
const HEAT_TO_C = 10;

const BODY_FEATURE: Record<FleetBody, Feature> = {
  solo: { icon: "bus", label: "szóló", tone: "info" },
  articulated: { icon: "articulated", label: "csuklós", tone: "info" },
  midi: { icon: "bus", label: "midibusz", tone: "info" },
  tram: { icon: "tram", label: "villamos", tone: "info" },
};

/** A típus tulajdonságai piktogramként: karosszéria, padló, klíma, hajtás. */
/**
 * A klíma/fűtés csempe a mostani hőmérséklethez: hidegben fűtés (minden kocsiban van, legfeljebb
 * a sofőr nem kapcsolja be), melegben a típus klímája. Ismeretlen hőmérsékletnél a klíma marad.
 */
function climateFeature(t: FleetType, tempC: number | null): Feature | null {
  const hint = tempC == null ? undefined : `Most ${Math.round(tempC)} °C van`;
  if (tempC != null && tempC <= HEAT_TO_C) return { icon: "flame", label: "fűtés", tone: "heat", hint };
  if (tempC != null && tempC < AC_FROM_C) return null;
  return t.ac === "yes"
    ? { icon: "snowflake", label: "klíma", tone: "ok", hint }
    : t.ac === "weak"
      ? { icon: "snowflake", label: "klíma ritkán", tone: "warn", hint }
      : t.ac === "no"
        ? { icon: "snowflake", label: "nincs klíma", tone: "off", struck: true, hint }
        : null;
}

function fleetFeatures(t: FleetType, tempC: number | null): Feature[] {
  const all: (Feature | null)[] = [
    t.body ? BODY_FEATURE[t.body] : null,
    t.lowFloor === true
      ? { icon: "accessible", label: "alacsony padló", tone: "ok" }
      : t.lowFloor === false
        ? { icon: "accessible", label: "magas padló", tone: "off", struck: true }
        : null,
    climateFeature(t, tempC),
    t.electric && t.body !== "tram" ? { icon: "zap", label: "elektromos", tone: "ok" } : null,
  ];
  return all.filter((f) => f != null);
}

/** a hosszú járatnév kisebb betűvel (`.vp-title--long`) */
const LONG_TITLE = 34;

/** A jármű buborékja (megnyitáskor készül, így mindig a friss adatot mutatja). A 2D és a 3D térkép közös. */
export function vehiclePopupHtml(raw: LiveVehicle, actions = true): string {
  // A feed szövegei HTML-be kerülnek: escape-elve (egy „<” vagy „&” a célállomásban ne törje szét).
  const routeShort = escapeHtml(raw.routeShort ?? "");
  const headsign = escapeHtml(raw.headsign ?? "") || "Járat";
  const id = escapeHtml(raw.id);
  const tripId = raw.tripId ? escapeHtml(raw.tripId) : null;
  const routeColor = safeHex(raw.routeColor, "1FB574");
  const routeText = safeHex(raw.routeText, "FFFFFF");
  const rail = raw.mode === "rail";
  // a jel nélküli menetnek nincs ismert busza: a forda szerinti tipp, ha van
  const ghost = raw.id.startsWith("~");
  const regional = isRegionalId(raw.id);
  const type = fleetTypeOf(ghost ? raw.likelyId : raw.id);

  // vonatnál a vonatszám (és a név), az MVK-nál a pályaszám, a Volán-busznál a rendszám
  const bigId = rail
    ? escapeHtml(`${raw.trainNo ?? ""}${raw.trainName ? ` ${raw.trainName}` : ""}`.trim())
    : ghost
      ? raw.likelyId
        ? escapeHtml(raw.likelyId)
        : ""
      : regional
        ? escapeHtml(displayVehicleId(raw.id, raw.plate))
        : id;
  const idTitle = rail ? "Vonatszám" : ghost ? "Valószínű pályaszám (forda szerint)" : regional ? "Rendszám" : "Pályaszám";
  const speed = raw.speed != null && !raw.estimated ? Math.round(raw.speed * 3.6) : null;
  const model = type ? fleetModelShort(type) : null;
  // a teljes típusnév és évszám csak súgóként
  const modelTitle = type ? (fleetTypeTitle(type) ?? "") : "";

  const delay = vehicleDelay(raw);
  const mav = raw.delaySec != null && raw.mode !== "bus" && raw.mode !== "tram" ? " (MÁV)" : "";
  const delayMin = delay == null ? 0 : Math.round(Math.abs(delay) / 60);
  const delayLine =
    delay == null
      ? null
      : Math.abs(delay) < 60
        ? { text: `Pontos${mav}`, tone: "--ontime" }
        : delay > 0
          ? { text: `${delayMin} perc késés${mav}`, tone: "--late" }
          : { text: `${delayMin} perccel korábban${mav}`, tone: "--early" };
  const note = estimateNote(raw);
  const features = type ? fleetFeatures(type, currentTempC()) : [];

  const vehicleRow =
    bigId || speed != null
      ? `<div class="vp-veh">
          <div class="vp-veh-main">
            <div class="vp-veh-ids">
              ${ghost && bigId ? `<span class="vp-likely">valószínűleg</span>` : ""}
              ${bigId ? `<b class="vp-fleet${rail || regional ? " vp-fleet--text" : ""}" title="${idTitle}">${bigId}</b>` : ""}
            </div>
            ${model ? `<div class="vp-model" title="${escapeHtml(modelTitle)}">${escapeHtml(model)}</div>` : ""}
          </div>
          ${speed != null ? `<span class="vp-speed${speed > 2 ? " vp-speed--moving" : ""}">${popupIcon("gauge", 16)}<b>${speed}</b><small>km/h</small></span>` : ""}
        </div>`
      : "";

  return `
    <div class="vp">
      <div class="vp-head">
        <span class="vp-route" style="background:#${routeColor};color:#${routeText};border-radius:${rail ? "999px" : "9px"}">${routeShort}</span>
        <strong class="vp-title${(raw.headsign ?? "").length > LONG_TITLE ? " vp-title--long" : ""}" title="${headsign}">${headsign}</strong>
      </div>
      ${delayLine ? `<div class="vp-delay" style="color:hsl(var(${delayLine.tone}))">${delayLine.text}</div>` : ""}
      ${vehicleRow}
      ${
        features.length
          ? `<ul class="vp-feats" aria-label="A jármű jellemzői">${features
              .map((f) => `<li class="vp-feat vp-feat--${f.tone}"${f.hint ? ` title="${f.hint}"` : ""}>${popupIcon(f.icon, 22, f.struck)}<span>${f.label}</span></li>`)
              .join("")}</ul>`
          : ""
      }
      ${note ? `<div class="vp-note">${popupIcon("signalOff", 15)}<span>${escapeHtml(note)}</span></div>` : ""}
      ${
        tripId && actions
          ? `<div class="vp-actions${ghost ? " vp-actions--single" : ""}">
              <button type="button" class="vp-btn" data-trip="${tripId}" data-veh="${id}">${popupIcon("navigation", 16)}Követés</button>
              ${ghost ? "" : `<button type="button" class="vp-btn vp-btn--primary" data-board="${tripId}" data-veh="${id}">${popupIcon("ticket", 17)}Felszálltam</button>`}
            </div>`
          : ""
      }
    </div>
  `;
}

/**
 * A megnyitott buborék gombjai: „Követés” a menetkövetést indítja, „Felszálltam”
 * az utazást (a térkép ezután a buszt követi). `current` a jármű friss adata.
 */
export function wireVehiclePopup(
  el: HTMLElement | null | undefined,
  current: () => LiveVehicle,
  onFocusTrip: (tripId: string, vehicleId?: string) => void,
  close: () => void,
): void {
  const follow = el?.querySelector("[data-trip]");
  follow?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const tId = follow.getAttribute("data-trip");
    const vId = follow.getAttribute("data-veh");
    if (tId) onFocusTrip(tId, vId || undefined);
  });
  const board = el?.querySelector("[data-board]");
  board?.addEventListener("click", (ev) => {
    ev.preventDefault();
    const cur = current();
    if (!cur.tripId) return;
    boardVehicle({ tripId: cur.tripId, vehicleId: cur.id, route: cur.routeShort, color: cur.routeColor, text: cur.routeText, headsign: cur.headsign }, "manual");
    close();
  });
}
