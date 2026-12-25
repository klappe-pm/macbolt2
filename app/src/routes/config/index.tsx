import type { RouteObject } from "react-router-dom";
import { AgentFilesScreen } from "./agent-files";
import { ItemScreen } from "./detail";
import { DriftDetailScreen, DriftScreen } from "./drift";
import { HooksScreen } from "./hooks";
import { MatrixScreen } from "./matrix";
import { ModelsScreen } from "./models";
import { PermissionsScreen } from "./permissions";
import { StoreDiffScreen, StoreItemScreen, StoreScreen } from "./store";
import { SyncScreen } from "./sync";

export { datasets } from "./datasets";

/** Configuration (agent runtime config from agent-runtime-config) and Drift. */
export const routes: RouteObject[] = [
  { path: "/config", element: <MatrixScreen key="skills" kind="skills" also={["commands"]} /> },
  { path: "/config/rules", element: <MatrixScreen key="rules" kind="rules" /> },
  { path: "/config/hooks", element: <HooksScreen /> },
  { path: "/config/mcp", element: <MatrixScreen key="mcp" kind="mcp" /> },
  { path: "/config/agents", element: <AgentFilesScreen /> },
  { path: "/config/permissions", element: <PermissionsScreen /> },
  { path: "/config/runtimes", element: <MatrixScreen key="runtimes" kind="runtimes" /> },
  { path: "/config/models", element: <ModelsScreen /> },
  { path: "/config/plugins", element: <MatrixScreen key="plugins" kind="plugins" /> },
  { path: "/config/sync", element: <SyncScreen /> },
  { path: "/config/store", element: <StoreScreen /> },
  { path: "/config/store/diff", element: <StoreDiffScreen /> },
  { path: "/config/store/:kind/:id", element: <StoreItemScreen /> },
  { path: "/config/item/:kind/:id", element: <ItemScreen /> },
  { path: "/drift", element: <DriftScreen /> },
  { path: "/drift/:id", element: <DriftDetailScreen /> },
];
