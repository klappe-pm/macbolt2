import type { RouteObject } from "react-router-dom";
import { DepsComponentScreen } from "./component";
import { DepsCoreScreen } from "./core";
import { DepsScreen } from "./overview";
import { DepsProjectScreen } from "./project";

export { datasets } from "./datasets";

/**
 * Dependencies: the central cores (the agent-runtime-config source tree, the design system, shared components),
 * the components they provide, and the projects that take them. Every node has a screen of its own here.
 */
export const routes: RouteObject[] = [
  { path: "/dependencies", element: <DepsScreen /> },
  { path: "/dependencies/project/:id", element: <DepsProjectScreen /> },
  { path: "/dependencies/component/:id", element: <DepsComponentScreen /> },
  { path: "/dependencies/core/:id", element: <DepsCoreScreen /> },
];
