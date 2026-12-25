import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** A plain button for edits that stay on the page until Save. */
export function EditButton({ label, onClick, disabled, title }: { label: string; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <Button size="xs" variant="outline" disabled={disabled} title={title} aria-label={title ?? label} onClick={onClick}>
      {label}
    </Button>
  );
}

const FIELD = "h-6 min-w-0 rounded-sm border border-hair bg-background px-1.5 text-xs outline-none focus-visible:border-act disabled:opacity-50";

export interface Choice {
  value: string;
  label: string;
  group?: string;
}

/** A compact native menu: keyboard friendly and one value. */
export function Pick({
  label,
  value,
  choices,
  onChange,
  className,
  disabled,
}: {
  label: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
}) {
  const all = choices.some((c) => c.value === value) ? choices : [{ value, label: value ? `${value} (not found)` : "Choose" }, ...choices];
  const groups: { name: string; items: Choice[] }[] = [];
  for (const c of all) {
    const name = c.group ?? "";
    const g = groups.find((x) => x.name === name);
    if (g) g.items.push(c);
    else groups.push({ name, items: [c] });
  }
  const option = (c: Choice) => (
    <option key={c.value} value={c.value}>
      {c.label}
    </option>
  );
  return (
    <select aria-label={label} title={label} className={cn(FIELD, "max-w-56", className)} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {groups.map((g) =>
        g.name ? (
          <optgroup key={g.name} label={g.name}>
            {g.items.map(option)}
          </optgroup>
        ) : (
          g.items.map(option)
        ),
      )}
    </select>
  );
}

export function TextBox({
  label,
  value,
  onChange,
  placeholder,
  className,
  listId,
  mono,
  type,
  onEnter,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** The id of a <datalist> with suggestions offered while typing. */
  listId?: string;
  mono?: boolean;
  type?: "text" | "number";
  onEnter?: () => void;
}) {
  return (
    <input
      aria-label={label}
      title={label}
      type={type ?? "text"}
      min={type === "number" ? 0 : undefined}
      max={type === "number" ? 60 : undefined}
      className={cn(FIELD, mono && "font-mono", className)}
      value={value}
      placeholder={placeholder}
      list={listId}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onEnter ? (e) => e.key === "Enter" && onEnter() : undefined}
    />
  );
}

export function Quiet({ children }: { children: ReactNode }) {
  return <span className="text-mute">{children}</span>;
}
