import type { RouteObject } from "react-router-dom";
import { Page, Empty } from "@/components/bolt";
import { ALL_ITEMS } from "@/app/nav";
import { routes as projects } from "./projects";
import { routes as running } from "./running";
import { routes as changes } from "./changes";
import { routes as sessions } from "./sessions";
import { routes as config } from "./config";
import { routes as usage } from "./usage";
import { routes as spaces } from "./spaces";
import { routes as connections } from "./connections";
import { routes as planning } from "./planning";
import { routes as designsystem } from "./designsystem";
import { routes as library } from "./library";
import { routes as overview } from "./overview";

/** Every screen, gathered from the domains. Owned by the foundation. */
export const built: RouteObject[] = [
  ...overview, ...planning, ...spaces, ...projects, ...sessions, ...running, ...changes,
  ...config, ...usage, ...designsystem, ...connections, ...library,
];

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
