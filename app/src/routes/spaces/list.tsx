import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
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
  useUi,
  type ActionDef,
  type Column,
  type Tone,
} from "@/components/bolt";
import { useRowContextAction } from "@/app/context-action";
import { Chips, FilterBar, useFilters } from "@/routes/planning/shared";
import { Pick, TextBox } from "./parts";
import { SIGNIN_LABEL, SIGNIN_WORD, accountPath, activityDayPath, type Signin, type SpaceList, type SpaceRow } from "./types";

export const spacePath = (id: string) => `/spaces/${fmt.enc(id)}`;
/** The parts of a space's screen a count on the list leads to (the address's fragment). */
export const WHAT_OPENS = "what-opens";
export const RUNNING_NOW = "running-now";
export const SETUP = "setup";

const SIGNIN_TONE: Record<Signin["state"], Tone> = { signedIn: "go", signedOut: "warn", notInstalled: "warn", unknown: "none" };

const dash = <span className="text-mute/60">–</span>;

/** The one next action for a space: fix what is missing, else open it. */
export function suggested(row: SpaceRow): ActionDef {
  if (row.missing > 0) {
    return { label: `Fix ${row.missing} missing`, kind: "nav", to: `${spacePath(row.id)}#${WHAT_OPENS}`, tone: "plain", subject: row.name };
  }
  if (row.items === 0) {
    return { label: "Choose what opens", kind: "nav", to: `${spacePath(row.id)}#${WHAT_OPENS}`, tone: "plain", subject: row.name };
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
    subject: row.name,
  };
}

function kindText(row: SpaceRow) {
  if (row.kind === "custom") return "Named";
  if (row.saved) return "Project, changed";
  if (row.source === "workspaces.json") return "Project, from the Mac app";
  return "Project, default";
}

/** What a space row sets as the context: a project's own space is that project in the context list, as on its screen. */
export function contextTarget(r: SpaceRow): { kind: "space" | "project"; id: string } {
  return r.kind === "project" && r.projects.length === 1 ? { kind: "project", id: r.projects[0] } : { kind: "space", id: r.id };
}

function useColumns(signins: Signin[] | undefined): Column<SpaceRow>[] {
  const contextAction = useRowContextAction();
  const contextColumn: Column<SpaceRow> = { key: "context", header: "Context", plain: true, cell: (r) => <ActionButton action={contextAction(contextTarget(r), r.name)} /> };
  const columns = useMemo((): Column<SpaceRow>[] => {
    const stateOf = (name: string): Signin["state"] => signins?.find((s) => s.name === name)?.state ?? "unknown";
    return [
      { key: "name", header: "Space", value: (r) => r.name, cell: (r) => <Go to={spacePath(r.id)}>{r.name}</Go> },
      { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={suggested(r)} /> },
      // What "Fix N missing" is about, in the row itself.
      { key: "problem", header: "Problem", hideBlank: true, value: (r) => r.firstProblem, cell: (r) => (r.firstProblem ? <span className="text-warn">{r.firstProblem}</span> : dash) },
      {
        key: "projects",
        header: "Projects",
        hideBlank: true,
        value: (r) => (r.kind === "custom" || r.projects.length > 1 ? r.projectNames.join(", ") : null),
        cell: (r) =>
          r.projects.length === 0 ? (
            dash
          ) : (
            <span>
              {r.projects.map((p, i) => (
                <span key={p}>
                  {i > 0 ? ", " : ""}
                  <Go to={`/projects/${fmt.enc(p)}`}>{r.projectNames[i] ?? p}</Go>
                </span>
              ))}
            </span>
          ),
      },
      {
        key: "items",
        header: "Opens",
        value: (r) => r.items,
        align: "right",
        cell: (r) => (
          <Go to={`${spacePath(r.id)}#${WHAT_OPENS}`} className="tabular-nums">
            {r.items}
          </Go>
        ),
      },
      { key: "itemsTotal", header: "Items", value: (r) => r.itemsTotal, align: "right" },
      {
        key: "desktop",
        header: "Desktop",
        hideBlank: true,
        value: (r) => (r.desktops.some((d) => d > 0) ? r.desktops.map((d) => (d > 0 ? String(d) : "Current")).join(", ") : null),
      },
      {
        key: "signins",
        header: "Sign-ins",
        hideBlank: true,
        value: (r) => r.signins.map((n) => `${SIGNIN_LABEL[n] ?? n} ${SIGNIN_WORD[stateOf(n)]}`).join(", "),
        cell: (r) =>
          r.signins.length ? (
            <span className="inline-flex gap-1">
              {r.signins.map((n) => {
                const state = stateOf(n);
                return (
                  <Go key={n} to={accountPath(n)} className="no-underline">
                    <Tag tone={SIGNIN_TONE[state]}>
                      {SIGNIN_LABEL[n] ?? n} {SIGNIN_WORD[state]}
                    </Tag>
                  </Go>
                );
              })}
            </span>
          ) : (
            dash
          ),
      },
      {
        key: "running",
        header: "Running",
        value: (r) => r.running,
        cell: (r) =>
          r.running > 0 ? (
            <Go to={`${spacePath(r.id)}#${RUNNING_NOW}`} className="no-underline">
              <Status tone="go">{r.running} running</Status>
            </Go>
          ) : (
            <span className="text-mute">No</span>
          ),
      },
      {
        key: "ports",
        header: "Ports",
        value: (r) => r.ports.join(", ") || null,
        hideBlank: true,
        mono: true,
        cell: (r) => {
          if (!r.ports.length) return dash;
          // Each port leads to the process behind it when the core named them; older answers lead to the space.
          const owner = (port: number) => r.processes?.find((p) => p.ports.includes(port));
          return (
            <span>
              {r.ports.map((port, i) => {
                const pid = owner(port)?.pid;
                return (
                  <span key={`${port}-${i}`}>
                    {i > 0 ? ", " : ""}
                    <Go to={pid != null ? `/running/${pid}` : `${spacePath(r.id)}#${RUNNING_NOW}`}>:{port}</Go>
                  </span>
                );
              })}
            </span>
          );
        },
      },
      {
        key: "lastOpened",
        header: "Last opened",
        hideBlank: true,
        value: (r) => r.lastOpened,
        cell: (r) => {
          if (!r.lastOpened) return <span className="text-mute">Never from MacBolt</span>;
          const to = activityDayPath(r.lastOpened);
          const text = fmt.ago(r.lastOpened);
          return to ? (
            <Go to={to} className="whitespace-nowrap">
              {text}
            </Go>
          ) : (
            <span title={fmt.dateTime(r.lastOpened)}>{text}</span>
          );
        },
      },
      { key: "opens", header: "Times opened", value: (r) => r.opens || null, align: "right", hideBlank: true },
      { key: "kind", header: "Kind", value: kindText },
      {
        key: "more",
        header: "",
        plain: true,
        cell: (r) => (
          <Actions
            actions={[
              { label: "Edit", kind: "nav", to: spacePath(r.id), subject: r.name },
              { label: "Duplicate", kind: "change", cmd: "spaces.duplicate", args: { id: r.id }, subject: r.name },
            ]}
          />
        ),
      },
    ];
  }, [signins]);
  // Third, after Suggested: one click from the row to the header's context.
  return [...columns.slice(0, 2), contextColumn, ...columns.slice(2)];
}

const tone = (r: SpaceRow): Tone | undefined => (r.missing > 0 ? "warn" : r.running > 0 ? "go" : undefined);

/** Makes a named space out of what is running in one project now: its server, a page per port, a resumed session per agent. */
function CaptureForm({ rows }: { rows: SpaceRow[] }) {
  const navigate = useNavigate();
  const context = useUi((s) => s.context);
  const busy = rows.filter((r) => r.kind === "project" && r.running > 0 && r.project);
  const first = busy.find((r) => context?.projects.includes(r.project!)) ?? busy[0];
  const [project, setProject] = useState<string>("");
  const [name, setName] = useState("");
  const chosen = busy.some((r) => r.project === project) ? project : (first?.project ?? "");
  const row = busy.find((r) => r.project === chosen);
  const capture: ActionDef = {
    label: "Save as space",
    kind: "change",
    cmd: "spaces.capture",
    args: { name: name.trim(), project: chosen },
    refresh: ["spaces"],
    disabled: !chosen || !name.trim(),
    reason: !chosen ? "Nothing is running in any project right now" : "Name the space first",
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-hair px-4 py-1.5">
      <span className="text-xs text-mute">Save what is running now as a space</span>
      {busy.length ? (
        <>
          <Pick label="Project to capture" value={chosen} choices={busy.map((r) => ({ value: r.project!, label: `${r.name} (${r.running} running)` }))} onChange={setProject} />
          <TextBox label="Name for the captured space" value={name} placeholder={row ? `${row.name} as it is now` : "Name it"} className="w-56" onChange={setName} />
          <ActionButton action={capture} onDone={(r) => typeof r.id === "string" && navigate(spacePath(r.id))} />
        </>
      ) : (
        <span className="text-xs text-mute">Nothing is running in any project right now, so there is nothing to capture.</span>
      )}
    </div>
  );
}

export function Spaces() {
  const q = useCall<SpaceList>("spaces.list");
  const signed = useCall<{ signins: Signin[]; cachedAt?: string | null }>("spaces.signins", {}, { staleTime: 60_000, retry: false });
  const columns = useColumns(signed.data?.signins);
  const context = useUi((s) => s.context);
  const rows = q.data?.spaces ?? [];
  const named = rows.filter((r) => r.kind === "custom");
  const filters = useFilters();
  const own = rows.filter((r) => r.kind !== "custom");
  const trees = own.filter((r) => r.worktree);
  const show = filters.get("show") === "worktrees" ? "worktrees" : "projects";
  const perProject = show === "worktrees" ? trees : own.filter((r) => !r.worktree);
  // Named spaces live in spaces.json: while it cannot be read there are none to show and none can be added.
  const broken = !!q.data && !q.data.available;
  const newSpace: ActionDef = broken
    ? { label: "New space", kind: "nav", to: "/spaces/new", tone: "primary", disabled: true, reason: "Repair spaces.json first: a new space is saved there" }
    : { label: "New space", kind: "nav", to: "/spaces/new", tone: "primary" };
  // A space with several projects belongs to the context when any of them does; the table checks one path.
  const projectOf = (r: SpaceRow) => r.projects.find((p) => context?.projects.some((c) => p === c || p.startsWith(`${c}/`))) ?? r.project;
  const checkAgain: ActionDef = { label: "Check sign-ins again", kind: "change", cmd: "spaces.signins", args: { refresh: true }, refresh: ["spaces"] };
  const signinNote = signed.error ? (
    <span role="alert" className="text-stop">
      Sign-ins could not be checked: {signed.error instanceof Error ? signed.error.message : String(signed.error)}
    </span>
  ) : signed.data?.cachedAt ? (
    <span>sign-ins checked {fmt.ago(signed.data.cachedAt)}</span>
  ) : null;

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
              body={`${q.data.fix ?? `Repair or remove ${q.data.file}`}. Project spaces can still be seen below; repair the file to save, open or change any space.`}
              action={{ label: "Open the file", kind: "change", cmd: "inspect.open", args: { path: q.data.file } }}
            />
          ) : null}
          <Section
            title="Named spaces"
            note={
              <span className="inline-flex flex-wrap gap-x-2">
                <span>{broken ? `${q.data?.file ?? "spaces.json"} cannot be read` : `${named.length} saved in ${q.data?.file ?? "spaces.json"}`}</span>
                {signinNote ? <span>·</span> : null}
                {signinNote}
              </span>
            }
            actions={signed.error || signed.data ? [checkAgain] : undefined}
          >
            {broken ? (
              <Empty title="Named spaces cannot be read until spaces.json is repaired" body="They are still in the file. Repair or remove it, then they come back here." />
            ) : (
            <DataTable
              id="spaces.named"
              rows={named}
              columns={columns}
              rowKey={(r) => r.id}
              rowTo={(r) => spacePath(r.id)}
              tone={tone}
              projectOf={projectOf}
              empty={{
                title: "No named spaces yet",
                body: "Put two or more projects, their terminals, sessions and pages under one name, then open them together.",
                action: newSpace,
              }}
            />
            )}
            {broken ? null : <CaptureForm rows={rows} />}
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
              id="spaces.projects"
              rows={perProject}
              columns={columns}
              rowKey={(r) => r.id}
              rowTo={(r) => spacePath(r.id)}
              tone={tone}
              projectOf={projectOf}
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
