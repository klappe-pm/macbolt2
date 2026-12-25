import type { RouteObject } from "react-router-dom";
import { UsageDay, UsageFiles, UsageModel, UsageProject, UsageRequests, UsageSessions } from "./details";
import { UsageSummary } from "./summary";

export { datasets } from "./datasets";

/** Usage and costs: the summary (tabs for days, models, projects, prices and how it is counted), the lists of sessions, requests and transcript files, and a detail screen for each day, model and project. */
export const routes: RouteObject[] = [
  { path: "/usage", element: <UsageSummary /> },
  { path: "/usage/sessions", element: <UsageSessions /> },
  { path: "/usage/requests", element: <UsageRequests /> },
  { path: "/usage/files", element: <UsageFiles /> },
  { path: "/usage/days/:day", element: <UsageDay /> },
  { path: "/usage/models/:id", element: <UsageModel /> },
  { path: "/usage/projects/:id", element: <UsageProject /> },
];
