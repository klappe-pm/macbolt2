"use client"

import * as React from "react"
import { ArrowDownUpIcon, SlidersHorizontalIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { GROUPS, LINKS, MOST_GROUPS, SORTS, cleanGroups, stateName, type BeadsGraph, type GroupBy, type LinkType, type SortBy } from "./model"
import { FIRST_VIEW, type BeadsView, type Look } from "./view-state"
import { useWords } from "./words"

type Choice = readonly [value: string, name: string]

function Pick({ label, value, onPick, choices, className }: { label: string; value: string; onPick: (value: string) => void; choices: readonly Choice[]; className?: string }) {
  const id = React.useId()
  const { say, name: inWords } = useWords()
  return (
    <Field className={className}>
      <FieldLabel htmlFor={id}>{say(label)}</FieldLabel>
      <NativeSelect id={id} className="w-full" value={value} onChange={(event) => onPick(event.target.value)}>
        {choices.map(([key, name]) => <NativeSelectOption key={key} value={key}>{inWords(name)}</NativeSelectOption>)}
      </NativeSelect>
    </Field>
  )
}

type Props = { graph: BeadsGraph; view: BeadsView; set: (part: Partial<BeadsView>) => void }

/** Which of the three ways to look at the same items. */
export function LookPicker({ view, set }: Omit<Props, "graph">) {
  const { say } = useWords()
  return (
    <ToggleGroup type="single" variant="outline" spacing={0} value={view.look} onValueChange={(look) => look && set({ look: look as Look })} aria-label={say("Show As")}>
      <ToggleGroupItem value="tree">Tree</ToggleGroupItem>
      <ToggleGroupItem value="connections">Connections</ToggleGroupItem>
      <ToggleGroupItem value="list">List</ToggleGroupItem>
    </ToggleGroup>
  )
}

const LEVEL_LABELS = ["Organize By", "Then By", "And Then By"]

/** Up to three groupings, the outermost first. Choosing None ends the row there. */
function Organize({ view, set }: Omit<Props, "graph">) {
  const change = (at: number, by: string) => {
    const next = by ? [...view.groups.slice(0, at), by, ...view.groups.slice(at + 1)] : view.groups.slice(0, at)
    set({ groups: cleanGroups(next), inside: [] })
  }
  return LEVEL_LABELS.slice(0, Math.min(MOST_GROUPS, view.groups.length + 1)).map((label, at) => {
    const taken = new Set(view.groups.slice(0, at))
    const free = (Object.entries(GROUPS) as [GroupBy, string][]).filter(([by]) => !taken.has(by))
    return <Pick key={label} label={label} value={view.groups[at] ?? ""} onPick={(by) => change(at, by)} choices={[["", "None"], ...free]} />
  })
}

/** Finding, filtering, sorting and organizing. */
/** How many of the choices differ from what the screen starts with, so a shut panel still says something is set. */
const setCount = (view: BeadsView) => [view.search !== FIRST_VIEW.search, view.level !== FIRST_VIEW.level, view.state !== FIRST_VIEW.state, view.sort !== FIRST_VIEW.sort || view.reverse, view.groups.join() !== FIRST_VIEW.groups.join(), view.done !== FIRST_VIEW.done].filter(Boolean).length

export function Controls({ graph, view, set }: Props) {
  const search = React.useId()
  const done = React.useId()
  const panel = React.useId()
  const { say } = useWords()
  // On a phone the choices would fill the first screen, so there they stay shut until asked for.
  const [open, setOpen] = React.useState(false)
  const changed = setCount(view)
  const states = [...new Set(graph.nodes.map((node) => node.state))].map((state) => [state, stateName(state)] as const)
  const levels = graph.levels.filter((level) => graph.nodes.some((node) => node.level === level.id)).map((level) => [level.id, level.name] as const)
  return (
    <section aria-label={say("Find And Organize")} className="flex flex-col gap-4">
      <Button variant="outline" size="sm" className="w-fit sm:hidden" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}><SlidersHorizontalIcon />{say("Find And Organize")}{changed ? ` (${changed})` : ""}</Button>
      <div id={panel} className={open ? "flex flex-col gap-4" : "hidden flex-col gap-4 sm:flex"}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field>
          <FieldLabel htmlFor={search}>{say("Find By Name")}</FieldLabel>
          <Input id={search} type="search" value={view.search} onChange={(event) => set({ search: event.target.value })} />
        </Field>
        <Pick label="Level" value={view.level} onPick={(level) => set({ level })} choices={[["", say("All Levels")], ...levels]} />
        <Pick label="State" value={view.state} onPick={(state) => set({ state })} choices={[["", say("All States")], ...states]} />
        <div className="flex items-end gap-2">
          <Pick className="min-w-0 flex-1" label="Sort By" value={view.sort} onPick={(sort) => set({ sort: sort as SortBy })} choices={Object.entries(SORTS)} />
          <Button variant="outline" size="icon" aria-label={say("Reverse The Order")} aria-pressed={view.reverse} className="aria-pressed:bg-muted" onClick={() => set({ reverse: !view.reverse })}><ArrowDownUpIcon /></Button>
        </div>
        {view.look === "connections" ? null : <Organize view={view} set={set} />}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Field orientation="horizontal" className="w-fit">
          <Switch id={done} checked={view.done} onCheckedChange={(on) => set({ done: on })} />
          <FieldLabel htmlFor={done}>{say("Show Done")}</FieldLabel>
        </Field>
        {view.look === "connections" ? (
          <ToggleGroup type="multiple" variant="outline" size="sm" className="flex-wrap" value={view.links} onValueChange={(links) => set({ links: links as LinkType[] })} aria-label={say("Connections To Draw")}>
            {Object.entries(LINKS).map(([type, name]) => <ToggleGroupItem key={type} value={type}>{say(name)}</ToggleGroupItem>)}
          </ToggleGroup>
        ) : null}
      </div>
      </div>
    </section>
  )
}
