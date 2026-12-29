import { useMemo } from "react";
import type { BeadListProps } from "@/components/beads/beads-visualizer";
import { holdsUp, indexOf, kindName, priorityName, stateName, type BeadsGraph, type GraphNode, type Group, type Organized } from "@/components/beads/model";
import { wordsOf } from "@/components/beads/words";
import { DataTable, Section, type Column, type Tone } from "@/components/bolt";

/** One ruled block of the list: the groups that lead to it, and its items. */
interface Block {
  key: string;
  title: string;
  rows: GraphNode[];
}

/** Every group that holds items of its own, in the order shown, named by the groups above it. */
function blocksOf(organized: Organized | Group, name: (text: string) => string): Block[] {
  const out: Block[] = [];
  const walk = (group: Organized | Group, trail: string[], key: string) => {
    if (group.rows.length) out.push({ key, title: trail.join(" / ") || "Items", rows: group.rows });
    for (const one of group.groups) walk(one, [...trail, name(one.name)], `${key}/${one.id}`);
  };
  walk(organized, [], "");
  return out;
}

/** Working is green and blocked is red, as everywhere else. Every other state has no tint; its word is in the State column. */
const TONES: Record<string, Tone> = { in_progress: "go", hooked: "go", blocked: "stop" };

function columnsOf(graph: BeadsGraph, name: (text: string) => string): Column<GraphNode>[] {
  const levels = indexOf(graph).levels;
  return [
    { key: "name", header: "Name", value: (n) => n.title },
    { key: "state", header: "State", value: (n) => (n.kind === "bead" ? name(stateName(n.state)) : null) },
    { key: "level", header: "Level", value: (n) => name(levels.get(n.level)?.name ?? n.level) },
    { key: "kind", header: "Kind", value: (n) => name(kindName(n)) },
    { key: "priority", header: "Priority", value: (n) => (n.kind === "bead" && n.priority !== null ? name(priorityName(n.priority)) : null), hideBlank: true },
    { key: "holds", header: "Holds up", value: (n) => holdsUp(graph, n.id) || null, align: "right", hideBlank: true },
    { key: "who", header: "Who has it", value: (n) => n.assignee, hideBlank: true },
    { key: "source", header: "Source", value: (n) => (n.kind === "document" ? n.path : n.id), mono: true },
  ];
}

/** The Beads list as MacBolt's own ruled tables: one section per group, one row per item, a click opens its details. */
export function BeadsTable({ graph, organized, onOpen }: BeadListProps) {
  const name = useMemo(() => wordsOf(graph, "sentence").name, [graph]);
  const columns = useMemo(() => columnsOf(graph, name), [graph, name]);
  const blocks = useMemo(() => blocksOf(organized, name), [organized, name]);
  return (
    <div className="-mx-4">
      {blocks.map((block) => (
        <Section key={block.key} title={block.title} note={`${block.rows.length} ${block.rows.length === 1 ? "item" : "items"}`}>
          {/* One id for every block, so the columns are arranged once for the whole list. */}
          <DataTable id="beads:list" rows={block.rows} columns={columns} rowKey={(n) => n.id} onRowClick={(n) => onOpen(n.id)} tone={(n) => (n.kind === "bead" ? TONES[n.state] : undefined)} />
        </Section>
      ))}
    </div>
  );
}
