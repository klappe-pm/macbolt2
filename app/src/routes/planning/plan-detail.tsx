import { useNavigate, useParams } from "react-router-dom";
import { ActionButton, CodeEditor, DataTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, fmt, useCall, type ActionDef, type Column, type FieldRow, type FlowEdge, type FlowNode } from "@/components/bolt";
import { FieldTable } from "@/components/bolt";
import { CountLink, DAY_TABS, Due, HistoryBlock, PlanStatusCell, SourceLink, changeRows, itemTone, planActions, planSuggested, planTo, projectTo, statusWord } from "./shared";
import type { PlanDetail, PlanItem } from "./types";

const siblingColumns: Column<PlanItem>[] = [
  { key: "text", header: "Item", value: (i) => i.text, cell: (i) => <Go to={planTo(i.id)}>{i.text}</Go> },
  { key: "suggested", header: "Suggested", plain: true, cell: (i) => <ActionButton action={planSuggested(i)} /> },
  { key: "status", header: "Status", value: (i) => i.status, cell: (i) => <PlanStatusCell status={i.status} /> },
  { key: "order", header: "Order", value: (i) => i.order, align: "right" },
  { key: "ref", header: "Ref", hideBlank: true, value: (i) => i.label, mono: true },
  { key: "due", header: "Due", hideBlank: true, value: (i) => i.due, cell: (i) => <Due due={i.due} done={i.done} /> },
  { key: "blockedBy", header: "Blocked by", hideBlank: true, value: (i) => i.blockedBy },
  { key: "line", header: "Line", value: (i) => i.line, align: "right", mono: true },
];

const short = (text: string, max = 46) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** What this item waits on, and what waits on it, left to right. */
function waitFlow(d: PlanDetail): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const node = (i: PlanItem, col: number, row: number, here = false): FlowNode => ({
    id: i.id,
    label: short(i.label ? `${i.label} ${i.text}` : i.text),
    detail: statusWord(i.status),
    tone: here ? "act" : i.done ? "go" : i.status === "blocked" ? "stop" : "none",
    col,
    row,
  });
  const nodes = [
    ...d.waitsOn.map((i, k) => node(i, 0, k)),
    node(d.item, 1, 0, true),
    ...d.blocks.map((i, k) => node(i, 2, k)),
  ];
  const edges = [
    ...d.waitsOn.map((i) => ({ from: i.id, to: d.item.id, label: i.done ? "done" : "waits on" })),
    ...d.blocks.map((i) => ({ from: d.item.id, to: i.id, label: "holds up" })),
  ];
  return { nodes, edges };
}

/** The other items of the same file this one is tied to, as a table: every row leads to its item, by mouse or keyboard. */
function Related({ id, title, note, rows, current }: { id: string; title: string; note: string; rows: PlanItem[]; current: string }) {
  if (!rows.length) return null;
  return (
    <Section title={title} note={note}>
      <DataTable id={id} rows={rows} columns={siblingColumns} rowKey={(i) => i.id} rowTo={(i) => (i.id === current ? undefined : planTo(i.id))} tone={(i) => itemTone(i)} searchable={false} />
    </Section>
  );
}

export function PlanDetailScreen() {
  // The router has already decoded the param once; decoding again would change a path holding "%41".
  const id = useParams().id ?? "";
  const navigate = useNavigate();
  const q = useCall<PlanDetail>("plan.get", { id });
  const crumbs = [{ to: "/plan", label: "Plan" }];

  if (q.isLoading)
    return (
      <Page title="Plan item" crumbs={crumbs} tabs={DAY_TABS}>
        <Loading what="Reading the plan file" />
      </Page>
    );
  if (q.error || !q.data?.item)
    return (
      <Page title="Plan item" crumbs={crumbs} tabs={DAY_TABS} actions={[{ label: "Back to the plan", kind: "nav", to: "/plan" }]}>
        <Problem title="This plan item could not be read" error={q.error ?? "The file no longer holds this item."} retry={() => q.refetch()} />
      </Page>
    );

  const d = q.data;
  const item = d.item;
  const { tick, open } = planActions(item);
  const actions: ActionDef[] = tick ? [tick, open] : [open];
  const flow = waitFlow(d);
  const position = d.siblings.findIndex((s) => s.id === item.id) + 1;
  const fileItems = (show: "open" | "done") => `/plan?show=${show}&file=${fmt.enc(item.path)}`;
  // Every value parsed from the line was read at this place in the file; the link opens it there.
  const at = <SourceLink source={`${item.rel}:${item.line}`} action={open} />;

  const fields: FieldRow[] = [
    { field: "Item", value: item.text, source: at, action: open },
    { field: "Status", value: <PlanStatusCell status={item.status} />, source: at, action: tick },
  ];
  if (item.statusText) fields.push({ field: "Status as written", value: <Mono>{item.statusText}</Mono>, source: at });
  fields.push({ field: "Written as", value: item.written, source: at });
  fields.push({ field: "Project", value: <Go to={projectTo(item.project)}>{item.projectName}</Go>, source: item.file.slice(0, item.file.length - item.rel.length - 1) });
  fields.push({
    field: "Section",
    value: item.section ? <Go to={`/plan?show=all&file=${fmt.enc(item.path)}`}>{item.section}</Go> : "No heading above it",
    source: item.rel,
  });
  fields.push({ field: "Order", value: position > 0 ? `${position} of ${d.siblings.length} in this section` : String(item.order), source: at });
  if (item.label) fields.push({ field: "Ref", value: <Mono>{item.label}</Mono>, source: at });
  fields.push({ field: "Due", value: <Due due={item.due} done={item.done} />, source: item.due ? at : "no date written" });
  fields.push({ field: "Blocked by", value: item.blockedBy ?? "Nothing written", source: item.blockedBy ? at : undefined });
  if (item.owner) fields.push({ field: "Owner", value: item.owner, source: at });
  if (item.priority) fields.push({ field: "Priority", value: item.priority, source: at });
  if (item.note) fields.push({ field: "Notes in the row", value: <span className="font-normal">{item.note}</span>, source: at });
  fields.push({
    field: "Open in file",
    value: <CountLink n={d.fileCounts.open} to={fileItems("open")} />,
    source: item.file,
    action: { label: "Show the file's items", kind: "nav", to: `/plan?show=all&file=${fmt.enc(item.path)}` },
  });
  fields.push({ field: "Done in file", value: <CountLink n={d.fileCounts.done} to={fileItems("done")} />, source: item.file });
  fields.push(...changeRows(d.lineChange, item.modified, item.rel));

  return (
    <Page title={item.text} sub={`${item.projectName} · ${item.rel} line ${item.line}`} crumbs={crumbs} tabs={DAY_TABS} actions={actions}>
      <Split
        main={
          <>
            <Section title="Plan item">
              <FieldTable rows={fields} />
            </Section>
            {flow.edges.length ? (
              <Section title="What waits on what" note="Click a box to open that item, or use the tables below">
                <Flow nodes={flow.nodes} edges={flow.edges} height={Math.max(160, 70 * Math.max(d.waitsOn.length, d.blocks.length, 1) + 60)} onPick={(to) => navigate(planTo(to))} />
              </Section>
            ) : null}
            <Related id="plan.waitsOn" title="Waits on" note={`${d.waitsOn.length} ${d.waitsOn.length === 1 ? "item" : "items"} named in “blocked by”`} rows={d.waitsOn} current={item.id} />
            <Related id="plan.holdsUp" title="Holds up" note={`${d.blocks.length} ${d.blocks.length === 1 ? "item names" : "items name"} this one`} rows={d.blocks} current={item.id} />
            <Section title={item.section ? `Same section: ${item.section}` : "Same file"} note={`${d.siblings.length} items`}>
              <DataTable id="plan.siblings"
                rows={d.siblings}
                columns={[
                  {
                    ...siblingColumns[0],
                    cell: (i) => (i.id === item.id ? <span>{i.text} <span className="font-normal text-mute">· this item</span></span> : <Go to={planTo(i.id)}>{i.text}</Go>),
                  },
                  ...siblingColumns.slice(1),
                ]}
                rowKey={(i) => i.id}
                rowTo={(i) => (i.id === item.id ? undefined : planTo(i.id))}
                tone={(i) => itemTone(i)}
                initialSort={{ key: "order" }}
              />
            </Section>
          </>
        }
        side={
          <>
            <Section
              title="Plan text"
              note={`${item.rel} lines ${d.context.startLine} to ${d.context.endLine}${d.context.truncated ? ` of ${d.context.totalLines}` : ""}`}
              actions={[open]}
            >
              <CodeEditor value={d.context.text} language="markdown" readOnly height="340px" />
            </Section>
            <Section title="File changes by day" note={d.history.tracked ? `${d.history.commits.length} ${d.history.commits.length === 1 ? "commit" : "commits"}` : undefined}>
              {d.history.tracked ? (
                <HistoryBlock id="plan.history" history={d.history} unit="commits" project={item.project} />
              ) : (
                <p className="px-4 py-2 text-mute">
                  {item.rel} has no commits yet, so there is no history to chart. It was last saved {fmt.ago(item.modified)}.
                </p>
              )}
            </Section>
          </>
        }
      />
    </Page>
  );
}
