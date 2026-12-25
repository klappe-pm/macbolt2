import type { RouteObject } from "react-router-dom";
import { ActivityScreen } from "./activity";
import { DayScreen } from "./day";
import { InboxScreen } from "./inbox";
import { TodayScreen } from "./today";

export { datasets } from "./datasets";

/** The first screens of the day: where work stands, what needs an answer, and what was done. */
export const routes: RouteObject[] = [
  { path: "/today", element: <TodayScreen /> },
  { path: "/yesterday", element: <DayScreen /> },
  { path: "/inbox", element: <InboxScreen /> },
  { path: "/activity", element: <ActivityScreen /> },
];
