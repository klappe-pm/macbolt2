import { useEffect, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { ActionButton, fmt, type ActionDef } from "@/components/bolt";

/**
 * Small parts the Changes screens share: a keyboard-reachable way to pick a day a chart shows, and sections
 * a link can land on. A source that is a file is passed to `FieldTable` as a plain string: the shared
 * `Source` turns a path into a link that opens it in the editor.
 */

/** The local day of a time, as the charts key it: "2026-12-24". Empty for a time that cannot be read. */
export const localDay = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The quiet dash DataTable draws for a blank cell, for cells that draw themselves. */
export function Dash() {
  return <span className="text-mute/60">–</span>;
}

/** A section a link can land on: `/repos/<id>#branches`. */
export function Anchor({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="scroll-mt-2">
      {children}
    </div>
  );
}

/** Scrolls to the section the address names (`#branches`) once the screen has its data. */
export function useScrollToHash(ready: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || !hash) return;
    const el = document.getElementById(hash.slice(1));
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
  }, [ready, hash]);
}

/**
 * The days a chart draws, as filter chips, so a day can be picked without a pointer and the choice sits in
 * the address. `to(day)` is the filtered address, `to(null)` the unfiltered one. Only days with something
 * on them are offered, newest first, up to `limit`.
 */
export function DayChips({
  days,
  current,
  to,
  limit = 10,
}: {
  days: { day: string; count: number }[];
  current: string | null;
  to: (day: string | null) => string;
  limit?: number;
}) {
  const offered = days.filter((d) => d.count > 0 || d.day === current).slice(-limit).reverse();
  if (!offered.length && !current) return null;
  const chips: ActionDef[] = [
    { label: "All days", kind: "nav", to: to(null), current: !current },
    ...offered.map<ActionDef>((d) => ({ label: `${fmt.day(d.day)} · ${d.count}`, kind: "nav", to: to(d.day), current: d.day === current })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-hair px-4 py-1" role="group" aria-label="Days">
      {chips.map((c) => (
        <ActionButton key={c.label} action={c} />
      ))}
    </div>
  );
}
