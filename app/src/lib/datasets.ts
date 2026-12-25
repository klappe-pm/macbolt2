import type { Args } from "./api";
import type { Tone } from "@/components/bolt/primitives";

/**
 * Every piece of data the core collects, described once so any screen, panel or view can show it.
 *
 * A dataset is one core command whose answer holds rows. Each domain lists its datasets in
 * `src/routes/<domain>/datasets.ts` and exports them from its `index.tsx` as `datasets`;
 * `src/routes/registry.tsx` gathers them into `DATASETS`. A panel on a view is a dataset plus a way to
 * show it (table, count, by day, share, list). Every count or chart drawn from a dataset drills into the
 * rows behind it, and every row goes to its record (`detailTo`).
 */

export type FieldKind = "text" | "number" | "money" | "date" | "duration" | "tone" | "path" | "url" | "boolean" | "id" | "enum" | "array" | "bytes";

export interface Field {
  /** The JSON field, or a dotted path ("summary.total"). */
  key: string;
  label: string;
  kind: FieldKind;
  /** Right-aligned and summable in a count panel. */
  numeric?: boolean;
  /** Can group rows (share panels, filters): project names, states, models, kinds. */
  groupable?: boolean;
  /** Shown in mono. */
  mono?: boolean;
  /** Hidden from a table until chosen. */
  secondary?: boolean;
}

export interface Dataset<T = Record<string, unknown>> {
  /** Unique, mono-case id: "running.servers". */
  id: string;
  domain: string;
  title: string;
  /** One line on what a row is: "A program listening on a port, with the project it belongs to." */
  about: string;
  cmd: string;
  args?: Args;
  /**
   * Arguments the command cannot run without that `args` does not hold, such as a record's `id`. A dataset
   * with `needs` belongs to one record's screen: the Views "Add a panel" list leaves it out.
   */
  needs?: string[];
  /** Pulls the rows out of the answer. */
  rows: (answer: unknown) => T[];
  rowKey: (row: T) => string;
  fields: Field[];
  /** The field that is the row's name; shown first and bold. */
  nameField: string;
  /** The field holding the project's full path, so the header context can filter. */
  projectField?: string;
  /** An ISO date or time field rows can be grouped by day on. */
  dateField?: string;
  /** Maps a row to its tint. */
  tone?: (row: T) => Tone | undefined;
  /** The record screen for a row. */
  detailTo?: (row: T) => string | undefined;
  /** The list screen that shows this dataset today. */
  listTo: string;
  /** Needs a slow service (GitHub, Vercel, Supabase, DNS): cached five minutes by the core. */
  slow?: boolean;
  /** How often a panel showing it refreshes, ms. Leave out for the default (60s). */
  refreshMs?: number;
}

/** Reads a dotted path from a row. */
export function pick(row: unknown, key: string): unknown {
  let v: unknown = row;
  for (const part of key.split(".")) {
    if (v == null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}

/** A plain-text or numeric value of a field, for sorting, searching and grouping. */
export function fieldValue(row: unknown, field: Field): string | number | boolean | null {
  const v = pick(row, field.key);
  if (v == null || v === "") return null;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.length;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Rows grouped by the local day of `dateField`, oldest day first. */
export function byDay<T>(rows: T[], dateField: string): { day: string; rows: T[] }[] {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const raw = pick(r, dateField);
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    // A bare day ("2026-12-24") is that day on this Mac, not midnight UTC, which lands a day early west of Greenwich.
    const d = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw as string | number);
    if (Number.isNaN(d.getTime())) continue;
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    m.set(day, [...(m.get(day) ?? []), r]);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => ({ day, rows }));
}

/** Rows grouped by a field's value, largest group first. */
export function byValue<T>(rows: T[], field: Field): { value: string; rows: T[] }[] {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const v = fieldValue(r, field);
    const key = v == null ? "–" : String(v);
    m.set(key, [...(m.get(key) ?? []), r]);
  }
  return [...m.entries()].sort(([, a], [, b]) => b.length - a.length).map(([value, rows]) => ({ value, rows }));
}

/** A dataset over a plain array answer or an object with one array under `path`. */
export function rowsAt<T>(path: string): (answer: unknown) => T[] {
  return (answer) => {
    const v = path ? pick(answer, path) : answer;
    return Array.isArray(v) ? (v as T[]) : [];
  };
}
