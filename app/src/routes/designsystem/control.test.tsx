import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderScreen } from "@/test/render";
import { ControlProjectScreen, ControlScreen, NewControlProject, SharedComponentScreen } from "./control";
import type { ComponentControl, ControlPlan, ControlProject, SharedComponent } from "./control-types";

const component = (name: string, over: Partial<SharedComponent> = {}): SharedComponent => ({
  name, path: name, version: "0.1.0", status: "started", kind: "library", summary: `About ${name}`, requires: [], manifest: "ok", provides: {}, options: {}, ...over,
});
const control: ComponentControl = {
  available: true, checkout: "~/p/shared-components", project: "/p/shared-components",
  components: [component("emails"), component("notifications", { status: "planned", requires: ["emails"] }), component("billing", { options: { mode: { enum: ["test", "live"] } } })],
  projects: [{ name: "shop", path: "~/p/shop", project: "/p/shop", github: "example/shop", components: ["billing"] }],
  template: { template: "default", summary: "The usual start", on: ["billing"], offered: ["emails", "notifications"] },
};
const choice = (c: SharedComponent, state: "on" | "off") => ({ ...c, state, requiredBy: [], options: {} });
const shop: ControlProject = {
  project: "shop", stack: { frontend: "", backend: "" }, unknown: [], problems: [], entry: control.projects[0],
  components: control.components.map((c) => choice(c, c.name === "billing" ? "on" : "off")),
};
const plan: ControlPlan = {
  project: "shop", newProject: false, ok: true, before: ["billing"], after: ["billing", "emails", "notifications"],
  added: [{ component: "emails", requiredBy: ["notifications"] }], refused: [], warnings: ["notifications is planned: no part of it is built yet"],
  file: "registry/projects.json", changed: true, diff: '--- a/x\n+++ b/x\n-"billing"\n+"billing", "emails"',
};
const at = (tail: string, route: string) => ({ path: `/components/control${tail}`, route: `/components/control${route}` });

describe("component control", () => {
  it("lists projects and components with links to their screens", async () => {
    renderScreen(<ControlScreen />, { mock: { "ds.componentControl": control } });
    expect(await screen.findByRole("link", { name: "shop" })).toHaveAttribute("href", "/components/control/projects/shop");
    expect(screen.getByRole("link", { name: "notifications" })).toHaveAttribute("href", "/components/control/shared/notifications");
  });

  it("says what to do when the tool is missing", async () => {
    renderScreen(<ControlScreen />, { mock: { "ds.componentControl": { ...control, available: false, reason: "Node is not installed", fix: "brew install node" } } });
    expect(await screen.findByText("Node is not installed")).toBeInTheDocument();
    expect(screen.getByText("brew install node")).toBeInTheDocument();
  });

  it("shows which projects have a component on and what needs it", async () => {
    renderScreen(<SharedComponentScreen />, { mock: { "ds.componentControl": control }, ...at("/shared/emails", "/shared/:name") });
    expect(await screen.findByText("No project has it on")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "notifications" })).toBeInTheDocument();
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
      mock: { "ds.componentControl": control, "ds.controlPlan": plan, "projects.list": { projects: [{ id: "/Users/someone/p/My App", name: "My App", path: "" }, { id: "/p/shop", name: "shop", path: "" }] } },
    });
    await screen.findByRole("option", { name: "My App" });
    expect(screen.queryByRole("option", { name: "shop" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Folder"), "/Users/someone/p/My App");
    await user.click(screen.getByRole("switch", { name: "emails for the new project" }));
    await user.click(screen.getByRole("button", { name: "Check the change" }));
    await waitFor(() => expect(calls.find((c) => c.cmd === "ds.controlPlan")?.args).toMatchObject({ newName: "my-app", path: "~/p/My App", on: ["emails"] }));
  });
});
