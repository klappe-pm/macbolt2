import type { RouteObject } from "react-router-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Page } from "@/components/bolt";
import { AgentDetailScreen } from "./detail";
import { AgentEventScreen } from "./event";
import { HooksTab } from "./hooks";
import { AgentsTab } from "./list";
import { HookLine, TABS, useAgents, useHooks } from "./shared";
import { START, StartDialog } from "./start";
import { TimelineTab } from "./timeline";

export { datasets } from "./datasets";

type View = "agents" | "timeline" | "hooks";

/**
 * Agents: every live Claude Code and Codex session and subagent across all projects, what each is doing and what
 * it needs from you; a timeline of every agent's hook events; and the hook that feeds them.
 */
function AgentsScreen() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get("view");
  // The dialog lives in the address beside the tab and its filters, so opening and closing it keeps them.
  const withStart = (on: boolean) => {
    const next = new URLSearchParams(params);
    if (on) next.set("start", "1");
    else next.delete("start");
    const q = next.toString();
    return q ? `/agents?${q}` : "/agents";
  };
  const view: View = raw === "timeline" || raw === "hooks" ? raw : "agents";
  // The list feeds the Agents tab and names the sessions on the timeline; the hook status is read on its own,
  // as the list can take seconds while the usage index loads.
  const agents = useAgents(view !== "hooks");
  const hooks = useHooks(view !== "agents");
  return (
    <Page
      title="Agents"
      sub="Every agent running on this Mac, what it is doing and what it needs from you."
      tabs={TABS}
      actions={[{ ...START, to: withStart(true) }]}
    >
      <StartDialog open={params.get("start") === "1"} onClose={() => navigate(withStart(false), { replace: true })} />
      {view === "agents" ? (
        <AgentsTab />
      ) : (
        <>
          <HookLine hooks={hooks.data} />
          {view === "timeline" ? <TimelineTab agents={agents.data?.rows} hooks={hooks.data} /> : <HooksTab hooks={hooks} />}
        </>
      )}
    </Page>
  );
}

export const routes: RouteObject[] = [
  { path: "/agents", element: <AgentsScreen /> },
  { path: "/agents/:id", element: <AgentDetailScreen /> },
  { path: "/agents/:id/events/:seq", element: <AgentEventScreen /> },
];
