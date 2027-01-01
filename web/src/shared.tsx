import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createConfirm } from "@ui-sdk/react/alert-dialog";
import { createToaster } from "@ui-sdk/react/toast";
import { createContext, useContext } from "react";
import { getMeta, getServices, getTasks, post, type Service, type Tone } from "./api";

export const toast = createToaster();
export const confirm = createConfirm<{
  title: string;
  message: string;
  label: string;
  agent: string;
}>();

// Whole class names, so Tailwind can see them.
export const textColor: Record<Tone, string> = {
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
  idle: "text-label-2",
};

export const pill: Record<Tone, string> = {
  good: "bg-good/12 text-good",
  warn: "bg-warn/12 text-warn",
  bad: "bg-bad/12 text-bad",
  idle: "bg-label-2/12 text-label-2",
};

/** A status lamp. Its shape (circle, triangle, square, ring) says the state even without color. */
export function Lamp({ tone, busy, small }: { tone: Tone; busy?: boolean; small?: boolean }) {
  return (
    <span
      className={`lamp lamp-${tone} ${busy ? "lamp-busy" : ""} ${small ? "lamp-sm" : ""}`}
      aria-hidden="true"
    />
  );
}

export const buttonClass = "w-full lg:w-auto lg:flex-none lg:px-3.5";
export const sectionClass = "m-0 text-[15px] font-semibold lg:text-[13px]";

export function Icon({ children, size = 24 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** The service list, refreshed every 3 seconds, and not at all while the page is hidden. */
export function useServices() {
  return useQuery({
    queryKey: ["services"],
    queryFn: getServices,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
  });
}

/** What was done to the services, newest first. */
export function useTasks() {
  return useQuery({ queryKey: ["tasks"], queryFn: getTasks, refetchInterval: 3000 });
}

/** Whether Ostler lets this page add, change and delete services. */
export function useMeta() {
  return useQuery({ queryKey: ["meta"], queryFn: getMeta, staleTime: Infinity });
}

/** Opens the service editor: for a new service (optionally in a group), or for the one with this id. */
export const EditorContext = createContext<(id?: string, group?: string) => void>(() => {});
export const useEditor = () => useContext(EditorContext);

type ActOptions = {
  path: string;
  doing: string;
  done: string;
  /** Adds an action button, such as Undo, to the success toast. */
  undo?: { label: string; onAction: () => void };
};

/** Presses a button on a service, reports the result in a toast, then refreshes the list. */
export function useAct() {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ path }: ActOptions) => post(path),
    onSuccess: (result, { doing, done, undo }) => {
      const last = result.output?.split("\n").filter(Boolean).at(-1);
      if (result.ok) toast(done, { description: last, action: undo });
      else toast(`${doing} didn't work`, { description: result.error ?? last });
    },
    onError: (_e, { doing }) =>
      toast(`${doing} didn't work`, { description: "Ostler didn't answer." }),
    onSettled: async () => {
      await new Promise((r) => setTimeout(r, 400));
      await client.invalidateQueries({ queryKey: ["services"] });
      await client.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
  return mutation.mutateAsync;
}

export type Bulk = "start" | "stop" | "restart";

/** The services a bulk action would change. */
export const bulkTargets = (services: Service[], what: Bulk) =>
  services.filter((s) => s.kind === "process" && !s.disabled && s.want === (what !== "start"));

const BULK = {
  start: { label: "Start", done: "starting" },
  stop: { label: "Stop", done: "stopped" },
  restart: { label: "Restart", done: "restarting" },
};

/** Starts, stops or restarts several services. Stopping or restarting more than one asks first. */
export function useBulk() {
  const client = useQueryClient();
  return async (services: Service[], what: Bulk) => {
    const list = bulkTargets(services, what);
    if (list.length === 0) return;
    const { label, done } = BULK[what];
    const count = `${list.length} service${list.length === 1 ? "" : "s"}`;
    if (what !== "start" && list.length > 1) {
      const yes = await confirm({
        title: `${label} ${count}?`,
        message: list.map((s) => s.name).join(", "),
        label: `${label} ${list.length}`,
        agent: `${label}s ${count}`,
      });
      if (!yes) return;
    }
    const results = await Promise.all(list.map((s) => post(`services/${s.id}/${what}`)));
    const failed = list.filter((_, i) => !results[i].ok).map((s) => s.name);
    if (failed.length) toast(`${label} didn't work for ${failed.join(", ")}`);
    else toast(`${count} ${done}`);
    await new Promise((r) => setTimeout(r, 400));
    await client.invalidateQueries();
  };
}

export const SERVICE_TABS = ["summary", "log", "activity", "settings"] as const;
export type ServiceTab = (typeof SERVICE_TABS)[number];
export type Page = "overview" | "services" | "activity" | "logs";
export type Route = { kind: Page } | { kind: "service"; id: string; tab: ServiceTab };

export const serviceHref = (id: string, tab: ServiceTab = "summary") =>
  `#/s/${id}${tab === "summary" ? "" : `/${tab}`}`;

function readRoute(): Route {
  const [, a, b, c] = location.hash.split("/");
  if (a === "s" && b)
    return { kind: "service", id: b, tab: SERVICE_TABS.find((t) => t === c) ?? "summary" };
  if (a === "logs" || a === "activity" || a === "services") return { kind: a };
  return { kind: "overview" };
}

export function useRoute(): [Route, (hash: string) => void] {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [route, (hash) => (location.hash = hash)];
}

/** True on a PC-sized window, where the page shows the sidebar and the detail side by side. */
export function useDesktop(): boolean {
  const query = "(min-width: 1024px)";
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const change = () => setOn(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, []);
  return on;
}

/** Starred services, kept in this browser. Storage can be blocked, so every access is guarded. */
export function useStarred(): [Set<string>, (id: string) => void] {
  const key = "ostler.starred";
  const [set, setSet] = useState<Set<string>>(() => {
    try {
      // Stars saved before the rename are still read, then saved under the new key on the next toggle.
      return new Set<string>(
        JSON.parse(localStorage.getItem(key) ?? localStorage.getItem("devhub.starred") ?? "[]"),
      );
    } catch {
      return new Set();
    }
  });
  const toggle = (id: string) =>
    setSet((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      try {
        localStorage.setItem(key, JSON.stringify([...next]));
      } catch {
        /* the star still works for this visit */
      }
      return next;
    });
  return [set, toggle];
}

export function copyText(text: string): boolean {
  // Over plain http (a VPN address, say) the clipboard API is unavailable, so fall back to a hidden field.
  if (navigator.clipboard && window.isSecureContext) {
    void navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}
