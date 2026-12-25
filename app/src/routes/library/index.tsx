import type { RouteObject } from "react-router-dom";
import { CommandScreen } from "./command-detail";
import { CommandsList } from "./commands-list";
import { SettingsScreen } from "./settings";

export { datasets } from "./datasets";

/** Library: the saved commands (list, one screen per command, a form for a new one) and MacBolt's settings. */
export const routes: RouteObject[] = [
  { path: "/commands", element: <CommandsList /> },
  { path: "/commands/:id", element: <CommandScreen /> },
  { path: "/settings", element: <SettingsScreen /> },
];
