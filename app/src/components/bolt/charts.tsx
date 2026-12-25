import type { KeyboardEvent } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Sector,
  Tooltip,
  XAxis,
  YAxis,
  type BarShapeProps,
  type PieSectorShapeProps,
} from "recharts";
import { day as fmtDay } from "@/lib/format";
import type { Tone } from "./primitives";

/** Enter or Space on a focused bar or slice does what a click does. */
function pickOn(e: KeyboardEvent<SVGElement>, pick: () => void) {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  pick();
}

/** A focused bar or slice shows a blue stroke, the way a focused button shows its ring. */
const FOCUS = "outline-none focus-visible:stroke-act focus-visible:[stroke-width:2px]";

/** The colour for series 1..n, checked for colour-blind readers in this order. Green, amber and red are never used: they mean a state. */
export const SERIES = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--ds-role-on-surface-variant)"];

export interface Series {
  key: string;
  label: string;
  /** A state colour by meaning (green running, amber check, red failing). Wins over `color`. */
  tone?: Tone;
  color?: string;
}

/** The role colour each tone stands for, so screens never spell a raw role variable. */
export const TONE_COLOR: Record<Tone, string> = {
  act: "var(--ds-role-primary)",
  go: "var(--ds-role-secondary)",
  warn: "var(--ds-role-tertiary)",
  stop: "var(--ds-role-error)",
  none: "var(--ds-role-on-surface-variant)",
};

/** The fill for series `i`: its tone, else its colour, else the next categorical colour. */
export const seriesColor = (s: { tone?: Tone; color?: string }, i: number) => (s.tone ? TONE_COLOR[s.tone] : s.color ?? SERIES[i % SERIES.length]);

/** Text only a screen reader reads. */
const HIDDEN = "sr-only";

const tick = { fontSize: 11, fill: "var(--ds-role-on-surface-variant)" };
const tooltipStyle = {
  background: "var(--ds-role-surface)",
  border: "1px solid var(--ds-role-outline)",
  borderRadius: 4,
  fontSize: 12,
  color: "var(--ds-role-on-surface)",
};

/** Names are read, so they are in ink; the swatch beside them carries the colour. */
const legendText = (name: unknown) => <span className="text-foreground">{String(name)}</span>;

type Datum = Record<string, string | number | null | undefined>;

/**
 * Bars over time, one bar (or stack) per day. `data` rows carry `xKey` (an ISO day by default)
 * plus one number per series. Click a bar to drill in.
 *
 * A chart with `onPick` is a group of buttons (each bar can be reached with Tab and pressed with Enter or
 * Space); without one it is a picture.
 */
export function Bars({
  data,
  series,
  xKey = "day",
  stacked = true,
  height = 220,
  format,
  formatX,
  onPick,
  horizontal,
  label: named,
}: {
  data: Datum[];
  series: Series[];
  xKey?: string;
  stacked?: boolean;
  height?: number;
  format?: (n: number) => string;
  formatX?: (x: string) => string;
  /** Called with the bar's row and, for a stack, the series that was picked. */
  onPick?: (row: Datum, seriesKey: string) => void;
  horizontal?: boolean;
  /** What the chart shows, read aloud in place of the generic "Bar chart of …". */
  label?: string;
}) {
  const fx = formatX ?? (xKey === "day" ? fmtDay : (x: string) => x);
  const fv = (v: unknown) => (typeof v === "number" && format ? format(v) : String(v));
  // The mouse click stays on the Bar itself; the shape only adds what the keyboard needs.
  const pickable = (s: Series) => (p: BarShapeProps) => {
    const row = (p.payload ?? {}) as Datum;
    const drawn = p.width > 0 && p.height > 0;
    return (
      <rect
        x={p.x}
        y={p.y}
        width={p.width}
        height={p.height}
        fill={p.fill}
        role="button"
        tabIndex={drawn ? 0 : -1}
        aria-label={`${fx(String(row[xKey] ?? ""))}: ${s.label} ${fv(row[s.key])}`}
        className={FOCUS}
        onKeyDown={(e) => pickOn(e, () => onPick?.(row, s.key))}
      />
    );
  };
  const label = named ?? `Bar chart of ${series.map((s) => s.label).join(", ")}`;
  return (
    <div style={{ height }} className="px-2 pt-2" role={onPick ? "group" : "img"} aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout={horizontal ? "vertical" : "horizontal"} margin={{ top: 4, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--ds-role-outline-variant)" strokeDasharray="2 3" vertical={!!horizontal} horizontal={!horizontal} />
          {horizontal ? (
            <>
              <XAxis type="number" tick={tick} tickFormatter={fv} allowDecimals={!!format} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey={xKey} tick={tick} width={140} tickFormatter={fx} axisLine={false} tickLine={false} />
            </>
          ) : (
            <>
              <XAxis dataKey={xKey} tick={tick} tickFormatter={fx} axisLine={{ stroke: "var(--ds-role-outline)" }} tickLine={false} minTickGap={16} />
              <YAxis tick={tick} tickFormatter={fv} allowDecimals={!!format} axisLine={false} tickLine={false} width={56} />
            </>
          )}
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "var(--ds-role-surface-container-low)" }} formatter={(v) => fv(v)} labelFormatter={(l) => fx(String(l))} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 11 }} iconSize={8} formatter={legendText} /> : null}
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId={stacked ? "a" : undefined}
              fill={seriesColor(s, i)}
              isAnimationActive={false}
              maxBarSize={48}
              cursor={onPick ? "pointer" : undefined}
              shape={onPick ? pickable(s) : undefined}
              onClick={onPick ? (d) => onPick((d as { payload?: Datum }).payload ?? (d as unknown as Datum), s.key) : undefined}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Lines over time. Same data shape as `Bars`. With `onPick` a click on the chart picks the nearest point's
 * row, and a list of buttons (one per point, read by screen readers and reached with Tab) does the same.
 */
export function Lines({
  data,
  series,
  xKey = "day",
  height = 220,
  format,
  formatX,
  onPick,
  label: named,
}: {
  data: Datum[];
  series: Series[];
  xKey?: string;
  height?: number;
  format?: (n: number) => string;
  formatX?: (x: string) => string;
  onPick?: (row: Datum) => void;
  label?: string;
}) {
  const fx = formatX ?? (xKey === "day" ? fmtDay : (x: string) => x);
  const fv = (v: unknown) => (typeof v === "number" && format ? format(v) : String(v));
  const label = named ?? `Line chart of ${series.map((s) => s.label).join(", ")}`;
  const pickAt = (state: unknown) => {
    const at = (state as { activeTooltipIndex?: number | string | null } | null)?.activeTooltipIndex;
    const row = at == null ? undefined : data[Number(at)];
    if (row) onPick?.(row);
  };
  return (
    <div style={{ height }} className="relative px-2 pt-2" role={onPick ? "group" : "img"} aria-label={label}>
      {onPick ? (
        // The line has no point a key can reach, so these are the keyboard's way in. Hidden until one has focus,
        // then drawn over the chart, so the focus ring is never on something unseen.
        <ul className={`${HIDDEN} focus-within:not-sr-only focus-within:absolute focus-within:top-2 focus-within:left-2 focus-within:z-10 focus-within:max-h-[calc(100%-1rem)] focus-within:overflow-auto focus-within:rounded-md focus-within:border focus-within:border-hair focus-within:bg-background focus-within:p-1 focus-within:text-xs`}>
          {data.map((row, i) => (
            <li key={i}>
              <button type="button" className="rounded px-1.5 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onPick(row)}>
                {`${fx(String(row[xKey] ?? ""))}: ${series.map((s) => `${s.label} ${fv(row[s.key])}`).join(", ")}`}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 12, bottom: 0, left: 0 }} onClick={onPick ? pickAt : undefined} style={onPick ? { cursor: "pointer" } : undefined}>
          <CartesianGrid stroke="var(--ds-role-outline-variant)" strokeDasharray="2 3" vertical={false} />
          <XAxis dataKey={xKey} tick={tick} tickFormatter={fx} axisLine={{ stroke: "var(--ds-role-outline)" }} tickLine={false} minTickGap={16} />
          <YAxis tick={tick} tickFormatter={fv} allowDecimals={!!format} axisLine={false} tickLine={false} width={56} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => fv(v)} labelFormatter={(l) => fx(String(l))} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 11 }} iconSize={8} formatter={legendText} /> : null}
          {series.map((s, i) => (
            <Line key={s.key} dataKey={s.key} name={s.label} stroke={seriesColor(s, i)} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Share of a total. Use for at most six slices; put a table beside it for the exact numbers.
 * With `onPick` every slice is a button the keyboard can reach; without one the chart is a picture.
 */
export function Donut({
  data,
  height = 200,
  format,
  onPick,
  label = "Share chart",
}: {
  data: { name: string; value: number; color?: string; tone?: Tone }[];
  height?: number;
  format?: (n: number) => string;
  onPick?: (name: string) => void;
  label?: string;
}) {
  const fv = (v: unknown) => (typeof v === "number" && format ? format(v) : String(v));
  const slice = (p: PieSectorShapeProps) => {
    const name = String(p.name ?? "");
    return (
      <g role="button" tabIndex={0} aria-label={`${name}: ${fv(p.value)}`} className={FOCUS} onKeyDown={(e) => pickOn(e, () => onPick?.(name))}>
        <Sector cx={p.cx} cy={p.cy} innerRadius={p.innerRadius} outerRadius={p.outerRadius} startAngle={p.startAngle} endAngle={p.endAngle} cornerRadius={p.cornerRadius} fill={p.fill} stroke={p.stroke} />
      </g>
    );
  };
  return (
    <div style={{ height }} className="px-2 pt-2" role={onPick ? "group" : "img"} aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            innerRadius="55%"
            outerRadius="85%"
            paddingAngle={1}
            isAnimationActive={false}
            shape={onPick ? slice : undefined}
            onClick={onPick ? (d) => onPick(String((d as { name?: string }).name)) : undefined}
            cursor={onPick ? "pointer" : undefined}
          >
            {data.map((d, i) => (
              <Cell key={d.name} fill={seriesColor(d, i)} stroke="var(--ds-role-surface)" />
            ))}
          </Pie>
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => (typeof v === "number" && format ? format(v) : String(v))} />
          <Legend wrapperStyle={{ fontSize: 11 }} iconSize={8} formatter={legendText} layout="vertical" align="right" verticalAlign="middle" />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
