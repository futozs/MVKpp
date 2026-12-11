/**
 * A böngészőben történt hibák jelentése a saját hibagyűjtésbe (POST /v3/errors, a
 * rendszer-hub „Hibák” oldala). Csak az üzenet, a verem, az oldal útvonala és a nézet
 * megy; laponként legfeljebb néhány, és ugyanaz a hiba csak egyszer.
 */
import { API_BASE } from "@/lib/apiBase";
import { lastSavedTab } from "@/lib/viewState";

type Kind = "error" | "unhandledrejection" | "render";

const MAX_PER_PAGE = 10;
const sent = new Set<string>();

/** Nem a mi hibánk, vagy nem javítható: bővítmények, hálózati kiesés, régi build darabjai, átméretezési zaj. */
const IGNORED = [
  /^Script error\.?$/,
  /ResizeObserver loop/,
  /Failed to fetch|Load failed|NetworkError|network error|The network connection was lost|The Internet connection appears to be offline/i,
  /ChunkLoadError|Loading chunk|Failed to load chunk|Importing a module script failed|error loading dynamically imported module/i,
  /AbortError|The operation was aborted|signal is aborted/i,
];

function fromOtherOrigin(stack: string | null, filename?: string): boolean {
  const file = filename ?? "";
  if (/^(chrome|moz|safari|safari-web)-extension:/.test(file)) return true;
  if (file && !file.startsWith(location.origin)) return true;
  return Boolean(stack && /(chrome|moz|safari|safari-web)-extension:\/\//.test(stack));
}

export function reportClientError(kind: Kind, error: unknown, filename?: string): void {
  const err = error instanceof Error ? error : null;
  const message = err ? `${err.name}: ${err.message}` : typeof error === "string" ? error : JSON.stringify(error ?? null);
  const stack = err?.stack ?? null;
  if (!message || IGNORED.some((re) => re.test(message)) || fromOtherOrigin(stack, filename)) return;
  if (sent.size >= MAX_PER_PAGE || sent.has(message)) return;
  sent.add(message);
  const body = JSON.stringify({ kind, message: message.slice(0, 1000), stack: stack?.slice(0, 8000) ?? null, path: location.pathname, view: lastSavedTab() });
  void fetch(`${API_BASE}/v3/errors`, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
}

let installed = false;

/** A kezeletlen hibák és elutasított ígéretek figyelése (élesben, egyszer). */
export function installErrorReporting(): void {
  if (installed || process.env.NODE_ENV !== "production") return;
  installed = true;
  window.addEventListener("error", (e) => reportClientError("error", e.error ?? e.message, e.filename));
  window.addEventListener("unhandledrejection", (e) => reportClientError("unhandledrejection", e.reason));
}
