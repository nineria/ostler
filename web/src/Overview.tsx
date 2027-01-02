import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Meter, MeterIndicator, MeterLabel, MeterTrack } from "@ui-sdk/react/meter";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Activity } from "./Activity";
import {
  ago,
  bytes,
  lampTone,
  needsAttention,
  percent,
  reasonOf,
  statusOf,
  type Host,
  type Service,
} from "./api";
import { matches } from "./Nav";
import {
  Lamp,
  bulkTargets,
  pill,
  serviceHref,
  useBulk,
  useEditor,
  useMeta,
  type Bulk,
} from "./shared";

function headline(services: Service[], attention: number): string {
  if (services.length === 0) return "No services yet";
  if (attention === 0) return "Everything is in order";
  return `${attention} service${attention === 1 ? " needs" : "s need"} a look`;
}

function Attention({ services }: { services: Service[] }) {
  return (
    <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2" aria-label="Needs a look">
      {services.map((s) => (
        <li key={s.id} data-service={s.id}>
          <a
            href={serviceHref(s.id, "log")}
            className="card flex h-full items-start gap-3 p-4 text-inherit no-underline hover:bg-muted"
          >
            <span className="flex h-[1.35em] items-center">
              <Lamp tone={lampTone(s)} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{s.name}</span>
              <span className="mt-0.5 line-clamp-2 block break-words text-label-2">
                {reasonOf(s)}
              </span>
            </span>
            <span className="flex-none font-medium text-accent">See log</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function Disk({ host }: { host: Host }) {
  const used = host.diskTotal ? (host.disk / host.diskTotal) * 100 : 0;
  return (
    <Meter value={Math.round(used)} className="disk" data-full={used >= 90 || undefined}>
      <MeterLabel>Disk</MeterLabel>
      <span className="num text-label-2">{bytes(host.diskTotal - host.disk)} free</span>
      <MeterTrack>
        <MeterIndicator />
      </MeterTrack>
    </Meter>
  );
}

/** What uses the most CPU or memory on this machine: the services by name, everything else by app. */
function TopUse({ host, services }: { host: Host; services: Service[] }) {
  const [by, setBy] = useState<"cpu" | "mem">("cpu");
  const rows = [...host.top].sort((a, b) => b[by] - a[by]).slice(0, 8);
  const names = new Map(services.map((s) => [s.id, s.name]));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="host-h" className="section-title m-0!">
            Using the most
          </h2>
          <p className="num mt-0.5 mb-0 text-[13px] text-label-2">
            {percent(host.cpu)} of all CPU and {bytes(host.mem)} of {bytes(host.memTotal)} memory in
            use. In the list, 100% CPU is one core.
          </p>
        </div>
        <SegmentedControl
          aria-label="Sort by"
          value={by}
          onValueChange={(v) => setBy(v as "cpu" | "mem")}
          className="w-auto"
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="cpu">CPU</SegmentedControlItem>
          <SegmentedControlItem value="mem">Memory</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div className="card overflow-hidden">
        <table className="services" aria-labelledby="host-h">
          <thead>
            <tr>
              <th>Name</th>
              <th className="text-right">CPU</th>
              <th className="text-right">Memory</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.service ? `service:${g.service}` : `app:${g.name}`}>
                <td className="py-2! break-words">
                  {g.service ? (
                    <a href={serviceHref(g.service)} className="mr-2 font-semibold text-inherit">
                      {names.get(g.service) ?? g.service}
                    </a>
                  ) : (
                    <span className="mr-2">{g.name}</span>
                  )}
                  <span className="inline-block text-[13px] text-label-2">
                    {[g.service && "Service", g.count > 1 && `${g.count} processes`]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </td>
                <td
                  className={`num text-right whitespace-nowrap ${by === "cpu" ? "font-semibold" : "text-label-2"}`}
                >
                  {percent(g.cpu)}
                </td>
                <td
                  className={`num text-right whitespace-nowrap ${by === "mem" ? "font-semibold" : "text-label-2"}`}
                >
                  {bytes(g.mem)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type Key = "name" | "status" | "cpu" | "mem" | "since" | "restarts";

const RANK = { bad: 0, warn: 1, good: 2, idle: 3 };
const COLUMNS: { key: Key; label: string; value: (s: Service) => number | string; num?: true }[] = [
  { key: "name", label: "Name", value: (s) => s.name.toLowerCase() },
  { key: "status", label: "Status", value: (s) => RANK[lampTone(s)] },
  { key: "cpu", label: "CPU", value: (s) => -(s.use?.cpu ?? -1), num: true },
  { key: "mem", label: "Memory", value: (s) => -(s.use?.mem ?? -1), num: true },
  { key: "since", label: "Up for", value: (s) => s.since, num: true },
  { key: "restarts", label: "Restarts", value: (s) => -s.restarts, num: true },
];

/** All services in one table: sort by a column, tick several and act on them together. */
function ServiceTable({ services }: { services: Service[] }) {
  const [sort, setSort] = useState<{ key: Key; flip: boolean } | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const bulk = useBulk();
  const column = COLUMNS.find((c) => c.key === sort?.key);
  const rows = column
    ? [...services].sort((a, b) => {
        const [x, y] = [column.value(a), column.value(b)];
        return (x < y ? -1 : x > y ? 1 : 0) * (sort!.flip ? -1 : 1);
      })
    : services;
  const processes = services.filter((s) => s.kind === "process" && !s.disabled);
  const chosen = processes.filter((s) => ticked.has(s.id));
  const tick = (id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const actions: { what: Bulk; label: string }[] = [
    { what: "start", label: "Start" },
    { what: "restart", label: "Restart" },
    { what: "stop", label: "Stop" },
  ];

  return (
    <div className="card overflow-hidden">
      <div className="flex min-h-12 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        {chosen.length === 0 ? (
          <p className="m-0 text-label-2">Tick services to start, restart or stop them together.</p>
        ) : (
          <>
            <p className="m-0 mr-auto font-semibold" role="status">
              {chosen.length} selected
            </p>
            {actions.map(({ what, label }) => {
              const n = bulkTargets(chosen, what).length;
              return (
                n > 0 && (
                  <Button key={what} onClick={() => void bulk(chosen, what)}>
                    {label} {n} selected
                  </Button>
                )
              );
            })}
            <Button onClick={() => setTicked(new Set())}>Clear selection</Button>
          </>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="services">
          <thead>
            <tr>
              <th className="w-10">
                <Checkbox
                  aria-label="Select all processes"
                  checked={
                    chosen.length === 0
                      ? false
                      : chosen.length === processes.length
                        ? true
                        : "indeterminate"
                  }
                  onCheckedChange={(on) =>
                    setTicked(new Set(on === true ? processes.map((s) => s.id) : []))
                  }
                >
                  <CheckboxIndicator />
                </Checkbox>
              </th>
              {COLUMNS.map((c) => {
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    className={c.num ? "text-right" : ""}
                    aria-sort={active ? (sort.flip ? "descending" : "ascending") : undefined}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSort(
                          active
                            ? sort.flip
                              ? null
                              : { key: c.key, flip: true }
                            : { key: c.key, flip: false },
                        )
                      }
                    >
                      {c.label}
                      <span aria-hidden="true">{active ? (sort.flip ? " ↑" : " ↓") : ""}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const st = statusOf(s);
              const missing = s.docker ? "Docker" : "–";
              const why = s.docker ? "Runs in Docker, which Ostler can't measure" : undefined;
              return (
                <tr key={s.id} data-service={s.id}>
                  <td>
                    {s.kind === "process" && !s.disabled && (
                      <Checkbox
                        aria-label={`Select ${s.name}`}
                        checked={ticked.has(s.id)}
                        onCheckedChange={(on) => tick(s.id, on === true)}
                      >
                        <CheckboxIndicator />
                      </Checkbox>
                    )}
                  </td>
                  <td>
                    <a href={serviceHref(s.id)} className="font-semibold text-inherit">
                      {s.name}
                    </a>
                  </td>
                  <td>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium whitespace-nowrap ${pill[lampTone(s)]}`}
                    >
                      <Lamp tone={lampTone(s)} busy={!!s.busy} small />
                      {st.label}
                      {s.errors > 0 && `, ${s.errors} error${s.errors === 1 ? "" : "s"}`}
                    </span>
                  </td>
                  <td className="num text-right" title={why}>
                    {s.use ? percent(s.use.cpu) : <span className="text-label-2">{missing}</span>}
                  </td>
                  <td className="num text-right" title={why}>
                    {s.use ? bytes(s.use.mem) : <span className="text-label-2">{missing}</span>}
                  </td>
                  <td className="num text-right whitespace-nowrap">
                    {s.kind === "task" || s.disabled ? "–" : ago(s.since)}
                  </td>
                  <td className="num text-right">{s.kind === "process" ? s.restarts : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="m-0 px-4 py-6 text-center text-label-2">No service matches.</p>
        )}
      </div>
    </div>
  );
}

export function Overview({
  services,
  host,
  query,
  desktop,
}: {
  services: Service[];
  host?: Host;
  query: string;
  desktop: boolean;
}) {
  const canEdit = useMeta().data?.canEdit === true;
  const openEditor = useEditor();
  const attention = services.filter(needsAttention);
  const running = services.filter((s) => statusOf(s).tone === "good").length;
  return (
    <div className="grid gap-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="title m-0 text-[30px] lg:text-[32px]">
            {headline(services, attention.length)}
          </h1>
          <p className="mt-1.5 mb-0 text-label-2">
            {services.length > 0
              ? `${running} of ${services.length} running${host ? ` on ${host.name}` : ""}`
              : canEdit
                ? "Add a dev server, a health check or a script, and Ostler looks after it."
                : "Add your services to ostler.json, then restart Ostler."}
          </p>
        </div>
        {canEdit && (
          <Button data-variant="solid" onClick={() => openEditor()}>
            New service
          </Button>
        )}
      </header>
      {attention.length > 0 && <Attention services={attention} />}
      {desktop && services.length > 0 && (
        <section aria-labelledby="services-h">
          <h2 id="services-h" className="section-title">
            Services
          </h2>
          <ServiceTable services={services.filter((s) => matches(s, query))} />
        </section>
      )}
      {host && (
        <section aria-labelledby="host-h">
          <TopUse host={host} services={services} />
          <div className="card mt-4 p-4">
            <Disk host={host} />
          </div>
        </section>
      )}
      <section aria-labelledby="recent-h">
        <div className="flex items-baseline justify-between">
          <h2 id="recent-h" className="section-title">
            Recent activity
          </h2>
          <a href="#/activity" className="font-medium text-accent">
            See all
          </a>
        </div>
        <Activity services={services} limit={6} />
      </section>
    </div>
  );
}
