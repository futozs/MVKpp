/**
 * A jármű-buborék piktogramjai SVG-szövegként (a buborék HTML-string, React nélkül).
 * A rajzok a Lucide ikonkészletből valók (ISC).
 */
const PATHS = {
  accessible:
    '<circle cx="16" cy="4" r="1"/><path d="m18 19 1-7-6 1m-8-5 3-3 5.5 3-2.36 3.5M4.24 14.5a5 5 0 0 0 6.88 6m2.64-3a5 5 0 0 0-6.88-6"/>',
  snowflake:
    '<path d="m10 20-1.25-2.5L6 18M10 4 8.75 6.5 6 6m8 14 1.25-2.5L18 18M14 4l1.25 2.5L18 6m-1 15-3-6h-4m7-12-3 6 1.5 3M2 12h6.5L10 9m10 1-1.5 2 1.5 2m2-2h-6.5L14 15M4 10l1.5 2L4 14m3 7 3-6-1.5-3M7 3l3 6h4"/>',
  zap: '<path d="M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  navigation: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
  ticket:
    '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="m9 12 2 2 4-4"/>',
  signalOff: '<path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.86a10 10 0 0 1 14 0M8.5 16.43a5 5 0 0 1 7 0"/><path d="M2 2l20 20"/>',
} as const;

export type PopupIcon = keyof typeof PATHS;

/** `struck`: áthúzva (nincs klíma, magas padló) */
export function popupIcon(name: PopupIcon, size = 20, struck = false): string {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}${struck ? '<path d="M3 3l18 18"/>' : ""}</svg>`;
}
