import type { RouteObject } from "react-router-dom";
import { SpaceScreen } from "./detail";
import { Spaces } from "./list";

export { datasets } from "./datasets";

/** Spaces: the table of everything that opens together, and one screen per space to see, edit and open it. */
export const routes: RouteObject[] = [
  { path: "/spaces", element: <Spaces /> },
  { path: "/spaces/:id", element: <SpaceScreen /> },
];
