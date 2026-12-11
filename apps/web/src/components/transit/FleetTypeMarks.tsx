import { Accessibility, Snowflake, Zap } from "lucide-react";
import { fleetTypeOf, fleetTypeText, fleetTypeTitle } from "@mvk/core/transit/fleetTypes";
import { cn } from "@/lib/utils";

/**
 * A jármű típusa röviden: csuklós / midi felirat, alacsony padló, klíma, elektromos.
 * A szóló busz és a villamos nem kap feliratot (az az alap); a magas padló igen,
 * mert az számít a babakocsinak és a kerekesszéknek. Ismeretlen pályaszámra semmi.
 */
export function FleetTypeMarks({ vehicleId, className }: { vehicleId: string | null | undefined; className?: string }) {
  const t = fleetTypeOf(vehicleId);
  if (!t) return null;
  const text = fleetTypeText(t);
  const title = fleetTypeTitle(t);
  const body = t.body === "articulated" ? "csuklós" : t.body === "midi" ? "midi" : null;
  return (
    <span
      role="img"
      aria-label={text}
      title={title ? `${title}: ${text}` : text}
      className={cn("inline-flex shrink-0 items-center gap-1 text-muted-foreground", className)}
    >
      {body ? <span className="text-[10.5px] font-semibold leading-none">{body}</span> : null}
      {t.lowFloor === false ? <span className="text-[10.5px] font-semibold leading-none text-nosignal">magas padló</span> : null}
      {t.lowFloor ? <Accessibility aria-hidden className="h-3 w-3" /> : null}
      {t.ac === "yes" ? <Snowflake aria-hidden className="h-3 w-3" /> : null}
      {t.ac === "weak" ? <Snowflake aria-hidden className="h-3 w-3 opacity-35" /> : null}
      {t.electric && t.body !== "tram" ? <Zap aria-hidden className="h-3 w-3" /> : null}
    </span>
  );
}
