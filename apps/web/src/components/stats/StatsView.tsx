import { useEffect, useMemo, useRef, useState } from "react";
import { Bus, CircleSlash, Database, MapPin, Sparkles, Route as RouteIcon, TrainFront, type LucideIcon } from "lucide-react";
import type { Route, Stop } from "@/types";
import { OverviewPanel } from "./OverviewPanel";
import { VehiclePanel } from "./VehiclePanel";
import { IncidentPanel } from "./IncidentPanel";
import { RoutePanel } from "./RoutePanel";
import { StopPanel } from "./StopPanel";
import { RegionalPanel } from "./RegionalPanel";
import { AdventView } from "@/components/advent/AdventView";
import { seasonOn } from "@mvk/core/advent/season";
import { serviceClock } from "@mvk/core/time";
import { serverNow } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import { hasRegional, useEnabledModes } from "@/lib/modes";

type PanelId = "vehicle" | "route" | "stop" | "cancel" | "regional" | "advent" | "overview";

type PanelTab = { id: PanelId; label: string; icon: LucideIcon };

/** Fülenként egy kérdés: egy jármű napja, egy vonal, egy megálló, a törlések. */
const PANELS: PanelTab[] = [
  { id: "vehicle", label: "Járművek", icon: Bus },
  { id: "route", label: "Vonalak", icon: RouteIcon },
  { id: "stop", label: "Megállók", icon: MapPin },
  { id: "cancel", label: "Törlések", icon: CircleSlash },
];

/** az adatgyűjtés és a rendszám-jóslás állapota: a sor végén */
const OVERVIEW_PANEL: PanelTab = { id: "overview", label: "Adatok", icon: Database };

/** az adventi villamos: az évad alatt elöl, és ez nyílik meg elsőként; utána a sor végén */
const ADVENT_PANEL: PanelTab = { id: "advent", label: "Advent", icon: Sparkles };

/** a Volán és a vasút saját panele  csak ha legalább az egyik be van kapcsolva */
const REGIONAL_PANEL: PanelTab = { id: "regional", label: "Vasút és Volán", icon: TrainFront };

export function StatsView({
  stops,
  routes,
  onFocusVehicle,
  onOpenDisruptions,
  liveIncidents = 0,
}: {
  stops: Stop[];
  routes: Route[];
  onFocusVehicle?: (vehicleId: string) => void;
  /** a Menetrend „Mai zavarok” ablaka */
  onOpenDisruptions?: () => void;
  /** van élő zavar → a Törlések nyíljon meg elsőként */
  liveIncidents?: number;
}) {
  const adventNow = useMemo(() => seasonOn(serviceClock(serverNow()).iso) != null, []);
  const [panel, setPanel] = useState<PanelId>(() => (liveIncidents ? "cancel" : adventNow ? "advent" : "vehicle"));
  const navRef = useRef<HTMLUListElement>(null);
  const modes = useEnabledModes();
  const regional = hasRegional(modes);
  const base = regional ? [...PANELS, REGIONAL_PANEL] : PANELS;
  // az adventi fül csak az évad alatt látszik
  const panels = [...(adventNow ? [ADVENT_PANEL] : []), ...base, OVERVIEW_PANEL];
  // a kikapcsolt regionális módnál ne maradjon a panelen
  useEffect(() => {
    if (!regional && panel === "regional") setPanel("vehicle");
  }, [regional, panel]);

  useEffect(() => {
    navRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [panel]);

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <nav
        aria-label="Statisztikai nézetek"
        className="flex shrink-0 items-stretch gap-1 border-b border-border bg-background/85 px-3 backdrop-blur-sm sm:px-4"
      >
        <ul
          ref={navRef}
          className={cn(
            "flex min-w-0 flex-1 gap-1 overflow-x-auto py-2",
            "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            "[mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)] sm:[mask-image:none]",
          )}
        >
          {panels.map((p) => {
            const Icon = p.icon;
            const active = panel === p.id;
            return (
              <li key={p.id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setPanel(p.id)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
                  {p.label}
                </button>
              </li>
            );
          })}
        </ul>

      </nav>

      {panel === "advent" ? <AdventView routes={routes} stops={stops} /> : null}
      <div className={cn("min-h-0 flex-1 overflow-y-auto", panel === "advent" && "hidden")}>
        <div className="mx-auto w-full max-w-[1200px] space-y-4 px-3 py-3 sm:px-4 sm:py-4 lg:px-6 lg:py-6">
          {panel === "vehicle" && <VehiclePanel onFocusVehicle={onFocusVehicle} routes={routes} />}
          {panel === "route" && <RoutePanel routes={routes} />}
          {panel === "stop" && <StopPanel stops={stops} />}
          {panel === "cancel" && <IncidentPanel onOpenDisruptions={onOpenDisruptions} />}
          {panel === "overview" && <OverviewPanel onJumpToVehicles={() => setPanel("vehicle")} />}
          {panel === "regional" && regional && <RegionalPanel modes={modes} />}
        </div>
      </div>
    </div>
  );
}
