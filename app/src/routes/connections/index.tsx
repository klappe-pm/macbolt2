import type { RouteObject } from "react-router-dom";
import { AccountScreen, AccountsScreen } from "./accounts";
import { DnsScreen } from "./dns";
import { DomainScreen } from "./dns-detail";
import { SupabaseProjectScreen, SupabaseScreen } from "./supabase";
import { VercelScreen } from "./vercel";
import { VercelDeploymentScreen } from "./vercel-deployment";
import { VercelProjectScreen } from "./vercel-detail";

export { datasets, recordDatasets } from "./datasets";

/** Connections: the accounts this Mac is signed in to and the services its projects ship to. */
export const routes: RouteObject[] = [
  { path: "/accounts", element: <AccountsScreen /> },
  { path: "/accounts/:id", element: <AccountScreen /> },
  { path: "/vercel", element: <VercelScreen /> },
  { path: "/vercel/:id", element: <VercelProjectScreen /> },
  { path: "/vercel/:id/:deployment", element: <VercelDeploymentScreen /> },
  { path: "/supabase", element: <SupabaseScreen /> },
  { path: "/supabase/:id", element: <SupabaseProjectScreen /> },
  { path: "/dns", element: <DnsScreen /> },
  { path: "/dns/:domain", element: <DomainScreen /> },
];
