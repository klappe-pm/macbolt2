import type { RouteObject } from "react-router-dom";
import { UsageDay, UsageModel, UsageProject, UsageSessions } from "./details";
import { UsageSummary } from "./summary";

/** Usage and costs: the summary, and a detail screen for each day, model, project and the session list. */
export const routes: RouteObject[] = [
  { path: "/usage", element: <UsageSummary /> },
  { path: "/usage/sessions", element: <UsageSessions /> },
  { path: "/usage/days/:day", element: <UsageDay /> },
  { path: "/usage/models/:id", element: <UsageModel /> },
  { path: "/usage/projects/:id", element: <UsageProject /> },
];
