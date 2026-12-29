"use client"

import * as React from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { holdsUp, indexOf, priorityName, stateName, type BeadsGraph, type GraphNode, type Group, type Organized } from "./model"
import { useWords } from "./words"

const PAGE = 50
/** Headings go down with the depth, under the screen's own title and the section's. */
const HEADINGS = ["h3", "h4", "h5"] as const

export const Quiet = ({ className, ...props }: React.ComponentProps<"p">) => <p className={cn("max-w-prose text-sm text-muted-foreground", className)} {...props} />

/** A name that opens its details. */
export function Name({ node, onOpen, className }: { node: GraphNode; onOpen: (id: string) => void; className?: string }) {
  return <Button variant="link" className={cn("h-auto min-w-0 justify-start p-0 text-left font-normal whitespace-normal text-foreground underline decoration-foreground/25 wrap-anywhere hover:decoration-foreground", className)} onClick={() => onOpen(node.id)}>{node.title}</Button>
}

export function StateBadge({ state }: { state: string }) {
  const { name } = useWords()
  return <Badge variant={state === "in_progress" ? "default" : "outline"}>{name(stateName(state))}</Badge>
}

function Row({ graph, node, onOpen }: { graph: BeadsGraph; node: GraphNode; onOpen: (id: string) => void }) {
  const holds = holdsUp(graph, node.id)
  const { say, name } = useWords()
  const level = indexOf(graph).levels.get(node.level)?.name
  const facts = [
    node.kind === "document" ? node.path : node.id,
    level ? name(level) : null,
    node.kind === "bead" && node.priority !== null ? say(`${priorityName(node.priority)} Priority`) : null,
    holds ? say(`Holds Up ${holds}`) : null,
  ]
  return (
    <li className="flex items-start justify-between gap-4 py-2.5">
      <div className="flex min-w-0 flex-col items-start gap-0.5">
        <Name node={node} onOpen={onOpen} />
        <span className="text-xs text-muted-foreground wrap-anywhere">{facts.filter(Boolean).join(" · ")}</span>
      </div>
      {node.kind === "bead" ? <StateBadge state={node.state} /> : null}
    </li>
  )
}

function Rows({ graph, rows, label, onOpen }: { graph: BeadsGraph; rows: GraphNode[]; label: string; onOpen: (id: string) => void }) {
  const [most, setMost] = React.useState(PAGE)
  const { say } = useWords()
  if (!rows.length) return null
  return (
    <div className="flex flex-col items-start gap-3">
      <ul aria-label={label} className="flex w-full flex-col divide-y border-y">{rows.slice(0, most).map((node) => <Row key={node.id} graph={graph} node={node} onOpen={onOpen} />)}</ul>
      {rows.length > most ? <Button variant="outline" size="sm" onClick={() => setMost(most + PAGE)}>{say(`Show ${Math.min(PAGE, rows.length - most)} More`)}</Button> : null}
    </div>
  )
}

function GroupList({ graph, group, depth, onOpen }: { graph: BeadsGraph; group: Group; depth: number; onOpen: (id: string) => void }) {
  const Heading = HEADINGS[Math.min(depth, HEADINGS.length - 1)]
  const { name } = useWords()
  return (
    <section className={cn("flex flex-col gap-3", depth && "border-l pl-4")}>
      <Heading className={cn("font-medium wrap-anywhere", depth ? "text-sm" : "text-base")}>{name(group.name)} <span className="font-normal text-muted-foreground tabular-nums">{group.count}</span></Heading>
      <Rows graph={graph} rows={group.rows} label={name(group.name)} onOpen={onOpen} />
      {group.groups.map((one) => <GroupList key={one.id} graph={graph} group={one} depth={depth + 1} onOpen={onOpen} />)}
    </section>
  )
}

/** The same items as the drawings, in words, with a button for each, so a keyboard reaches all of them. */
export function BeadList({ graph, organized, onOpen }: { graph: BeadsGraph; organized: Organized; onOpen: (id: string) => void }) {
  const { say } = useWords()
  return (
    <div className="flex flex-col gap-8">
      <Rows graph={graph} rows={organized.rows} label={say("Items")} onOpen={onOpen} />
      {organized.groups.map((group) => <GroupList key={group.id} graph={graph} group={group} depth={0} onOpen={onOpen} />)}
    </div>
  )
}
