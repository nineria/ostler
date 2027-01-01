import { useEffect, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Toast, ToastAction, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { Activity } from "./Activity";
import { LoginError, needsAttention, type Locked, type Service } from "./api";
import { Brand } from "./Brand";
import { ContextMenu } from "./ContextMenu";
import { ServiceEditor } from "./Editor";
import { Account, Login } from "./Login";
import { LogView } from "./Logs";
import { Search, ServiceTree } from "./Nav";
import { Overview } from "./Overview";
import { ServicePage } from "./ServicePage";
import {
  EditorContext,
  Icon,
  confirm,
  toast,
  useDesktop,
  useMeta,
  useRoute,
  useServices,
  useStarred,
  type Page,
} from "./shared";

const PAGES: { id: Page; label: string; href: string; icon: ReactNode }[] = [
  {
    id: "overview",
    label: "Overview",
    href: "#/",
    icon: <path d="m4 11 8-7 8 7M6 9.5V20h12V9.5" />,
  },
  {
    id: "services",
    label: "Services",
    href: "#/services",
    icon: <path d="M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01" />,
  },
  {
    id: "activity",
    label: "Activity",
    href: "#/activity",
    icon: <path d="M12 7v5l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4" />,
  },
  { id: "logs", label: "Logs", href: "#/logs", icon: <path d="M5 6h14M5 12h14M5 18h9" /> },
];

function Dialogs() {
  return (
    <>
      <AlertDialog controller={confirm.controller}>
        <AlertDialogBackdrop />
        <AlertDialogContent<{ title: string; message: string; label: string; agent: string }>>
          {(state) => (
            <>
              <div data-slot="stack">
                <AlertDialogTitle>{state.payload?.title}</AlertDialogTitle>
                <AlertDialogDescription>{state.payload?.message}</AlertDialogDescription>
              </div>
              <div data-slot="row">
                <AlertDialogClose>Cancel</AlertDialogClose>
                <AlertDialogClose
                  data-variant="solid"
                  value="confirm"
                  data-agent-confirm={state.payload?.agent}
                >
                  {state.payload?.label}
                </AlertDialogClose>
              </div>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      <ToastRegion toaster={toast} data-agent-hidden>
        {() => (
          <Toast>
            <div data-slot="stack">
              <ToastTitle />
              <ToastDescription />
            </div>
            <ToastAction data-variant="solid" />
          </Toast>
        )}
      </ToastRegion>
    </>
  );
}

/** "/" jumps to the search box on a PC, as in Tilt. */
function useSlashShortcut() {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        e.key !== "/" ||
        e.metaKey ||
        e.ctrlKey ||
        el?.closest("input, textarea, [contenteditable]")
      )
        return;
      const box = document.getElementById("service-search");
      if (box) {
        e.preventDefault();
        box.focus();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

function AllLogs({ services, fill }: { services: Service[]; fill: boolean }) {
  return (
    <LogView
      url="/api/logs"
      clearPath="logs/clear"
      names={Object.fromEntries(services.map((s) => [s.id, s.name]))}
      fill={fill}
      title="All services"
    />
  );
}

export function App() {
  const [editing, setEditing] = useState<{ id?: string; group?: string } | null>(null);
  const meta = useMeta().data;
  const canEdit = meta?.canEdit === true;
  const { data, isError, error } = useServices();
  const [route] = useRoute();
  const desktop = useDesktop();
  const [starred, toggleStar] = useStarred();
  const [query, setQuery] = useState("");
  useSlashShortcut();

  // Each retry clears the query's error for a moment; the form must not be rebuilt under your typing.
  const [locked, setLocked] = useState<Locked | null>(null);
  useEffect(() => {
    if (error instanceof LoginError) setLocked(error.locked);
    else if (data && !error) setLocked(null);
  }, [data, error]);

  if (locked) return <Login locked={locked} />;
  if (data === undefined) {
    return (
      <main className="mx-auto max-w-160 px-4 py-10">
        <p className="text-label-2" role="status">
          {isError ? "Can't reach Ostler." : "Loading…"}
        </p>
      </main>
    );
  }
  const { services, host } = data;
  const selected = route.kind === "service" ? services.find((s) => s.id === route.id) : undefined;
  const attention = services.filter(needsAttention).length;
  // A PC always shows the services in the sidebar, and a deleted service has no page.
  const page: Page | "service" =
    route.kind === "service"
      ? selected
        ? "service"
        : "overview"
      : route.kind === "services" && desktop
        ? "overview"
        : route.kind;

  const tree = (
    <ServiceTree
      services={services}
      query={query}
      starred={starred}
      selected={selected?.id}
      tab={desktop && route.kind === "service" ? route.tab : undefined}
    />
  );
  const account = meta?.login ? <Account hasPassword={meta.login === "on"} /> : null;
  const heading = (text: string) => (
    <h1 className="title mt-0 mb-5 text-[30px] lg:text-[26px]">{text}</h1>
  );
  const content = (
    <>
      {isError && (
        <p className="mt-0 mb-4 font-semibold text-warn" role="status">
          Update failed. Showing the last result.
        </p>
      )}
      {page === "service" && selected && route.kind === "service" ? (
        <ServicePage
          key={selected.id}
          s={selected}
          services={services}
          tab={route.tab}
          desktop={desktop}
          starred={starred.has(selected.id)}
          toggleStar={() => toggleStar(selected.id)}
        />
      ) : page === "logs" ? (
        <>
          {heading("Logs")}
          <AllLogs services={services} fill={desktop} />
        </>
      ) : page === "activity" ? (
        <>
          {heading("Activity")}
          <Activity services={services} />
        </>
      ) : page === "services" ? (
        <>
          {heading("Services")}
          <div className="grid gap-3">
            <Search query={query} setQuery={setQuery} />
            <div>{tree}</div>
          </div>
        </>
      ) : (
        <Overview services={services} host={host} query={query} desktop={desktop} />
      )}
    </>
  );
  const link = (p: (typeof PAGES)[number], className: string) => (
    <a
      key={p.id}
      href={p.href}
      className={className}
      aria-current={
        page === p.id || (p.id === "services" && page === "service") ? "page" : undefined
      }
    >
      <Icon size={desktop ? 18 : 24}>{p.icon}</Icon>
      {p.label}
      {desktop && p.id === "overview" && attention > 0 && (
        <span className="num ml-auto rounded-full bg-warn/12 px-2 text-[12px] font-semibold text-warn">
          {attention}
          <span className="sr-only"> need a look</span>
        </span>
      )}
    </a>
  );

  return (
    <EditorContext.Provider value={(id, group) => setEditing({ id, group })}>
      {desktop ? (
        <div className="grid h-dvh grid-cols-[17rem_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col gap-4 border-r border-line bg-card px-3 pt-4">
            <div className="px-2">
              <Brand />
            </div>
            <nav aria-label="Pages" className="grid gap-0.5">
              {PAGES.filter((p) => p.id !== "services").map((p) => link(p, "nav-item"))}
            </nav>
            <Search query={query} setQuery={setQuery} />
            <nav aria-label="Services" className="-mx-3 min-h-0 flex-1 overflow-y-auto px-3 pb-4">
              {tree}
            </nav>
            {account && <div className="-mt-4 border-t border-line py-2">{account}</div>}
          </aside>
          <main className="flex min-h-0 flex-col overflow-y-auto px-8 py-7">
            <div className="mx-auto flex w-full max-w-[72rem] flex-1 flex-col lg:min-h-0">
              {content}
            </div>
          </main>
        </div>
      ) : (
        <>
          <main className="mx-auto max-w-160 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[calc(var(--tabbar)+env(safe-area-inset-bottom)+24px)]">
            <div className="flex items-center justify-between pb-4">
              <Brand />
              {account}
            </div>
            {content}
          </main>
          <nav
            aria-label="Pages"
            className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-4 border-t border-line bg-card pb-[env(safe-area-inset-bottom)]"
          >
            {PAGES.map((p) => link(p, "tab-item"))}
          </nav>
        </>
      )}
      <ContextMenu services={services} />
      {canEdit && (
        <ServiceEditor
          target={editing}
          groups={[...new Set(services.map((s) => s.group).filter(Boolean))]}
          onClose={() => setEditing(null)}
        />
      )}
      <Dialogs />
    </EditorContext.Provider>
  );
}
