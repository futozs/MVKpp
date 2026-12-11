"use client";
import { Archive, Download, Eraser, History, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { bytes, dateTime, duration } from "@/lib/format";
import { useAction, useHub } from "@/lib/hooks";
import type { ArchiveMeta, Disk, TaskInfo } from "@/lib/types";
import { PageHeader } from "../shell/Shell";
import { ConfirmDialog } from "../ui/dialog";
import { Button, Empty, ErrorNote, KeyValue, Loading, Meter, Panel, Pill } from "../ui/primitives";
import { TaskConsole } from "./TaskConsole";

type Archives = { archives: ArchiveMeta[]; disk: Disk; running: TaskInfo | null; dockerAvailable: boolean; dir: string };

const CLEANUP_CONFIRM = "TAKARÍT";
const INT = new Intl.NumberFormat("hu-HU");
const ROW_LABEL: [string, string][] = [
  ["veh_ping", "GPS-pont"],
  ["stop_event", "megállóérkezés"],
  ["trip_run", "menet"],
];

export function ArchivePage() {
  const { data, error, isLoading, refetch } = useHub<Archives>("/api/archives", 15_000);
  const { busy, run } = useAction();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear - 1);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [cleanup, setCleanup] = useState<ArchiveMeta | null>(null);
  const [restore, setRestore] = useState<ArchiveMeta | null>(null);
  const [remove, setRemove] = useState<ArchiveMeta | null>(null);

  if (isLoading) return <Loading />;
  if (!data) return <ErrorNote error={error} />;
  const activeTask = taskId ?? data.running?.id ?? null;
  const locked = Boolean(data.running) || !data.dockerAvailable;
  const years = Array.from({ length: 4 }, (_, i) => thisYear - i);

  const start = async (key: string, path: string, body: unknown = {}) => {
    const r = await run<{ taskId: string }>(key, path, body);
    if (r) setTaskId(r.taskId);
  };

  return (
    <>
      <PageHeader title="Archívum" lead="Évenként egy zip: minden GPS-pont, megállóérkezés, menet és zavar, a menetrendekkel együtt. Az előző év január 2-án magától elkészül; a gépen: data/archive." />
      {!data.dockerAvailable ? <ErrorNote className="mb-5" error="Az archiváláshoz a hubnak látnia kell a Dockert (vagy HUB_DB_CONTAINER-t)." /> : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Panel title="Archiválás most" className="xl:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="h-9 rounded-lg border border-border bg-background px-3 text-[13px] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
              aria-label="Év"
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                  {y === thisYear ? " (részleges)" : ""}
                </option>
              ))}
            </select>
            <Button variant="primary" icon={<Archive className="h-3.5 w-3.5" />} busy={busy === "create"} disabled={locked} onClick={() => void start("create", "/api/archives", { year })}>
              Archívum készítése
            </Button>
          </div>
          {data.running && !taskId ? <p className="mt-2 text-xs text-nosignal">Épp fut: {data.running.title}</p> : null}
          {activeTask ? <TaskConsole className="mt-4" taskId={activeTask} onDone={() => void refetch()} /> : null}
        </Panel>
        <Panel title="Lemez">
          {data.disk ? (
            <>
              <Meter value={data.disk.usedPct} tone={data.disk.usedPct >= 90 ? "crit" : data.disk.usedPct >= 80 ? "warn" : "ok"} label="lemez" />
              <KeyValue className="mt-3" rows={[["szabad", `${data.disk.freeGb} GB`], ["archívumok", bytes(data.archives.reduce((a, b) => a + b.bytes, 0))]]} />
            </>
          ) : (
            <p className="text-xs text-muted-foreground">Az archívum mappája ({data.dir}) nem elérhető.</p>
          )}
        </Panel>
      </div>

      <Panel title={`${data.archives.length} archívum`} className="mt-5">
        {data.archives.length ? (
          <ul className="divide-y divide-border">
            {data.archives.map((a) => {
              const cleaned = Boolean(a.cleanedAt && !a.restoredAt);
              const canClean = !a.partial && a.verified?.ok === true && !cleaned;
              return (
                <li key={a.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12.5px] font-semibold">{a.name}</span>
                      <Pill tone={a.partial ? "info" : "ok"}>{a.partial ? "részleges" : "teljes év"}</Pill>
                      {a.verified ? <Pill tone={a.verified.ok ? "ok" : "crit"}>{a.verified.ok ? "ellenőrizve" : "hibás"}</Pill> : <Pill tone="warn">nincs ellenőrizve</Pill>}
                      {cleaned ? <Pill tone="warn">csak itt van meg</Pill> : null}
                      {a.restoredAt ? <Pill tone="info">visszatöltve</Pill> : null}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {dateTime(a.createdAt)} · {bytes(a.bytes)}
                      {a.durationMs ? ` · ${duration(a.durationMs / 1000)}` : ""}
                      {ROW_LABEL.filter(([k]) => a.rows[k]).map(([k, label]) => ` · ${INT.format(a.rows[k])} ${label}`)}
                    </div>
                    {a.verified && !a.verified.ok ? <p className="mt-1 text-xs text-destructive">{a.verified.error}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    <a href={`/api/archives/${encodeURIComponent(a.name)}/download`} download>
                      <Button size="sm" variant="ghost" icon={<Download className="h-3.5 w-3.5" />}>
                        Letöltés
                      </Button>
                    </a>
                    <Button size="sm" variant="ghost" icon={<ShieldCheck className="h-3.5 w-3.5" />} busy={busy === `verify:${a.name}`} disabled={locked} onClick={() => void start(`verify:${a.name}`, `/api/archives/${encodeURIComponent(a.name)}/verify`)}>
                      Ellenőrzés
                    </Button>
                    <Button size="sm" icon={<History className="h-3.5 w-3.5" />} disabled={locked} onClick={() => setRestore(a)}>
                      Visszatöltés
                    </Button>
                    {canClean ? (
                      <Button size="sm" icon={<Eraser className="h-3.5 w-3.5" />} disabled={locked} onClick={() => setCleanup(a)}>
                        Takarítás
                      </Button>
                    ) : null}
                    {!cleaned ? <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setRemove(a)} aria-label="törlés" /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>Még nincs archívum.</Empty>
        )}
      </Panel>

      <ConfirmDialog
        open={cleanup != null}
        onOpenChange={(o) => !o && setCleanup(null)}
        danger
        title={`${cleanup?.year} takarítása`}
        description={
          <>
            A {cleanup?.year}-es GPS-pontok, megállóérkezések és szakaszidők törlődnek az adatbázisból, és ezután csak a <span className="font-mono text-foreground">{cleanup?.name}</span> fájlban lesznek meg. Előtte a hub újra
            ellenőrzi az archívumot, és csak akkor töröl, ha minden sor benne van. A menetek, zavarok és a havi kimutatások maradnak. Bármikor visszatölthető.
          </>
        }
        confirmLabel="Takarítás"
        requireText={CLEANUP_CONFIRM}
        onConfirm={async (typed) => {
          if (cleanup) await start("cleanup", `/api/archives/${encodeURIComponent(cleanup.name)}/cleanup`, { confirm: typed });
        }}
      />
      <ConfirmDialog
        open={restore != null}
        onOpenChange={(o) => !o && setRestore(null)}
        title={`${restore?.year} visszatöltése`}
        description="Az archívum minden sora visszakerül az adatbázisba. Ami már benne van, azt kihagyja, így többször is futtatható, és semmit nem ír felül."
        confirmLabel="Visszatöltés"
        onConfirm={async () => {
          if (restore) await start("restore", `/api/archives/${encodeURIComponent(restore.name)}/restore`);
        }}
      />
      <ConfirmDialog
        open={remove != null}
        onOpenChange={(o) => !o && setRemove(null)}
        danger
        title="Archívum törlése"
        description={`${remove?.name} (${bytes(remove?.bytes)}) véglegesen törlődik a lemezről. Az adatbázisban lévő adatokhoz nem nyúl.`}
        confirmLabel="Törlés"
        onConfirm={() => remove && run("delete", `/api/archives/${encodeURIComponent(remove.name)}/delete`, {}, { success: "archívum törölve", refresh: ["/api/archives"] })}
      />
    </>
  );
}
