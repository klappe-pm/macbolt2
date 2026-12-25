import type { RouteObject } from "react-router-dom";
import { ReportDetailScreen } from "./detail";
import { ReportsScreen } from "./list";

export { datasets } from "./datasets";

/**
 * Reports: every dated report on this Mac (the command library's saved output, the drift ledger, the
 * governance hooks' logs, the control plane's files and hand-written notes), and the kinds that have none yet
 * with what to do about it. Each report opens as a record showing its text and where it is.
 */
export const routes: RouteObject[] = [
  { path: "/reports", element: <ReportsScreen /> },
  { path: "/reports/:id", element: <ReportDetailScreen /> },
];
