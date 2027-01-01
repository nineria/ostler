import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Toggle, ToggleIcon } from "@ui-sdk/react/toggle";
import { Activity } from "./Activity";
import {
  ago,
  getConfig,
  lampTone,
  seconds,
  statusOf,
  type Range,
  type Service,
  type ServiceConfig,
} from "./api";
import { RangePicker, UsageCharts } from "./Chart";
import { LogView } from "./Logs";
import { useServiceActions } from "./ServiceActions";
import {
  Lamp,
  buttonClass,
  copyText,
  pill,
  serviceHref,
  toast,
  useEditor,
  useMeta,
  type ServiceTab,
} from "./shared";

/** Hosts Ostler can be reached on (domain, localhost, LAN, VPN), the current one first. */
function useHosts(): string[] {
  const urls = useMeta().data?.urls ?? [];
  const hosts = [location.hostname];
  for (const u of urls) {
    try {
      const h = new URL(u).hostname;
      if (!hosts.includes(h)) hosts.push(h);
    } catch {
      /* ignore a malformed address */
    }
  }
  return hosts;
}

/** Every address a link opens at: ":8080" is tried on each host, a full URL or "/path" stays as written. */
export function linkUrls(path: string, hosts: string[]): string[] {
  if (path.startsWith(":"))
    return hosts.map((h) => `http://${h.includes(":") ? `[${h}]` : h}${path}`);
  return [path];
}

/** All of a service's addresses, each with a Copy button, to type or send to another device. */
function Addresses({ s }: { s: Service }) {
  const hosts = useHosts();
  if (!s.links.length) return null;
  return (
    <>
      {s.links.map((l) => (
        <section key={`${l.label}${l.path}`} aria-label={l.label} className="card p-4">
          <h3 className="m-0 mb-1 text-[13px] font-medium text-label-2">{l.label}</h3>
          <ul className="m-0 list-none p-0">
            {linkUrls(l.path, hosts).map((u) => (
              <li key={u} className="flex items-center justify-between gap-2 py-0.5">
                <a
                  href={u}
                  target="_blank"
                  rel="noreferrer"
                  className="num min-w-0 truncate text-[15px] text-inherit lg:text-[13px]"
                >
                  {u}
                </a>
                <Button
                  onClick={() =>
                    toast(copyText(u) ? "Copied address" : "Couldn't copy", { description: u })
                  }
                >
                  Copy<span className="sr-only"> {u}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function Actions({ s }: { s: Service }) {
  const openEditor = useEditor();
  const canEdit = useMeta().data?.canEdit === true;
  const { act, ask, path, start, stop, disable, enable, restart, remove, stopped, live } =
    useServiceActions(s);
  const name = <span className="sr-only"> {s.name}</span>;

  // Everything that is rarely needed, or can't be undone, lives in the menu, away from Restart.
  const menu: { value: string; label: string; bad?: boolean; run: () => void }[] = [];
  if (canEdit) menu.push({ value: "edit", label: "Edit", run: () => openEditor(s.id) });
  if (live) menu.push({ value: "disable", label: "Disable", bad: true, run: () => void disable() });
  if (canEdit) menu.push({ value: "delete", label: "Delete", bad: true, run: () => void remove() });

  const secondary: ReactNode[] = [];
  if (s.kind === "process" && live && !stopped) {
    secondary.push(
      <Button key="stop" className={buttonClass} onClick={() => void stop()}>
        Stop{name}
      </Button>,
    );
  }
  if (live) {
    for (const b of s.buttons) {
      secondary.push(
        <Button
          key={b.id}
          className={buttonClass}
          onClick={async () => {
            if (
              b.confirm &&
              !(await ask(`${b.label}?`, b.confirm, b.label, `${b.label} on ${s.name}`))
            )
              return;
            await act({
              path: path(`buttons/${b.id}`),
              doing: b.label,
              done: `${b.label}: done`,
            });
          }}
        >
          {b.label}
          <span className="sr-only"> for {s.name}</span>
        </Button>,
      );
    }
  }
  if (s.disabled) {
    secondary.push(
      <Button key="enable" className={buttonClass} onClick={() => void enable()}>
        Enable{name}
      </Button>,
    );
  }

  return (
    <div className="flex flex-col gap-3" role="group" aria-label={`${s.name} actions`}>
      <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-nowrap lg:justify-end lg:gap-2">
        {s.kind === "process" && live && (
          <Button
            className={buttonClass}
            data-variant="solid"
            onClick={async () => {
              if (stopped) {
                await start();
                return;
              }
              // No question: the build runs first, and a failed build leaves the old version up.
              await restart();
            }}
          >
            {stopped ? "Start" : "Rebuild and restart"}
            {name}
          </Button>
        )}
        {s.blocker && live && (
          <Button
            className={buttonClass}
            data-variant="solid"
            onClick={async () => {
              const b = s.blocker!;
              if (
                !(await ask(
                  `Free port ${b.port}?`,
                  `This stops pid ${b.pid} (${b.cmd}), which is using the port, and then starts ${s.name}.`,
                  "Stop it and start",
                  `Stops pid ${b.pid} on port ${b.port}`,
                ))
              )
                return;
              await act({
                path: path("free-port"),
                doing: `Freeing port ${b.port}`,
                done: `Port ${b.port} freed`,
              });
            }}
          >
            Free port {s.blocker.port} and start
          </Button>
        )}
        {secondary.length > 0 && <div className="grid gap-2.5 lg:contents">{secondary}</div>}
        {menu.length > 0 && (
          <Menu onAction={(v) => menu.find((m) => m.value === v)?.run()}>
            <MenuTrigger className={`${buttonClass} btn`}>
              More<span className="sr-only"> actions for {s.name}</span>
            </MenuTrigger>
            <MenuContent>
              {menu.map((m) => (
                <MenuItem key={m.value} value={m.value} className={m.bad ? "text-bad" : undefined}>
                  {m.label}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        )}
      </div>
      {s.busy && (
        <p className="m-0 text-[15px] text-label-2 lg:text-[13px]" role="status">
          Running “{s.busy}”…
        </p>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-label-2 lg:text-[12px]">{label}</dt>
      <dd className="m-0 mt-0.5 text-[17px] font-medium lg:text-[14px]">{children}</dd>
    </div>
  );
}

function Summary({ s }: { s: Service }) {
  const [range, setRange] = useState<Range>("hour");
  return (
    <div className="grid gap-6">
      <section aria-label="Status" className="card p-4">
        <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-[repeat(auto-fit,minmax(8rem,1fr))]">
          {s.kind !== "task" && !s.disabled && (
            <Fact label={`${statusOf(s).label} for`}>{ago(s.since)}</Fact>
          )}
          <Fact label="Errors">
            <span className={s.errors > 0 ? "text-bad" : ""}>{s.errors}</span>
          </Fact>
          <Fact label="Warnings">
            <span className={s.warnings > 0 ? "text-warn" : ""}>{s.warnings}</span>
          </Fact>
          {s.build && (
            <Fact label="Last build">
              <span className={s.build.ok ? "" : "text-bad"}>
                {s.build.ok ? "Passed" : "Failed"}, {seconds(s.build.ms)}
              </span>
            </Fact>
          )}
          {s.kind === "process" && <Fact label="Restarts">{s.restarts}</Fact>}
          {s.pid && <Fact label="Process id">{s.pid}</Fact>}
        </dl>
        {s.kind !== "process" && s.detail && (
          <p className="mt-4 mb-0 break-words">
            <span className="text-label-2">Last answer: </span>
            {s.detail}
          </p>
        )}
        {s.note && <p className="mt-4 mb-0 font-medium text-warn">{s.note}</p>}
      </section>
      <Addresses s={s} />
      {s.kind === "process" &&
        (s.docker ? (
          <p className="card m-0 p-4 text-label-2">
            This service runs in Docker, so Ostler can't measure its CPU and memory.
          </p>
        ) : (
          <section aria-labelledby="usage-h">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 id="usage-h" className="section-title m-0!">
                Usage
              </h2>
              <RangePicker range={range} setRange={setRange} />
            </div>
            <UsageCharts range={range} id={s.id} cpu={s.use?.cpu} mem={s.use?.mem} />
          </section>
        ))}
    </div>
  );
}

const every = (n?: number) => (n ? `${n} seconds` : "");

/** What ostler.json says about the service. Only shown when this page may edit it. */
function Settings({ s }: { s: Service }) {
  const openEditor = useEditor();
  const { data, error } = useQuery({
    queryKey: ["services", "config", s.id],
    queryFn: () => getConfig(s.id),
    staleTime: 0,
  });
  if (!data)
    return <p className="text-label-2">{error ? `Can't load it: ${error.message}` : "Loading…"}</p>;
  const rows: [string, string | undefined, mono?: boolean][] = [
    ["Id", data.id],
    ["Kind", data.kind],
    ["Group", data.group],
    ["Folder", data.dir, true],
    ["Build command", data.build, true],
    ["Run command", data.run, true],
    ["Watched files", (data.watch ?? []).join("\n"), true],
    ["Port", data.port ? String(data.port) : ""],
    ["Ready when this answers", data.ready, true],
    ["Check command", data.check, true],
    ["Checked every", every(data.interval)],
    ["After a failure", every(data.failInterval)],
    ["While it keeps failing", every(data.slowInterval)],
    ["Heartbeat", data.heartbeat?.url, true],
    ["Buttons", list(data.buttons)],
    ["Links", list(data.links)],
  ];
  return (
    <section aria-label="Settings" className="card">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <p className="m-0 text-label-2">
          Saved in ostler.json. Saving a change restarts the service.
        </p>
        <Button onClick={() => openEditor(s.id)}>Edit settings</Button>
      </div>
      <dl className="m-0">
        {rows
          .filter(([, v]) => v)
          .map(([label, value, mono]) => (
            <div
              key={label}
              className="grid gap-1 border-t border-line px-4 py-2.5 first:border-t-0 md:grid-cols-[12rem_minmax(0,1fr)]"
            >
              <dt className="text-label-2">{label}</dt>
              <dd
                className={`m-0 break-words whitespace-pre-wrap ${mono ? "font-mono text-[0.92em]" : ""}`}
              >
                {value}
              </dd>
            </div>
          ))}
      </dl>
    </section>
  );
}

const list = (items: ServiceConfig["buttons"] | ServiceConfig["links"]) =>
  (items ?? []).map((i) => i.label).join(", ");

export function ServicePage({
  s,
  services,
  tab,
  desktop,
  starred,
  toggleStar,
}: {
  s: Service;
  services: Service[];
  tab: ServiceTab;
  desktop: boolean;
  starred: boolean;
  toggleStar: () => void;
}) {
  const canEdit = useMeta().data?.canEdit === true;
  const tabs: { id: ServiceTab; label: string }[] = [
    { id: "summary", label: "Summary" },
    { id: "log", label: "Log" },
    { id: "activity", label: "Activity" },
    ...(canEdit ? [{ id: "settings" as const, label: "Settings" }] : []),
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : "summary";
  return (
    <div data-service={s.id} className={desktop ? "flex min-h-0 flex-1 flex-col" : ""}>
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h1 className="title m-0 flex flex-wrap items-center gap-x-3 gap-y-2 text-[30px] lg:text-[26px]">
            {s.name}
            <span
              className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-[14px] font-medium tracking-normal lg:px-2.5 lg:py-0.5 lg:text-[12px] ${pill[lampTone(s)]}`}
            >
              <Lamp tone={lampTone(s)} busy={!!s.busy} small />
              {statusOf(s).label}
            </span>
            <Toggle
              className="size-11 flex-none border-0 bg-transparent text-label-2 data-pressed:text-warn lg:size-8"
              pressed={starred}
              onPressedChange={toggleStar}
              aria-label={`Star ${s.name}`}
            >
              <ToggleIcon data-variant="fill">
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m12 3 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z" />
                </svg>
              </ToggleIcon>
            </Toggle>
          </h1>
          <p className="mt-1.5 mb-0 max-w-[65ch] text-label-2">{s.desc}</p>
        </div>
        <Actions s={s} />
      </header>
      <Tabs
        value={current}
        onValueChange={(v) => (location.hash = serviceHref(s.id, v as ServiceTab))}
        className={`mt-5 ${desktop ? "flex min-h-0 flex-1 flex-col" : ""}`}
      >
        <TabsList aria-label={`${s.name} sections`} className="page-tabs">
          {tabs.map((t) => (
            <TabsTab key={t.id} value={t.id}>
              {t.label}
              {t.id === "log" && s.errors > 0 && (
                <span className="num ml-1.5 rounded-full bg-bad/12 px-1.5 text-[12px] text-bad">
                  {s.errors}
                  <span className="sr-only"> errors</span>
                </span>
              )}
            </TabsTab>
          ))}
        </TabsList>
        <TabsPanel value="summary">
          <Summary s={s} />
        </TabsPanel>
        <TabsPanel value="log" className={desktop ? "flex min-h-0 flex-1 flex-col" : ""}>
          <LogView
            url={`/api/services/${s.id}/logs`}
            clearPath={`services/${s.id}/clear`}
            fill={desktop}
          />
        </TabsPanel>
        <TabsPanel value="activity">
          <Activity services={services} only={s.id} />
        </TabsPanel>
        {canEdit && (
          <TabsPanel value="settings">
            <Settings s={s} />
          </TabsPanel>
        )}
      </Tabs>
    </div>
  );
}
