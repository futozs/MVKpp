import { useEffect, useState } from "react";
import type { WeatherResponse } from "@/types";
import { api } from "@/services/api";

const POLL_MS = 15 * 60 * 1000;

let lastTempC: number | null = null;

/** Az utoljára lekért hőmérséklet a React-en kívüli kódnak (a térkép jármű-buborékja); `null`, ha még nincs. */
export function currentTempC(): number | null {
  return lastTempC;
}

export function useWeather() {
  const [weather, setWeather] = useState<WeatherResponse | null>(null);

  useEffect(() => {
    let alive = true;

    const load = () => {
      api
        .getWeather()
        .then((res) => {
          lastTempC = res.tempC;
          if (alive) setWeather(res);
        })
        .catch(() => {});
    };

    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  return weather;
}
