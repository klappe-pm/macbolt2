import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { ControlProjectScreen, ControlScreen, NewControlProject, SharedComponentScreen } from "./control";
import { component, control } from "./fixtures";
import type { ControlPlan, ControlProject, SharedComponent } from "./control-types";

const choice = (c: SharedComponent, state: "on" | "off") => ({ ...c, state, requiredBy: [], options: {} });
const shop: ControlProject = {
  project: "shop", stack: { frontend: "next", backend: "supabase" }, unknown: [], problems: [], entry: control.projects[0],
  components: control.components.map((c) => choice(c, c.name === "billing" ? "on" : "off")),
};
const plan: ControlPlan = {
  project: "shop", newProject: false, ok: true, before: ["billing"], after: ["billing", "emails", "notifications"],
  added: [{ component: "emails", requiredBy: ["notifications"] }], refused: [], warnings: ["notifications is planned: no part of it is built yet"],
  file: "registry/projects.json", changed: true, diff: '--- a/x\n+++ b/x\n-"billing"\n+"billing", "emails"',
};
const at = (tail: string, route: string) => ({ path: `/components/control${tail}`, route: `/components/control${route}` });

beforeEach(() => useUi.setState({ context: null, filterToContext: true }));

describe("component control", () => {
  it("lists projects and components with links to their screens, the count from the core, and the register as a source", async () => {
    renderScreen(<ControlScreen />, { mock: { "ds.componentControl": control } });
    expect(await screen.findByRole("link", { name: "shop" })).toHaveAttribute("href", "/components/control/projects/shop");
    expect(screen.getByRole("link", { name: "notifications" })).toHaveAttribute("href", "/components/control/shared/notifications");
    const billing = screen.getByRole("link", { name: "billing" }).closest("tr")!;
    expect(within(billing).getByText("1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open register" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "~/p/shared-components/registry/projects.json" })).toBeInTheDocument();
  });

  it("filters the register to the header context", async () => {
    useUi.setState({ context: { kind: "project", id: "/Users/me/p/other", name: "other", projects: ["/Users/me/p/other"] }, filterToContext: true });
    renderScreen(<ControlScreen />, { mock: { "ds.componentControl": control } });
    expect(await screen.findByText(/Showing other only/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "shop" })).not.toBeInTheDocument();
  });

  it("says what to do when the tool is missing", async () => {
    renderScreen(<ControlScreen />, { mock: { "ds.componentControl": { ...control, available: false, reason: "Node is not installed", fix: "brew install node" } } });
    expect(await screen.findByText("Node is not installed")).toBeInTheDocument();
    expect(screen.getByText("brew install node")).toBeInTheDocument();
  });

  it("shows which projects have a component on, what needs it, and where each value came from", async () => {
    renderScreen(<SharedComponentScreen />, { mock: { "ds.componentControl": control }, ...at("/shared/emails", "/shared/:name") });
    expect(await screen.findByText("No project has it on")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "notifications" })).toBeInTheDocument();
    expect(screen.getAllByText("component-control list").length).toBeGreaterThan(2);
    expect(screen.getByText("Manifest").closest("tr")).toHaveTextContent("Read");
    // The folder is a source that opens in the editor: the checkout plus the component's path.
    expect(screen.getByRole("button", { name: /^~\/p\/shared-components\/.*emails$/ })).toBeInTheDocument();
  });

  it("colours an unknown status plain and a missing manifest amber", async () => {
    const odd = { ...control, components: [component("thing", { status: "archived", manifest: "missing" })] };
    renderScreen(<SharedComponentScreen />, { mock: { "ds.componentControl": odd }, ...at("/shared/thing", "/shared/:name") });
    const status = await screen.findByText("Archived");
    expect(status.className).not.toMatch(/bg-(go|act|warn|stop)-soft/);
    expect(screen.getByText("Missing").className).toContain("bg-warn-soft");
  });

  it("shows the exact change, and sends that diff only after a confirm", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<ControlProjectScreen />, {
      mock: {
        "ds.componentControl": control, "ds.controlProject": shop, "ds.controlPlan": plan,
        "ds.controlApply": (a: Record<string, unknown>) =>
          a.confirm ? { done: true, ok: true, message: "Pull request opened for shop", url: "https://example.com/pull/1" } : { preview: { effect: "Opens a pull request", command: "gh pr create", destructive: true } },
      },
      ...at("/projects/shop", "/projects/:name"),
    });
    await user.click(await screen.findByRole("switch", { name: "notifications for shop" }));
    expect(screen.getByRole("button", { name: "Review 1 change" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Change to the register")).toHaveTextContent('+"billing", "emails"');
    expect(screen.getByText(/is switched on too/)).toHaveTextContent("because notifications needs it");
    expect(calls.find((c) => c.cmd === "ds.controlPlan")?.args).toMatchObject({ name: "shop", on: ["notifications"], off: [] });
    await user.click(screen.getByRole("button", { name: "Open pull request" }));
    const dialog = await screen.findByRole("dialog");
    expect(calls.some((c) => c.cmd === "ds.controlApply" && c.args.confirm)).toBe(false);
    await user.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Open pull request")!);
    expect(await screen.findByText("https://example.com/pull/1")).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === "ds.controlApply" && c.args.confirm)?.args.diff).toBe(plan.diff);
  });

  it("shows the project's register entry, its stack and the problems the tool reports", async () => {
    const troubled: ControlProject = { ...shop, problems: ["billing: manifest is missing", { message: "emails: version is not a version" }] };
    renderScreen(<ControlProjectScreen />, { mock: { "ds.componentControl": control, "ds.controlProject": troubled }, ...at("/projects/shop", "/projects/:name") });
    expect(await screen.findByRole("heading", { name: "Problems" })).toBeInTheDocument();
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual(["billing: manifest is missing", "emails: version is not a version"]);
    expect(screen.getByText("Front end").closest("tr")).toHaveTextContent("next");
    expect(screen.getByText("GitHub").closest("tr")).toHaveTextContent("example/shop");
    expect(screen.getAllByRole("button", { name: "Open project" }).length).toBeGreaterThan(0);
  });

  it("shows the new change and asks again when GitHub moved", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<ControlProjectScreen />, {
      mock: {
        "ds.componentControl": control, "ds.controlProject": shop, "ds.controlPlan": plan,
        "ds.controlApply": (a: Record<string, unknown>) =>
          !a.confirm ? { preview: { effect: "", command: "", destructive: false } } : a.diff === "+newer" ? { done: true, ok: true, url: "https://example.com/pull/2" } : { done: true, ok: false, message: "changed", diff: "+newer" },
      },
      ...at("/projects/shop", "/projects/:name"),
    });
    await user.click(await screen.findByRole("switch", { name: "notifications for shop" }));
    await user.click(await screen.findByRole("button", { name: "Open pull request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing has been sent");
    expect(screen.getByLabelText("Change to the register")).toHaveTextContent("+newer");
    expect(calls.filter((c) => c.cmd === "ds.controlApply" && c.args.confirm)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Open pull request" }));
    expect(await screen.findByText("https://example.com/pull/2")).toBeInTheDocument();
  });

  it("offers no pull request when the change is refused", async () => {
    const user = userEvent.setup();
    renderScreen(<ControlProjectScreen />, {
      mock: {
        "ds.componentControl": control, "ds.controlProject": shop,
        "ds.controlPlan": { ...plan, ok: false, changed: false, added: [], warnings: [], diff: "", refused: [{ component: "billing", action: "off", code: "required", reason: "still needed" }] },
      },
      ...at("/projects/shop", "/projects/:name"),
    });
    await user.click(await screen.findByRole("switch", { name: "billing for shop" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("billing: still needed");
    expect(screen.queryByRole("button", { name: "Open pull request" })).toBeNull();
  });

  it("sends a chosen option", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<ControlProjectScreen />, {
      mock: { "ds.componentControl": control, "ds.controlProject": shop, "ds.controlPlan": plan },
      ...at("/projects/shop", "/projects/:name"),
    });
    await user.selectOptions(await screen.findByLabelText("mode"), "live");
    await waitFor(() => expect(calls.find((c) => c.cmd === "ds.controlPlan")?.args.set).toEqual(["billing.mode=live"]));
  });

  it.each([["schema", true], [undefined, false]])("puts a refusal beside its field when the tool names the option (%s)", async (option, beside) => {
    const user = userEvent.setup();
    const withSchema = { ...control, components: [component("billing", { options: { schema: { type: "string" } } })] };
    renderScreen(<ControlProjectScreen />, {
      mock: {
        "ds.componentControl": withSchema, "ds.controlProject": shop,
        "ds.controlPlan": { ...plan, ok: false, changed: false, added: [], diff: "", refused: [{ component: "billing", action: "set", code: "bad-value", reason: "must match the pattern", option }] },
      },
      ...at("/projects/shop", "/projects/:name"),
    });
    await user.type(await screen.findByLabelText("schema"), "Bad Name{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("billing: must match the pattern");
    const field = screen.getByLabelText("schema");
    if (beside) expect(field).toHaveAccessibleDescription("must match the pattern");
    else expect(field).not.toHaveAttribute("aria-invalid", "true");
  });

  it("plans a new project with a folder written from home", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<NewControlProject />, {
      mock: { "ds.componentControl": control, "ds.controlPlan": plan, "projects.list": { projects: [{ id: "/Users/someone/p/My App", name: "My App", path: "" }, { id: "/Users/me/p/shop", name: "shop", path: "" }] } },
    });
    await screen.findByRole("option", { name: "My App" });
    expect(screen.queryByRole("option", { name: "shop" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Folder"), "/Users/someone/p/My App");
    await user.click(screen.getByRole("switch", { name: "emails for the new project" }));
    await user.click(screen.getByRole("button", { name: "Check the change" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "ds.controlPlan")?.args).toMatchObject({ newName: "my-app", path: "~/p/My App", on: ["emails"] }));
  });

  it("shows a failed read as a failure with a retry, not as a missing tool", async () => {
    renderScreen(<NewControlProject />, {
      mock: (cmd) => {
        if (cmd === "ds.componentControl") throw new Error("component-control stopped");
        return { projects: [] };
      },
    });
    expect(await screen.findByText("component-control stopped")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("component-control is not installed yet")).not.toBeInTheDocument();
  });

  it("says when the projects on this Mac could not be read", async () => {
    renderScreen(<NewControlProject />, {
      mock: (cmd) => {
        if (cmd === "projects.list") throw new Error("registry unreadable");
        return control;
      },
    });
    expect(await screen.findByText("registry unreadable")).toBeInTheDocument();
    expect(screen.getByText("Your projects could not be read")).toBeInTheDocument();
  });
});
