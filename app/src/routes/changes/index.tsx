import type { RouteObject } from "react-router-dom";
import { Repos } from "./repos";
import { RepoDetail } from "./repo-detail";
import { Pulls } from "./pulls";
import { PullDetail } from "./pull-detail";

export { datasets } from "./datasets";

/** Changes: local repositories against their remotes, and the pull requests that matter. */
export const routes: RouteObject[] = [
  { path: "/repos", element: <Repos /> },
  { path: "/repos/:id", element: <RepoDetail /> },
  { path: "/pulls", element: <Pulls group="yours" /> },
  { path: "/pulls/review", element: <Pulls group="review" /> },
  { path: "/pulls/merged", element: <Pulls group="merged" /> },
  { path: "/pulls/:id", element: <PullDetail /> },
];
