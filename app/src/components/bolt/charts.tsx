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
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { day as fmtDay } from "@/lib/format";

/** The colour for series 1..n, checked for colour-blind readers in this order. Green, amber and red are never used: they mean a state. */
export const SERIES = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--ds-role-on-surface-variant)"];

export interface Series {
  key: string;
  label: string;
  color?: string;
}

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
}: {
  data: Datum[];
  series: Series[];
  xKey?: string;
  stacked?: boolean;
  height?: number;
  format?: (n: number) => string;
  formatX?: (x: string) => string;
  onPick?: (row: Datum) => void;
  horizontal?: boolean;
}) {
  const fx = formatX ?? (xKey === "day" ? fmtDay : (x: string) => x);
  const fv = (v: unknown) => (typeof v === "number" && format ? format(v) : String(v));
  return (
    <div style={{ height }} className="px-2 pt-2" role="img" aria-label={`Bar chart of ${series.map((s) => s.label).join(", ")}`}>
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
              fill={s.color ?? SERIES[i % SERIES.length]}
              isAnimationActive={false}
              maxBarSize={48}
              cursor={onPick ? "pointer" : undefined}
              onClick={onPick ? (d) => onPick((d as { payload?: Datum }).payload ?? (d as unknown as Datum)) : undefined}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Lines over time. Same data shape as `Bars`. */
export function Lines({
  data,
  series,
  xKey = "day",
  height = 220,
  format,
  formatX,
}: {
  data: Datum[];
  series: Series[];
  xKey?: string;
  height?: number;
  format?: (n: number) => string;
  formatX?: (x: string) => string;
}) {
  const fx = formatX ?? (xKey === "day" ? fmtDay : (x: string) => x);
  const fv = (v: unknown) => (typeof v === "number" && format ? format(v) : String(v));
  return (
    <div style={{ height }} className="px-2 pt-2" role="img" aria-label={`Line chart of ${series.map((s) => s.label).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--ds-role-outline-variant)" strokeDasharray="2 3" vertical={false} />
          <XAxis dataKey={xKey} tick={tick} tickFormatter={fx} axisLine={{ stroke: "var(--ds-role-outline)" }} tickLine={false} minTickGap={16} />
          <YAxis tick={tick} tickFormatter={fv} allowDecimals={!!format} axisLine={false} tickLine={false} width={56} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => fv(v)} labelFormatter={(l) => fx(String(l))} />
          {series.length > 1 ? <Legend wrapperStyle={{ fontSize: 11 }} iconSize={8} formatter={legendText} /> : null}
          {series.map((s, i) => (
            <Line key={s.key} dataKey={s.key} name={s.label} stroke={s.color ?? SERIES[i % SERIES.length]} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Share of a total. Use for at most six slices; put a table beside it for the exact numbers. */
export function Donut({
  data,
  height = 200,
  format,
  onPick,
}: {
  data: { name: string; value: number; color?: string }[];
  height?: number;
  format?: (n: number) => string;
  onPick?: (name: string) => void;
}) {
  return (
    <div style={{ height }} className="px-2 pt-2" role="img" aria-label="Share chart">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={1} isAnimationActive={false} onClick={onPick ? (d) => onPick(String((d as { name?: string }).name)) : undefined} cursor={onPick ? "pointer" : undefined}>
            {data.map((d, i) => (
              <Cell key={d.name} fill={d.color ?? SERIES[i % SERIES.length]} stroke="var(--ds-role-surface)" />
            ))}
          </Pie>
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => (typeof v === "number" && format ? format(v) : String(v))} />
          <Legend wrapperStyle={{ fontSize: 11 }} iconSize={8} formatter={legendText} layout="vertical" align="right" verticalAlign="middle" />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
