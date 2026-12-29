"use client"

import * as React from "react"

import { DependencyGraph, HierarchyTree, StatTile, type TreeItem } from "@shared-components/viz"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

import { Controls, LookPicker } from "./controls"
import { Details } from "./details"
import { BeadList, Quiet } from "./list"
import { connectionsOf, forDrawing, groupAt, organize, rowsOf, treeOf, type BeadsGraph, type GraphNode, type Group, type Organized } from "./model"
import { FIRST_VIEW, type BeadsView } from "./view-state"
import { WordsProvider, useWords, type LabelCase, type Words } from "./words"

export type BeadsVisualizerProps = {
  /** What `readGraph` or `beads-visualizer graph` gives. */
  graph: BeadsGraph
  /** What the screen starts with. Anything left out has its first value. */
  start?: Partial<BeadsView>
  /** The item whose details are open at the start. */
  open?: string
  /** Called with a file of the project when a person opens it. Left out, files open on the web when the graph says where. */
  onOpenFile?: (path: string) => void
  /** Inside a page that has its own heading: no title, and the counts as one line of words. */
  embedded?: boolean
  /** Called after each change, for an app that keeps the view. */
  onView?: (view: BeadsView) => void
  /** How the screen's own words are written: Title Case, or sentence case for an app that writes its labels so. A person's own text is never changed. */
  labelCase?: LabelCase
  /** Draws the list in the app's own table. Left out, the list is drawn here. `rows` is every item shown, and `organized` the same items in their groups. */
  renderList?: (list: BeadListProps) => React.ReactNode
}

/** What a list is given: the items shown, the same items in their groups, and what opens one. */
export type BeadListProps = { graph: BeadsGraph; rows: GraphNode[]; organized: Organized | Group; onOpen: (id: string) => void }

type Set = (part: Partial<BeadsView>) => void
const countOf = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

function Figures({ graph, inWords }: { graph: BeadsGraph; inWords?: boolean }) {
  const { say } = useWords()
  const count = (state: string) => graph.nodes.filter((node) => node.kind === "bead" && node.state === state).length
  const figures = [["In Progress", "in_progress"], ["Ready To Start", "ready"], ["Waiting", "waiting"], ["Done", "closed"]]
  if (inWords) return <p className="min-w-0 text-sm text-muted-foreground tabular-nums">{figures.map(([label, state]) => say(`${count(state)} ${label}`)).join(" · ")}</p>
  return <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{figures.map(([label, state]) => <StatTile key={state} label={say(label)} value={count(state)} />)}</div>
}

/** The way back out of an open group. */
function Trail({ project, trail, set }: { project: string; trail: { name: string; path: string[] }[]; set: Set }) {
  const { say, name } = useWords()
  if (!trail.length) return null
  const steps = [{ name: project, path: [] as string[] }, ...trail.map((step) => ({ ...step, name: name(step.name) }))]
  return (
    <nav aria-label={say("Where You Are")}>
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {steps.map((step, at) => (
          <li key={step.path.join(" ")} className="flex items-center gap-2">
            {at ? <span aria-hidden="true" className="text-muted-foreground">/</span> : null}
            {at === steps.length - 1 ? <span aria-current="page" className="font-medium">{step.name}</span> : <Button variant="link" className="h-auto p-0" onClick={() => set({ inside: step.path })}>{step.name}</Button>}
          </li>
        ))}
      </ol>
    </nav>
  )
}

/** A tree in the screen's words: a group and a count are the model's words, and an item's own title is left alone. */
function treeInWords(item: TreeItem, words: Words): TreeItem {
  const own = !item.id?.startsWith("node:")
  return { ...item, label: own ? words.name(item.label) : item.label, detail: item.detail ? words.name(item.detail) : item.detail, children: item.children?.map((child) => treeInWords(child, words)) }
}

function Tree({ name, organized, onOpen, set }: { name: string; organized: Organized | Group; onOpen: (id: string) => void; set: Set }) {
  const words = useWords()
  const { root, lines, whole } = React.useMemo(() => {
    const tree = treeOf(name, organized)
    return { ...tree, root: treeInWords(tree.root, words) }
  }, [name, organized, words])
  const pick = ({ id = "" }: TreeItem) => {
    const [kind, value] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)]
    if (kind === "node") onOpen(value)
    // An open group has no more room to give, so what is left is shown as a list.
    else if (kind === "more") set({ look: "list" })
    else set({ inside: JSON.parse(value) as string[] })
  }
  return (
    <>
      <HierarchyTree title={words.name(name)} direction="right" height={Math.max(260, lines * 92 + 24)} table={false} readable root={root} onPick={pick} />
      <Quiet>Press an item for its details, or a group to open it. {whole ? "" : "Large groups are shut until you open them. "}The list holds everything.</Quiet>
    </>
  )
}

function Connections({ graph, rows, view, onOpen }: { graph: BeadsGraph; rows: GraphNode[]; view: BeadsView; onOpen: (id: string) => void }) {
  const part = React.useMemo(() => connectionsOf(graph, rows, view.links), [graph, rows, view.links])
  const { say, name } = useWords()
  const drawing = React.useMemo(() => {
    const drawn = forDrawing(graph, part)
    return { nodes: drawn.nodes.map((node) => ({ ...node, detail: node.detail ? name(node.detail) : node.detail, group: node.group ? name(node.group) : node.group })), links: drawn.links.map((link) => ({ ...link, label: link.label ? name(link.label) : link.label })) }
  }, [graph, part, name])
  if (!part.nodes.length) return <Nothing title={say("No Connections To Draw")}>None of these items are tied in the ways chosen above.</Nothing>
  // One kind of tie needs no words on each line.
  const links = view.links.length > 1 ? drawing.links : drawing.links.map(({ from, to }) => ({ from, to }))
  // A long chain runs down the page, where there is room for it, and a short one across.
  const down = part.steps > 4
  return (
    <>
      <DependencyGraph title={say("How The Work Is Connected")} direction={down ? "down" : "right"} height={down ? (part.steps + 1) * 124 + 32 : 620} table={false} readable nodes={drawing.nodes} links={links} onPick={onOpen} />
      <Quiet>An arrow points at what is needed first. A tie that others already show is only in the details. {part.hidden ? `${countOf(part.hidden, "item")} with fewer ties did not fit. ` : ""}{part.untied ? `${countOf(part.untied, "item")} with no such tie ${part.untied === 1 ? "is" : "are"} left out.` : ""}</Quiet>
    </>
  )
}

function Nothing({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Empty className="flex-none items-start rounded-lg border border-dashed p-5 text-left">
      <EmptyHeader className="items-start"><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{children}</EmptyDescription></EmptyHeader>
      {action ? <EmptyContent className="items-start">{action}</EmptyContent> : null}
    </Empty>
  )
}

function Problems({ graph }: { graph: BeadsGraph }) {
  const { say } = useWords()
  if (!graph.problems.length) return null
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer font-medium">{say(countOf(graph.problems.length, "Broken Tie"))}</summary>
      <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">{graph.problems.map((one) => <li key={`${one.where} ${one.text}`} className="wrap-anywhere">{one.where}: {one.text}</li>)}</ul>
    </details>
  )
}

/** The items the view asks for, organized, inside the open group when there is one. */
function useShown(graph: BeadsGraph, view: BeadsView) {
  return React.useMemo(() => {
    const rows = rowsOf(graph, { search: view.search, levels: view.level ? [view.level] : [], states: view.state ? [view.state] : [], done: view.done, sort: view.sort, reverse: view.reverse })
    const whole = organize(graph, rows, view.groups)
    const at = groupAt(whole, view.inside) ?? { group: whole, trail: [] }
    return { rows, ...at }
  }, [graph, view])
}

/** A project's beads and the documents above them: as a tree, as connections or as a list, with details for each. */
export function BeadsVisualizer({ labelCase, ...props }: BeadsVisualizerProps) {
  return <WordsProvider graph={props.graph} labelCase={labelCase}><Screen {...props} /></WordsProvider>
}

function Screen({ graph, start, open, embedded, onOpenFile, onView, renderList }: Omit<BeadsVisualizerProps, "labelCase">) {
  const { say, name: inWords } = useWords()
  const [view, setView] = React.useState<BeadsView>(() => ({ ...FIRST_VIEW, ...start }))
  const [trail, setTrail] = React.useState<string[]>(() => (open ? [open] : []))
  const { rows, group, trail: path } = useShown(graph, view)
  // A drawing is too small to read on a phone, so there the list comes first, unless the app chose.
  const chosen = Boolean(start?.look)
  React.useEffect(() => { if (!chosen && window.innerWidth < 640) setView((now) => ({ ...now, look: "list" })) }, [chosen])
  const set: Set = (part) => {
    const next = { ...view, ...part }
    setView(next)
    onView?.(next)
  }
  const last = path.at(-1)?.name
  const name = last ? inWords(last) : graph.project
  const openOne = (id: string) => setTrail([id])
  const clear = <Button variant="outline" size="sm" onClick={() => set({ search: "", level: "", state: "", done: true })}>{say("Show Everything")}</Button>
  return (
    <div className="flex w-full min-w-0 flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {embedded ? <Figures graph={graph} inWords /> : <h1 className="min-w-0 text-2xl leading-tight font-semibold tracking-tight wrap-anywhere">{graph.project}</h1>}
        <LookPicker view={view} set={set} />
      </div>
      {embedded ? null : <Figures graph={graph} />}
      <Controls graph={graph} view={view} set={set} />
      <section aria-label={say("Items")} className="flex min-w-0 flex-col gap-3">
        <p role="status" className="text-sm text-muted-foreground">{say(countOf(view.look === "connections" ? rows.length : group.count, "Item"))}</p>
        {view.look === "connections" ? null : <Trail project={graph.project} trail={path} set={set} />}
        {!rows.length ? <Nothing title={say("Nothing To Show")} action={graph.nodes.length ? clear : null}>{graph.nodes.length ? "No item matches what is chosen above." : "This project has no beads and no documents yet."}</Nothing> : null}
        {rows.length && view.look === "tree" ? <Tree name={name} organized={group} onOpen={openOne} set={set} /> : null}
        {rows.length && view.look === "connections" ? <Connections graph={graph} rows={rows} view={view} onOpen={openOne} /> : null}
        {rows.length && view.look === "list" ? (renderList ? renderList({ graph, rows, organized: group, onOpen: openOne }) : <BeadList graph={graph} organized={group} onOpen={openOne} />) : null}
      </section>
      <Problems graph={graph} />
      <Details graph={graph} trail={trail} onOpen={(id) => setTrail([...trail, id])} onBack={() => setTrail(trail.slice(0, -1))} onClose={() => setTrail([])} onOpenFile={onOpenFile} />
    </div>
  )
}
