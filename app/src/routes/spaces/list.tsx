import { useMemo } from "react";
import {
  ActionButton,
  Actions,
  DataTable,
  Empty,
  Go,
  Loading,
  Page,
  Problem,
  Section,
  Status,
  Tag,
  fmt,
  useCall,
  type ActionDef,
  type Column,
  type Tone,
} from "@/components/bolt";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { SIGNIN_LABEL, type Signin, type SpaceList, type SpaceRow } from "./types";

export const spacePath = (id: string) => `/spaces/${fmt.enc(id)}`;

const SIGNIN_TONE: Record<Signin["state"], Tone> = { signedIn: "go", signedOut: "warn", notInstalled: "warn", unknown: "none" };
const SIGNIN_WORD: Record<Signin["state"], string> = {
  signedIn: "signed in",
  signedOut: "signed out",
  notInstalled: "not installed",
  unknown: "not checked",
};

/** The one next action for a space: fix what is missing, else open it. */
export function suggested(row: SpaceRow): ActionDef {
  if (row.missing > 0) {
    return { label: `Fix ${row.missing} missing`, kind: "nav", to: spacePath(row.id), tone: "plain" };
  }
  if (row.items === 0) {
    return { label: "Choose what opens", kind: "nav", to: spacePath(row.id), tone: "plain" };
  }
  return {
    label: "Open",
    kind: "launch",
    cmd: "spaces.launch",
    args: { id: row.id },
    // Blue is for a space someone set up; a project's untouched default stays quiet.
    tone: row.running > 0 ? "go" : row.saved ? "primary" : "plain",
    project: row.project ?? undefined,
    refresh: ["spaces", "running", "sessions"],
  };
}

function kindText(row: SpaceRow) {
  if (row.kind === "custom") return "Named";
  if (row.saved) return "Project, changed";
  if (row.source === "workspaces.json") return "Project, from the Mac app";
  return "Project, default";
}

function useColumns(signins: Signin[] | undefined): Column<SpaceRow>[] {
  return useMemo(() => {
    const stateOf = (name: string) => signins?.find((s) => s.name === name)?.state ?? "unknown";
    return [
      { key: "name", header: "Space", value: (r) => r.name, cell: (r) => <Go to={spacePath(r.id)}>{r.name}</Go> },
      { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={suggested(r)} /> },
      {
        key: "projects",
        header: "Projects",
        hideBlank: true,
        value: (r) => (r.kind === "custom" || r.projects.length > 1 ? r.projectNames.join(", ") : null),
        cell: (r) =>
          r.projects.length === 0 ? (
            <span className="text-mute/60">–</span>
          ) : (
            <span>
              <Go to={`/projects/${fmt.enc(r.projects[0])}`}>{r.projectNames[0]}</Go>
              {r.projects.length > 1 ? <span className="text-mute"> and {r.projects.length - 1} more</span> : null}
            </span>
          ),
      },
      { key: "items", header: "Opens", value: (r) => r.items, cell: (r) => `${r.items} of ${r.itemsTotal}`, align: "right" },
      {
        key: "desktop",
        header: "Desktop",
        hideBlank: true,
        value: (r) => (r.desktops.some((d) => d > 0) ? r.desktops.map((d) => (d > 0 ? String(d) : "Current")).join(", ") : null),
      },
      {
        key: "signins",
        header: "Sign-ins", hideBlank: true,
        value: (r) => r.signins.map((s) => SIGNIN_LABEL[s] ?? s).join(", "),
        cell: (r) => {
          if (!r.signins.length) return <span className="text-mute/60">–</span>;
          const out = r.signins.filter((n) => SIGNIN_TONE[stateOf(n)] === "warn").length;
          const all = r.signins.map((n) => `${SIGNIN_LABEL[n] ?? n}${signins ? ` ${SIGNIN_WORD[stateOf(n)]}` : ""}`).join(", ");
          return (
            <span title={all}>
              {out ? <Tag tone="warn">{out} not ready</Tag> : <Go to={spacePath(r.id)}>{r.signins.length}</Go>}
            </span>
          );
        },
      },
      {
        key: "running",
        header: "Running",
        value: (r) => r.running,
        cell: (r) =>
          r.running > 0 ? <Status tone="go">{r.running} running</Status> : <span className="text-mute">No</span>,
      },
      { key: "ports", header: "Ports", value: (r) => r.ports.length || null, align: "right", hideBlank: true, cell: (r) => (r.ports.length ? <span title={r.ports.join(", ")}><Go to={spacePath(r.id)}>{r.ports.length}</Go></span> : <span className="text-mute/60">–</span>) },
      {
        key: "lastOpened",
        header: "Last opened",
        hideBlank: true,
        value: (r) => r.lastOpened,
        cell: (r) => (r.lastOpened ? fmt.ago(r.lastOpened) : <span className="text-mute">Never from MacBolt</span>),
      },
      { key: "kind", header: "Kind", value: kindText },
      {
        key: "more",
        header: "",
        plain: true,
        cell: (r) => (
          <Actions
            actions={[
              { label: "Edit", kind: "nav", to: spacePath(r.id) },
              { label: "Duplicate", kind: "change", cmd: "spaces.duplicate", args: { id: r.id } },
            ]}
          />
        ),
      },
    ];
  }, [signins]);
}

const tone = (r: SpaceRow): Tone | undefined => (r.missing > 0 ? "warn" : r.running > 0 ? "go" : undefined);

export function Spaces() {
  const q = useCall<SpaceList>("spaces.list");
  const signed = useCall<{ signins: Signin[] }>("spaces.signins", {}, { staleTime: 60_000, retry: false });
  const columns = useColumns(signed.data?.signins);
  const rows = q.data?.spaces ?? [];
  const named = rows.filter((r) => r.kind === "custom");
  const filters = useFilters();
  const own = rows.filter((r) => r.kind !== "custom");
  const trees = own.filter((r) => r.worktree);
  const show = filters.get("show") === "worktrees" ? "worktrees" : "projects";
  const perProject = show === "worktrees" ? trees : own.filter((r) => !r.worktree);
  const newSpace: ActionDef = { label: "New space", kind: "nav", to: "/spaces/new", tone: "primary" };

  return (
    <Page
      title="Spaces"
      sub="Projects, terminals, sessions, apps and pages that open together in one click."
      actions={[newSpace]}
    >
      {q.isLoading ? (
        <Loading what="Reading your spaces" />
      ) : q.error ? (
        <Problem error={q.error} retry={() => q.refetch()} />
      ) : (
        <>
          {q.data && !q.data.available ? (
            <Empty
              title={q.data.reason ?? "Saved spaces could not be read"}
              body={q.data.fix ? `${q.data.fix}. Project spaces below still work.` : undefined}
            />
          ) : null}
          <Section title="Named spaces" note={`${named.length} saved in ${q.data?.file ?? "spaces.json"}`}>
            <DataTable
              rows={named}
              columns={columns}
              rowKey={(r) => r.id}
              rowTo={(r) => spacePath(r.id)}
              tone={tone}
              projectOf={(r) => r.project}
              empty={{
                title: "No named spaces yet",
                body: "Put two or more projects, their terminals, sessions and pages under one name, then open them together.",
              }}
            />
          </Section>
          <Section title="Project spaces" note="Every project has one, ready to open">
            {trees.length ? (
              <FilterBar>
                <Chips
                  label="Show"
                  value={show}
                  onChange={(v) => filters.set({ show: v === "projects" ? null : v })}
                  options={[
                    { value: "projects", label: "Projects", count: own.length - trees.length },
                    { value: "worktrees", label: "Worktrees", count: trees.length },
                  ]}
                />
              </FilterBar>
            ) : null}
            <DataTable
              rows={perProject}
              columns={columns}
              rowKey={(r) => r.id}
              rowTo={(r) => spacePath(r.id)}
              tone={tone}
              projectOf={(r) => r.project}
              empty={{
                title: "No projects found",
                body: "MacBolt found no git projects in your code folders, so there is nothing to open yet.",
                action: { label: "Choose code folders", kind: "nav", to: "/settings" },
              }}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
