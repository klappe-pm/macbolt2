import type { RouteObject } from "react-router-dom";
import { ViewScreen } from "./detail";
import { ViewsScreen } from "./list";

export { datasets } from "./datasets";

/**
 * Views: saved pages of panels over any dataset. The list of saved views and starters, and one screen per
 * view (`/views/new` starts an empty one).
 */
export const routes: RouteObject[] = [
  { path: "/views", element: <ViewsScreen /> },
  { path: "/views/:id", element: <ViewScreen /> },
];
