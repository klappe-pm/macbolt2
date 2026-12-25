import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ActionProvider } from "@/lib/actions";
import { applyTheme } from "@/lib/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { ScreenBoundary } from "@/components/bolt/primitives";
import "./index.css";

applyTheme();

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, gcTime: 10 * 60_000, retry: 1, refetchOnWindowFocus: true } },
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* The last net: a fault outside any screen still leaves something to read and a way back. */}
    <ScreenBoundary title="MacBolt hit a problem">
      <QueryClientProvider client={queryClient}>
        <HashRouter>
          <TooltipProvider delayDuration={300}>
            <ActionProvider>
              <App />
            </ActionProvider>
            <Toaster />
          </TooltipProvider>
        </HashRouter>
      </QueryClientProvider>
    </ScreenBoundary>
  </React.StrictMode>,
);
