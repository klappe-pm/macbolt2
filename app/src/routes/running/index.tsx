import type { RouteObject } from "react-router-dom";
import { ContainerDetailScreen } from "./containers-detail";
import { ContainersScreen } from "./containers-list";
import { JobDetailScreen } from "./jobs-detail";
import { JobsScreen } from "./jobs-list";
import { RunningDetailScreen } from "./running-detail";
import { RunningScreen } from "./running-list";

export { datasets } from "./datasets";

/**
 * Live: what runs on this Mac now. Local servers and agents, containers, and launchd background jobs.
 * Each list has a detail screen per row.
 */
export const routes: RouteObject[] = [
  { path: "/running", element: <RunningScreen /> },
  { path: "/running/:id", element: <RunningDetailScreen /> },
  { path: "/containers", element: <ContainersScreen /> },
  { path: "/containers/:id", element: <ContainerDetailScreen /> },
  { path: "/jobs", element: <JobsScreen /> },
  { path: "/jobs/:id", element: <JobDetailScreen /> },
];
