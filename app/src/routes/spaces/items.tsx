import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Empty, Mono, Status } from "@/components/bolt";
import { EditButton, Pick, Quiet, TextBox, type Choice } from "./parts";
import { KIND_LABEL, blankItem, nameOf, type Item, type ItemKind, type Options, type Space, type Step } from "./types";

const TH = "border-b border-rule bg-tint px-1.5 py-1 text-left text-[10px] font-bold tracking-[0.08em] whitespace-nowrap uppercase";
const TD = "px-1.5 py-0.5 align-middle whitespace-nowrap";
const APPS = "space-apps";

const DESKTOPS: Choice[] = [{ value: "0", label: "Current" }, ...Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `Desktop ${i + 1}` }))];

/** What a row says about itself to assistive tech: "item 2". */
const of = (n: number, what: string) => `${what} of item ${n}`;

function TargetCell({ item, n, options, set }: { item: Item; n: number; options?: Options; set: (patch: Partial<Item>) => void }) {
  const label = of(n, "Target");
  switch (item.kind) {
    case "session":
      return (
        <Pick
          label={label}
          value={item.target}
          choices={(options?.runtimes ?? []).map((r) => ({ value: r.name, label: r.installed ? r.name : `${r.name} (not installed)` }))}
          onChange={(target) => set({ target })}
        />
      );
    case "server": {
      const scripts = (item.project && options?.scripts[item.project]) || [];
      return (
        <Pick
          label={label}
          value={item.target}
          choices={scripts.map((s) => ({ value: s.id, label: `${s.name} (${s.file})` }))}
          onChange={(target) => set({ target })}
        />
      );
    }
    case "app":
      return <TextBox label={label} value={item.target} listId={APPS} placeholder="App name" className="w-44" onChange={(target) => set({ target })} />;
    case "url":
      return <TextBox label={label} value={item.target} placeholder="https://" className="w-64" mono onChange={(target) => set({ target })} />;
    case "terminal":
      return <TextBox label={label} value={item.target} placeholder="The project folder" className="w-44" mono onChange={(target) => set({ target })} />;
    default:
      return <TextBox label={label} value={item.target} placeholder="Path inside the project, or ~/…" className="w-56" mono onChange={(target) => set({ target })} />;
  }
}

function WithCell({ item, n, options, set }: { item: Item; n: number; options?: Options; set: (patch: Partial<Item>) => void }) {
  switch (item.kind) {
    case "terminal": {
      const scripts = (item.project && options?.scripts[item.project]) || [];
      const choices: Choice[] = [
        { value: "", label: "A plain shell" },
        ...scripts.map((s) => ({ value: `script:${s.id}`, label: `${s.name} (${s.file})`, group: "This project's scripts" })),
        ...(options?.savedCommands ?? []).filter((c) => c.runnable).map((c) => ({ value: `saved:${c.id}`, label: c.title, group: `Saved: ${c.group || "commands"}` })),
      ];
      return <Pick label={of(n, "Command")} value={item.command ?? ""} choices={choices} onChange={(v) => set({ command: v || null })} />;
    }
    case "session":
      return (
        <Pick
          label={of(n, "Session start")}
          value={item.mode === "new" ? "new" : "resume"}
          choices={[
            { value: "resume", label: "Resume the last session" },
            { value: "new", label: "Start a new session" },
          ]}
          onChange={(mode) => set({ mode })}
        />
      );
    case "app":
      return <TextBox label={of(n, "Opens")} value={item.opens ?? ""} placeholder="Nothing, only the app" className="w-44" mono onChange={(v) => set({ opens: v || null })} />;
    case "server":
      return <Quiet>In {options?.terminalApp ?? "the terminal"}</Quiet>;
    default:
      return <TextBox label={of(n, "Open with")} value={item.app ?? ""} listId={APPS} placeholder="The default app" className="w-36" onChange={(v) => set({ app: v || null })} />;
  }
}

function StateCell({ item, step }: { item: Item; step: Step | null }): ReactNode {
  if (!step) return <Quiet>Save to check</Quiet>;
  if (!step.ready) return <Status tone="warn">{step.problem ?? "Missing"}</Status>;
  if (!item.on) return <Quiet>Off</Quiet>;
  return <Status tone="none">Ready</Status>;
}

/**
 * The ordered "What opens" table. Every cell edits the draft; nothing is written until Save.
 * Rows reorder with the Up and Down buttons, or Option and the arrow keys while a row's control has focus.
 */
export function ItemsTable({
  draft,
  options,
  stepOf,
  selected,
  onSelect,
  onChange,
}: {
  draft: Space;
  options?: Options;
  stepOf: (item: Item) => Step | null;
  selected: string[];
  onSelect: (ids: string[]) => void;
  onChange: (items: Item[]) => void;
}) {
  const items = draft.items;
  const setItem = (id: string, patch: Partial<Item>) => onChange(items.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const move = (index: number, by: number) => {
    const to = index + by;
    if (to < 0 || to >= items.length) return;
    const next = [...items];
    [next[index], next[to]] = [next[to], next[index]];
    onChange(next);
  };
  const add = (kind: ItemKind) => {
    const project = draft.projects[0] ?? null;
    onChange([...items, blankItem(kind, items.map((i) => i.id), project, options)]);
  };
  const projects: Choice[] = [...(draft.projects.length === 1 ? [] : [{ value: "", label: "No project" }]), ...draft.projects.map((p) => ({ value: p, label: nameOf(p) }))];
  const RUNTIME: Record<string, string> = { claude: "Claude Code", codex: "Codex" };
  const setups: Choice[] = [
    { value: "", label: "No setup" },
    ...(options?.setups ?? []).map((s) => ({ value: s.name, label: s.runtime && RUNTIME[s.runtime] ? `${s.name} (${RUNTIME[s.runtime]})` : s.name })),
  ];
  /** A setup is made for one agent tool, so choosing it also sets the item's tool. */
  const withSetup = (item: Item, name: string): Partial<Item> => {
    const runtime = options?.setups.find((s) => s.name === name)?.runtime;
    return { setup: name || null, target: (runtime && RUNTIME[runtime]) || item.target };
  };

  return (
    <div className="min-w-0">
      <datalist id={APPS}>
        {(options?.apps ?? []).map((a) => (
          <option key={a} value={a} />
        ))}
      </datalist>
      {items.length === 0 ? (
        <Empty title="Nothing opens yet" body="Add a terminal, a session, an app, a page, a document, a folder or a server below. They open in the order shown." />
      ) : (
        <div className="overflow-x-auto border-b border-hair">
          <table className="w-max min-w-full border-collapse" aria-label="What opens">
            <thead>
              <tr>
                {["Pick", "#", "On", "Kind", "Target", "With", "Setup", "Project", "Desktop", "Position", "Wait", "State", "Command", "Order"].map((h, i) => (
                  <th key={h} scope="col" className={cn(TH, i === 0 && "pl-4")}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => {
                const n = index + 1;
                const step = stepOf(item);
                const set = (patch: Partial<Item>) => setItem(item.id, patch);
                const picked = selected.includes(item.id);
                return (
                  <tr
                    key={item.id}
                    id={`space-item-${item.id}`}
                    className={cn("border-b border-hair", step && !step.ready && item.on && "bg-warn-soft/70", !item.on && "text-mute")}
                    onKeyDown={(e) => {
                      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                      e.preventDefault();
                      move(index, e.key === "ArrowUp" ? -1 : 1);
                    }}
                  >
                    <td className={cn(TD, "pl-4")}>
                      <Checkbox
                        aria-label={`Select item ${n}`}
                        checked={picked}
                        onCheckedChange={(v) => onSelect(v === true ? [...selected, item.id] : selected.filter((s) => s !== item.id))}
                      />
                    </td>
                    <td className={cn(TD, "text-right tabular-nums")}>{n}</td>
                    <td className={TD}>
                      <Switch size="sm" aria-label={`Item ${n} opens with the space`} checked={item.on} onCheckedChange={(on) => set({ on })} />
                    </td>
                    <td className={cn(TD, "font-semibold")}>{KIND_LABEL[item.kind] ?? item.kind}</td>
                    <td className={TD}>
                      <TargetCell item={item} n={n} options={options} set={set} />
                    </td>
                    <td className={TD}>
                      <WithCell item={item} n={n} options={options} set={set} />
                    </td>
                    <td className={TD}>
                      {item.kind === "session" ? (
                        <Pick label={of(n, "Setup")} value={item.setup ?? ""} choices={setups} onChange={(v) => set(withSetup(item, v))} />
                      ) : (
                        <span className="text-mute/60">–</span>
                      )}
                    </td>
                    <td className={TD}>
                      <Pick label={of(n, "Project")} value={item.project ?? ""} choices={projects} onChange={(v) => set({ project: v || null })} />
                    </td>
                    <td className={TD}>
                      <Pick label={of(n, "Desktop")} value={String(item.desktop)} choices={DESKTOPS} onChange={(v) => set({ desktop: Number(v) })} />
                    </td>
                    <td className={TD}>
                      <TextBox label={of(n, "Position")} value={item.position} placeholder="Anywhere" className="w-28" onChange={(position) => set({ position })} />
                    </td>
                    <td className={TD}>
                      <TextBox
                        label={of(n, "Seconds to wait")}
                        type="number"
                        value={String(item.delay)}
                        className="w-12"
                        onChange={(v) => set({ delay: Math.max(0, Math.min(60, Math.round(Number(v)) || 0)) })}
                      />
                    </td>
                    <td className={cn(TD, "max-w-[340px] overflow-hidden text-ellipsis")} title={step?.problem ?? undefined}>
                      <StateCell item={item} step={step} />
                    </td>
                    <td className={cn(TD, "max-w-[420px] overflow-hidden text-ellipsis")} title={step?.command}>
                      {step ? <Mono>{step.command}</Mono> : <span className="text-mute/60">–</span>}
                    </td>
                    <td className={cn(TD, "pr-4")}>
                      <span className="inline-flex gap-1">
                        <EditButton label="Up" title={`Move item ${n} up`} disabled={index === 0} onClick={() => move(index, -1)} />
                        <EditButton label="Down" title={`Move item ${n} down`} disabled={index === items.length - 1} onClick={() => move(index, 1)} />
                        <EditButton
                          label="Remove"
                          title={`Remove item ${n}`}
                          onClick={() => {
                            onChange(items.filter((i) => i.id !== item.id));
                            onSelect(selected.filter((s) => s !== item.id));
                          }}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1 border-b border-hair px-4 py-1.5">
        <span className="mr-1 text-xs text-mute">Add</span>
        {(Object.keys(KIND_LABEL) as ItemKind[]).map((kind) => (
          <EditButton
            key={kind}
            label={KIND_LABEL[kind]}
            title={`Add a ${KIND_LABEL[kind].toLowerCase()}`}
            disabled={draft.projects.length === 0}
            onClick={() => add(kind)}
          />
        ))}
        {draft.projects.length === 0 ? <span className="text-xs text-mute">Pick a project first.</span> : null}
      </div>
    </div>
  );
}
