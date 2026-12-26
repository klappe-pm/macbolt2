import type { RouteObject } from "react-router-dom";
import { BeadsScreen } from "./beads";
import { CalendarScreen } from "./calendar";
import { PlanScreen } from "./plan";
import { PlanDetailScreen } from "./plan-detail";
import { TodoDetailScreen } from "./todo-detail";
import { TodosScreen } from "./todos";

export { datasets } from "./datasets";

/** Plan, Beads, To-dos and Calendar: four of the six views of the working day. */
export const routes: RouteObject[] = [
  { path: "/plan", element: <PlanScreen /> },
  { path: "/plan/:id", element: <PlanDetailScreen /> },
  { path: "/beads", element: <BeadsScreen /> },
  { path: "/todos", element: <TodosScreen /> },
  { path: "/todos/:id", element: <TodoDetailScreen /> },
  { path: "/calendar", element: <CalendarScreen /> },
];
