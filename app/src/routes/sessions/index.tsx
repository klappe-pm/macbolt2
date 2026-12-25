import type { RouteObject } from "react-router-dom";
import { AgentScreen } from "./agent";
import { SessionScreen } from "./detail";
import { SessionsScreen } from "./list";
import { PromptScreen, PromptsScreen } from "./prompts";
import { SetupScreen, SetupsScreen } from "./setups";

/** Sessions, prompt history and session setups: three tabs of one area. */
export const routes: RouteObject[] = [
  { path: "/sessions", element: <SessionsScreen /> },
  { path: "/sessions/:id", element: <SessionScreen /> },
  { path: "/sessions/:id/agents/:agent", element: <AgentScreen /> },
  { path: "/prompts", element: <PromptsScreen /> },
  { path: "/prompts/:id", element: <PromptScreen /> },
  { path: "/setups", element: <SetupsScreen /> },
  // "/setups/new" is the empty editor; the core never gives a setup the id "new".
  { path: "/setups/:id", element: <SetupScreen /> },
];

export { datasets } from "./datasets";
