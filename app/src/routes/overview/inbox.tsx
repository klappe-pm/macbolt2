import { useMemo } from "react";
import { ActionButton, DataTable, Go, Loading, Page, Problem, Section, Tag, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { ColourKey, Dash, Notes, ProjectName, projectOf, since, stillReading, useOverview } from "./shared";
import { READ_AGAIN } from "./today";
import type { Need, NotificationsAnswer } from "./types";

/** Puts a notice aside. The core keeps it by id, so the same thing does not come back on the next read. */
export const dismissAction = (n: Need): ActionDef => ({ label: "Dismiss", kind: "change", cmd: "overview.dismiss", args: { id: n.id }, tone: "plain" });
export const snoozeAction = (n: Need): ActionDef => ({ label: "Snooze a day", kind: "change", cmd: "overview.dismiss", args: { id: n.id, hours: 24 }, tone: "plain" });
export const bringBackAction = (n: Need): ActionDef => ({ label: "Bring back", kind: "change", cmd: "overview.undismiss", args: { id: n.id }, tone: "plain" });

const base: Column<Need>[] = [
  { key: "what", header: "What", value: (n) => n.title, cell: (n) => <Go to={n.to}>{n.title}</Go> },
  { key: "suggested", header: "Suggested", value: (n) => n.action?.label, plain: true, cell: (n) => (n.action ? <ActionButton action={n.action} /> : <Dash />) },
  { key: "project", header: "Project", value: (n) => n.projectName, cell: (n) => <ProjectName row={n} /> },
  { key: "detail", header: "Detail", value: (n) => n.detail },
  { key: "source", header: "Source", value: (n) => n.source ?? null, mono: true, hideBlank: true },
  { key: "since", header: "Since", value: (n) => (n.when ? Date.parse(n.when) : null), cell: (n) => since(n.when) || <Dash /> },
  { key: "kind", header: "Kind", value: (n) => n.kind, cell: (n) => <Tag tone={n.tone}>{n.kind}</Tag> },
];

const columns: Column<Need>[] = [
  ...base,
  {
    key: "aside",
    header: "Put aside",
    plain: true,
    cell: (n) => (
      <span className="flex flex-wrap gap-1">
        <ActionButton action={dismissAction(n)} />
        <ActionButton action={snoozeAction(n)} />
      </span>
    ),
  },
];

/** "For good", or the day and time it comes back. */
const comesBack = (n: Need) => (n.until ? fmt.dateTime(n.until) : "For good");

const dismissedColumns: Column<Need>[] = [
  base[0],
  { key: "bringBack", header: "Bring back", plain: true, cell: (n) => <ActionButton action={bringBackAction(n)} /> },
  base[2],
  base[3],
  base[4],
  { key: "until", header: "Comes back", value: (n) => (n.until ? Date.parse(n.until) : Number.MAX_SAFE_INTEGER), cell: comesBack },
  { key: "dismissedAt", header: "Put aside", value: (n) => (n.dismissedAt ? Date.parse(n.dismissedAt) : null), cell: (n) => since(n.dismissedAt) || <Dash /> },
  base[6],
];

/** Everything that waits on the operator, kind by kind, the most pressing kind first. */
export function InboxScreen() {
  const q = useOverview<NotificationsAnswer>("overview.notifications");
  const filters = useFilters();
  const data = q.data;
  const kind = filters.get("kind");
  const show = filters.get("show") === "dismissed" ? "dismissed" : "all";
  const later = useMemo(() => data?.later ?? [], [data]);
  const dismissed = useMemo(() => data?.dismissed ?? [], [data]);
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
      <ColourKey />
      <Notes notes={data.notes} />
      {data.items.length || later.length || dismissed.length ? (
        <FilterBar>
          <Chips<string>
            label="Show"
            value={show}
            onChange={(v) => filters.set({ show: v === "dismissed" ? v : null, kind: null })}
            options={[
              { value: "all", label: "Needs you", count: data.total },
              { value: "dismissed", label: "Dismissed", count: dismissed.length },
            ]}
          />
          {show === "all" && data.items.length ? (
            <Chips<string>
              label="Kind"
              value={kind ?? ""}
              onChange={(v) => filters.set({ kind: v || null })}
              options={[{ value: "", label: "All", count: data.total }, ...data.kinds.map((k) => ({ value: k.kind, label: k.kind, count: k.count }))]}
            />
          ) : null}
        </FilterBar>
      ) : null}
      {show === "dismissed" ? (
        <DataTable id="inbox.dismissed"
          key="dismissed"
          rows={dismissed}
          columns={dismissedColumns}
          rowKey={(n) => n.id}
          rowTo={(n) => n.to}
          projectOf={projectOf}
          initialSort={{ key: "until" }}
          empty={{
            title: "Nothing is put aside",
            body: "Dismiss hides a row for good; Snooze a day hides it until tomorrow. Both are listed here and can be brought back.",
            action: { label: "Show what needs you", kind: "nav", to: "/inbox" },
          }}
        />
      ) : !rows.length && stillReading(data.notes) ? (
        <Loading what="Checking what needs you" />
      ) : (
        <>
          <DataTable id="inbox.needs"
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
                    body: "Sessions, pull requests, repositories, drift, jobs, due dates, domains, accounts and spend are checked every minute.",
                    action: { label: "Go to Today", kind: "nav", to: "/today" },
                  }
            }
          />
          {!kind && later.length ? (
            <Section title="Later" note="Worth knowing, not waiting on you. These do not count toward the bell.">
              <DataTable id="inbox.later"
                key="later"
                rows={later}
                columns={columns}
                rowKey={(n) => n.id}
                rowTo={(n) => n.to}
                projectOf={projectOf}
                searchable={false}
                empty={{ title: "Nothing for later" }}
              />
            </Section>
          ) : null}
        </>
      )}
    </Page>
  );
}
