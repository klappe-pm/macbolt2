import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ActionButton, Actions, Bars, DataTable, Empty, Go, Loading, Mono, Page, Problem, Section, Status, call, useCall, fmt, type ActionDef, type Column, type TabDef } from "@/components/bolt";
import { filled } from "../filled";
import { BOTH, byUrgency, checksText, checksTone, mergeableText, pullPath, repoPath, reviewText, reviewTone, suggestPull } from "./suggest";
import type { PullGroup, PullList, PullRow } from "./types";

/** GitHub takes a few seconds to answer. The core keeps each list for five minutes; the page asks it again after one. */
const KEEP = { staleTime: 60_000 };

export function usePulls(group: PullGroup) {
  return useCall<PullList>("pulls.list", { group }, KEEP);
}

function rowActions(p: PullRow): ActionDef[] {
  const project = p.project ?? undefined;
  const out: ActionDef[] = [{ label: "Open on GitHub", kind: "launch", cmd: "pulls.open", args: { id: p.id }, project }];
  if (p.state === "open" && p.project && !p.checkedOut) out.push({ label: "Check out", kind: "change", cmd: "pulls.checkout", args: { id: p.id }, project, refresh: BOTH });
  return out;
}

function columns(group: PullGroup): Column<PullRow>[] {
  const merged = group === "merged";
  // On the review tab the open question is the operator's own review, whatever the repository requires.
  const review = (p: PullRow) => (group === "review" && p.review !== "approved" && p.review !== "changes_requested" ? "Wants yours" : reviewText(p.review));
  const tone = (p: PullRow) => (group === "review" && review(p) === "Wants yours" ? "act" : reviewTone(p.review));
  const cols: Column<PullRow>[] = [
    { key: "pr", header: "PR", value: (p) => `${p.repoName} #${p.number}`, cell: (p) => <Go to={pullPath(p.id)}>{p.repoName} #{p.number}</Go> },
    { key: "suggested", header: "Suggested", plain: true, value: (p) => suggestPull(p, group).action.label, cell: (p) => <ActionButton action={suggestPull(p, group).action} /> },
    { key: "title", header: "Title", value: (p) => p.title },
    { key: "checks", header: "Checks", value: (p) => checksText(p.checks), cell: (p) => <Status tone={checksTone(p.checks)}>{checksText(p.checks)}</Status> },
    { key: "review", header: "Review", value: (p) => (group === "review" || p.review ? review(p) : null), cell: (p) => (group === "review" || p.review ? <Status tone={tone(p)}>{review(p)}</Status> : <span className="text-mute/60">–</span>) },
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
    { key: "repo", header: "Repository", value: (p) => p.repo, mono: true },
    { key: "local", header: "On this Mac", value: (p) => p.projectName, cell: (p) => (p.project ? <Go to={repoPath(p.project)}>{p.projectName}</Go> : null) },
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

export function Pulls({ group }: { group: PullGroup }) {
  // All three are asked for at once; each tab fills in as soon as GitHub answers it.
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const lists: Record<PullGroup, ReturnType<typeof usePulls>> = { yours: usePulls("yours"), review: usePulls("review"), merged: usePulls("merged") };
  const q = lists[group];
  const askAgain = async () => {
    setAsking(true);
    const args = { group };
    await client
      .fetchQuery({ staleTime: 0, queryKey: ["pulls", "pulls.list", args], queryFn: () => call<PullList>("pulls.list", { ...args, refresh: true }) })
      .catch((e) => toast.error("GitHub did not answer", { description: String(e?.message ?? e) }));
    setAsking(false);
  };
  const busy = asking || q.isFetching;
  const count = (g: PullGroup) => lists[g].data?.totals?.[g];
  const tabs: TabDef[] = [
    { to: "/pulls", label: "Yours", count: count("yours") },
    { to: "/pulls/review", label: "Review requested", count: count("review") },
    { to: "/pulls/merged", label: "Recently merged", count: count("merged") },
  ];
  const words = WORDS[group];
  const data = q.data;
  const read = data?.[group] ?? [];
  // The core sorts by last update; within that, what needs a hand comes first.
  const rows = group === "yours" ? [...read].sort(byUrgency(group)) : read;
  const byDay = group === "merged" ? data?.mergedByDay : undefined;
  const total = data?.totals?.[group] ?? rows.length;
  const failed = data?.errors?.find((e) => e.group === group);
  const note = data?.available
    ? `${rows.length === total ? rows.length : `${rows.length} of ${total}`}${data.login ? ` · ${data.login}` : ""}${busy ? " · refreshing" : data.cachedAt ? ` · read ${fmt.ago(data.cachedAt)}` : ""}`
    : undefined;
  return (
    <Page title="Pull requests" sub={words.sub} tabs={tabs}>
      {byDay?.some((d) => d.merged) ? (
        <Section title="Merged by day" note={`${total} in 14 days`}>
          <Bars data={byDay} series={[{ key: "merged", label: "Merged" }]} height={160} />
        </Section>
      ) : null}
      <Section
        title={words.section}
        note={
          data?.available ? (
            <>
              {note}
              <button className="underline" disabled={busy} onClick={() => void askAgain()}>
                Ask GitHub again
              </button>
            </>
          ) : undefined
        }
      >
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
          <DataTable
            rows={rows}
            columns={filled(rows, columns(group))}
            rowKey={(p) => p.id}
            rowTo={(p) => pullPath(p.id)}
            projectOf={(p) => p.project}
            tone={(p) => suggestPull(p, group).tone}
            empty={{ title: words.empty, body: words.emptyBody, action: group === "yours" ? { label: "Open Repositories", kind: "nav", to: "/repos" } : undefined }}
          />
        )}
      </Section>
    </Page>
  );
}
