import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  bytes,
  getTogether,
  percent,
  type Host,
  type Lines,
  type Range,
  type Service,
  type Together,
} from "./api";
import { BOTTOM, LEFT, RangePicker, SPAN, TOP, fit, time } from "./Chart";
import { serviceHref } from "./shared";

const HEIGHT = 180;
const COLORS = 8;

type Measure = keyof Lines;
type Layer = { id: string; name: string; color: string; href?: string; lines: Lines };

/** The measured services in their own order, so a color stays with its service. Past 8 they share the last. */
function layersOf(services: Service[], data: Together): Layer[] {
  const measured = services.filter((s) => s.kind === "process" && !s.docker);
  const own = measured.length > COLORS ? COLORS - 1 : COLORS;
  const layers = measured.slice(0, own).flatMap((s, i) => {
    const lines = data.services[s.id];
    return lines
      ? [
          {
            id: s.id,
            name: s.name,
            color: `var(--series-${i + 1})`,
            href: serviceHref(s.id),
            lines,
          },
        ]
      : [];
  });
  const rest = measured.slice(own).flatMap((s) => data.services[s.id] ?? []);
  const sum = (m: Measure) => data.t.map((_, i) => rest.reduce((n, l) => n + l[m][i], 0));
  return rest.length === 0
    ? layers
    : [
        ...layers,
        {
          id: "",
          name: `${rest.length} other services`,
          color: `var(--series-${COLORS})`,
          lines: { cpu: sum("cpu"), mem: sum("mem") },
        },
      ];
}

/** Layers stacked in their colors over time. */
function Stack({
  data,
  layers,
  measure,
  top,
  format,
  range,
  label,
  at,
  setAt,
}: {
  data: Together;
  layers: Layer[];
  measure: Measure;
  top: number;
  format: (n: number) => string;
  range: Range;
  label: string;
  at: number | null;
  setAt: (i: number | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const { t, step } = data;
  const end = t.at(-1) ?? 0;
  const span = Math.min(SPAN[range], Math.max(end - (t[0] ?? end), 300));
  const start = end - span;
  const x = (v: number) => LEFT + ((v - start) / span) * (width - LEFT - 6);
  const y = (v: number) => TOP + (1 - Math.min(v / top, 1)) * (HEIGHT - TOP - BOTTOM);

  // While Ostler was off there is a hole, not a line drawn across it.
  const runs: number[][] = [];
  t.forEach((v, i) => {
    const last = runs.at(-1);
    if (v < start) return;
    if (last && v - t[last.at(-1)!] <= step * 2) last.push(i);
    else runs.push([i]);
  });
  const path = (r: number[], height: (i: number) => number) =>
    r.map((i) => `${x(t[i])},${y(height(i))}`).join("L");

  const floors: number[][] = [t.map(() => 0)];
  for (const l of layers) floors.push(floors.at(-1)!.map((n, i) => n + l.lines[measure][i]));

  const nearest = (clientX: number) => {
    const px = clientX - box.current!.getBoundingClientRect().left;
    let best = t.length - 1;
    t.forEach((v, i) => {
      if (Math.abs(x(v) - px) < Math.abs(x(t[best]) - px)) best = i;
    });
    setAt(best);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(t.length - 1, (at ?? t.length - 1) + move)));
  };
  const all = layers.map((l) => `${l.name} ${format(l.lines[measure][at ?? 0])}`);

  return (
    <div
      ref={box}
      className="rounded-sm"
      style={{ height: HEIGHT }}
      role="img"
      tabIndex={0}
      aria-label={
        at === null
          ? `${label}. Use the left and right arrow keys to read values.`
          : `${label}, ${time(t[at])}: ${all.join(", ")}`
      }
      onPointerMove={(e) => t.length > 1 && nearest(e.clientX)}
      onPointerLeave={() => setAt(null)}
      onKeyDown={(e) => t.length > 1 && onKeyDown(e)}
      onBlur={() => setAt(null)}
    >
      {t.length < 2 ? (
        <p className="m-0 grid h-full place-items-center text-[13px] text-label-2">
          {range === "day" ? "The first points appear after 20 minutes." : "Measuring…"}
        </p>
      ) : (
        width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true" className="block">
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line
                  x1={LEFT}
                  x2={width}
                  y1={y(top * f)}
                  y2={y(top * f)}
                  className="stroke-line"
                />
                <text x={0} y={y(top * f) + 4} className="num fill-label-2 text-[11px]">
                  {format(top * f)}
                </text>
                <text
                  x={LEFT + f * (width - LEFT - 6)}
                  y={HEIGHT - 4}
                  textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"}
                  className="num fill-label-2 text-[11px]"
                >
                  {time(start + f * span)}
                </text>
              </g>
            ))}
            {runs.map((r) => (
              <g key={t[r[0]]}>
                {layers.map((l, n) => (
                  <path
                    key={l.id}
                    d={`M${path(r, (i) => floors[n + 1][i])}L${path([...r].reverse(), (i) => floors[n][i])}Z`}
                    fill={l.color}
                  />
                ))}
              </g>
            ))}
            {at !== null && t[at] >= start && (
              <line x1={x(t[at])} x2={x(t[at])} y1={TOP} y2={y(0)} className="stroke-label" />
            )}
          </svg>
        )
      )}
    </div>
  );
}

/** CPU and memory of all services together, each in its own color. */
export function ServiceCharts({ host, services }: { host: Host; services: Service[] }) {
  const [range, setRange] = useState<Range>("hour");
  const [hover, setAt] = useState<number | null>(null);
  const { data } = useQuery({
    queryKey: ["usage", "", range],
    queryFn: () => getTogether(range),
    refetchInterval: range === "hour" ? 15000 : 60000,
    placeholderData: (prev) => prev,
  });
  if (!data) return null;
  const layers = layersOf(services, data);
  if (layers.length === 0) return null;
  const at = hover === null || data.t.length === 0 ? null : Math.min(hover, data.t.length - 1);
  const docker = services.filter((s) => s.docker && !s.disabled).map((s) => s.name);
  const live = new Map(services.map((s) => [s.id, s.use]));
  const cards = [
    { title: "CPU", measure: "cpu" as const, full: 100 },
    { title: "Memory", measure: "mem" as const, full: host.memTotal },
  ].map((c) => {
    const ofFull = (n: number) => (c.full ? (n / c.full) * 100 : 0);
    const value = (l: Layer) =>
      at !== null || !l.id
        ? (l.lines[c.measure].at(at ?? -1) ?? 0)
        : (live.get(l.id)?.[c.measure] ?? 0);
    const totals = data.t.map((_, i) => layers.reduce((n, l) => n + l.lines[c.measure][i], 0));
    return {
      ...c,
      value,
      format: (n: number) => percent(ofFull(n)),
      size: (n: number) => (c.measure === "mem" ? ` (${bytes(n)})` : ""),
      top: (fit(ofFull(Math.max(0, ...totals))) / 100) * c.full,
      mine: layers.reduce((n, l) => n + value(l), 0),
    };
  });
  return (
    <section aria-labelledby="usage-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="usage-h" className="section-title m-0!">
            Usage
          </h2>
          <p className="mt-0.5 mb-0 text-[13px] text-label-2">
            What your services use, as a share of the whole computer.
          </p>
        </div>
        <RangePicker range={range} setRange={setRange} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {cards.map((c) => (
          <section key={c.title} aria-label={c.title} className="card min-w-0 p-4">
            <div className="mb-3 flex items-baseline gap-2">
              <h3 className="m-0 text-[15px] font-semibold">{c.title}</h3>
              <span className="num">
                <strong>{c.format(c.mine)}</strong>
                <span className="text-[13px] text-label-2">{c.size(c.mine)}</span>
              </span>
              <span className="num ml-auto text-[13px] text-label-2">
                {at === null ? "Now" : `At ${time(data.t[at])}`}
              </span>
            </div>
            <Stack
              data={data}
              measure={c.measure}
              format={c.format}
              range={range}
              at={at}
              setAt={setAt}
              layers={layers}
              top={c.top}
              label={`${c.title} of your services`}
            />
            <ul className="m-0 mt-3 grid list-none gap-x-6 gap-y-1 p-0 text-[13px] sm:grid-cols-2">
              {layers.map((l) => (
                <li key={l.id} className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2.5 flex-none rounded-[3px]"
                    style={{ background: l.color }}
                  />
                  {l.href ? (
                    <a href={l.href} className="truncate text-inherit no-underline hover:underline">
                      {l.name}
                    </a>
                  ) : (
                    <span className="truncate">{l.name}</span>
                  )}
                  <span className="num ml-auto flex-none">
                    {c.format(c.value(l))}
                    <span className="text-label-2">{c.size(c.value(l))}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {docker.length > 0 && (
        <p className="mt-2 mb-0 text-[13px] text-label-2">
          Not shown, because Ostler can't measure inside Docker: {docker.join(", ")}.
        </p>
      )}
    </section>
  );
}
