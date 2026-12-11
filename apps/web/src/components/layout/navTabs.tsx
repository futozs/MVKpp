import {
  Activity,
  CalendarClock,
  ChartColumn,
  Flag,
  MapIcon,
  Radar,
  Route,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import type { ActiveTab } from "@/types";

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
  { id: "fleet", label: "Forgalom", short: "Forgalom", icon: Activity },
  { id: "parking", label: "Végállomás", short: "Végállomás", icon: Flag },
  { id: "reliability", label: "Megbízhatóság", short: "Pontosság", icon: ShieldCheck },
  { id: "stats", label: "Statisztika", short: "Statisztika", icon: ChartColumn },
];

export const isMvkTab = (tab: ActiveTab) => MVK_TABS.some((t) => t.id === tab);
