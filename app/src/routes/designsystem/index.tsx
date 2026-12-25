import type { RouteObject } from "react-router-dom";
import { ControlProjectScreen, ControlScreen, NewControlProject, SharedComponentScreen } from "./control";
import { Overview } from "./overview";
import { PartScreen } from "./part";
import { ProjectComponents, ProjectLint, ProjectSummary, ProjectTokens } from "./project";
import { ReleaseScreen, ReleasesScreen } from "./releases";

export { datasets } from "./datasets";

/** Design system screens: which projects use it, on which release, and what each one's tokens are. */
export const routes: RouteObject[] = [
  { path: "/components", element: <Overview /> },
  { path: "/components/projects/:id", element: <ProjectSummary /> },
  { path: "/components/projects/:id/tokens", element: <ProjectTokens /> },
  { path: "/components/projects/:id/components", element: <ProjectComponents /> },
  { path: "/components/projects/:id/lint", element: <ProjectLint /> },
  { path: "/components/parts/:id", element: <PartScreen /> },
  { path: "/components/control", element: <ControlScreen /> },
  { path: "/components/control/new", element: <NewControlProject /> },
  { path: "/components/control/projects/:name", element: <ControlProjectScreen /> },
  { path: "/components/control/shared/:name", element: <SharedComponentScreen /> },
  { path: "/components/releases", element: <ReleasesScreen /> },
  { path: "/components/releases/:version", element: <ReleaseScreen /> },
];
