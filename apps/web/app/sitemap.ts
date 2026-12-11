import type { MetadataRoute } from "next";

import { linePath, stopPath } from "@/lib/slug";
import { network, siteUrl } from "@/server/transit";

// a worker a build alatt nem fut: a térkép kéréskor készül
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const net = await network();
  return [
    { url: `${base}/`, changeFrequency: "always", priority: 1 },
    ...[...net.lines.values()].map((l) => ({ url: `${base}${linePath(l.short)}`, changeFrequency: "weekly" as const, priority: 0.8 })),
    ...[...net.places.values()].map((p) => ({ url: `${base}${stopPath(p.name)}`, changeFrequency: "always" as const, priority: 0.6 })),
  ];
}
