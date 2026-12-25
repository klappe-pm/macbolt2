import { useMemo } from "react";
import { ActionButton, DataTable, Go, Loading, Page, Problem, Tag, type Column } from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { Dash, Notes, ProjectName, projectOf, since, stillReading, useOverview } from "./shared";
import { READ_AGAIN } from "./today";
import type { Need, NotificationsAnswer } from "./types";

const columns: Column<Need>[] = [
  { key: "what", header: "What", value: (n) => n.title, cell: (n) => <Go to={n.to}>{n.title}</Go> },
  { key: "suggested", header: "Suggested", value: (n) => n.action?.label, plain: true, cell: (n) => (n.action ? <ActionButton action={n.action} /> : <Dash />) },
  { key: "project", header: "Project", value: (n) => n.projectName, cell: (n) => <ProjectName row={n} /> },
  { key: "detail", header: "Detail", value: (n) => n.detail },
  { key: "since", header: "Since", value: (n) => (n.when ? Date.parse(n.when) : null), cell: (n) => since(n.when) || <Dash /> },
  { key: "kind", header: "Kind", value: (n) => n.kind, cell: (n) => <Tag tone={n.tone}>{n.kind}</Tag> },
];

/** Everything that waits on the operator, kind by kind, the most pressing kind first. */
export function InboxScreen() {
  const q = useOverview<NotificationsAnswer>("overview.notifications");
  const filters = useFilters();
  const data = q.data;
  const kind = filters.get("kind");
  const rows = useMemo(() => {
    const items = data?.items ?? [];
    if (kind) return items.filter((n) => n.kind === kind);
    return (data?.kinds ?? []).flatMap((k) => items.filter((n) => n.kind === k.kind));
  }, [data, kind]);

  if (q.isLoading)
    return (
      <Page title="Needs you">
        <Loading what="Checking sessions, pull requests, repositories and the rest" />
      </Page>
    );
  if (q.error || !data)
    return (
      <Page title="Needs you">
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  return (
    <Page title="Needs you" sub="Everything that waits on you, the most pressing kind first." actions={[READ_AGAIN]}>
      <Notes notes={data.notes} />
      {data.items.length ? (
        <FilterBar>
          <Chips<string>
            label="Kind"
            value={kind ?? ""}
            onChange={(v) => filters.set({ kind: v || null })}
            options={[{ value: "", label: "All", count: data.total }, ...data.kinds.map((k) => ({ value: k.kind, label: k.kind, count: k.count }))]}
          />
        </FilterBar>
      ) : null}
      {!rows.length && stillReading(data.notes) ? (
        <Loading what="Checking what needs you" />
      ) : (
        <DataTable
          key={kind ?? "all"}
          rows={rows}
          columns={columns}
          rowKey={(n) => n.id}
          rowTo={(n) => n.to}
          projectOf={projectOf}
          tone={(n) => n.tone}
          empty={
            kind
              ? { title: `Nothing left under ${kind}`, action: { label: "Show everything", kind: "nav", to: "/inbox" } }
              : {
                  title: "Nothing is waiting on you",
                  body: "Sessions, pull requests, repositories, drift, jobs, due dates, domains and accounts are checked every minute.",
                  action: { label: "Go to Today", kind: "nav", to: "/today" },
                }
          }
        />
      )}
    </Page>
  );
}
