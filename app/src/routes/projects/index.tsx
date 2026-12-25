import type { RouteObject } from "react-router-dom";
import { ProjectScreen } from "./detail";
import { ProjectsList } from "./list";

/** Projects: the table of every git project, and one deep screen per project. */
export const routes: RouteObject[] = [
  { path: "/projects", element: <ProjectsList /> },
  { path: "/projects/:id", element: <ProjectScreen /> },
];

/** The domain's datasets, for views and the Inspector. */
export { datasets } from "./datasets";
