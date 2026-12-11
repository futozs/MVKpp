import type { MetadataRoute } from "next";

import { siteUrl } from "@/server/transit";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/live/", "/engine/", "/stats/", "/account/", "/push/", "/v3/", "/kijelzo"] },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
