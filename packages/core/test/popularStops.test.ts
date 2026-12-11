import { describe, expect, it } from "vitest";
import { feedFromFiles, popularStopIds, resolveServiceDay } from "../src/index.ts";

// Csomópont: a „Hub” két oszlopa együtt 10 vonalat lát; a „Csendes” egyet, a „Villamos” sok indulással.
const lines = Array.from({ length: 10 }, (_, i) => `L${i}`);
const tramTrips = Array.from({ length: 400 }, (_, i) => `T${i}`);
const files = {
  "feed_info.txt": "feed_version\n20261028-1\n",
  "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\nH1,Hub,48.1,20.7\nH2,Hub,48.1,20.701\nQ,Csendes,48.11,20.7\nV,Villamos,48.12,20.7\n",
  "routes.txt": ["route_id,route_short_name,route_type,route_color,route_text_color", ...lines.map((l) => `${l},${l},3,FF0000,FFFFFF`), "T,1,0,FFD800,000000"].join("\n"),
  "trips.txt": [
    "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id",
    ...lines.map((l) => `${l},S,${l}_1,Hub,0,`),
    ...tramTrips.map((t) => `T,S,${t},Villamos,0,`),
    "L0,X,OFF_1,Hub,0,",
  ].join("\n"),
  "stop_times.txt": [
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
    ...lines.map((l, i) => `${l}_1,08:05:00,08:05:00,${i % 2 ? "H1" : "H2"},2`),
    "L0_1,08:00:00,08:00:00,Q,1",
    ...tramTrips.map((t) => `${t},09:00:00,09:00:00,V,1`),
  ].join("\n"),
  "calendar_dates.txt": "service_id,date,exception_type\nS,20261028,1\n",
};

describe("popularStopIds", () => {
  const feed = feedFromFiles(files);
  const day = resolveServiceDay([feed], "2026-10-28")!;

  it("a csomópont mindkét oszlopa és a forgalmas villamosmegálló népszerű", () => {
    expect(popularStopIds(day.feed, day.services)).toEqual(["H1", "H2", "V"]);
  });

  it("az aznap nem közlekedő menet nem számít", () => {
    expect(popularStopIds(day.feed, new Set(["X"]))).toEqual([]);
  });
});
