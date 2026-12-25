import { fmt, type ActionDef, type FlowEdge, type FlowNode, type Tone } from "@/components/bolt";
import type { Checks, PullDetail, PullGroup, PullRow, RepoRow } from "./types";

export const repoPath = (id: string) => `/repos/${fmt.enc(id)}`;
export const pullPath = (id: string) => `/pulls/${fmt.enc(id)}`;

/** Actions on a repository refresh both lists: a push or a new pull request changes the other one too. */
const BOTH = ["repos", "pulls"];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** True when the branch follows a remote branch of its own name. */
export const ownUpstream = (r: Pick<RepoRow, "branch" | "upstream">) => !!r.branch && !!r.upstream && r.upstream.slice(r.upstream.indexOf("/") + 1) === r.branch;

/** The one next step for a repository: pull what is behind, push what is ahead, review what changed, else fetch. */
export function suggestRepo(r: RepoRow): { action: ActionDef; tone: Tone } {
  const to = repoPath(r.id);
  const ahead = r.ahead ?? 0;
  const behind = r.behind ?? 0;
  const changed = r.changed ?? 0;
  if (r.error) return { action: { label: "See the problem", kind: "nav", to }, tone: "stop" };
  if ((r.conflicts ?? 0) > 0) return { action: { label: `Resolve ${plural(r.conflicts!, "conflict")}`, kind: "nav", to }, tone: "stop" };
  if (behind > 0 && ahead > 0) return { action: { label: "Review diverged", kind: "nav", to }, tone: "warn" };
  if (behind > 0)
    return { action: { label: `Pull ${behind}`, kind: "change", cmd: "repos.pull", args: { id: r.id }, project: r.project, refresh: BOTH }, tone: "warn" };
  // A branch that follows another one (often origin/main) is published under its own name, never pushed there.
  if (ahead > 0 && !ownUpstream(r))
    return { action: { label: "Publish branch", kind: "change", cmd: "repos.push", args: { id: r.id }, tone: "primary", project: r.project, refresh: BOTH }, tone: "act" };
  if (ahead > 0)
    return { action: { label: `Push ${ahead}`, kind: "change", cmd: "repos.push", args: { id: r.id }, tone: "primary", project: r.project, refresh: BOTH }, tone: "act" };
  // No upstream at all: git counts nothing as ahead, but these commits exist only on this Mac.
  if ((r.unpublished ?? 0) > 0 && r.branch)
    return { action: { label: "Publish branch", kind: "change", cmd: "repos.push", args: { id: r.id }, tone: "primary", project: r.project, refresh: BOTH }, tone: "act" };
  if (changed > 0) return { action: { label: `Review ${plural(changed, "change")}`, kind: "nav", to }, tone: "none" };
  if (!r.remote) return { action: { label: "Open", kind: "nav", to }, tone: "none" };
  if (r.branch && !r.upstream && r.unpublished !== 0)
    return { action: { label: "Publish branch", kind: "change", cmd: "repos.push", args: { id: r.id }, project: r.project, refresh: BOTH }, tone: "none" };
  return { action: { label: "Fetch", kind: "change", cmd: "repos.fetch", args: { id: r.id }, project: r.project }, tone: "none" };
}

export function checksText(c: Checks): string {
  if (c.total === 0) return "None";
  if (c.fail > 0) return `${c.fail} failing`;
  if (c.pending > 0) return `${c.pending} running`;
  return `${c.pass} pass`;
}

/** Every kind of result with its number: "1 failed, 14 passed, 2 skipped". */
export function checksLine(c: Checks): string {
  if (c.total === 0) return "None set up";
  return [[c.fail, "failed"], [c.pending, "running"], [c.pass, "passed"], [c.skipped, "skipped"]].filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(", ");
}

export const checksTone = (c: Checks): Tone => (c.state === "fail" ? "stop" : c.state === "pending" ? "warn" : c.state === "pass" ? "go" : "none");

export function reviewText(review: string | null): string {
  if (review === "approved") return "Approved";
  if (review === "changes_requested") return "Changes requested";
  if (review === "review_required") return "Waiting";
  return "Not needed";
}

export const reviewTone = (review: string | null): Tone => (review === "approved" ? "go" : review === "changes_requested" ? "stop" : review === "review_required" ? "warn" : "none");

export function mergeableText(p: PullRow): string {
  if (p.state === "merged") return "Merged";
  if (p.state === "closed") return "Closed";
  if (p.mergeable === "conflicting") return "Conflicts";
  if (p.mergeable === "mergeable") return "Yes";
  return "Checking";
}

/** True when nothing stands between this pull request and a merge. A review counts as fine when none is asked for. */
export function readyToMerge(p: PullRow): boolean {
  return (
    p.state === "open" &&
    !p.draft &&
    p.mergeable === "mergeable" &&
    (p.mergeState == null || p.mergeState === "clean" || p.mergeState === "has_hooks" || p.mergeState === "unknown") &&
    (p.review === "approved" || p.review == null) &&
    (p.checks.state === "pass" || p.checks.state === "none")
  );
}

/** The one next step for a pull request. Every row gets one. */
export function suggestPull(p: PullRow, group: PullGroup): { action: ActionDef; tone: Tone } {
  const to = pullPath(p.id);
  const project = p.project ?? undefined;
  if (p.state !== "open") return { action: { label: "See what changed", kind: "nav", to }, tone: "none" };
  if (group === "review")
    return { action: { label: "Review", kind: "launch", cmd: "pulls.open", args: { id: p.id, view: "files" }, tone: "primary", project }, tone: "act" };
  if (p.checks.state === "fail") return { action: { label: "See checks", kind: "nav", to }, tone: "stop" };
  if (p.mergeable === "conflicting") return { action: { label: "See conflicts", kind: "nav", to }, tone: "warn" };
  if (p.draft)
    return { action: { label: "Mark ready", kind: "change", cmd: "pulls.ready", args: { id: p.id }, project, refresh: ["pulls"] }, tone: "none" };
  if (p.review === "changes_requested") return { action: { label: "See review", kind: "nav", to }, tone: "warn" };
  if (readyToMerge(p))
    return {
      action: { label: "Merge", kind: "change", cmd: "pulls.merge", args: { id: p.id, method: "merge" }, tone: "primary", project, refresh: BOTH },
      tone: "act",
    };
  if (p.checks.state === "pending") return { action: { label: "Watch checks", kind: "nav", to }, tone: "none" };
  if (p.mergeState === "behind") return { action: { label: "See what it is behind", kind: "nav", to }, tone: "warn" };
  if (p.mergeState === "blocked") return { action: { label: "See what blocks it", kind: "nav", to }, tone: "none" };
  if (p.review === "review_required") return { action: { label: "See reviewers", kind: "nav", to }, tone: "none" };
  return { action: { label: "Open", kind: "nav", to }, tone: "none" };
}

/** What needs the operator first: merge what is ready, fix what fails, then conflicts, then what is only waiting. */
const URGENCY: Record<Tone, number> = { act: 0, stop: 1, warn: 2, go: 3, none: 3 };
export const byUrgency = (group: PullGroup) => (a: PullRow, b: PullRow) => URGENCY[suggestPull(a, group).tone] - URGENCY[suggestPull(b, group).tone];

/** The steps a pull request goes through, toned by where each one stands. */
export function pullFlow(p: PullDetail): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const merged = p.state === "merged";
  const closed = p.state === "closed";
  const merge: FlowNode = merged
    ? { id: "merge", label: "Merged", detail: `${fmt.ago(p.mergedAt)}${p.mergedBy ? ` by ${p.mergedBy}` : ""}`, tone: "go" }
    : closed
      ? { id: "merge", label: "Closed", detail: "Not merged", tone: "stop" }
      : p.mergeable === "conflicting"
        ? { id: "merge", label: "Merge", detail: `Conflicts with ${p.base ?? "the base branch"}`, tone: "stop" }
        : p.draft
          ? { id: "merge", label: "Merge", detail: "Still a draft", tone: "warn" }
          : readyToMerge(p)
            ? { id: "merge", label: "Merge", detail: "Ready to merge", tone: "act" }
            : { id: "merge", label: "Merge", detail: p.autoMerge ? "Merges itself when checks pass" : "Waiting on the steps before it", tone: "none" };
  const nodes: FlowNode[] = [
    { id: "opened", label: "Opened", detail: `${fmt.ago(p.createdAt)}${p.author ? ` by ${p.author}` : ""}`, tone: "go" },
    { id: "commits", label: plural(p.commits.length, "commit"), detail: `${plural(p.changedFiles ?? p.files.length, "file")} changed`, tone: "go" },
    { id: "checks", label: "Checks", detail: checksLine(p.checks), tone: checksTone(p.checks) },
    { id: "review", label: "Review", detail: reviewText(p.review), tone: reviewTone(p.review) },
    merge,
  ];
  const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }));
  return { nodes, edges };
}

export { plural, BOTH };
