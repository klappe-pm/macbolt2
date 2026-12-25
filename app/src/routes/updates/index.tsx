import type { RouteObject } from "react-router-dom";
import { UpdatesScreen } from "./overview";
import { UpdateRunScreen } from "./run";

export { datasets } from "./datasets";

/**
 * Component updates: new versions of shared components carried to the projects that use them, through the
 * component-updates command line in shared-components. The list, and one screen per run log.
 */
export const routes: RouteObject[] = [
  { path: "/updates", element: <UpdatesScreen /> },
  { path: "/updates/runs/:id", element: <UpdateRunScreen /> },
];
