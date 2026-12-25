import { useParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status,
  useCall, fmt, type ActionDef, type Column, type FieldRow, type Tone,
} from "@/components/bolt";
import { filled } from "../filled";
import { BOTH, checksLine, checksTone, mergeableText, plural, pullFlow, readyToMerge, repoPath, reviewText, reviewTone } from "./suggest";
import type { CheckRow, PullDetail as Detail } from "./types";

const CHECK_TONE: Record<CheckRow["state"], Tone> = { pass: "go", fail: "stop", pending: "warn", skipped: "none" };
const CHECK_WORD: Record<CheckRow["state"], string> = { pass: "Passed", fail: "Failed", pending: "Running", skipped: "Skipped" };
const CHECK_ORDER: Record<CheckRow["state"], number> = { fail: 0, pending: 1, pass: 2, skipped: 3 };

const MERGE_STATE: Record<string, string> = {
  clean: "Nothing in the way",
  blocked: "Blocked by a required check or review",
  behind: "Behind its base branch",
  dirty: "Conflicts with its base branch",
  unstable: "A check that is not required is failing",
  draft: "Still a draft",
  has_hooks: "Nothing in the way",
  unknown: "GitHub is still working it out",
};

/** Every day from the first event to the last, so a quiet day shows as a gap and not as nothing. */
function everyDay(days: Detail["eventDays"]): Detail["eventDays"] {
  if (days.length < 2) return days;
  const known = new Map(days.map((d) => [d.day, d]));
  const out: Detail["eventDays"] = [];
  const last = days[days.length - 1].day;
  for (let at = new Date(`${days[0].day}T12:00:00Z`); out.length < 400; at = new Date(at.getTime() + 86_400_000)) {
    const day = at.toISOString().slice(0, 10);
    if (day > last) break;
    out.push(known.get(day) ?? { day, commits: 0, reviews: 0, comments: 0, other: 0 });
  }
  return out;
}

const crumbs = [{ to: "/pulls", label: "Pull requests" }];

/** The site a check reports from: github.com, vercel.com and so on. */
function host(link: string | null): string | null {
  if (!link) return null;
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function PullDetail() {
  const id = fmt.dec(useParams().id);
  const q = useCall<Detail>("pulls.get", { id }, { staleTime: 30_000 });
  const p = q.data;

  if (q.isLoading) return <Page title={id} crumbs={crumbs}><Loading what="Asking GitHub" /></Page>;
  if (q.error || !p) return <Page title={id} crumbs={crumbs}><Problem title="This pull request could not be read" error={q.error} retry={() => q.refetch()} /></Page>;
  if (!p.available)
    return (
      <Page title={id} crumbs={crumbs}>
        <Empty
          title={p.reason ?? "GitHub is not available"}
          body={<>Run <Mono>{p.fix}</Mono> in a terminal, then come back.</>}
          action={{ label: p.fix === "gh auth login" ? "Sign in to GitHub" : "Install the GitHub tool", kind: "launch", cmd: "pulls.setup", refresh: ["pulls"] }}
        />
      </Page>
    );

  const open = p.state === "open";
  const project = p.project ?? undefined;
  const closedReason = open ? undefined : `This pull request is ${p.state}`;
  const mergeReason = closedReason ?? (p.draft ? "Mark it ready first" : p.mergeable === "conflicting" ? `It conflicts with ${p.base}` : undefined);
  const merge = (label: string, method: string, primary: boolean): ActionDef => ({
    label, kind: "change", cmd: "pulls.merge", args: { id, method }, project, refresh: BOTH, tone: primary ? "primary" : "plain", disabled: !!mergeReason, reason: mergeReason,
  });
  const ready: ActionDef = { label: "Mark ready", kind: "change", cmd: "pulls.ready", args: { id }, project, refresh: ["pulls"] };
  const checkout: ActionDef = {
    label: "Check out", kind: "change", cmd: "pulls.checkout", args: { id }, project, refresh: BOTH,
    disabled: !p.project || !open || p.checkedOut,
    reason: !p.project ? `${p.repo} is not cloned on this Mac` : p.checkedOut ? `Already checked out in ${p.projectName}` : closedReason,
  };
  const onGitHub: ActionDef = { label: "Open on GitHub", kind: "launch", cmd: "pulls.open", args: { id }, project };
  // Conflicts are settled in the checkout, so that is where the next step leads.
  const settle: ActionDef[] = open && p.mergeable === "conflicting" && p.project ? [{ label: p.checkedOut ? `Resolve in ${p.projectName}` : `Go to ${p.projectName}`, kind: "nav", to: repoPath(p.project), tone: "primary" }] : [];
  const actions: ActionDef[] = [
    ...settle,
    // With conflicts no kind of merge can work, so the buttons wait until they are settled.
    ...(open && !settle.length ? [merge("Merge", "merge", readyToMerge(p))] : []),
    ...(open && p.draft ? [ready] : []),
    onGitHub,
  ];

  const flow = pullFlow(p);
  const checks = [...p.checkList].sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state] || a.name.localeCompare(b.name));

  const fields: FieldRow[] = [
    { field: "State", value: p.draft && open ? "Draft" : p.state[0].toUpperCase() + p.state.slice(1), action: open && p.draft ? ready : undefined },
    { field: "Checks", value: <Status tone={checksTone(p.checks)}>{checksLine(p.checks)}</Status> },
    { field: "Review", value: <Status tone={reviewTone(p.review)}>{reviewText(p.review)}</Status> },
    ...(p.reviewRequests.length ? [{ field: "Asked to review", value: p.reviewRequests.join(", ") }] : []),
    ...(open ? [{ field: "Mergeable", value: mergeableText(p) }] : []),
    ...(open && p.mergeState && p.mergeState !== "dirty" ? [{ field: "In the way", value: MERGE_STATE[p.mergeState] ?? p.mergeState }] : []),
    ...(open ? [{ field: "Auto-merge", value: p.autoMerge ? `On (${p.autoMerge})` : "Off" }] : []),
    { field: "Branch", value: <Mono>{p.branch}</Mono> },
    { field: "Into", value: <Mono>{p.base}</Mono> },
    { field: "Changes", value: `+${p.additions ?? 0} −${p.deletions ?? 0} in ${plural(p.changedFiles ?? p.files.length, "file")}` },
    { field: "Author", value: p.author ?? "Unknown" },
    { field: "Opened", value: fmt.dateTime(p.createdAt) },
    { field: "Updated", value: fmt.ago(p.updatedAt) },
    ...(p.mergedAt ? [{ field: "Merged", value: `${fmt.dateTime(p.mergedAt)}${p.mergedBy ? ` by ${p.mergedBy}` : ""}` }] : []),
    ...(p.labels.length ? [{ field: "Labels", value: p.labels.join(", ") }] : []),
    {
      field: "On this Mac",
      value: p.project ? <><Go to={repoPath(p.project)}>{p.projectName}</Go>{p.checkedOut ? ", on this branch" : ", on another branch"}</> : "Not cloned",
      action: checkout.disabled ? undefined : checkout,
    },
  ];

  const checkColumns: Column<CheckRow>[] = [
    { key: "name", header: "Check", value: (c) => c.name },
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      value: (c) => (c.state === "fail" ? "Read the log" : "Open log"),
      cell: (c) => (
        <ActionButton
          action={{ label: c.state === "fail" ? "Read the log" : "Open log", kind: "launch", cmd: "pulls.openCheck", args: { id, name: c.name }, project, tone: c.state === "fail" ? "primary" : "plain", disabled: !c.link, reason: "This check has no page to open" }}
        />
      ),
    },
    { key: "state", header: "State", value: (c) => CHECK_WORD[c.state], cell: (c) => <Status tone={CHECK_TONE[c.state]}>{CHECK_WORD[c.state]}</Status> },
    { key: "workflow", header: "Workflow", value: (c) => c.workflow },
    { key: "took", header: "Took", value: (c) => c.seconds, cell: (c) => fmt.duration(c.seconds), align: "right" },
    { key: "started", header: "Started", value: (c) => c.startedAt, cell: (c) => fmt.ago(c.startedAt) },
    { key: "where", header: "Reported by", value: (c) => host(c.link) },
  ];

  return (
    <Page
      title={<>#{p.number} {p.title}</>}
      sub={<>{p.repo} · <Mono>{p.branch}</Mono> into <Mono>{p.base}</Mono></>}
      crumbs={crumbs}
      actions={actions}
    >
      <Section title="Where it stands" note={open ? (readyToMerge(p) ? "Ready to merge" : "Not ready yet") : p.state} actions={open ? [...(settle.length ? [] : [merge("Squash and merge", "squash", false), merge("Rebase and merge", "rebase", false)]), ...(p.checkedOut ? [] : [checkout])] : undefined}>
        <Flow height={130} nodes={flow.nodes} edges={flow.edges} />
      </Section>
      <Split
        main={
          <>
            <Section title="Checks" note={p.checks.total ? `${p.checks.pass} passed · ${p.checks.fail} failed · ${p.checks.pending} running · ${p.checks.skipped} skipped` : undefined} actions={p.checks.total ? [{ label: "Open checks on GitHub", kind: "launch", cmd: "pulls.open", args: { id, view: "checks" }, project }] : undefined}>
              <DataTable
                rows={checks}
                columns={filled(checks, checkColumns)}
                rowKey={(c) => `${c.workflow ?? ""}/${c.name}/${c.startedAt ?? ""}`}
                tone={(c) => (c.state === "fail" ? "stop" : undefined)}
                empty={{ title: "No checks ran", body: "This repository runs nothing on pull requests, or the checks have not started yet." }}
              />
            </Section>
            {p.body.trim() ? (
              <Section title="Description" note={`${p.body.trim().split(/\s+/).length} words`}>
                <CodeEditor value={p.body} language="markdown" readOnly height="260px" />
              </Section>
            ) : null}
            <Section title="Reviews" note={reviewText(p.review)}>
              <DataTable
                rows={p.reviews}
                columns={[
                  { key: "author", header: "Reviewer", value: (r) => r.author },
                  { key: "state", header: "Verdict", value: (r) => r.state },
                  { key: "text", header: "Said", value: (r) => r.text },
                  { key: "at", header: "When", value: (r) => r.at, cell: (r) => fmt.dateTime(r.at) },
                ]}
                rowKey={(r) => `${r.author}/${r.at}`}
                empty={{ title: "No reviews yet", body: p.reviewRequests.length ? `Asked: ${p.reviewRequests.join(", ")}.` : p.review == null ? "This repository does not ask for a review before merging." : undefined }}
              />
            </Section>
            <Section title="Commits" note={`${p.commits.length} on ${p.branch}`}>
              <DataTable
                rows={p.commits}
                columns={[
                  { key: "subject", header: "Commit", value: (c) => c.subject },
                  { key: "at", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
                  { key: "author", header: "Author", value: (c) => c.author },
                  { key: "hash", header: "Hash", value: (c) => c.hash, mono: true },
                ]}
                rowKey={(c) => c.hash}
                empty={{ title: "No commits" }}
              />
            </Section>
            <Section title="Files changed" actions={[{ label: "Open files on GitHub", kind: "launch", cmd: "pulls.open", args: { id, view: "files" }, project }]} note={`${p.files.length}${p.changedFiles && p.changedFiles > p.files.length ? ` of ${p.changedFiles}` : ""} · +${p.additions ?? 0} −${p.deletions ?? 0}`}>
              <DataTable
                rows={p.files}
                columns={[
                  { key: "path", header: "File", value: (f) => f.path, mono: true },
                  { key: "change", header: "Change", value: (f) => f.change },
                  { key: "add", header: "+", value: (f) => f.additions, align: "right" },
                  { key: "del", header: "−", value: (f) => f.deletions, align: "right" },
                ]}
                rowKey={(f) => f.path}
                empty={{ title: "No files changed" }}
              />
            </Section>
          </>
        }
        side={
          <>
            <Section title="Details" note={<Mono>gh pr view {p.number}</Mono>}>
              <FieldTable rows={fields} />
            </Section>
            {/* One day of work is one block, which says nothing the list below does not. */}
            {p.eventDays.length > 1 ? (
            <Section title="Activity by day" note={`${p.events.length} events`}>
              <Bars
                data={everyDay(p.eventDays)}
                series={[
                  { key: "commits", label: "Commits" },
                  { key: "reviews", label: "Reviews" },
                  { key: "comments", label: "Comments" },
                  { key: "other", label: "Opened or merged" },
                ].filter((s) => p.eventDays.some((d) => d[s.key as "commits"] > 0))}
                height={170}
              />
            </Section>
            ) : null}
            <Section title="What happened" note="Oldest first">
              <DataTable
                rows={p.events}
                columns={[
                  { key: "at", header: "When", value: (e) => e.at, cell: (e) => fmt.dateTime(e.at) },
                  { key: "what", header: "Event", value: (e) => e.what },
                  { key: "who", header: "Who", value: (e) => e.who },
                ]}
                rowKey={(e) => `${e.at}/${e.kind}/${e.what}`}
                searchable={false}
                empty={{ title: "Nothing recorded" }}
              />
            </Section>
            {p.commentList.length ? (
              <Section title="Comments" note={`${p.commentList.length}`} actions={[{ label: "Read on GitHub", kind: "launch", cmd: "pulls.open", args: { id }, project }]}>
                <DataTable
                  rows={p.commentList}
                  columns={[
                    { key: "author", header: "From", value: (c) => c.author },
                    { key: "text", header: "Said", value: (c) => c.text || plural(c.words, "word") },
                    { key: "at", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
                  ]}
                  rowKey={(c) => `${c.author}/${c.at}`}
                />
              </Section>
            ) : null}
          </>
        }
      />
    </Page>
  );
}
