import {
  CalendarClock,
  ChartColumn,
  Gauge,
  MapIcon,
  Radar,
  Route,
  SquareParking,
  type LucideIcon,
} from "lucide-react";
import type { ActiveTab } from "@/types";
import { cn } from "@/lib/utils";

export interface NavTab {
  id: ActiveTab;
  /** Teljes név  széles kijelzőn és a képernyőolvasónak. */
  label: string;
  /** Rövid név  keskenyebb fejlécben és mobilon. */
  short: string;
  icon: LucideIcon;
}

export const NAV_TABS: readonly NavTab[] = [
  { id: "map", label: "Forgalmi térkép", short: "Térkép", icon: MapIcon },
  { id: "multistop", label: "Megállófigyelő", short: "Figyelő", icon: Radar },
  { id: "timetable", label: "Menetrend", short: "Menetrend", icon: CalendarClock },
  { id: "planner", label: "Útvonaltervező", short: "Útvonal", icon: Route },
];

/** Az MVK menü oldalai: a hálózatról szólnak, nem a saját utadról. */
export const MVK_TABS: readonly NavTab[] = [
  { id: "fleet", label: "Flotta", short: "Flotta", icon: Gauge },
  { id: "parking", label: "Parkoló", short: "Parkoló", icon: SquareParking },
  { id: "stats", label: "Statisztika", short: "Statisztika", icon: ChartColumn },
];

export const isMvkTab = (tab: ActiveTab) => MVK_TABS.some((t) => t.id === tab);

export interface TabCounts {
  monitoredStopsCount: number;
}

/** Számláló a Figyelő fülön (ha van mit mutatni). */
export function tabBadge(tab: ActiveTab, counts: TabCounts): { value: number } | null {
  return tab === "multistop" && counts.monitoredStopsCount > 0 ? { value: counts.monitoredStopsCount } : null;
}

interface TabBadgeProps {
  value: number;
  isActive: boolean;
  /** `inline`: a felirat mellett (asztali), `corner`: az ikon sarkában (mobil). */
  placement: "inline" | "corner";
}

/** A figyelt megállók száma a fülön; aktív fülön a kitöltés színére vált. */
export function TabBadge({ value, isActive, placement }: TabBadgeProps) {
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "inline-flex items-center justify-center gap-1 rounded-[5px] font-mono font-bold tabular-nums leading-none",
          placement === "inline"
            ? "h-[18px] min-w-[18px] px-1 text-[10.5px]"
            : "absolute -right-2.5 -top-1.5 h-4 min-w-4 px-[3px] text-[9.5px] ring-2",
          placement === "inline" && (isActive ? "bg-primary-foreground/15 text-primary-foreground" : "bg-primary/15 text-primary"),
          placement === "corner" && (isActive ? "bg-primary-foreground text-primary ring-primary" : "bg-primary text-primary-foreground ring-background"),
        )}
      >
        {value}
      </span>
      <span className="sr-only">, {value} figyelt megálló</span>
    </>
  );
}
