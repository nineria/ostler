import { useState } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Input } from "@ui-sdk/react/input";
import { lampTone, percent, statusOf, type Service } from "./api";
import { Lamp, serviceHref, textColor, useEditor, useMeta, type ServiceTab } from "./shared";

type By = "group" | "kind" | "status";

const title = (g: string) => (g ? g.charAt(0).toUpperCase() + g.slice(1) : "Other");
const KINDS = { process: "Processes", check: "Checks", task: "Tasks" };
const STATUS = { bad: "Broken", warn: "Needs a look", good: "Running", idle: "Off or idle" };

/** Splits the services into the sections of the chosen view, starred ones first. */
function sections(services: Service[], by: By, starred: Set<string>) {
  const star = services.filter((s) => starred.has(s.id));
  const rest = services.filter((s) => !starred.has(s.id));
  const pick = (id: string, label: string, keep: (s: Service) => boolean) => ({
    id,
    label,
    items: rest.filter(keep),
  });
  const groups =
    by === "group"
      ? [...new Set(services.map((s) => s.group))].map((g) =>
          pick(g, title(g), (s) => s.group === g),
        )
      : by === "kind"
        ? Object.entries(KINDS).map(([k, label]) => pick(k, label, (s) => s.kind === k))
        : Object.entries(STATUS).map(([t, label]) => pick(t, label, (s) => lampTone(s) === t));
  return [{ id: "*", label: "Starred", items: star }, ...groups].filter((g) => g.items.length);
}

export const matches = (s: Service, query: string) => {
  const q = query.trim().toLowerCase();
  return `${s.name} ${s.id} ${s.group} ${statusOf(s).label}`.toLowerCase().includes(q);
};

export function Search({ query, setQuery }: { query: string; setQuery: (q: string) => void }) {
  return (
    <Input
      id="service-search"
      type="search"
      aria-label="Search services"
      placeholder="Search services"
      value={query}
      onValueChange={setQuery}
    />
  );
}

/** Every service, grouped the way you choose. */
export function ServiceTree({
  services,
  query,
  starred,
  selected,
  tab,
}: {
  services: Service[];
  query: string;
  starred: Set<string>;
  selected?: string;
  tab?: ServiceTab;
}) {
  const [by, setBy] = useState<By>(() => {
    try {
      const v = localStorage.getItem("ostler.view");
      return v === "kind" || v === "status" ? v : "group";
    } catch {
      return "group";
    }
  });
  const canEdit = useMeta().data?.canEdit === true;
  const openEditor = useEditor();
  const shown = sections(
    services.filter((s) => matches(s, query)),
    by,
    starred,
  );
  return (
    <>
      <SegmentedControl
        aria-label="Group services by"
        className="grid w-full flex-none grid-cols-3"
        value={by}
        onValueChange={(v) => {
          setBy(v as By);
          try {
            localStorage.setItem("ostler.view", v as string);
          } catch {
            /* the choice still works for this visit */
          }
        }}
      >
        <SegmentedControlIndicator />
        <SegmentedControlItem value="group">Group</SegmentedControlItem>
        <SegmentedControlItem value="kind">Kind</SegmentedControlItem>
        <SegmentedControlItem value="status">Status</SegmentedControlItem>
      </SegmentedControl>
      {shown.length === 0 && services.length > 0 && (
        <p className="px-2 text-label-2">No service matches.</p>
      )}
      {shown.map((g) => (
        <Collapsible key={`${by}:${g.id}`} defaultOpen className="mt-4">
          <div className="flex items-center" data-services={g.items.map((s) => s.id).join(" ")}>
            <CollapsibleTrigger className="tree-group">
              {g.label}
              <span className="num font-normal">{g.items.length}</span>
            </CollapsibleTrigger>
            {canEdit && by === "group" && g.id !== "*" && g.id !== "" && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Add service to ${g.label}`}
                title={`Add service to ${g.label}`}
                onClick={() => openEditor(undefined, g.id)}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M8 3v10M3 8h10"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
          </div>
          <CollapsiblePanel className="p-0">
            <ul className="m-0 list-none p-0">
              {g.items.map((s) => {
                const st = statusOf(s);
                const quiet = st.tone === "good" || st.tone === "idle";
                return (
                  <li key={s.id} data-service={s.id}>
                    <a
                      href={serviceHref(s.id, tab)}
                      className="nav-item"
                      aria-current={s.id === selected ? "page" : undefined}
                    >
                      <Lamp tone={lampTone(s)} busy={!!s.busy} small />
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      <span
                        className={`num flex-none text-[13px] font-normal lg:text-[12px] ${quiet ? "text-label-2" : textColor[st.tone]}`}
                      >
                        {quiet && s.use ? percent(s.use.cpu) : st.tone === "good" ? "" : st.label}
                        {st.tone === "good" && <span className="sr-only"> {st.label}</span>}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ))}
    </>
  );
}
