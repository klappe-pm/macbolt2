import { Navigate, useRoutes } from "react-router-dom";
import { Shell } from "@/app/shell";
import { routes } from "@/routes/registry";

export default function App() {
  return useRoutes([
    { path: "/", element: <Shell />, children: [{ index: true, element: <Navigate to="/today" replace /> }, ...routes] },
  ]);
}
