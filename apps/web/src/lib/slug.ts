import { normalizeSearchText } from "@/lib/utils";

/** URL-részlet egy névből: „Tiszai pályaudvar” → `tiszai-palyaudvar`. */
export function slugify(name: string): string {
  return normalizeSearchText(name)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function stopPath(name: string): string {
  return `/megallo/${slugify(name)}`;
}

export function linePath(short: string): string {
  return `/vonal/${slugify(short)}`;
}
