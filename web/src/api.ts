export type ButtonInfo = { id: string; label: string; confirm?: string };
export type LinkInfo = { label: string; path: string };
export type BuildInfo = { ok: boolean; at: number; ms: number };

export type Service = {
  id: string;
  name: string;
  group: string;
  kind: "process" | "check" | "task";
  desc: string;
  state: string;
  ready: boolean;
  detail?: string;
  note?: string;
  busy?: string;
  since: number;
  restarts: number;
  want: boolean;
  pid?: number;
  disabled: boolean;
  errors: number;
  warnings: number;
  build?: BuildInfo;
  blocker?: { port: number; pid: number; cmd: string };
  buttons: ButtonInfo[];
  links: LinkInfo[];
  /** Runs in a container, so Ostler can't measure it. */
  docker?: boolean;
  use?: Sample;
};

/** What a service uses: CPU as a percentage of the whole machine, memory in bytes. */
export type Sample = { t: number; cpu: number; mem: number };

export type Host = {
  name: string;
  cpus: number;
  cpu: number;
  mem: number;
  memTotal: number;
  disk: number;
  diskTotal: number;
  started: number;
};

/** Something that was done to a service, by you or by Ostler. end is 0 while it runs. */
export type Task = {
  id: number;
  service: string;
  what: string;
  by: "you" | "ostler";
  start: number;
  end: number;
  error?: string;
  count: number;
};

/** One log line: s is where it came from, l how serious it looks, n the service (combined log only). */
export type Line = {
  t: number;
  s: "build" | "run" | "hub";
  l: "info" | "warn" | "error";
  m: string;
  n?: string;
};

export type Tone = "good" | "warn" | "bad" | "idle";
export type Status = { label: string; tone: Tone };

/** Status is always words first; the color only repeats it. */
export function statusOf(s: Service): Status {
  if (s.disabled) return { label: "Disabled", tone: "idle" };
  if (s.kind === "task") {
    if (/\bON\b/.test(s.detail ?? "")) return { label: "On", tone: "good" };
    if (/\bOFF\b/.test(s.detail ?? "")) return { label: "Off", tone: "idle" };
    return { label: "Ready", tone: "idle" };
  }
  if (s.kind === "check") {
    if (s.state === "ok") return { label: "Running", tone: "good" };
    if (s.state === "failing") return { label: "Not responding", tone: "bad" };
    return { label: "Checking", tone: "idle" };
  }
  switch (s.state) {
    case "running":
      return s.ready
        ? { label: "Running", tone: "good" }
        : { label: "Not responding", tone: "warn" };
    case "starting":
      return { label: "Starting", tone: "warn" };
    case "building":
      return { label: "Building", tone: "warn" };
    case "blocked":
      return { label: "Port in use", tone: "warn" };
    case "backoff":
      return { label: "Crashed, retrying", tone: "bad" };
    case "failed":
      return { label: "Build failed", tone: "bad" };
    default:
      return { label: "Stopped", tone: "idle" };
  }
}

/**
 * Ostler wants a login, or has no password yet (setup). Then `here` says whether this browser may choose
 * it, and `page` is the address on Ostler's own computer where that is possible.
 */
export type Locked = { login: "needed" | "setup"; here?: boolean; page?: string };
export class LoginError extends Error {
  constructor(readonly locked: Locked) {
    super("Sign in first.");
  }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`);
  if (res.status === 401) {
    const body = await res.json().catch(() => null);
    throw new LoginError(body?.login === "setup" ? body : { login: "needed" });
  }
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export const getServices = () => get<{ services: Service[]; host?: Host }>("services");
export const getTasks = async () => (await get<{ tasks: Task[] }>("tasks")).tasks;

export type Range = "hour" | "day";

/** The usage history of a service. */
export const getUsage = async (range: Range, id: string) =>
  (await get<{ samples: Sample[] }>(`services/${encodeURIComponent(id)}/usage?range=${range}`))
    .samples;

export type Lines = { cpu: number[]; mem: number[] };

/** The services at the same points in time. CPU is a percentage of the whole machine. */
export type Together = {
  t: number[];
  step: number;
  services: Record<string, Lines>;
};

export const getTogether = (range: Range) => get<Together>(`usage?range=${range}`);

export type ActionResult = { ok: boolean; output?: string; error?: string };

export async function post(path: string, json?: unknown): Promise<ActionResult> {
  try {
    const res = await fetch(`/api/${path}`, {
      method: "POST",
      headers: HEADERS,
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    const body = (await res.json().catch(() => null)) as ActionResult | null;
    if (body) return res.ok ? body : { ...body, ok: false };
    return { ok: false, error: `Ostler answered with ${res.status}.` };
  } catch {
    return { ok: false, error: "Ostler didn't answer." };
  }
}

/** What the config file holds for one service: the page edits this, not the view. */
export type ServiceConfig = {
  id: string;
  name: string;
  group?: string;
  kind: "process" | "check" | "task";
  desc?: string;
  dir?: string;
  build?: string;
  run?: string;
  watch?: string[];
  ready?: string;
  port?: number;
  check?: string;
  interval?: number;
  failInterval?: number;
  slowInterval?: number;
  heartbeat?: { url: string; method?: string; tokenEnv?: string };
  buttons?: { id: string; label: string; cmd: string; confirm?: string }[];
  links?: { label: string; path: string }[];
};

export type Meta = { canEdit: boolean; root?: string; urls?: string[]; login?: "on" | "off" | "" };

export const getMeta = () => get<Meta>("meta");

const HEADERS = { "X-Ostler": "1", "Content-Type": "application/json" };

export async function getConfig(id: string): Promise<ServiceConfig> {
  const res = await fetch(`/api/services/${encodeURIComponent(id)}/config`, { headers: HEADERS });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? String(res.status));
  return res.json();
}

/** Adds (POST), changes (PUT) or deletes a service. Never throws: a failure comes back as ok: false. */
export async function saveService(
  method: "POST" | "PUT" | "DELETE",
  id: string | null,
  body?: ServiceConfig,
): Promise<ActionResult> {
  try {
    const res = await fetch(id ? `/api/services/${encodeURIComponent(id)}` : "/api/services", {
      method,
      headers: HEADERS,
      body: body ? JSON.stringify(body) : undefined,
    });
    return await res.json();
  } catch {
    return { ok: false, error: "Ostler didn't answer." };
  }
}

export function ago(since: number, now = Date.now() / 1000): string {
  const s = Math.max(0, Math.round(now - since));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

export function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

/** A service needs attention when its status is off, or it has logged an error since it started. */
export function needsAttention(s: Service): boolean {
  const tone = statusOf(s).tone;
  return tone === "warn" || tone === "bad" || s.errors > 0;
}

/** The tone a lamp shows: the status, raised to a warning when the service has logged an error. */
export function lampTone(s: Service): Tone {
  const tone = statusOf(s).tone;
  return (tone === "good" || tone === "idle") && s.errors > 0 ? "warn" : tone;
}

/** "for 2 min", but not "for just now". */
export function sinceText(since: number): string {
  const t = ago(since);
  return t === "just now" ? t : `for ${t}`;
}

export function bytes(n: number): string {
  const gb = n / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

export const percent = (n: number) =>
  n > 0 && n < 0.05 ? "<0.1%" : `${n > 0 && n < 9.95 ? n.toFixed(1) : Math.round(n)}%`;

/** Memory as a share of the whole machine, like CPU. */
export const share = (mem: number, total: number) => percent(total ? (mem / total) * 100 : 0);

/** Why a service needs a look, in a few words. */
export function reasonOf(s: Service): string {
  const st = statusOf(s);
  if (s.note) return s.note;
  if (s.kind === "check" && s.state === "failing") return s.detail || "The check fails.";
  if (st.tone === "warn" || st.tone === "bad") return st.label;
  return `${s.errors} error${s.errors === 1 ? "" : "s"} in the log since it started`;
}
