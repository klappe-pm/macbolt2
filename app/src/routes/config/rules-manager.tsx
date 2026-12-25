import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ActionButton, CodeEditor, DataTable, Empty, Go, Mono, Section, Status, Tag, fmt, useCall, useRunAction, type ActionDef, type Column, type Tone } from "@/components/bolt";
import { Gate, dash, show } from "./shared";
import type {
  EffectiveRule,
  EffectiveRules,
  RelatedAnswer,
  RelatedItem,
  RelatedState,
  RuleDraft,
  RuleOverride,
  RuleOverriddenBy,
  RuleOverrideView,
  StoreItem,
  StoreItems,
  StoreRow,
} from "./store-types";

/**
 * The rules manager: a rule is written or edited in MacBolt's store (`configstore.rules.save`), checked against
 * the other rules (`configstore.rules.related`: a pre-check without a model and a semantic check by the local
 * Claude Code CLI), and exported to a new branch of shared-components (`configstore.rules.export`). A global or
 * common rule wins unless a project rule names it in "Overrides a global rule" with the switch on.
 */

const ruleTo = (rowId: number | string) => `/config/store/rules/${fmt.enc(String(rowId))}`;

export const OVERRIDABLE = new Set(["global", "common"]);

const RELATION_WORD: Record<string, string> = {
  overlap: "Overlaps",
  conflict: "Conflicts",
  "needs-override": "Needs an override",
  duplicate: "Duplicate",
  depends: "Depends on it",
};
const RELATION_TONE: Record<string, Tone> = { overlap: "none", conflict: "stop", "needs-override": "warn", duplicate: "warn", depends: "none" };
/** LLM relations the person must answer before saving. */
const MUST_ANSWER = new Set(["conflict", "needs-override"]);

const STATE_WORD: Record<RelatedState, string> = {
  ok: "The semantic check ran.",
  missing: "The Claude Code CLI is not on this Mac, so only the pre-check ran.",
  "signed-out": "The Claude Code CLI is not signed in, so only the pre-check ran.",
  timeout: "The Claude Code CLI did not answer in time, so only the pre-check ran.",
  invalid: "The Claude Code CLI's answer could not be read, so only the pre-check ran.",
  failed: "The Claude Code CLI stopped with an error, so only the pre-check ran.",
};

export const RELATED_NOTE =
  "Checking sends this rule, and the ids, titles, areas, tiers and text of the other rules (a rule this one overrides with the switch on is left out), to the Claude Code CLI on this Mac, which asks the model it is signed in to. It runs with no tools, no MCP servers and no skills, saves no session, and reads no user, project or local settings file, so your hooks, permissions and plugins do not load, and runs in its safe mode, which turns off CLAUDE.md files. Whether it reads its auto-memory folder is not verified. It changes no rule; MacBolt records the check so the save can use it.";

/** Check states in which the CLI could not be asked: the save goes on the pre-check alone and records why. */
export const SKIPPABLE = new Set<RelatedState>(["missing", "timeout", "signed-out"]);

const listOf = (v: unknown): string[] => {
  if (typeof v !== "string") return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
};

/** What the related check reads of a draft besides its overrides. Reasons are never sent, so they are not part of it. */
const baseSig = (d: RuleDraft) => JSON.stringify({ ...d, overrides: undefined });
const pairs = (o: RuleOverride[]) => o.map((x) => ({ rule: x.rule, override: x.override, reason: "" }));

/**
 * True when the overrides differ from those the check read only by turning on rules the check named and that are
 * answered "override", as `configstore.rules.save` allows. Anything else needs a new check.
 */
export function overridesStillChecked(now: RuleOverride[], checked: RuleOverride[], answers: Record<string, Answer>, named: Set<string>): boolean {
  const each = now.every((o) => checked.some((c) => c.rule === o.rule && c.override === o.override) || (o.override && named.has(o.rule) && answers[o.rule] === "override"));
  return each && checked.filter((c) => c.override).every((c) => now.some((o) => o.rule === c.rule && o.override));
}

/**
 * The override entries after the answers: those of the check's time, with each rule answered "override" turned on
 * (added, with no reason, when it was not named). A rule no longer answered "override" goes back to how it was, so
 * changing "Override it" to "Keep both" turns it off again or takes it out. Reasons typed since are kept.
 */
export function withAnswers(base: { picked: RuleOverride[]; on: boolean }, answers: Record<string, Answer>, current: RuleOverride[]): { picked: RuleOverride[]; on: boolean } {
  const ids = Object.keys(answers).filter((id) => answers[id] === "override");
  const reasonOf = (o: RuleOverride) => current.find((c) => c.rule === o.rule)?.reason ?? o.reason;
  if (!ids.length) return { picked: base.picked.map((o) => ({ ...o, reason: reasonOf(o) })), on: base.on };
  // Turning the switch on must not turn on an entry the switch held off.
  const picked = base.picked.map((o) => ({ ...o, override: base.on && o.override }));
  for (const id of ids) {
    const at = picked.findIndex((o) => o.rule === id);
    if (at >= 0) picked[at] = { ...picked[at], override: true };
    else picked.push({ rule: id, override: true, reason: "" });
  }
  return { picked: picked.map((o) => ({ ...o, reason: reasonOf(o) })), on: true };
}

/** One list of related rules: the semantic check's first, then the pre-check's for rules it did not name. */
export function mergeRelated(a: RelatedAnswer | null): RelatedItem[] {
  if (!a) return [];
  const llm = a.llm?.items ?? [];
  const seen = new Set(llm.map((i) => i.id));
  return [...llm, ...a.precheck.filter((i) => !seen.has(i.id))];
}

export type Answer = "override" | "keep" | "edit";

/** True when every conflict or needs-override item of the semantic check has an answer that lets the save go on. */
export function allAnswered(items: RelatedItem[], answers: Record<string, Answer>): boolean {
  return items.filter((i) => i.from === "llm" && MUST_ANSWER.has(i.relation)).every((i) => answers[i.id] === "override" || answers[i.id] === "keep");
}

/** The related rules, each with its answer buttons when `answer` is given. */
export function RelatedList({
  answer,
  items,
  answers,
  canOverride,
  onAnswer,
}: {
  answer?: RelatedAnswer | null;
  items: RelatedItem[];
  answers?: Record<string, Answer>;
  canOverride?: boolean;
  onAnswer?: (item: RelatedItem, a: Answer) => void;
}) {
  const state = answer?.llm?.state;
  return (
    <div className="space-y-2">
      {state ? (
        <p className="text-xs text-mute" role="status">
          {state === "ok" ? <Status tone="go">{STATE_WORD.ok}</Status> : <Status tone="warn">{STATE_WORD[state] ?? state}</Status>} {answer?.llm?.message}
          {answer?.llm?.dropped ? ` ${answer.llm.dropped} items of its answer were dropped.` : ""}
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="text-xs text-mute">No related rules were found.</p>
      ) : (
        <ul className="divide-y divide-hair border-y border-hair" aria-label="Related rules">
          {items.map((i) => {
            const must = i.from === "llm" && MUST_ANSWER.has(i.relation);
            const chosen = answers?.[i.id];
            return (
              <li key={`${i.from}|${i.id}`} className="space-y-1 px-1 py-2" aria-label={i.title || i.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <Go to={ruleTo(i.rowId)}>
                    <span className="font-semibold">{i.title || i.id}</span>
                  </Go>
                  <Mono>{i.id}</Mono>
                  <Tag tone={RELATION_TONE[i.relation]}>{RELATION_WORD[i.relation] ?? i.relation}</Tag>
                  <span className="text-xs text-mute">
                    {i.tier} · {i.from === "llm" ? "semantic check" : "pre-check"} · {Math.round(i.confidence * 100)}%
                  </span>
                  {must && !chosen ? <Status tone="warn">needs an answer</Status> : null}
                </div>
                <p className="text-xs">{i.reason}</p>
                {onAnswer ? (
                  <div className="flex flex-wrap gap-1" role="group" aria-label={`Answer for ${i.id}`}>
                    {canOverride && OVERRIDABLE.has(i.tier) ? (
                      <Button size="xs" variant={chosen === "override" ? "secondary" : "ghost"} aria-pressed={chosen === "override"} onClick={() => onAnswer(i, "override")}>
                        Override it
                      </Button>
                    ) : null}
                    <Button size="xs" variant={chosen === "keep" ? "secondary" : "ghost"} aria-pressed={chosen === "keep"} onClick={() => onAnswer(i, "keep")}>
                      Keep both
                    </Button>
                    <Button size="xs" variant={chosen === "edit" ? "secondary" : "ghost"} aria-pressed={chosen === "edit"} onClick={() => onAnswer(i, "edit")}>
                      Edit my rule
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The sheet's starting values: a new project rule, or an existing rule as the store holds it. */
export function draftFrom(item: StoreItem | null, defaultArea: string): RuleDraft {
  if (!item) return { id: "", title: "", area: defaultArea, tier: "project", projects: [], body: "", overrides: [] };
  const v = (item.value ?? {}) as { overrides?: RuleOverride[] };
  return {
    id: String(item.item.key),
    title: show(item.item.title),
    area: show(item.item.area),
    tier: show(item.item.tier),
    projects: listOf(item.item.projects_json),
    body: item.rule?.parts?.text ?? "",
    overrides: (v.overrides ?? []).map((o) => ({ rule: o.rule, override: !!o.override, reason: o.reason ?? "" })),
  };
}

/**
 * "New project rule" and "Edit": title, area, tier, projects, the text, and "Overrides a global rule" (a switch,
 * off by default, and a picker of global and common rules; on, it needs one). Saving first runs the related
 * check; every conflict or needs-override the semantic check names must be answered before it saves.
 */
export function RuleSheet({ open, onOpenChange, start, editing }: { open: boolean; onOpenChange: (open: boolean) => void; start: RuleDraft; editing: boolean }) {
  const run = useRunAction();
  const navigate = useNavigate();
  const rulesQ = useCall<StoreItems>("configstore.items", { kind: "rules" }, { enabled: open });
  const all = rulesQ.data?.items ?? [];
  const areas = useMemo(() => [...new Set(all.map((r) => show(r.area)).filter(Boolean))].sort(), [all]);
  const targets = all.filter((r) => OVERRIDABLE.has(show(r.tier)) && r.key !== start.id);
  const [d, setD] = useState<RuleDraft>(start);
  const [projectsText, setProjectsText] = useState((start.projects ?? []).join(", "));
  const [overrideOn, setOverrideOn] = useState((start.overrides ?? []).some((o) => o.override));
  const [picked, setPicked] = useState<RuleOverride[]>(start.overrides ?? []);
  // The check: what it read (the draft without overrides, and the overrides as they applied), its answer, and the
  // override entries and switch of that time, which the answers start from.
  const [check, setCheck] = useState<{ base: string; overrides: RuleOverride[]; answer: RelatedAnswer; snapshot: { picked: RuleOverride[]; on: boolean } } | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [busy, setBusy] = useState(false);

  const projects = projectsText.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
  const overrides: RuleOverride[] = d.tier === "project" ? picked.map((o) => ({ ...o, override: overrideOn && o.override })) : [];
  const draft: RuleDraft = { ...d, projects: d.tier === "project" ? projects : [], overrides };
  const checkedItems = check ? mergeRelated(check.answer) : [];
  const fresh = !!check && check.base === baseSig(draft) && overridesStillChecked(overrides, check.overrides, answers, new Set(checkedItems.map((i) => i.id)));
  const items = fresh ? checkedItems : [];
  const llmState = check?.answer.llm?.state;
  // A check whose CLI answer failed or could not be read is run again; one that could not ask the CLI is skipped, said so.
  const unfinished = fresh && (!llmState || (llmState !== "ok" && !SKIPPABLE.has(llmState)));
  const skipped = fresh && !!llmState && SKIPPABLE.has(llmState);
  const suggestion = (rule: string) => checkedItems.find((i) => i.id === rule && i.reason)?.reason;
  const problems: string[] = [];
  if (!editing && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.id)) problems.push("The id is lower case words joined by dashes.");
  if (!editing && all.some((r) => r.key === d.id)) problems.push(`${d.id} is already a rule: pick another id, or edit that rule.`);
  if (!d.title.trim()) problems.push("A title.");
  if (!d.area) problems.push("An area.");
  if (d.tier === "project" && projects.length === 0) problems.push("At least one project.");
  if (!d.body.trim()) problems.push("The rule text.");
  if (d.tier === "project" && overrideOn && !picked.some((o) => o.override)) problems.push("The override is on: select at least one global or common rule to override.");
  if (d.tier === "project" && picked.some((o) => !o.reason.trim())) problems.push("Say why for each rule selected to override.");
  const answered = allAnswered(items, answers);
  const set = (patch: Partial<RuleDraft>) => setD((x) => ({ ...x, ...patch }));
  // Each entry keeps its own setting: the switch turns the selected ones on, and never turns on an entry that was
  // saved off (selecting it again does).
  const toggle = (id: string, on: boolean) => {
    // Unselecting a rule answered "Override it" takes that answer back too, so no answer says it is overridden.
    if (!on && answers[id] === "override")
      setAnswers((x) => {
        const { [id]: _, ...rest } = x;
        return rest;
      });
    setPicked((p) => (on ? [...p.filter((o) => o.rule !== id), { rule: id, override: true, reason: p.find((o) => o.rule === id)?.reason ?? "" }] : p.filter((o) => o.rule !== id)));
  };

  const runCheck = async () => {
    setBusy(true);
    try {
      const r = (await run({ label: "Check related rules", kind: "change", cmd: "configstore.rules.related", args: { rule: draft }, refresh: [] })) as unknown as RelatedAnswer | undefined;
      if (r && Array.isArray(r.precheck)) {
        setCheck({ base: baseSig(draft), overrides: pairs(overrides), answer: r, snapshot: { picked, on: overrideOn } });
        setAnswers({});
      }
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const list = items.filter((i) => answers[i.id]).map((i) => ({ id: i.id, relation: i.relation, from: i.from, answer: answers[i.id] }));
      const skip = skipped && llmState ? { checkSkipped: true, reason: `${STATE_WORD[llmState]} ${check?.answer.llm?.message ?? ""}`.trim() } : {};
      const r = await run({
        label: editing ? `Save ${d.id}` : `Add ${d.id}`,
        kind: "change",
        cmd: "configstore.rules.save",
        args: { rule: draft, answers: list, create: !editing, checkId: check?.answer.checkId, ...skip },
        refresh: ["configstore"],
      });
      if (r?.done && r.ok !== false && typeof r.rowId === "number") {
        onOpenChange(false);
        navigate(ruleTo(r.rowId));
      }
    } finally {
      setBusy(false);
    }
  };
  const onAnswer = (i: RelatedItem, a: Answer) => {
    const next = { ...answers, [i.id]: a };
    setAnswers(next);
    // "Override it" selects the rule as an override, with the switch on; answering otherwise afterwards puts it back
    // as it was at the check. The check stays current for exactly these changes. The reason is the person's to type.
    if (check && (a === "override" || answers[i.id] === "override")) {
      const r = withAnswers(check.snapshot, next, picked);
      setPicked(r.picked);
      setOverrideOn(r.on);
    }
    if (a === "edit") document.getElementById("rule-text")?.scrollIntoView({ block: "center" });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
        <SheetHeader className="border-b-2 border-rule">
          <SheetTitle>{editing ? `Edit ${start.id}` : "New project rule"}</SheetTitle>
          <SheetDescription>Saved in MacBolt's store with a revision. shared-components/rules changes only when the rules are exported to a new branch.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="rule-id">Id</Label>
              <Input id="rule-id" value={d.id} disabled={editing} autoComplete="off" spellCheck={false} onChange={(e) => set({ id: e.target.value.trim() })} placeholder="example-rule" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-title">Title</Label>
              <Input id="rule-title" value={d.title} autoComplete="off" onChange={(e) => set({ title: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-area">Area</Label>
              <Select value={d.area} onValueChange={(v) => set({ area: v })}>
                <SelectTrigger id="rule-area" className="w-full">
                  <SelectValue placeholder="Pick an area" />
                </SelectTrigger>
                <SelectContent>
                  {areas.map((a) => (
                    <SelectItem key={a} value={a}>
                      {a}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-tier">Tier</Label>
              <Select value={d.tier} onValueChange={(v) => set({ tier: v })}>
                <SelectTrigger id="rule-tier" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">Global: every project</SelectItem>
                  <SelectItem value="common">Common: every project that has not opted out</SelectItem>
                  <SelectItem value="project">Project: only the projects named</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {d.tier === "project" ? (
            <div className="space-y-1">
              <Label htmlFor="rule-projects">Projects</Label>
              <Input id="rule-projects" value={projectsText} autoComplete="off" spellCheck={false} onChange={(e) => setProjectsText(e.target.value)} placeholder="demo-project, other-project" />
            </div>
          ) : null}
          <div className="space-y-1" id="rule-text">
            <Label>Rule text</Label>
            <p className="text-xs text-mute">The text under the heading. The heading is the title, and the tier line is written from the tier and projects.</p>
            <CodeEditor value={d.body} onChange={(v) => set({ body: v })} language="markdown" label="Rule text" height="220px" />
          </div>
          {d.tier === "project" ? (
            <fieldset className="space-y-2 border-t border-hair pt-3">
              <legend className="text-[11px] font-extrabold tracking-[0.1em] uppercase">Overrides a global rule</legend>
              <div className="flex items-center gap-2">
                <Switch id="rule-override" checked={overrideOn} onCheckedChange={setOverrideOn} aria-label="Overrides a global rule" />
                <Label htmlFor="rule-override" className="font-normal">
                  {overrideOn ? "On: for this rule's projects, the rules selected stop applying" : "Off: global and common rules apply as well as this one"}
                </Label>
              </div>
              {overrideOn ? (
                <div className="space-y-1" role="group" aria-label="Rules to override">
                  {targets.length === 0 ? <p className="text-xs text-mute">No global or common rule in the store.</p> : null}
                  {targets.map((r) => {
                    const entry = picked.find((o) => o.rule === r.key);
                    return (
                      <div key={r.key} className="space-y-1">
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={!!entry?.override} onChange={(e) => toggle(r.key, e.target.checked)} />
                          <span className="font-semibold">{show(r.title) || r.key}</span>
                          <Mono>{r.key}</Mono>
                          <span className="text-xs text-mute">
                            {show(r.tier)} · {show(r.area)}
                          </span>
                        </label>
                        {entry?.override ? (
                          <Input
                            aria-label={`Why it overrides ${r.key}`}
                            className="ml-6 h-7 w-[calc(100%-1.5rem)]"
                            placeholder={suggestion(r.key) ? `Say why in your words. The check said: ${suggestion(r.key)}` : "Why this project does not follow it"}
                            value={entry.reason}
                            onChange={(e) => setPicked((p) => p.map((o) => (o.rule === r.key ? { ...o, reason: e.target.value } : o)))}
                          />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : picked.length ? (
                <p className="text-xs text-mute">Named but not overriding: {picked.map((o) => o.rule).join(", ")}.</p>
              ) : null}
            </fieldset>
          ) : null}
          <section className="space-y-2 border-t border-hair pt-3" aria-label="Related rules check">
            <h3 className="text-[11px] font-extrabold tracking-[0.1em] uppercase">Related rules</h3>
            <p className="text-xs text-mute" role="note">
              {RELATED_NOTE}
            </p>
            {fresh ? (
              <RelatedList answer={check.answer} items={items} answers={answers} canOverride={d.tier === "project"} onAnswer={onAnswer} />
            ) : check ? (
              <p className="text-xs text-mute">The rule changed since the check: check again before saving.</p>
            ) : null}
          </section>
          {problems.length ? (
            <ul className="list-disc pl-5 text-xs text-warn" aria-label="Before it can be saved">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {fresh && !answered ? <p className="text-xs text-warn">Answer every conflict and needs-override the semantic check found before saving.</p> : null}
          {unfinished ? <p className="text-xs text-warn">The semantic check did not finish: check again before saving.</p> : null}
          {skipped ? <p className="text-xs text-mute">Saving records that the semantic check was skipped, and why.</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {fresh ? (
              <>
                <Button variant="ghost" disabled={busy || problems.length > 0} onClick={() => void runCheck()}>
                  Check again
                </Button>
                <Button disabled={busy || problems.length > 0 || !answered || unfinished} onClick={() => void save()}>
                  {editing ? "Save" : "Add the rule"}
                </Button>
              </>
            ) : (
              <Button disabled={busy || problems.length > 0} onClick={() => void runCheck()}>
                Check related rules, then save
              </Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The buttons over the rules list: a new project rule, and the export of what was edited. */
export function RulesToolbar({ rows }: { rows: StoreRow[] }) {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(0);
  const areas = [...new Set(rows.map((r) => show(r.area)).filter(Boolean))].sort();
  const exportAction: ActionDef = { label: "Export edited rules", kind: "change", cmd: "configstore.rules.export", args: {}, refresh: ["configstore"] };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
      <Button
        size="xs"
        onClick={() => {
          setN((x) => x + 1);
          setOpen(true);
        }}
      >
        New project rule
      </Button>
      <ActionButton action={exportAction} />
      <span className="text-xs text-mute">Export writes a new branch of shared-components in a new worktree, runs the rules' tests there and commits locally. It never pushes.</span>
      {open ? <RuleSheet key={n} open={open} onOpenChange={setOpen} start={draftFrom(null, areas[0] ?? "")} editing={false} /> : null}
    </div>
  );
}

const overrideColumns: Column<RuleOverrideView>[] = [
  { key: "rule", header: "Overrides", value: (o) => o.rule, cell: (o) => (o.target ? <Go to={ruleTo(o.target.rowId)}>{o.target.title || o.rule}</Go> : <Mono>{o.rule}</Mono>) },
  { key: "tier", header: "Tier", value: (o) => o.target?.tier ?? "" },
  {
    key: "state",
    header: "Setting",
    value: (o) => o.state,
    cell: (o) =>
      o.state === "active" ? <Tag tone="warn">On</Tag> : o.state === "off" ? <Tag>Off: both apply</Tag> : <Tag tone="stop">{o.state === "missing" ? "Not in the store" : "Not global or common"}</Tag>,
  },
  { key: "projects", header: "Stops applying to", value: (o) => o.projects.join(", ") || "", cell: (o) => (o.projects.length ? o.projects.join(", ") : dash) },
  { key: "reason", header: "Why", value: (o) => o.reason, hideBlank: true },
  { key: "setAt", header: "Set", value: (o) => o.setAt ?? "", cell: (o) => (o.setAt ? fmt.ago(o.setAt) : dash) },
];

const overriddenByColumns: Column<RuleOverriddenBy>[] = [
  { key: "rule", header: "Project rule", value: (o) => o.rule.id, cell: (o) => <Go to={ruleTo(o.rule.rowId)}>{o.rule.title || o.rule.id}</Go> },
  { key: "state", header: "Setting", value: (o) => (o.override ? "On" : "Off"), cell: (o) => (o.override ? <Tag tone="warn">On</Tag> : <Tag>Off: both apply</Tag>) },
  { key: "projects", header: "This rule stops applying to", value: (o) => o.projects.join(", "), cell: (o) => (o.projects.length ? o.projects.join(", ") : dash) },
  { key: "reason", header: "Why", value: (o) => o.reason, hideBlank: true },
];

/** A rule's own screen: Edit, its overrides with where each applies, who overrides it, and the related check again. */
export function RuleManage({ item }: { item: StoreItem }) {
  const run = useRunAction();
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(0);
  const [related, setRelated] = useState<RelatedAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const r = item.rule;
  if (!r) return null;
  const start = draftFrom(item, show(item.item.area));
  const check = async () => {
    setBusy(true);
    try {
      const a = (await run({ label: "Check related rules", kind: "change", cmd: "configstore.rules.related", args: { rule: start }, refresh: [] })) as unknown as RelatedAnswer | undefined;
      if (a && Array.isArray(a.precheck)) setRelated(a);
    } finally {
      setBusy(false);
    }
  };
  const editable = r.body != null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
        <Button
          size="xs"
          disabled={!editable}
          title={editable ? undefined : "The store keeps no text for this rule."}
          onClick={() => {
            setN((x) => x + 1);
            setOpen(true);
          }}
        >
          Edit
        </Button>
        <Button size="xs" variant="ghost" disabled={!editable || busy} onClick={() => void check()}>
          Check related rules
        </Button>
        {r.edited ? <Status tone="warn">Edited in MacBolt {fmt.ago(r.edited.at)}, not exported yet</Status> : null}
      </div>
      {open ? <RuleSheet key={n} open={open} onOpenChange={setOpen} start={start} editing /> : null}
      {related ? (
        <Section title="Related rules">
          <div className="px-4 py-2">
            <p className="pb-2 text-xs text-mute">{RELATED_NOTE}</p>
            <RelatedList answer={related} items={mergeRelated(related)} />
          </div>
        </Section>
      ) : null}
      {show(item.item.tier) === "project" || (r.overrides?.length ?? 0) > 0 ? (
        <Section title={`Overrides: ${r.overrides?.length ?? 0}`} note="global or common rules this rule replaces for its projects while the setting is on">
          <DataTable
            rows={r.overrides ?? []}
            columns={overrideColumns}
            rowKey={(o) => o.rule}
            id="config.store.rule.overrides"
            empty={{ title: "Overrides nothing", body: "Global and common rules apply to this rule's projects as well. Edit the rule and turn on Overrides a global rule to replace one." }}
          />
        </Section>
      ) : null}
      {r.overriddenBy?.length ? (
        <Section title={`Overridden by: ${r.overriddenBy.length}`}>
          <DataTable rows={r.overriddenBy} columns={overriddenByColumns} rowKey={(o) => o.rule.id} id="config.store.rule.overriddenBy" />
        </Section>
      ) : null}
    </>
  );
}

const effectiveColumns: Column<EffectiveRule>[] = [
  { key: "id", header: "Rule", value: (r) => r.id, cell: (r) => <Go to={ruleTo(r.rowId)}><Mono>{r.id}</Mono></Go> },
  { key: "title", header: "Title", value: (r) => r.title },
  { key: "area", header: "Area", value: (r) => r.area },
  { key: "tier", header: "Tier", value: (r) => r.tier },
  { key: "via", header: "Why it applies", value: (r) => r.via ?? "" },
];

const overriddenColumns: Column<EffectiveRule>[] = [
  { key: "id", header: "Rule", value: (r) => r.id, cell: (r) => <Go to={ruleTo(r.rowId)}><Mono>{r.id}</Mono></Go> },
  { key: "title", header: "Title", value: (r) => r.title },
  { key: "tier", header: "Tier", value: (r) => r.tier },
  {
    key: "by",
    header: "Overridden by",
    value: (r) => (r.by ?? []).map((b) => b.id).join(", "),
    cell: (r) => (
      <span>
        {(r.by ?? []).map((b, i) => (
          <span key={b.id}>
            {i ? ", " : ""}
            <Go to={ruleTo(b.rowId)}>{b.title || b.id}</Go>
          </span>
        ))}
      </span>
    ),
  },
  { key: "reason", header: "Why", value: (r) => (r.by ?? []).map((b) => b.reason).filter(Boolean).join("; "), hideBlank: true },
];

/** The rules each project receives: global and common rules unless an override with the setting on names them. */
export function EffectiveSection() {
  const list = useCall<EffectiveRules>("configstore.rules.effective", {});
  const [project, setProject] = useState<string | null>(null);
  const projects = list.data?.projects ?? [];
  const chosen = project ?? projects[0] ?? null;
  const q = useCall<EffectiveRules>("configstore.rules.effective", { project: chosen ?? "" }, { enabled: !!chosen });
  return (
    <Section title="Effective rules by project" note="a global rule wins unless a project rule overrides it with the setting on">
      {projects.length ? (
        <div className="flex items-center gap-2 border-b border-hair px-4 py-1.5">
          <Label htmlFor="effective-project" className="text-xs">
            Project
          </Label>
          <Select value={chosen ?? ""} onValueChange={setProject}>
            <SelectTrigger id="effective-project" className="h-7 w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {projects.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {!chosen ? (
        <Empty title="No project is named" body="Projects come from the store's scopes and the rules' project lists." />
      ) : (
        <Gate q={q} what="Resolving the rules">
          {(e) => (
            <>
              <p className="border-b border-hair px-4 py-1 text-xs text-mute">
                {e.effective?.length ?? 0} rules apply to {e.project}; {e.overridden?.length ?? 0} overridden
              </p>
              <DataTable rows={e.effective ?? []} columns={effectiveColumns} rowKey={(r) => r.id} rowTo={(r) => ruleTo(r.rowId)} id="config.store.rules.effective" empty={{ title: "No rule applies" }} />
              {e.overridden?.length ? (
                <>
                  <p className="border-y border-hair px-4 py-1 text-xs text-mute">Overridden for {e.project}</p>
                  <DataTable rows={e.overridden} columns={overriddenColumns} rowKey={(r) => r.id} rowTo={(r) => ruleTo(r.rowId)} id="config.store.rules.overridden" />
                </>
              ) : null}
              {e.notes?.length ? (
                <ul className="px-4 py-2 text-xs text-mute">
                  {e.notes.map((n) => (
                    <li key={`${n.rule}|${n.target}`}>
                      <Mono>{n.rule}</Mono> {n.note}: <Mono>{n.target}</Mono>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Gate>
      )}
    </Section>
  );
}
