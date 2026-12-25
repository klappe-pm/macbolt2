import { useNavigate, useSearchParams } from "react-router-dom";
import { ActionButton, Actions, Bars, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Status, useCall, fmt, type ActionDef, type Column, type TabDef } from "@/components/bolt";
import { filled } from "../filled";
import { Dash, DayChips, localDay } from "./parts";
import { BOTH, byUrgency, checksText, checksTone, mergeableText, pullPath, repoPath, reviewText, reviewTone, suggestPull } from "./suggest";
import type { PullGroup, PullList, PullRow } from "./types";

/** GitHub takes a few seconds to answer. The core keeps each list for five minutes; the page asks it again after one. */
const KEEP = { staleTime: 60_000 };

export function usePulls(group: PullGroup) {
  return useCall<PullList>("pulls.list", { group }, KEEP);
}

const PATH: Record<PullGroup, string> = { yours: "/pulls", review: "/pulls/review", merged: "/pulls/merged" };

/** The filters a list of pull requests can carry in its address, so a filtered list can be linked and Back works. */
export interface PullFilter {
  /** Only one repository, by its "owner/repo" name. */
  repo?: string | null;
  /** Only pull requests merged (or updated) on this local day. */
  day?: string | null;
}

/** The address of one list with its filters: `/pulls/merged?day=2026-12-24`. */
export function pullsPath(group: PullGroup, filter: PullFilter = {}): string {
  const q = new URLSearchParams();
  if (filter.repo) q.set("repo", filter.repo);
  if (filter.day) q.set("day", filter.day);
  const s = q.toString();
  return s ? `${PATH[group]}?${s}` : PATH[group];
}

function rowActions(p: PullRow): ActionDef[] {
  const project = p.project ?? undefined;
  const subject = p.title;
  const out: ActionDef[] = [{ label: "Open on GitHub", kind: "launch", cmd: "pulls.open", args: { id: p.id }, project, subject }];
  if (p.state === "open" && p.project && !p.checkedOut) out.push({ label: "Check out", kind: "change", cmd: "pulls.checkout", args: { id: p.id }, project, refresh: BOTH, subject });
  return out;
}

function columns(group: PullGroup): Column<PullRow>[] {
  const merged = group === "merged";
  // On the review tab the open question is the operator's own review, whatever the repository requires.
  const review = (p: PullRow) => (group === "review" && p.review !== "approved" && p.review !== "changes_requested" ? "Wants yours" : reviewText(p.review));
  const tone = (p: PullRow) => (group === "review" && review(p) === "Wants yours" ? "act" : reviewTone(p.review));
  const cols: Column<PullRow>[] = [
    { key: "pr", header: "PR", value: (p) => `${p.repoName} #${p.number}`, cell: (p) => <Go to={pullPath(p.id)}>{p.repoName} #{p.number}</Go> },
    { key: "suggested", header: "Suggested", plain: true, value: (p) => suggestPull(p, group).action.label, cell: (p) => <ActionButton action={{ ...suggestPull(p, group).action, subject: p.title }} /> },
    { key: "title", header: "Title", value: (p) => p.title },
    { key: "checks", header: "Checks", value: (p) => checksText(p.checks), cell: (p) => <Status tone={checksTone(p.checks)}>{checksText(p.checks)}</Status> },
    { key: "review", header: "Review", value: (p) => (group === "review" || p.review ? review(p) : null), cell: (p) => (group === "review" || p.review ? <Status tone={tone(p)}>{review(p)}</Status> : <Dash />) },
  ];
  if (merged) {
    cols.push({ key: "merged", header: "Merged", value: (p) => p.mergedAt, cell: (p) => fmt.ago(p.mergedAt) });
  } else {
    cols.push(
      { key: "mergeable", header: "Mergeable", value: (p) => mergeableText(p), cell: (p) => (p.mergeable === "conflicting" ? <Status tone="stop">Conflicts</Status> : mergeableText(p)) },
      { key: "draft", header: "Draft", value: (p) => (p.draft ? "Draft" : null) },
      { key: "auto", header: "Auto-merge", value: (p) => (p.autoMerge ? "On" : null) },
      { key: "updated", header: "Updated", value: (p) => p.updatedAt, cell: (p) => fmt.ago(p.updatedAt) },
    );
  }
  cols.push(
    { key: "branch", header: "Branch", value: (p) => p.branch, mono: true },
    { key: "base", header: "Into", value: (p) => p.base, mono: true },
    { key: "add", header: "+", value: (p) => p.additions, align: "right" },
    { key: "del", header: "−", value: (p) => p.deletions, align: "right" },
    { key: "files", header: "Files", value: (p) => p.changedFiles, align: "right" },
    { key: "comments", header: "Comments", value: (p) => p.comments || null, align: "right" },
    { key: "author", header: "Author", value: (p) => p.author },
    { key: "created", header: "Opened", value: (p) => p.createdAt, cell: (p) => fmt.ago(p.createdAt) },
    // The repository name leads to the same list, narrowed to that repository.
    { key: "repo", header: "Repository", value: (p) => p.repo, mono: true, cell: (p) => <Go to={pullsPath(group, { repo: p.repo })}>{p.repo}</Go> },
    { key: "local", header: "On this Mac", value: (p) => p.projectName, cell: (p) => (p.project ? <Go to={repoPath(p.project)}>{p.projectName}</Go> : <Dash />) },
    { key: "actions", header: "", plain: true, cell: (p) => <Actions actions={rowActions(p)} /> },
  );
  return cols;
}

const WORDS: Record<PullGroup, { section: string; sub: string; empty: string; emptyBody: string }> = {
  yours: {
    section: "Yours, open",
    sub: "Open pull requests you wrote, across every repository.",
    empty: "You have no open pull requests",
    emptyBody: "Push a branch from a repository and open one.",
  },
  review: {
    section: "Waiting for your review",
    sub: "Open pull requests where someone asked for your review.",
    empty: "Nobody is waiting for your review",
    emptyBody: "Pull requests show up here when someone asks you to review one.",
  },
  merged: {
    section: "Recently merged",
    sub: "Your pull requests that were merged in the last 14 days.",
    empty: "Nothing merged in the last 14 days",
    emptyBody: "Pull requests you wrote appear here once they are merged.",
  },
};

/** The day a row belongs to on a list: the day it merged, else the day it was last updated. */
const dayOf = (p: PullRow, group: PullGroup) => localDay(group === "merged" ? p.mergedAt : p.updatedAt);

export function Pulls({ group }: { group: PullGroup }) {
  // All three are asked for at once; each tab fills in as soon as GitHub answers it.
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const filter: PullFilter = { repo: params.get("repo"), day: params.get("day") };
  const lists: Record<PullGroup, ReturnType<typeof usePulls>> = { yours: usePulls("yours"), review: usePulls("review"), merged: usePulls("merged") };
  const q = lists[group];
  const busy = q.isFetching;
  const count = (g: PullGroup) => lists[g].data?.totals?.[g];
  const tabs: TabDef[] = [
    { to: "/pulls", label: "Yours", count: count("yours") },
    { to: "/pulls/review", label: "Review requested", count: count("review") },
    { to: "/pulls/merged", label: "Recently merged", count: count("merged") },
  ];
  const words = WORDS[group];
  const data = q.data;
  const read = data?.[group] ?? [];
  // The core sorts open lists by last update and the merged list by merge time; in yours, what needs a hand comes first.
  const all = group === "yours" ? [...read].sort(byUrgency(group)) : read;
  const rows = all.filter((p) => (!filter.repo || p.repo.toLowerCase() === filter.repo.toLowerCase()) && (!filter.day || dayOf(p, group) === filter.day));
  const byDay = group === "merged" ? data?.mergedByDay : undefined;
  const total = data?.totals?.[group] ?? all.length;
  const failed = data?.errors?.find((e) => e.group === group);
  const filtered = !!(filter.repo || filter.day);
  // The rows of the picked day before the repository filter, so a short page is blamed only when it is the cause.
  const dayRows = filter.day ? all.filter((p) => dayOf(p, group) === filter.day) : all;
  const note = data?.available
    ? `${all.length === total ? all.length : `${all.length} of ${total}`}${data.login ? ` · ${data.login}` : ""}${busy ? " · refreshing" : data.cachedAt ? ` · read ${fmt.ago(data.cachedAt)}` : ""}`
    : undefined;
  // The page MacBolt reads stops at pageSize rows; the rest are on GitHub.
  const seeAll: ActionDef | undefined = data?.available && total > all.length ? { label: `See all ${total} on GitHub`, kind: "launch", cmd: "pulls.openSearch", args: { group } } : undefined;
  // A change like any other: the core previews it (never destructive), asks GitHub, and says when the kept list had to stand in.
  const askAgain: ActionDef = { label: "Ask GitHub again", kind: "change", cmd: "pulls.refresh", args: { group }, refresh: ["pulls"], disabled: busy, reason: "Already asking" };
  const showAll: ActionDef = { label: "Show all", kind: "nav", to: pullsPath(group) };
  // How many merged on the picked day, as GitHub counted them: more than the rows here when the page is short.
  const dayCount = filter.day ? byDay?.find((d) => d.day === filter.day)?.merged : undefined;
  const pageShort = dayCount != null && dayCount > dayRows.length;
  return (
    <Page title="Pull requests" sub={words.sub} tabs={tabs}>
      {byDay?.some((d) => d.merged) ? (
        <Section title="Merged by day" note={`${byDay.reduce((n, d) => n + d.merged, 0)} in ${byDay.length} days · pick a day to see them`}>
          <Bars data={byDay} series={[{ key: "merged", label: "Merged" }]} height={160} onPick={(row) => navigate(pullsPath(group, { ...filter, day: String(row.day) }))} />
          <DayChips days={byDay.map((d) => ({ day: d.day, count: d.merged }))} current={filter.day ?? null} to={(day) => pullsPath(group, { ...filter, day })} />
        </Section>
      ) : null}
      <Section title={words.section} note={note} actions={data?.available ? [...(seeAll ? [seeAll] : []), askAgain] : undefined}>
        {data?.stale && data.note ? <div className="border-b border-hair px-4 py-1 text-xs text-warn">{data.note}</div> : null}
        {filtered && data?.available ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1 text-xs text-mute">
            Showing only {filter.repo ? <Mono>{filter.repo}</Mono> : null}
            {filter.repo && filter.day ? " on " : null}
            {filter.day ? fmt.day(filter.day) : null}
            {pageShort ? <> · GitHub counts {dayCount} that day; only {all.length} of the {total} are listed here</> : null}
            <ActionButton action={showAll} />
          </div>
        ) : null}
        {q.isLoading ? (
          <Loading what="Asking GitHub" />
        ) : q.error ? (
          <Problem title="GitHub did not answer" error={q.error} retry={() => q.refetch()} />
        ) : data && !data.available ? (
          <Empty
            title={data.reason ?? "GitHub is not available"}
            body={<>MacBolt reads pull requests through GitHub's own tool. Run <Mono>{data.fix}</Mono> in a terminal, then come back.</>}
            action={{ label: data.fix === "gh auth login" ? "Sign in to GitHub" : "Install the GitHub tool", kind: "launch", cmd: "pulls.setup", refresh: ["pulls"] }}
          />
        ) : failed ? (
          <Problem title="GitHub did not answer" error={failed.message} retry={() => q.refetch()} />
        ) : (
          <DataTable id="pulls"
            rows={rows}
            columns={filled(rows, columns(group))}
            rowKey={(p) => p.id}
            rowTo={(p) => pullPath(p.id)}
            projectOf={(p) => p.project}
            tone={(p) => suggestPull(p, group).tone}
            empty={
              filtered && all.length
                ? {
                    title:
                      filter.day && filter.repo && dayRows.length
                        ? `None of the ${dayRows.length} listed on ${fmt.day(filter.day)} are in ${filter.repo}`
                        : filter.day
                          ? `None of the listed pull requests ${group === "merged" ? "merged" : "changed"} on ${fmt.day(filter.day)}`
                          : `None of the listed pull requests are in ${filter.repo}`,
                    body: pageShort ? `GitHub counts ${dayCount} merged that day; MacBolt reads only ${all.length} of the ${total}.` : undefined,
                    action: pageShort && seeAll ? seeAll : showAll,
                  }
                : { title: words.empty, body: words.emptyBody, action: group === "yours" ? { label: "Open Repositories", kind: "nav", to: "/repos" } : undefined }
            }
          />
        )}
      </Section>
    </Page>
  );
}
