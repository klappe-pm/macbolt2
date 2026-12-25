import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ActionButton, Bars, CodeEditor, DataTable, Empty, FieldTable, Flow, Go, Loading, Mono, Page, Problem, Section, Split, Status,
  useCall, fmt, type ActionDef, type Column, type FieldRow, type Tone,
} from "@/components/bolt";
import { Prose } from "@/components/bolt/markdown";
import { filled } from "../filled";
import { Anchor, DayChips, localDay, useScrollToHash } from "./parts";
import { BOTH, checksLine, checksTone, mergeableText, plural, pullFlow, pullPath, readyToMerge, repoPath, reviewText, reviewTone } from "./suggest";
import type { CheckRow, PullDetail as Detail, PullDiff } from "./types";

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

/** Where each step of the flow, and each kind of event, leads on this screen. */
const FLOW_ANCHOR: Record<string, string> = { opened: "activity", commits: "commits", checks: "checks", review: "reviews", merge: "details" };
const EVENT_ANCHOR: Record<string, string> = { commit: "commits", review: "reviews", comment: "comments", opened: "details", merged: "details", closed: "details" };

const WHOLE = "*";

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

/** What the pull request changes in one file, or in every file, as GitHub has it. */
function PullDiffPanel({ id, path }: { id: string; path: string }) {
  const whole = path === WHOLE;
  const q = useCall<PullDiff>("pulls.diff", whole ? { id } : { id, path }, { staleTime: 60_000 });
  if (q.isLoading) return <Loading what="Asking GitHub for the difference" />;
  if (q.error) return <Problem title="GitHub did not answer" error={q.error} retry={() => q.refetch()} />;
  const d = q.data!;
  if (d.available === false) return <Empty title={d.reason ?? "GitHub is not available"} body={d.fix ? <>Run <Mono>{d.fix}</Mono> in a terminal.</> : undefined} />;
  if (d.withheld) return <Empty title="Contents not shown" body={d.note} />;
  if (!d.patch) return <Empty title={whole ? "GitHub sent no difference" : "Not in GitHub's difference"} body={d.note ?? undefined} />;
  return (
    <>
      {d.note ? <div className="border-b border-hair px-4 py-1 text-xs text-mute">{d.note}</div> : null}
      {d.truncated ? <div className="border-b border-hair px-4 py-1 text-xs text-warn">Too long to show in full. Run <Mono>{d.command}</Mono> in a terminal to see all of it.</div> : null}
      <CodeEditor value={d.patch} language="text" readOnly height="420px" />
    </>
  );
}

export function PullDetail() {
  // React Router has already decoded the param once; decoding again would turn a literal "%41" into "A".
  const id = useParams().id ?? "";
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const day = params.get("day");
  const file = params.get("file");
  const q = useCall<Detail>("pulls.get", { id }, { staleTime: 30_000 });
  const p = q.data;
  useScrollToHash(!!p);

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

  const here = pullPath(id);
  /** The address of this screen with a filter or a section: `?day=`, `?file=`, `#checks`. */
  const at = (change: { day?: string | null; file?: string | null }, anchor?: string) => {
    const q = new URLSearchParams();
    const d = change.day === undefined ? day : change.day;
    const f = change.file === undefined ? file : change.file;
    if (d) q.set("day", d);
    if (f) q.set("file", f);
    const s = q.toString();
    return `${here}${s ? `?${s}` : ""}${anchor ? `#${anchor}` : ""}`;
  };
  const open = p.state === "open";
  const project = p.project ?? undefined;
  const closedReason = open ? undefined : `This pull request is ${p.state}`;
  const mergeReason = closedReason ?? (p.draft ? "Mark it ready first" : p.mergeable === "conflicting" ? `It conflicts with ${p.base}` : undefined);
  const merge = (label: string, method: string, primary: boolean): ActionDef => ({
    label, kind: "change", cmd: "pulls.merge", args: { id, method, head: p.headOid }, project, refresh: BOTH, tone: primary ? "primary" : "plain", disabled: !!mergeReason, reason: mergeReason,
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
  // The header holds what is not about merging. The three ways to merge sit in one place, beside the flow
  // that says whether it is ready; squash first, as the core does when no method is named.
  const canMerge = open && !settle.length;
  const actions: ActionDef[] = [...settle, ...(open && p.draft ? [ready] : []), onGitHub];
  const merges: ActionDef[] = canMerge ? [merge("Squash and merge", "squash", readyToMerge(p)), merge("Merge with a merge commit", "merge", false), merge("Rebase and merge", "rebase", false)] : [];

  const flow = pullFlow(p);
  const checks = [...p.checkList].sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state] || a.name.localeCompare(b.name));
  // Every value on this screen comes from one `gh pr view` answer; the source names the field it was read from.
  const from = (field: string) => <Mono>gh pr view {p.number} -R {p.repo} --json {field}</Mono>;
  // A person leads to their GitHub page: a login, or a bot as "app/<name>". Anything else is shown as words.
  const isLogin = (l: string) => /^(app\/)?[A-Za-z0-9-]{1,39}$/.test(l);
  const people = (logins: string[]) => (
    <span className="flex flex-wrap gap-1">
      {logins.map((l) => (isLogin(l) ? <ActionButton key={l} size="sm" action={{ label: l, kind: "launch", cmd: "pulls.open", args: { id, view: "user", user: l }, project, subject: "on GitHub" }} /> : <span key={l}>{l}</span>))}
    </span>
  );
  const teams = p.reviewTeams ?? [];

  const fields: FieldRow[] = [
    { field: "State", value: p.draft && open ? "Draft" : p.state[0].toUpperCase() + p.state.slice(1), source: from(p.draft && open ? "isDraft" : "state"), action: open && p.draft ? ready : undefined },
    { field: "Checks", value: <Go to={at({}, "checks")}><Status tone={checksTone(p.checks)}>{checksLine(p.checks)}</Status></Go>, source: from("statusCheckRollup") },
    { field: "Review", value: <Go to={at({}, "reviews")}><Status tone={reviewTone(p.review)}>{reviewText(p.review)}</Status></Go>, source: from("reviewDecision") },
    ...(p.reviewRequests.length ? [{ field: "Asked to review", value: people(p.reviewRequests), source: from("reviewRequests") }] : []),
    ...(teams.length ? [{ field: "Teams asked", value: teams.join(", "), source: from("reviewRequests") }] : []),
    ...(open ? [{ field: "Mergeable", value: mergeableText(p), source: from("mergeable") }] : []),
    ...(open && p.mergeState && p.mergeState !== "dirty" ? [{ field: "In the way", value: MERGE_STATE[p.mergeState] ?? p.mergeState, source: from("mergeStateStatus") }] : []),
    ...(open ? [{ field: "Auto-merge", value: p.autoMerge ? `On (${p.autoMerge})` : "Off", source: from("autoMergeRequest") }] : []),
    { field: "Branch", value: <Mono>{p.branch}</Mono>, source: from("headRefName") },
    { field: "Into", value: <Mono>{p.base}</Mono>, source: from("baseRefName") },
    { field: "Added", value: `${p.additions ?? 0} lines`, source: from("additions") },
    { field: "Removed", value: `${p.deletions ?? 0} lines`, source: from("deletions") },
    { field: "Files", value: <Go to={at({}, "files")}>{plural(p.changedFiles ?? p.files.length, "file")}</Go>, source: from("changedFiles") },
    { field: "Author", value: p.author ? people([p.author]) : "Unknown", source: from("author") },
    { field: "Opened", value: fmt.dateTime(p.createdAt), source: from("createdAt") },
    { field: "Updated", value: fmt.ago(p.updatedAt), source: from("updatedAt") },
    ...(p.mergedAt ? [{ field: "Merged", value: fmt.dateTime(p.mergedAt), source: from("mergedAt") }] : []),
    ...(p.mergedBy ? [{ field: "Merged by", value: p.mergedBy, source: from("mergedBy") }] : []),
    ...(p.labels.length
      ? [{ field: "Labels", value: <span className="flex flex-wrap gap-1">{p.labels.map((l) => <ActionButton key={l} size="sm" action={{ label: l, kind: "launch", cmd: "pulls.open", args: { id, view: "label", label: l }, project, subject: "label" }} />)}</span>, source: from("labels") }]
      : []),
    {
      field: "On this Mac",
      value: p.project ? <Go to={repoPath(p.project)}>{p.projectName}</Go> : "Not cloned",
      source: <Mono>repos.list</Mono>,
      action: checkout.disabled ? undefined : checkout,
    },
    // Read from the clone's HEAD file, which opens in the editor when the core named it.
    ...(p.project ? [{ field: "Checked out", value: p.checkedOut ? "Yes, on this branch" : "No, another branch is out", source: p.headFile ?? <Mono>repos.list</Mono> }] : []),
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

  const events = day ? p.events.filter((e) => localDay(e.at) === day) : p.events;
  const eventDays = everyDay(p.eventDays);

  return (
    <Page
      title={<>#{p.number} {p.title}</>}
      sub={<>{p.repo} · <Mono>{p.branch}</Mono> into <Mono>{p.base}</Mono></>}
      crumbs={crumbs}
      actions={actions}
    >
      <Section title="Where it stands" note={open ? (readyToMerge(p) ? "Ready to merge" : "Not ready yet") : p.state} actions={merges.length ? merges : undefined}>
        <Flow height={130} nodes={flow.nodes} edges={flow.edges} onPick={(node) => navigate(at({}, FLOW_ANCHOR[node] ?? "details"))} />
      </Section>
      <Split
        main={
          <>
            <Anchor id="checks">
              <Section title="Checks" note={p.checks.total ? `${p.checks.pass} passed · ${p.checks.fail} failed · ${p.checks.pending} running · ${p.checks.skipped} skipped` : undefined} actions={p.checks.total ? [{ label: "Open checks on GitHub", kind: "launch", cmd: "pulls.open", args: { id, view: "checks" }, project }] : undefined}>
                <DataTable id="pull.checks"
                  rows={checks}
                  columns={filled(checks, checkColumns)}
                  rowKey={(c) => `${c.workflow ?? ""}/${c.name}/${c.startedAt ?? ""}`}
                  tone={(c) => (c.state === "fail" ? "stop" : undefined)}
                  empty={{ title: "No checks ran", body: "This repository runs nothing on pull requests, or the checks have not started yet." }}
                />
              </Section>
            </Anchor>
            {p.body.trim() ? (
              <Anchor id="description">
                <Section title="Description" note={`${p.body.trim().split(/\s+/).length} words`}>
                  <div className="px-4 py-2">
                    <Prose text={p.body} />
                  </div>
                </Section>
              </Anchor>
            ) : null}
            <Anchor id="reviews">
              <Section title="Reviews" note={reviewText(p.review)}>
                <DataTable id="pull.reviews"
                  rows={p.reviews}
                  columns={[
                    { key: "author", header: "Reviewer", value: (r) => r.author },
                    {
                      key: "suggested",
                      header: "Suggested",
                      plain: true,
                      value: () => "Read on GitHub",
                      cell: (r) => <ActionButton action={{ label: "Read on GitHub", kind: "launch", cmd: "pulls.open", args: { id }, project, subject: `review by ${r.author}` }} />,
                    },
                    { key: "state", header: "Verdict", value: (r) => r.state },
                    { key: "text", header: "Said", value: (r) => r.text },
                    { key: "at", header: "When", value: (r) => r.at, cell: (r) => fmt.dateTime(r.at) },
                  ]}
                  rowKey={(r) => `${r.author}/${r.at}`}
                  empty={{ title: "No reviews yet", body: p.reviewRequests.length || teams.length ? `Asked: ${[...p.reviewRequests, ...teams].join(", ")}.` : p.review == null ? "This repository does not ask for a review before merging." : undefined }}
                />
              </Section>
            </Anchor>
            <Anchor id="commits">
              <Section title="Commits" note={`${p.commits.length} on ${p.branch}`} actions={p.commits.length ? [{ label: "Open commits on GitHub", kind: "launch", cmd: "pulls.open", args: { id, view: "commits" }, project }] : undefined}>
                <DataTable id="pull.commits"
                  rows={p.commits}
                  columns={[
                    { key: "subject", header: "Commit", value: (c) => c.subject },
                    {
                      key: "suggested",
                      header: "Suggested",
                      plain: true,
                      value: () => "Open commit",
                      cell: (c) => <ActionButton action={{ label: "Open commit", kind: "launch", cmd: "pulls.open", args: { id, view: "commits", commit: c.hash }, project }} />,
                    },
                    { key: "at", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
                    { key: "author", header: "Author", value: (c) => c.author },
                    { key: "hash", header: "Hash", value: (c) => c.hash, mono: true },
                  ]}
                  rowKey={(c) => c.hash}
                  empty={{ title: "No commits" }}
                />
              </Section>
            </Anchor>
            <Anchor id="files">
              <Section
                title="Files changed"
                actions={[
                  { label: file === WHOLE ? "Hide whole diff" : "See whole diff", kind: "nav", to: file === WHOLE ? at({ file: null }) : at({ file: WHOLE }, "diff") },
                  { label: "Open files on GitHub", kind: "launch", cmd: "pulls.open", args: { id, view: "files" }, project },
                ]}
                note={`${p.files.length}${p.changedFiles && p.changedFiles > p.files.length ? ` of ${p.changedFiles}` : ""} · +${p.additions ?? 0} −${p.deletions ?? 0}`}
              >
                <DataTable id="pull.files"
                  rows={p.files}
                  columns={[
                    { key: "path", header: "File", value: (f) => f.path, mono: true },
                    {
                      key: "suggested",
                      header: "Suggested",
                      plain: true,
                      value: (f) => (f.path === file ? "Showing" : "See changes"),
                      cell: (f) => <ActionButton action={{ label: f.path === file ? "Showing" : "See changes", kind: "nav", to: f.path === file ? at({ file: null }) : at({ file: f.path }, "diff"), current: f.path === file }} />,
                    },
                    { key: "change", header: "Change", value: (f) => f.change },
                    { key: "add", header: "+", value: (f) => f.additions, align: "right" },
                    { key: "del", header: "−", value: (f) => f.deletions, align: "right" },
                  ]}
                  rowKey={(f) => f.path}
                  rowTo={(f) => (f.path === file ? at({ file: null }) : at({ file: f.path }, "diff"))}
                  tone={(f) => (f.path === file ? "act" : undefined)}
                  empty={{ title: "No files changed" }}
                />
              </Section>
            </Anchor>
            {file ? (
              <Anchor id="diff">
                <Section title={file === WHOLE ? "Whole diff" : `Changes in ${file}`} note={<Mono>gh pr diff {p.number} -R {p.repo}</Mono>} actions={[{ label: "Close", kind: "nav", to: at({ file: null }, "files") }]}>
                  <PullDiffPanel id={id} path={file} />
                </Section>
              </Anchor>
            ) : null}
          </>
        }
        side={
          <>
            <Anchor id="details">
              <Section title="Details" note={<Mono>gh pr view {p.number}</Mono>}>
                <FieldTable rows={fields} />
              </Section>
            </Anchor>
            {/* One day of work is one block, which says nothing the list below does not. */}
            <Anchor id="activity">
              {p.eventDays.length > 1 ? (
                <Section title="Activity by day" note={`${p.events.length} events · pick a day to see them`}>
                  <Bars
                    data={eventDays}
                    series={[
                      { key: "commits", label: "Commits" },
                      { key: "reviews", label: "Reviews" },
                      { key: "comments", label: "Comments" },
                      { key: "other", label: "Opened or merged" },
                    ].filter((s) => p.eventDays.some((d) => d[s.key as "commits"] > 0))}
                    height={170}
                    onPick={(row) => navigate(at({ day: String(row.day) }, "activity"))}
                  />
                  <DayChips days={p.eventDays.map((d) => ({ day: d.day, count: d.commits + d.reviews + d.comments + d.other }))} current={day} to={(d) => at({ day: d }, "activity")} />
                </Section>
              ) : null}
              <Section title="What happened" note={day ? `Only ${fmt.day(day)}` : "Oldest first"} actions={day ? [{ label: "Show all", kind: "nav", to: at({ day: null }, "activity") }] : undefined}>
                <DataTable id="pull.events"
                  rows={events}
                  columns={[
                    { key: "at", header: "When", value: (e) => e.at, cell: (e) => fmt.dateTime(e.at) },
                    { key: "what", header: "Event", value: (e) => e.what },
                    { key: "who", header: "Who", value: (e) => e.who },
                  ]}
                  rowKey={(e) => `${e.at}/${e.kind}/${e.what}`}
                  rowTo={(e) => at({}, EVENT_ANCHOR[e.kind] ?? "details")}
                  searchable={false}
                  empty={{ title: day ? `Nothing happened on ${fmt.day(day)}` : "Nothing recorded" }}
                />
              </Section>
            </Anchor>
            {p.commentList.length ? (
              <Anchor id="comments">
                <Section title="Comments" note={`${p.commentList.length}`} actions={[{ label: "Read on GitHub", kind: "launch", cmd: "pulls.open", args: { id }, project }]}>
                  <DataTable id="pull.comments"
                    rows={p.commentList}
                    columns={[
                      { key: "author", header: "From", value: (c) => c.author },
                      { key: "text", header: "Said", value: (c) => c.text || plural(c.words, "word") },
                      { key: "at", header: "When", value: (c) => c.at, cell: (c) => fmt.dateTime(c.at) },
                    ]}
                    rowKey={(c) => `${c.author}/${c.at}`}
                  />
                </Section>
              </Anchor>
            ) : null}
          </>
        }
      />
    </Page>
  );
}
