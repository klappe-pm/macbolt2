import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ActionProvider } from "@/lib/actions";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Args } from "@/lib/api";

/**
 * Renders a screen for a test with everything it needs around it.
 * `mock` answers `call(cmd, args)`: either a function or a map from command name to its JSON.
 * Commands the map does not list answer `{}` and are recorded in `calls`.
 */
export function renderScreen(
  ui: ReactElement,
  {
    mock = {},
    path = "/",
    route = "*",
  }: {
    mock?: Record<string, unknown> | ((cmd: string, args: Args) => unknown);
    path?: string;
    route?: string;
  } = {},
) {
  const calls: { cmd: string; args: Args }[] = [];
  window.__BOLT_MOCK__ = (cmd, args) => {
    calls.push({ cmd, args });
    if (typeof mock === "function") return mock(cmd, args);
    if (cmd in mock) {
      const v = mock[cmd];
      return typeof v === "function" ? (v as (a: Args) => unknown)(args) : v;
    }
    if (cmd === "projects.list") return { projects: [] };
    if (cmd === "spaces.list") return { spaces: [] };
    return {};
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <ActionProvider>
            <Routes>
              <Route path={route} element={ui} />
              <Route path="*" element={<div data-testid="elsewhere" />} />
            </Routes>
          </ActionProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, calls };
}
