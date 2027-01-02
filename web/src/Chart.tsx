import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { bytes, getUsage, percent, type Range, type Sample } from "./api";
import { useServices } from "./shared";

export const HEIGHT = 132;
export const TOP = 10;
export const BOTTOM = 20;
export const LEFT = 52;
export const SPAN = { hour: 3600, day: 86400 };
const STEP = { hour: 5, day: 300 };

export const time = (t: number) =>
  new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** A round number at or above the highest value, so the axis reads well. */
export function ceiling(max: number, unit: number): number {
  const n = Math.max(max / unit, 1e-9);
  const pow = 10 ** Math.floor(Math.log10(n));
  return ([1, 2, 4, 5, 10].find((m) => m * pow >= n) ?? 10) * pow * unit;
}

/** One measure over time. Point at it, or focus it and use the arrow keys, to read a value. */
function Chart({
  samples,
  pick,
  format,
  top,
  range,
  label,
}: {
  samples: Sample[];
  pick: (s: Sample) => number;
  format: (n: number) => string;
  top: number;
  range: Range;
  label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const end = samples.at(-1)?.t ?? 0;
  // Right after a start the axis covers what there is, from 5 minutes up, so the line isn't a sliver.
  const span = Math.min(SPAN[range], Math.max(end - (samples[0]?.t ?? end), 300));
  const start = end - span;
  const x = (t: number) => LEFT + ((t - start) / span) * (width - LEFT - 6);
  const y = (v: number) => TOP + (1 - Math.min(v / top, 1)) * (HEIGHT - TOP - BOTTOM);

  // A service that was stopped leaves a hole, not a line drawn across it.
  const runs: Sample[][] = [];
  for (const s of samples) {
    const last = runs.at(-1);
    if (last && s.t - last.at(-1)!.t <= STEP[range] * 4) last.push(s);
    else runs.push([s]);
  }
  const line = (r: Sample[]) => r.map((s) => `${x(s.t)},${y(pick(s))}`).join("L");

  const hover = at === null ? undefined : samples[Math.min(at, samples.length - 1)];
  const nearest = (clientX: number) => {
    const px = clientX - box.current!.getBoundingClientRect().left;
    let best = 0;
    samples.forEach((s, i) => {
      if (Math.abs(x(s.t) - px) < Math.abs(x(samples[best].t) - px)) best = i;
    });
    setAt(best);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    const from = at ?? samples.length - 1;
    setAt(Math.max(0, Math.min(samples.length - 1, from + move)));
  };

  return (
    <div
      ref={box}
      className="relative rounded-sm"
      style={{ height: HEIGHT }}
      role="img"
      tabIndex={0}
      aria-label={
        hover
          ? `${label}, ${time(hover.t)}: ${format(pick(hover))}`
          : `${label}. Use the left and right arrow keys to read values.`
      }
      onPointerMove={(e) => samples.length > 0 && nearest(e.clientX)}
      onPointerLeave={() => setAt(null)}
      onKeyDown={onKeyDown}
      onBlur={() => setAt(null)}
    >
      {samples.length < 2 ? (
        <p className="m-0 grid h-full place-items-center text-[13px] text-label-2">
          {range === "day" ? "The first points appear after 10 minutes." : "Measuring…"}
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
              </g>
            ))}
            {[0, 0.5, 1].map((f) => (
              <text
                key={f}
                x={LEFT + f * (width - LEFT - 6)}
                y={HEIGHT - 4}
                textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"}
                className="num fill-label-2 text-[11px]"
              >
                {time(start + f * span)}
              </text>
            ))}
            {runs.map((r) => (
              <g key={r[0].t}>
                <path
                  d={`M${x(r[0].t)},${y(0)}L${line(r)}L${x(r.at(-1)!.t)},${y(0)}Z`}
                  className="fill-accent/10"
                />
                <path
                  d={`M${line(r)}`}
                  fill="none"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  className="stroke-accent"
                />
              </g>
            ))}
            {hover && (
              <>
                <line
                  x1={x(hover.t)}
                  x2={x(hover.t)}
                  y1={TOP}
                  y2={y(0)}
                  className="stroke-label-2"
                />
                <circle
                  cx={x(hover.t)}
                  cy={y(pick(hover))}
                  r="4"
                  strokeWidth="2"
                  className="fill-accent stroke-card"
                />
              </>
            )}
          </svg>
        )
      )}
      {hover && samples.length > 1 && (
        <div
          className="num pointer-events-none absolute top-0 rounded-(--radius-control) border border-line bg-card px-2 py-1 text-[12px] whitespace-nowrap shadow-md"
          style={
            x(hover.t) > width / 2 ? { right: width - x(hover.t) + 10 } : { left: x(hover.t) + 10 }
          }
        >
          <strong>{format(pick(hover))}</strong>{" "}
          <span className="text-label-2">{time(hover.t)}</span>
        </div>
      )}
    </div>
  );
}

export function RangePicker({ range, setRange }: { range: Range; setRange: (r: Range) => void }) {
  return (
    <SegmentedControl
      aria-label="Time range"
      value={range}
      onValueChange={(v) => setRange(v as Range)}
      className="w-auto"
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value="hour">Last hour</SegmentedControlItem>
      <SegmentedControlItem value="day">Last day</SegmentedControlItem>
    </SegmentedControl>
  );
}

/** The top of an axis of percentages: a round number that fits, and never so small that noise looks big. */
export const fit = (peak: number) => Math.max(1, ceiling(peak, 1));

/** What a service used over time, as a share of the whole machine: CPU and memory, side by side. */
export function UsageCharts({ range, id, use }: { range: Range; id: string; use?: Sample }) {
  const { data = [], isPlaceholderData } = useQuery({
    queryKey: ["usage", id, range],
    queryFn: () => getUsage(range, id),
    refetchInterval: range === "hour" ? 5000 : 60000,
    placeholderData: (prev, q) => (q?.queryKey[1] === id ? prev : undefined),
  });
  const peakCpu = Math.max(0, ...data.map((s) => s.cpu));
  const peakMem = Math.max(0, ...data.map((s) => s.mem));
  const total = useServices().data?.host?.memTotal ?? 0;
  const ofTotal = (n: number) => (total ? (n / total) * 100 : 0);
  const cards = [
    {
      title: "CPU",
      now: use ? percent(use.cpu) : "–",
      note: `Peak ${percent(peakCpu)}`,
      pick: (s: Sample) => s.cpu,
      format: percent,
      top: fit(peakCpu),
    },
    {
      title: "Memory",
      now: use ? percent(ofTotal(use.mem)) : "–",
      note: `${use ? `${bytes(use.mem)}. ` : ""}Peak ${percent(ofTotal(peakMem))}`,
      pick: (s: Sample) => ofTotal(s.mem),
      format: percent,
      top: fit(ofTotal(peakMem)),
    },
  ];
  return (
    <div
      className={`grid gap-4 transition-opacity md:grid-cols-2 ${isPlaceholderData ? "opacity-50" : ""}`}
    >
      {cards.map((c) => (
        <section key={c.title} aria-label={c.title} className="card p-4">
          <h3 className="m-0 text-[13px] font-medium text-label-2">{c.title}</h3>
          <p className="mt-0.5 mb-3 flex items-baseline gap-2">
            <span className="text-[24px] font-semibold tracking-tight">{c.now}</span>
            <span className="text-[13px] text-label-2">{c.note}</span>
          </p>
          <Chart
            samples={data}
            pick={c.pick}
            format={c.format}
            top={c.top}
            range={range}
            label={c.title}
          />
        </section>
      ))}
    </div>
  );
}
