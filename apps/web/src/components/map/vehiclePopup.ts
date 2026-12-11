import type { LiveVehicle } from "@/types";
import { boardVehicle } from "@/components/ride/RideLayer";
import { displayVehicleId, isRegionalId, plateText } from "@/lib/modes";
import { popupIcon, type PopupIcon } from "./popupIcons";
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

type Feature = { icon: PopupIcon; label: string; tone: "ok" | "info" | "warn" | "off"; struck?: boolean };

const BODY_FEATURE: Record<FleetBody, Feature> = {
  solo: { icon: "bus", label: "szóló", tone: "info" },
  articulated: { icon: "articulated", label: "csuklós", tone: "info" },
  midi: { icon: "bus", label: "midibusz", tone: "info" },
  tram: { icon: "tram", label: "villamos", tone: "info" },
};

/** A típus tulajdonságai piktogramként: karosszéria, padló, klíma, hajtás. */
function fleetFeatures(t: FleetType): Feature[] {
  const all: (Feature | null)[] = [
    t.body ? BODY_FEATURE[t.body] : null,
    t.lowFloor === true
      ? { icon: "accessible", label: "alacsony padló", tone: "ok" }
      : t.lowFloor === false
        ? { icon: "accessible", label: "magas padló", tone: "off", struck: true }
        : null,
    t.ac === "yes"
      ? { icon: "snowflake", label: "klíma", tone: "ok" }
      : t.ac === "weak"
        ? { icon: "snowflake", label: "klíma ritkán", tone: "warn" }
        : t.ac === "no"
          ? { icon: "snowflake", label: "nincs klíma", tone: "off", struck: true }
          : null,
    t.electric && t.body !== "tram" ? { icon: "zap", label: "elektromos", tone: "ok" } : null,
  ];
  return all.filter((f) => f != null);
}

let measureCtx: CanvasRenderingContext2D | null = null;

function textWidth(text: string, font: string): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return 0;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

/**
 * Egy sorba fér-e a járatnév a buborék legnagyobb szélességén (lásd `.vp` a CSS-ben). Ha nem,
 * a buborék az alapszélességén marad, és a név két sorba törik: a hosszú név ne nyújtsa szét.
 */
function titleFitsOneLine(routeShort: string, headsign: string): boolean {
  const font = getComputedStyle(document.documentElement).getPropertyValue("--font-sans");
  const tile = Math.max(46, textWidth(routeShort, `800 16px ${font}`) + 18);
  const maxWidth = Math.min(372, window.innerWidth - 44);
  // csempe + köz + a bezárás gomb helye
  return tile + 10 + textWidth(headsign, `700 15px ${font}`) + 40 <= maxWidth;
}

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
        ? ""
        : id;
  const idTitle = rail ? "Vonatszám" : ghost ? "Valószínű pályaszám (forda szerint)" : "Pályaszám";
  const plate = rail || ghost ? null : regional ? displayVehicleId(raw.id, raw.plate) : raw.plate ? plateText(raw.plate) : null;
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
  const features = type ? fleetFeatures(type) : [];

  const vehicleRow =
    bigId || plate || speed != null
      ? `<div class="vp-veh">
          <div class="vp-veh-main">
            <div class="vp-veh-ids">
              ${ghost && bigId ? `<span class="vp-likely">valószínűleg</span>` : ""}
              ${bigId ? `<b class="vp-fleet${rail ? " vp-fleet--text" : ""}" title="${idTitle}">${bigId}</b>` : ""}
              ${plate ? `<span class="vp-plate" title="Rendszám">${escapeHtml(plate)}</span>` : ""}
            </div>
            ${model ? `<div class="vp-model" title="${escapeHtml(modelTitle)}">${escapeHtml(model)}</div>` : ""}
          </div>
          ${speed != null ? `<span class="vp-speed${speed > 2 ? " vp-speed--moving" : ""}">${popupIcon("gauge", 16)}<b>${speed}</b><small>km/h</small></span>` : ""}
        </div>`
      : "";

  return `
    <div class="vp${titleFitsOneLine(raw.routeShort ?? "", raw.headsign ?? "") ? "" : " vp--wrap"}">
      <div class="vp-head">
        <span class="vp-route" style="background:#${routeColor};color:#${routeText};border-radius:${rail ? "999px" : "9px"}">${routeShort}</span>
        <strong class="vp-title${headsign.length > 34 ? " vp-title--long" : ""}">${headsign}</strong>
      </div>
      ${delayLine ? `<div class="vp-delay" style="color:hsl(var(${delayLine.tone}))">${delayLine.text}</div>` : ""}
      ${vehicleRow}
      ${
        features.length
          ? `<ul class="vp-feats" aria-label="A jármű jellemzői">${features
              .map((f) => `<li class="vp-feat vp-feat--${f.tone}">${popupIcon(f.icon, 22, f.struck)}<span>${f.label}</span></li>`)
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
