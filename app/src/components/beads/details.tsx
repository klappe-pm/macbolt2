"use client"

import * as React from "react"
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react"

import { DependencyGraph } from "@shared-components/viz"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"

import { Name, Quiet, StateBadge } from "./list"
import { aroundOf, fileUrl, forDrawing, indexOf, kindName, priorityName, tiesOf, type BeadsGraph, type GraphNode } from "./model"
import { useWords } from "./words"

const FIRST = 6

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="flex flex-col gap-2"><h3 className="text-sm font-medium">{title}</h3>{children}</section>
}

function TieGroup({ words, nodes, onOpen }: { words: string; nodes: GraphNode[]; onOpen: (id: string) => void }) {
  const [all, setAll] = React.useState(false)
  const { say, name } = useWords()
  return (
    <Part title={name(words)}>
      <ul className="flex flex-col gap-2">
        {(all ? nodes : nodes.slice(0, FIRST)).map((node) => (
          <li key={node.id} className="flex items-start justify-between gap-3 text-sm">
            <Name node={node} onOpen={onOpen} />
            {node.kind === "bead" ? <StateBadge state={node.state} /> : null}
          </li>
        ))}
      </ul>
      {nodes.length > FIRST && !all ? <Button variant="outline" size="sm" className="w-fit" onClick={() => setAll(true)}>{say(`Show All ${nodes.length}`)}</Button> : null}
    </Part>
  )
}

const day = (at: string | null) => (at && !Number.isNaN(Date.parse(at)) ? new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" }) : null)

function Facts({ graph, node }: { graph: BeadsGraph; node: GraphNode }) {
  const { say, name: inWords } = useWords()
  const level = indexOf(graph).levels.get(node.level)?.name
  const facts: [string, string | null | undefined][] = [
    ["Level", level ? inWords(level) : level],
    ["Kind", inWords(kindName(node))],
    ["Priority", node.kind === "bead" ? inWords(priorityName(node.priority)) : null],
    ["Who Has It", node.assignee],
    ["Labels", node.labels.join(", ")],
    ["Made", day(node.createdAt)],
    ["Last Changed", day(node.updatedAt)],
    ["Finished", day(node.closedAt)],
  ]
  return (
    <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
      {facts.filter(([, value]) => value).map(([name, value]) => <React.Fragment key={name}><dt className="text-muted-foreground">{say(name)}</dt><dd className="wrap-anywhere">{value}</dd></React.Fragment>)}
    </dl>
  )
}

/** A file opens in the app when it can, else on the web, else it is only named. */
function FileLink({ graph, path, onOpenFile }: { graph: BeadsGraph; path: string; onOpenFile?: (path: string) => void }) {
  const url = fileUrl(graph, path)
  const look = "h-auto w-fit max-w-full justify-start p-0 text-left font-normal whitespace-normal text-foreground underline decoration-foreground/25 wrap-anywhere hover:decoration-foreground"
  if (onOpenFile) return <Button variant="link" className={look} onClick={() => onOpenFile(path)}>{path}</Button>
  return url ? <Outside href={url}>{path}</Outside> : <span className="wrap-anywhere">{path}</span>
}

function Outside({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="w-fit max-w-full rounded-sm underline decoration-foreground/25 underline-offset-4 outline-none wrap-anywhere hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50">{children}<ExternalLinkIcon className="ml-1 inline size-3 align-baseline" aria-hidden="true" /></a>
}

function Links({ graph, node, onOpenFile }: { graph: BeadsGraph; node: GraphNode; onOpenFile?: (path: string) => void }) {
  const files = [...(node.path ? [node.path] : []), ...node.references.flatMap((one) => (one.kind === "file" ? [one.path] : []))]
  const urls = node.references.flatMap((one) => (one.kind === "url" ? [one.url] : []))
  if (!files.length && !urls.length) return null
  return (
    <Part title="Links">
      <ul className="flex flex-col gap-1.5 text-sm">
        {files.map((path) => <li key={path}><FileLink graph={graph} path={path} onOpenFile={onOpenFile} /></li>)}
        {urls.map((url) => <li key={url}><Outside href={url}>{url}</Outside></li>)}
      </ul>
    </Part>
  )
}

function Body({ graph, node, onOpen, onOpenFile }: { graph: BeadsGraph; node: GraphNode; onOpen: (id: string) => void; onOpenFile?: (path: string) => void }) {
  const around = React.useMemo(() => aroundOf(graph, node.id), [graph, node.id])
  const { say, name: inWords } = useWords()
  const drawing = React.useMemo(() => {
    const drawn = forDrawing(graph, around)
    return { nodes: drawn.nodes.map((one) => ({ ...one, detail: one.detail ? inWords(one.detail) : one.detail, group: one.group ? inWords(one.group) : one.group })), links: drawn.links.map((link) => ({ ...link, label: link.label ? inWords(link.label) : link.label })) }
  }, [graph, around, inWords])
  const ties = Map.groupBy(tiesOf(graph, node.id), (tie) => tie.words)
  const texts: [string, string | null][] = [["What It Is", node.description], ["Done When", node.acceptance], ["Notes", node.notes], ["How It Ended", node.closeReason]]
  return (
    <div className="flex flex-col gap-6 px-4 pb-8">
      <Facts graph={graph} node={node} />
      {around.links.length ? (
        <div className="flex flex-col gap-2">
          <DependencyGraph bare table={false} title={say("What It Is Tied To")} nodes={drawing.nodes} links={drawing.links} onPick={(id) => id !== node.id && onOpen(id)} />
          {around.hidden ? <Quiet>{around.hidden} more did not fit. They are in the lists below.</Quiet> : null}
        </div>
      ) : <Quiet>Nothing is tied to this yet.</Quiet>}
      {[...ties].map(([words, found]) => <TieGroup key={`${node.id} ${words}`} words={words} nodes={found.map((tie) => tie.node)} onOpen={onOpen} />)}
      <Links graph={graph} node={node} onOpenFile={onOpenFile} />
      {texts.map(([title, text]) => (text ? <Part key={title} title={say(title)}><p className="text-sm whitespace-pre-wrap wrap-anywhere">{text}</p></Part> : null))}
    </div>
  )
}

/** One bead or document beside the screen: its facts, its ties drawn and listed, its links and its text. */
export function Details({ graph, trail, onOpen, onBack, onClose, onOpenFile }: {
  graph: BeadsGraph
  /** The items opened one from another. The last is shown. */
  trail: string[]
  onOpen: (id: string) => void
  onBack: () => void
  onClose: () => void
  onOpenFile?: (path: string) => void
}) {
  const node = indexOf(graph).nodes.get(trail.at(-1) ?? "")
  const before = indexOf(graph).nodes.get(trail.at(-2) ?? "")
  const title = React.useRef<HTMLHeadingElement>(null)
  const id = node?.id
  const { say } = useWords()
  // Another item in the same panel: start at its top, where a reader and the keyboard expect to be.
  React.useEffect(() => { if (id) title.current?.focus() }, [id])
  return (
    <Sheet open={Boolean(node)} onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent className="w-full gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        {node ? (
          <>
            <SheetHeader className="gap-2 pr-12">
              {before ? <Button variant="ghost" size="sm" className="h-auto w-fit max-w-full justify-start py-1 whitespace-normal text-left" onClick={onBack}><ArrowLeftIcon />{say("Back To")} {before.title}</Button> : null}
              <SheetTitle ref={title} tabIndex={-1} className="text-lg leading-snug text-balance outline-none wrap-anywhere">{node.title}</SheetTitle>
              <div className="flex flex-wrap items-center gap-2">
                {node.kind === "bead" ? <StateBadge state={node.state} /> : null}
                <SheetDescription className="wrap-anywhere">{node.path ?? node.id}</SheetDescription>
              </div>
            </SheetHeader>
            <Body graph={graph} node={node} onOpen={onOpen} onOpenFile={onOpenFile} />
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
