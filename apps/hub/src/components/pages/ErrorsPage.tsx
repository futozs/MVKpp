"use client";
/**
 * A saját hibagyűjtés: a worker, a web, a böngésző és a hub hibái és figyelmeztetései,
 * ujjlenyomat szerint csoportosítva. Javítás után „Megoldva”; ha újra előjön, magától újranyílik.
 */
import { Check, ChevronRight, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { ago, dateTime, num } from "@/lib/format";
import { useAction, useHub, useNow } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shell/Shell";
import { Button, Empty, ErrorNote, Loading, Panel, Pill, Segmented, StatusDot, type Tone } from "../ui/primitives";

type ErrorRow = {
  fingerprint: string;
  source: string;
  level: string;
  kind: string;
  message: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  resolvedAt: string | null;
  today: number;
  days: number[];
};
type Detail = { stack: string | null; context: Record<string, unknown> | null; message: string };

type Status = "open" | "resolved" | "all";
type Source = "all" | "worker" | "web" | "client" | "hub";
type Level = "all" | "error" | "warn";

const SOURCE_LABEL: Record<string, string> = { worker: "worker", web: "webszerver", client: "böngésző", hub: "hub" };
const LIST_KEY = "/api/errors";

function levelTone(r: ErrorRow): Tone {
  if (r.resolvedAt) return "idle";
  return r.level === "error" ? "crit" : "warn";
}

/** 14 napos előfordulás apró oszlopokkal (ma jobbra). */
function DayBars({ days, tone }: { days: number[]; tone: Tone }) {
  const max = Math.max(1, ...days);
  return (
    <div className="flex h-6 w-[84px] shrink-0 items-end gap-[2px]" role="img" aria-label={`az utolsó ${days.length} nap: ${days.join(", ")}`}>
      {days.map((n, i) => (
        <span
          key={i}
          className={cn("w-1 rounded-sm", n ? (tone === "crit" ? "bg-late" : tone === "warn" ? "bg-nosignal" : "bg-muted-foreground/60") : "bg-border")}
          style={{ height: n ? `${Math.max(18, (n / max) * 100)}%` : "12%" }}
        />
      ))}
    </div>
  );
}

function ErrorDetail({ row, refresh }: { row: ErrorRow; refresh: string[] }) {
  const { data, error, isLoading } = useHub<Detail>(`/api/errors/${row.fingerprint}`, 0);
  const { busy, run } = useAction();
  return (
    <div className="space-y-3 border-t border-border bg-muted/30 px-4 py-3">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>első: {dateTime(row.firstSeen)}</span>
        <span>utolsó: {dateTime(row.lastSeen)}</span>
        <span>összesen: {num(row.count)}×</span>
        <span className="font-mono">{row.fingerprint}</span>
      </div>
      {isLoading ? <Loading /> : !data ? <ErrorNote error={error} /> : null}
      {data ? (
        <>
          <p className="whitespace-pre-wrap wrap-break-word font-mono text-[12px] leading-relaxed">{data.message}</p>
          {data.context ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              {Object.entries(data.context)
                .filter(([, v]) => v != null && v !== "")
                .map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="break-all font-mono">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
                  </div>
                ))}
            </dl>
          ) : null}
          {data.stack ? <pre className="max-h-80 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">{data.stack}</pre> : null}
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {row.resolvedAt ? (
          <Button size="sm" icon={<RotateCcw className="size-3.5" />} busy={busy === "reopen"} onClick={() => void run("reopen", `/api/errors/${row.fingerprint}/reopen`, {}, { success: "Újranyitva", refresh })}>
            Újranyitás
          </Button>
        ) : (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} busy={busy === "resolve"} onClick={() => void run("resolve", `/api/errors/${row.fingerprint}/resolve`, {}, { success: "Megoldottnak jelölve", refresh })}>
            Megoldva
          </Button>
        )}
        <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} busy={busy === "delete"} onClick={() => void run("delete", `/api/errors/${row.fingerprint}/delete`, {}, { success: "Törölve", refresh })}>
          Törlés
        </Button>
      </div>
    </div>
  );
}

export function ErrorsPage() {
  const [status, setStatus] = useState<Status>("open");
  const [source, setSource] = useState<Source>("all");
  const [level, setLevel] = useState<Level>("all");
  const [open, setOpen] = useState<string | null>(null);
  const qs = new URLSearchParams({ status, ...(source !== "all" ? { source } : {}), ...(level !== "all" ? { level } : {}) });
  const listPath = `${LIST_KEY}?${qs}`;
  const refresh = [listPath, "/api/overview"];
  const { data, error, isLoading } = useHub<{ errors: ErrorRow[] }>(listPath, 20_000);
  const now = useNow(30_000);
  const { busy, run } = useAction();
  const rows = data?.errors ?? [];
  const openRows = rows.filter((r) => !r.resolvedAt);

  return (
    <>
      <PageHeader
        title="Hibák"
        lead="A worker, a webszerver, a böngészők és a hub hibái és figyelmeztetései, csoportosítva. Csak itt, a saját adatbázisban: semmi nem megy külső szolgáltatásnak. A megoldott hiba újra előfordulva magától újranyílik."
        actions={
          openRows.length ? (
            <Button
              icon={<Check className="size-4" />}
              busy={busy === "all"}
              onClick={() => void run("all", "/api/errors-resolve-all", { source: source === "all" ? null : source }, { success: (r: { resolved: number }) => `${r.resolved} hiba megoldottnak jelölve`, refresh })}
            >
              {source === "all" ? "Mind megoldva" : `A ${SOURCE_LABEL[source]} hibái megoldva`}
            </Button>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented value={status} onChange={setStatus} options={[{ value: "open", label: "Nyitott" }, { value: "resolved", label: "Megoldott" }, { value: "all", label: "Mind" }]} />
        <Segmented
          value={source}
          onChange={setSource}
          options={[{ value: "all", label: "Minden forrás" }, { value: "worker", label: "Worker" }, { value: "web", label: "Webszerver" }, { value: "client", label: "Böngésző" }, { value: "hub", label: "Hub" }]}
        />
        <Segmented value={level} onChange={setLevel} options={[{ value: "all", label: "Mind" }, { value: "error", label: "Hibák" }, { value: "warn", label: "Figyelmeztetések" }]} />
      </div>
      <Panel bodyClassName="p-0">
        {isLoading ? (
          <Loading className="m-4" />
        ) : !data ? (
          <ErrorNote error={error} className="m-5" />
        ) : !rows.length ? (
          <Empty className="m-4">{status === "open" ? "Nincs nyitott hiba." : "Nincs ilyen hiba."}</Empty>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((r) => {
              const expanded = open === r.fingerprint;
              const tone = levelTone(r);
              return (
                <li key={r.fingerprint}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : r.fingerprint)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-hidden"
                  >
                    <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                    <StatusDot tone={tone} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <Pill tone={tone}>{SOURCE_LABEL[r.source] ?? r.source}</Pill>
                        <span className="truncate font-mono text-[12px] text-muted-foreground">{r.kind}</span>
                        {r.resolvedAt ? <span className="text-[11px] text-muted-foreground">megoldva {ago(r.resolvedAt, now)}</span> : null}
                      </div>
                      <p className="mt-1 truncate text-[13px] font-medium">{r.message}</p>
                    </div>
                    <DayBars days={r.days} tone={tone} />
                    <div className="w-24 shrink-0 text-right">
                      <div className="font-mono text-[13px] font-semibold tabular-nums">{num(r.count)}×</div>
                      <div className="text-[11px] text-muted-foreground">{r.today ? `ma ${num(r.today)} · ` : ""}{ago(r.lastSeen, now)}</div>
                    </div>
                  </button>
                  {expanded ? <ErrorDetail row={r} refresh={refresh} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
