import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { HashRouter, Link, useLocation } from "react-router-dom";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { BackForward } from "./back-forward";

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

/** The real router the window uses, on the browser's own history. */
const show = (asking = false) => (
  <StrictMode>
    <HashRouter>
      <BackForward />
      <Where />
      <Link to="/a">a</Link>
      <Link to="/b?state=open">b</Link>
      <Link to="/c">c</Link>
      <Dialog open={asking}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Sure?</DialogTitle>
        </DialogContent>
      </Dialog>
    </HashRouter>
  </StrictMode>
);
const at = (url: string) => waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(url));
const back = () => screen.getByRole("button", { name: "Back" });
const forward = () => screen.getByRole("button", { name: "Forward" });
const click = (name: string) => userEvent.click(screen.getByRole("link", { name }));
const settle = () => act(() => new Promise((r) => setTimeout(r, 50)));

describe("back and forward", () => {
  // A new launch: the first entry has no state yet.
  beforeEach(() => window.history.pushState(null, "", "#/start"));

  it("moves with the buttons, which are off when there is nowhere to go", async () => {
    render(show());
    expect(back()).toBeDisabled();
    expect(forward()).toBeDisabled();
    await click("a");
    await click("b");
    expect(back()).toBeEnabled();
    expect(forward()).toBeDisabled();
    await userEvent.click(back());
    await at("/a");
    await userEvent.click(back());
    await at("/start");
    expect(back()).toBeDisabled();
    await userEvent.click(forward());
    await at("/a");
    await userEvent.click(forward());
    await at("/b?state=open");
    expect(forward()).toBeDisabled();
  });

  it("drops the way forward after going somewhere new", async () => {
    render(show());
    await click("a");
    await click("b");
    await userEvent.click(back());
    await at("/a");
    await click("c");
    await at("/c");
    expect(forward()).toBeDisabled();
    await userEvent.click(back());
    await at("/a");
  });

  it("moves with Command-[ and Command-], unless a text editor used the key", async () => {
    render(show());
    await click("a");
    fireEvent.keyDown(document.body, { key: "[", metaKey: true });
    await at("/start");
    fireEvent.keyDown(document.body, { key: "]", metaKey: true });
    await at("/a");
    const taken = (e: Event) => e.preventDefault();
    document.body.addEventListener("keydown", taken);
    fireEvent.keyDown(document.body, { key: "[", metaKey: true });
    document.body.removeEventListener("keydown", taken);
    fireEvent.keyDown(document.body, { key: "[" });
    fireEvent.keyDown(document.body, { key: "[", ctrlKey: true });
    await settle();
    await at("/a");
  });

  it("moves once with the side buttons of a mouse, and stops the web view from moving too", async () => {
    render(show());
    await click("a");
    await click("b");
    expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false);
    await at("/a");
    expect(fireEvent.mouseUp(document.body, { button: 4 })).toBe(false);
    await at("/b?state=open");
    expect(fireEvent.mouseUp(document.body, { button: 0 })).toBe(true);
  });

  it("stays put while a dialog is asking something", async () => {
    const { rerender } = render(show());
    await click("a");
    rerender(show(true));
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.body, { key: "[", metaKey: true });
    expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false);
    await settle();
    await at("/a");
  });
});
