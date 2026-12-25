import type { RouteObject } from "react-router-dom";
import { Page, Empty } from "@/components/bolt";
import { ALL_ITEMS } from "@/app/nav";
import type { Dataset } from "@/lib/datasets";
import * as projects from "./projects";
import * as running from "./running";
import * as changes from "./changes";
import * as sessions from "./sessions";
import * as config from "./config";
import * as usage from "./usage";
import * as spaces from "./spaces";
import * as connections from "./connections";
import * as planning from "./planning";
import * as designsystem from "./designsystem";
import * as library from "./library";
import * as overview from "./overview";
import * as views from "./views";
import * as agents from "./agents";
import * as deps from "./deps";
import * as updates from "./updates";
import * as reports from "./reports";

/** Every domain. Owned by the foundation. Each exports `routes` and may export `datasets`. */
const DOMAINS: { routes: RouteObject[]; datasets?: Dataset[] }[] = [
  overview, planning, views, spaces, projects, sessions, agents, running, changes,
  config, usage, designsystem, deps, updates, connections, library, reports,
];

/** Every screen, gathered from the domains. */
export const built: RouteObject[] = DOMAINS.flatMap((d) => d.routes);

/** Every dataset, gathered from the domains. A view's panels pick from this list. */
export const DATASETS: Dataset[] = DOMAINS.flatMap((d) => d.datasets ?? []);

/** A dataset by id, or undefined. */
export const datasetById = (id: string): Dataset | undefined => DATASETS.find((d) => d.id === id);

function NotBuilt({ label }: { label: string }) {
  return (
    <Page title={label} sub="This screen is not built yet.">
      <Empty title={`${label} is not built yet`} body="The sidebar entry is here so the layout is complete. Nothing is hidden behind it." />
    </Page>
  );
}

function NotFound() {
  return (
    <Page title="No such screen">
      <Empty title="This address does not lead anywhere" action={{ label: "Go to Today", kind: "nav", to: "/today", tone: "primary" }} />
    </Page>
  );
}

const has = (path: string) => built.some((r) => r.path === path);

export const routes: RouteObject[] = [
  ...built,
  ...ALL_ITEMS.filter((i) => !has(i.to)).map((i) => ({ path: i.to, element: <NotBuilt label={i.label} /> })),
  { path: "*", element: <NotFound /> },
];
