import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { LiveMapHandle } from "../gl/LiveMap";

/** a csúszka felső vége (a térkép legnagyobb dőlése) */
const MAX_TILT = 70;
const KEY_STEP_DEG = 15;

const norm = (deg: number) => ((deg % 360) + 360) % 360;

/**
 * 3D kamera kézzel: a tárcsa körbehúzásával a térkép 360°-ban forog (a tű észak
 * felé mutat, a közepe visszaállít északra), alatta a csúszka dönti a nézetet.
 */
export function CameraControl({ liveRef }: { liveRef: RefObject<LiveMapHandle | null> }) {
  const [cam, setCam] = useState({ bearing: 0, pitch: 0 });
  const dialRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; bearing: number; moved: boolean } | null>(null);

  useEffect(() => {
    const map = liveRef.current?.map();
    if (!map) return;
    let raf = 0;
    const sync = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setCam({ bearing: map.getBearing(), pitch: map.getPitch() });
      });
    };
    sync();
    map.on("rotate", sync);
    map.on("pitch", sync);
    return () => {
      cancelAnimationFrame(raf);
      map.off("rotate", sync);
      map.off("pitch", sync);
    };
  }, [liveRef]);

  const angleAt = (e: PointerEvent) => {
    const r = dialRef.current!.getBoundingClientRect();
    return (Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180) / Math.PI;
  };
  const setBearing = (bearing: number) => liveRef.current?.map()?.jumpTo({ bearing });

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    const map = liveRef.current?.map();
    if (!map) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start: angleAt(e), bearing: map.getBearing(), moved: false };
    liveRef.current?.userRotate("start");
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const delta = angleAt(e) - d.start;
    if (Math.abs(delta) > 2) d.moved = true;
    // a tárcsát elfordítva a térkép vele ellentétesen fordul, mint egy iránytű
    if (d.moved) setBearing(d.bearing - delta);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    liveRef.current?.userRotate("end");
    if (!d.moved) liveRef.current?.map()?.easeTo({ bearing: 0, duration: 400 });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? KEY_STEP_DEG : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -KEY_STEP_DEG : 0;
    if (e.key === "Home") setBearing(0);
    else if (step) setBearing(cam.bearing + step);
    else return;
    e.preventDefault();
  };

  const north = -cam.bearing;
  const deg = Math.round(norm(cam.bearing));
  return (
    <div className="pointer-events-auto flex w-[58px] flex-col items-center gap-2 rounded-xl border border-border/80 bg-card/90 px-1.5 pb-2.5 pt-2 shadow-md backdrop-blur-md">
      <div
        ref={dialRef}
        role="slider"
        tabIndex={0}
        aria-label="Forgatás: húzd körbe, koppints északra állításhoz"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={deg}
        aria-valuetext={`${deg}°`}
        title="Húzd körbe a forgatáshoz · koppintás: észak felül"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
        className="relative h-[46px] w-[46px] cursor-grab touch-none select-none rounded-full border border-border bg-background/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary active:cursor-grabbing"
      >
        <svg viewBox="-23 -23 46 46" className="absolute inset-0 h-full w-full" style={{ transform: `rotate(${north}deg)` }} aria-hidden>
          {Array.from({ length: 12 }, (_, i) => (
            <line key={i} x1="0" y1={i % 3 ? -19 : -17} x2="0" y2="-21" transform={`rotate(${i * 30})`} className="stroke-muted-foreground/60" strokeWidth={i % 3 ? 1 : 1.5} />
          ))}
          <path d="M0 -14 L4 0 L-4 0 Z" className="fill-destructive" />
          <path d="M0 14 L4 0 L-4 0 Z" className="fill-muted-foreground/50" />
        </svg>
      </div>
      <span className="font-mono text-[10.5px] font-semibold tabular-nums text-muted-foreground">{deg}°</span>
      <label className="flex flex-col items-center gap-1">
        <span className="sr-only">Dőlés</span>
        <input
          type="range"
          min={0}
          max={MAX_TILT}
          step={1}
          value={Math.round(cam.pitch)}
          onChange={(e) => liveRef.current?.map()?.jumpTo({ pitch: Number(e.target.value) })}
          aria-valuetext={`${Math.round(cam.pitch)}° dőlés`}
          className="h-[96px] w-5 cursor-pointer accent-primary"
          style={{ writingMode: "vertical-lr", direction: "rtl" }}
        />
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground" aria-hidden>
          {Math.round(cam.pitch)}°
        </span>
      </label>
    </div>
  );
}
