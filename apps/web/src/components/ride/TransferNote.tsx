import { ArrowRightLeft, Check, Footprints, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RouteTile } from "@/components/transit/RouteTile";
import type { Ride, TransferPick } from "@/lib/rides";
import { hm, useTransferOptions } from "./TransferPicker";

/**
 * Leszállás után a kiválasztott átszállás: „Felszálltam” indítja a következő
 * utazást (a felszállás megállója már ismert), és a naplóban a kettő összekapcsolva látszik.
 */
export function TransferNote({ from, pick, onBoard, onClose }: { from: Ride; pick: TransferPick; onBoard: () => void; onClose: () => void }) {
  const live = useTransferOptions(from.tripId, from.toStopId);
  const departUnix = (live && live !== "error" ? live.options.find((o) => o.tripId === pick.tripId)?.departUnix : null) ?? pick.departUnix;
  return (
    <div role="status" className="absolute inset-x-3 bottom-3 z-drawer mx-auto max-w-md rounded-2xl border border-primary/40 bg-card p-4 shadow-xl md:inset-x-auto md:right-4 md:w-[380px]">
      <div className="flex items-start gap-3">
        <RouteTile short={pick.route} color={pick.color} text={pick.text} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-bold">
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate">{pick.headsign}</span>
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            indul <span className="font-mono font-semibold text-foreground">{hm(departUnix)}</span>
            {pick.stopName !== from.toStopName || pick.walkS > 0 ? (
              <span className="ml-1.5 inline-flex items-center gap-1">
                <Footprints className="h-3 w-3" aria-hidden /> {pick.stopName}, {Math.max(1, Math.round(pick.walkS / 60))} perc
              </span>
            ) : (
              <span className="ml-1.5">{pick.stopName}</span>
            )}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Bezárás" className="rounded-md p-1 text-muted-foreground hover:bg-accent">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" className="flex-1" onClick={onBoard}>
          <Check /> Felszálltam
        </Button>
        <Button size="sm" variant="outline" onClick={onClose}>
          Kihagyom
        </Button>
      </div>
    </div>
  );
}
