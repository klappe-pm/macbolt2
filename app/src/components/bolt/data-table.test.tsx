import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useUi } from "@/lib/store";
import { renderScreen } from "@/test/render";
import { ActionButton, Go } from "./primitives";
import { DataTable, MIN_COLUMN_WIDTH, arrangeColumns, moveColumn, toCsv, type Column } from "./data-table";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

interface Row {
  name: string;
  branch: string;
  size: number;
}

const rows: Row[] = [
  { name: "api", branch: "main", size: 3 },
  { name: "web", branch: "feature", size: 12 },
];
const columns: Column<Row>[] = [
  { key: "name", header: "Name", value: (r) => r.name },
  { key: "branch", header: "Branch", value: (r) => r.branch },
  { key: "size", header: "Size", value: (r) => r.size, align: "right" },
];

const headers = () => screen.getAllByRole("columnheader").map((h) => h.getAttribute("aria-label") ?? h.textContent?.trim());
const rect = (width: number) => ({ width, height: 20, top: 0, left: 0, right: width, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
/** jsdom lays nothing out, so a header is "drawn" at its inline width, else 120. */
const layOut = () =>
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return rect(parseFloat(this.style?.width) || 120);
  });
const columnsButton = () => screen.getByRole("button", { name: /^Columns/ });

beforeEach(() => {
  useUi.setState({ context: null, filterToContext: true, tables: {} });
  window.sessionStorage.clear(); // tables remember their sort and filter per screen
});
afterEach(() => vi.restoreAllMocks());

describe("arrangeColumns", () => {
  it("keeps the name first, applies the saved order, drops unknown keys and appends new columns", () => {
    const { ordered, shown } = arrangeColumns(columns, { order: ["size", "gone", "name"], hidden: ["name", "branch"] });
    expect(ordered.map((c) => c.key)).toEqual(["name", "size", "branch"]);
    expect(shown.map((c) => c.key)).toEqual(["name", "size"]);
  });

  it("leaves the columns alone without settings", () => {
    expect(arrangeColumns(columns, undefined).shown).toEqual(columns);
    expect(arrangeColumns([], { order: ["x"] })).toEqual({ ordered: [], shown: [] });
  });
});

describe("moveColumn", () => {
  it("moves among the present columns and keeps an absent one in its place", () => {
    // "due" is hideBlank and away right now; "branch" moves above "size".
    expect(moveColumn(["due", "size", "branch"], ["size", "branch"], 1, 0)).toEqual(["due", "branch", "size"]);
    expect(moveColumn(["size", "due", "branch", "more"], ["size", "branch", "more"], 0, 2)).toEqual(["branch", "due", "more", "size"]);
    expect(moveColumn(["size", "branch"], ["size", "branch"], 0, 1)).toEqual(["branch", "size"]);
  });
});

describe("DataTable without an id", () => {
  it("says row for one in the filter box", () => {
    renderScreen(<DataTable rows={rows.slice(0, 1)} rowKey={(r) => r.name} columns={columns} searchable />);
    expect(screen.getByRole("textbox", { name: "Filter rows" })).toHaveAttribute("placeholder", "Filter 1 row");
  });

  it("offers no Columns control and ignores widths", () => {
    renderScreen(<DataTable rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(screen.queryByRole("button", { name: /^Columns/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(headers()).toEqual(["Name", "Branch", "Size"]);
  });

  it("still sorts, searches and opens a row", async () => {
    renderScreen(
      <DataTable rows={rows} rowKey={(r) => r.name} columns={columns} rowTo={(r) => `/p/${r.name}`} searchable />,
      { route: "/" },
    );
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    expect(screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["api", "web"]);
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    expect(screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["web", "api"]);
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "feat");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    await userEvent.click(screen.getByRole("row", { name: /web/ }));
    expect(screen.getByTestId("elsewhere")).toBeInTheDocument();
  });

  it("Enter on a row opens it", async () => {
    renderScreen(<DataTable rows={rows} rowKey={(r) => r.name} columns={columns} rowTo={(r) => `/p/${r.name}`} />, { route: "/" });
    screen.getByRole("row", { name: /api/ }).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("elsewhere")).toBeInTheDocument();
  });
});

describe("DataTable with an id", () => {
  it("shows the Columns control even with few rows and hides a column, saving it in the store", async () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    await userEvent.click(columnsButton());
    const box = await screen.findByRole("checkbox", { name: "Branch" });
    await userEvent.click(box);
    await waitFor(() => expect(headers()).toEqual(["Name", "Size"]));
    expect(useUi.getState().tables.t).toEqual({ hidden: ["branch"] });
    expect(useUi.getState().dirty).toBe(true);
    expect(screen.getByRole("button", { name: "Columns, 1 hidden" })).toBeInTheDocument();
    // Showing it again puts it back and leaves nothing saved.
    await userEvent.click(screen.getByRole("checkbox", { name: "Branch" }));
    await waitFor(() => expect(headers()).toEqual(["Name", "Branch", "Size"]));
    expect(useUi.getState().tables.t).toEqual({});
  });

  it("never lets the name column be hidden or moved", async () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    await userEvent.click(columnsButton());
    const name = await screen.findByRole("checkbox", { name: /Name/ });
    expect(name).toBeDisabled();
    expect(name).toHaveAttribute("data-state", "checked");
    expect(screen.queryByRole("button", { name: "Move Name" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move Branch" })).toBeInTheDocument();
  });

  it("reorders with the arrow keys and saves the order", async () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    await userEvent.click(columnsButton());
    const handle = await screen.findByRole("button", { name: "Move Size" });
    handle.focus();
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(headers()).toEqual(["Name", "Size", "Branch"]));
    expect(useUi.getState().tables.t).toEqual({ order: ["size", "branch"] });
    // The focused handle moves with its row, so a second press at the top does nothing.
    expect(screen.getByRole("button", { name: "Move Size" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(headers()).toEqual(["Name", "Size", "Branch"]);
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(headers()).toEqual(["Name", "Branch", "Size"]));
    // The menu lists the columns in the same order as the table.
    const items = within(screen.getByRole("list", { name: "Columns" })).getAllByRole("listitem");
    expect(items.map((li) => within(li).getByRole("checkbox").getAttribute("id"))).toEqual(["col-name", "col-branch", "col-size"]);
  });

  it("reads saved settings, ignores columns the table no longer has, and appends new ones", () => {
    useUi.setState({ tables: { t: { order: ["size", "old"], hidden: ["old", "branch"], widths: { size: 90 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(headers()).toEqual(["Name", "Size"]);
    const size = screen.getByRole("columnheader", { name: /Size/ });
    expect(size).toHaveStyle({ width: "90px", minWidth: "90px" });
    const firstRow = screen.getAllByRole("row")[1];
    expect(within(firstRow).getAllByRole("cell")[1]).toHaveStyle({ width: "90px" });
    // A column the settings do not know comes last.
    const more = [...columns, { key: "due", header: "Due", value: (r: Row) => r.size }];
    screen.getByRole("table").remove();
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={more} />);
    expect(headers()).toEqual(["Name", "Size", "Due"]);
  });

  it("resizes a column by dragging its edge, clamps at the minimum and cancels on Escape", async () => {
    layOut();
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    const edge = screen.getByRole("separator", { name: "Resize Branch" });
    expect(edge).toHaveAttribute("aria-valuenow", "120"); // the drawn width, before anything is saved
    fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientX: 200 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 240 });
    const branch = screen.getByRole("columnheader", { name: /Branch/ });
    expect(branch).toHaveStyle({ width: "160px" });
    expect(useUi.getState().tables.t).toBeUndefined(); // nothing saved until the drag ends
    fireEvent.pointerUp(edge, { pointerId: 1, clientX: 240 });
    expect(useUi.getState().tables.t).toEqual({ widths: { branch: 160 } });

    // Far to the left: no narrower than the minimum.
    fireEvent.pointerDown(edge, { button: 0, pointerId: 2, clientX: 200 });
    fireEvent.pointerMove(edge, { pointerId: 2, clientX: -500 });
    fireEvent.pointerUp(edge, { pointerId: 2, clientX: -500 });
    expect(useUi.getState().tables.t?.widths?.branch).toBe(MIN_COLUMN_WIDTH);

    // Escape puts the saved width back and saves nothing. The drag starts from the drawn width, which is the saved one.
    fireEvent.pointerDown(edge, { button: 0, pointerId: 3, clientX: 200 });
    fireEvent.pointerMove(edge, { pointerId: 3, clientX: 300 });
    expect(branch).toHaveStyle({ width: `${MIN_COLUMN_WIDTH + 100}px` });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(branch).toHaveStyle({ width: `${MIN_COLUMN_WIDTH}px` }));
    fireEvent.pointerUp(edge, { pointerId: 3, clientX: 300 });
    expect(useUi.getState().tables.t?.widths?.branch).toBe(MIN_COLUMN_WIDTH);
  });

  it("resizes from the keyboard", async () => {
    useUi.setState({ tables: { t: { widths: { size: 100 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    const edge = screen.getByRole("separator", { name: "Resize Size" });
    edge.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}");
    expect(useUi.getState().tables.t?.widths?.size).toBe(108);
    expect(edge).toHaveAttribute("aria-valuenow", "108");
  });

  it("starts a drag from the drawn width when the saved one differs", () => {
    // A wide window stretched the column past its saved 100px; the drag must begin where the edge is drawn.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect(300));
    useUi.setState({ tables: { t: { widths: { size: 100 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    const edge = screen.getByRole("separator", { name: "Resize Size" });
    fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 10 });
    fireEvent.pointerUp(edge, { pointerId: 1, clientX: 10 });
    expect(useUi.getState().tables.t?.widths?.size).toBe(310);
  });

  it("stops stretching the table once every column has a width", () => {
    useUi.setState({ tables: { t: { widths: { branch: 90 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(screen.getByRole("table")).toHaveClass("min-w-full");
    act(() => useUi.setState({ tables: { t: { widths: { name: 120, branch: 90, size: 70 } } } }));
    expect(screen.getByRole("table")).not.toHaveClass("min-w-full");
  });

  it("clamps a saved width below the minimum", () => {
    useUi.setState({ tables: { t: { widths: { branch: 5 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(screen.getByRole("columnheader", { name: "Branch" })).toHaveStyle({ width: `${MIN_COLUMN_WIDTH}px` });
    expect(screen.getByRole("separator", { name: "Resize Branch" })).toHaveAttribute("aria-valuenow", String(MIN_COLUMN_WIDTH));
  });

  it("leaves the name column's width to the phone rule under 768px", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) => ({ matches: q === "(max-width: 767px)", media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList,
    );
    useUi.setState({ tables: { t: { widths: { name: 300, branch: 90 } } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    const [name, branch] = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(name).not.toHaveStyle({ width: "300px" });
    expect(name.style.width).toBe("");
    expect(branch).toHaveStyle({ width: "90px" });
    // No edge to drag on a column that is not sized here.
    expect(screen.queryByRole("separator", { name: "Resize Name" })).not.toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize Branch" })).toBeInTheDocument();
  });

  it("keeps an away column's place when the others are reordered", async () => {
    // "due" is hideBlank and no row has one, so it is not on offer; it was saved first and must stay first.
    const withDue: Column<Row & { due?: string }>[] = [...columns, { key: "due", header: "Due", value: (r) => r.due, hideBlank: true }];
    useUi.setState({ tables: { t: { order: ["due", "branch", "size"] } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={withDue} />);
    expect(headers()).toEqual(["Name", "Branch", "Size"]);
    await userEvent.click(columnsButton());
    (await screen.findByRole("button", { name: "Move Size" })).focus();
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(headers()).toEqual(["Name", "Size", "Branch"]));
    expect(useUi.getState().tables.t).toEqual({ order: ["due", "size", "branch"] });
  });

  it("Reset says why it is off", async () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    await userEvent.click(columnsButton());
    const reset = await screen.findByRole("button", { name: "Reset" });
    expect(reset).toBeDisabled();
    expect(reset).toHaveAttribute("title", "Nothing has been changed for this table");
  });

  it("Reset forgets everything saved for the table", async () => {
    useUi.setState({ tables: { t: { order: ["size", "branch"], hidden: ["branch"], widths: { size: 90 } }, other: { hidden: ["x"] } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(headers()).toEqual(["Name", "Size"]);
    await userEvent.click(columnsButton());
    await userEvent.click(await screen.findByRole("button", { name: "Reset" }));
    await waitFor(() => expect(headers()).toEqual(["Name", "Branch", "Size"]));
    expect(useUi.getState().tables.t).toEqual({});
    expect(useUi.getState().tables.other).toEqual({ hidden: ["x"] });
    expect(screen.getByRole("button", { name: "Reset" })).toBeDisabled();
  });

  it("still sorts by a hidden column, but searches only the columns on screen", async () => {
    useUi.setState({ tables: { t: { hidden: ["branch"] } } });
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} searchable initialSort={{ key: "branch" }} />);
    // "feature" sorts before "main", so web comes first even though Branch is hidden.
    expect(screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual(["web", "api"]);
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "feature");
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it("names each header by its text alone, so the resize handle does not join in", () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} />);
    expect(screen.getByRole("columnheader", { name: "Branch" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Name" })).toHaveClass("sticky");
    expect(screen.getByRole("separator", { name: "Resize Branch" })).toBeInTheDocument();
  });

  it("does not repeat the same rows to the listener when a parent re-renders", async () => {
    const onRowsChange = vi.fn();
    function Parent() {
      const [n, setN] = useState(0);
      // Fresh arrays on every render, as a screen that builds its rows inline would pass.
      return (
        <>
          <button onClick={() => setN(n + 1)}>Again {n}</button>
          <DataTable id="t" rows={[...rows]} rowKey={(r) => r.name} columns={[...columns]} onRowsChange={onRowsChange} />
        </>
      );
    }
    renderScreen(<Parent />);
    expect(onRowsChange).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /Again/ }));
    expect(screen.getByRole("button", { name: "Again 1" })).toBeInTheDocument();
    expect(onRowsChange).toHaveBeenCalledTimes(1);
  });

  it("tells a listener which rows are on screen", async () => {
    const onRowsChange = vi.fn();
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} searchable onRowsChange={onRowsChange} />);
    expect(onRowsChange).toHaveBeenLastCalledWith(rows);
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "api");
    await waitFor(() => expect(onRowsChange).toHaveBeenLastCalledWith([rows[0]]));
  });

  it("keeps the filter bar wrapping so the Columns control never pushes the filter out", () => {
    renderScreen(<DataTable id="t" rows={rows} rowKey={(r) => r.name} columns={columns} searchable />);
    const bar = screen.getByRole("textbox", { name: "Filter rows" }).closest("div.flex");
    expect(bar).toHaveClass("flex-wrap");
    expect(bar).toContainElement(columnsButton());
  });
});

const three: Row[] = [...rows, { name: "docs", branch: "main", size: 7 }];
const firstCells = () => screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);

describe("DataTable from the keyboard", () => {
  const withActions: Column<Row>[] = [
    columns[0],
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={{ label: "Build", kind: "change", cmd: "t.build", args: { name: r.name } }} /> },
    ...columns.slice(1),
    { key: "more", header: "", plain: true, cell: () => <button type="button">More</button> },
  ];

  it("moves between rows with the arrows and Home/End, opens with Enter and runs Suggested with Cmd+Enter", async () => {
    const onRowClick = vi.fn();
    const { calls } = renderScreen(<DataTable rows={three} rowKey={(r) => r.name} columns={withActions} onRowClick={onRowClick} />, { mock: { "t.build": { done: true, ok: true } } });
    const [api, web, docs] = screen.getAllByRole("row").slice(1);
    api.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(web).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(docs).toHaveFocus(); // the last row stays put
    await userEvent.keyboard("{ArrowUp}");
    expect(web).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(api).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(docs).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onRowClick).toHaveBeenCalledWith(three[2]);
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(calls.some((c) => c.cmd === "t.build" && c.args.name === "docs")).toBe(true));
    expect(onRowClick).toHaveBeenCalledTimes(1); // Cmd+Enter does not also open the row
    // Keys inside a cell's own button are that button's.
    within(web).getByRole("button", { name: "More" }).focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(within(web).getByRole("button", { name: "More" })).toHaveFocus();
  });

  it("numbers the rows and names the blank actions header for assistive tech", () => {
    renderScreen(<DataTable rows={three} rowKey={(r) => r.name} columns={withActions} rowTo={(r) => `/p/${r.name}`} />);
    expect(screen.getByRole("table")).toHaveAttribute("aria-rowcount", "4");
    const [head, ...body] = screen.getAllByRole("row");
    expect(head).toHaveAttribute("aria-rowindex", "1");
    expect(body.map((r) => r.getAttribute("aria-rowindex"))).toEqual(["2", "3", "4"]);
    const actions = screen.getByRole("columnheader", { name: "Actions" });
    expect(within(actions).getByText("Actions")).toHaveClass("sr-only");
    expect(screen.getByRole("columnheader", { name: "Suggested" })).toBeInTheDocument();
  });
});

describe("DataTable remembers its view", () => {
  const table = (extra: Partial<Parameters<typeof DataTable<Row>>[0]> = {}) => (
    <DataTable rows={three} rowKey={(r) => r.name} columns={columns} searchable initialSort={{ key: "name" }} {...extra} />
  );

  it("brings back the sort, the filter and the shown count after it is unmounted and mounted again", async () => {
    const first = renderScreen(table(), { path: "/list" });
    expect(firstCells()).toEqual(["api", "docs", "web"]);
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    expect(firstCells()).toEqual(["web", "docs", "api"]);
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "main");
    expect(firstCells()).toEqual(["docs", "api"]);
    first.unmount();

    renderScreen(table(), { path: "/list" });
    expect(screen.getByRole("textbox", { name: "Filter rows" })).toHaveValue("main");
    expect(firstCells()).toEqual(["docs", "api"]);
    expect(screen.getByRole("columnheader", { name: /Size/ })).toHaveAttribute("aria-sort", "descending");
  });

  it("keeps a sort that was switched off, and keeps each screen's table apart", async () => {
    const first = renderScreen(table(), { path: "/list" });
    await userEvent.click(screen.getByRole("button", { name: "Name" })); // asc → desc
    await userEvent.click(screen.getByRole("button", { name: "Name" })); // desc → off
    expect(firstCells()).toEqual(["api", "web", "docs"]);
    first.unmount();
    renderScreen(table(), { path: "/list" });
    expect(firstCells()).toEqual(["api", "web", "docs"]); // not the initial sort
    screen.getByRole("table").remove();
    renderScreen(table(), { path: "/other" });
    expect(firstCells()).toEqual(["api", "docs", "web"]); // another screen starts from its initial sort
  });

  it("tells two tables on one screen apart by their first header and empty title", async () => {
    const a = renderScreen(table({ empty: { title: "No apis" } }), { path: "/same" });
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    a.unmount();
    renderScreen(table({ empty: { title: "No webs" } }), { path: "/same" });
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("tells two tables apart by their columns when they share a header and have no empty title", async () => {
    const a = renderScreen(table(), { path: "/same" });
    await userEvent.click(screen.getByRole("button", { name: "Size" }));
    a.unmount();
    renderScreen(table({ columns: [columns[0], { key: "owner", header: "Owner", value: (r) => r.branch }] }), { path: "/same" });
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "ascending");
  });

  it("drops a remembered filter while the box is not on screen", async () => {
    const many: Row[] = Array.from({ length: 13 }, (_, i) => ({ name: i === 0 ? "api" : `row${i}`, branch: "main", size: i }));
    const first = renderScreen(<DataTable rows={many} rowKey={(r) => r.name} columns={columns} />, { path: "/list" });
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "api");
    expect(firstCells()).toEqual(["api"]);
    first.unmount();
    // Back with five rows: no box, so no filter either, and nothing says "Nothing matches".
    renderScreen(<DataTable rows={many.slice(0, 5)} rowKey={(r) => r.name} columns={columns} />, { path: "/list" });
    expect(screen.queryByRole("textbox", { name: "Filter rows" })).not.toBeInTheDocument();
    expect(firstCells()).toHaveLength(5);
    expect(screen.queryByText(/Nothing matches/)).not.toBeInTheDocument();
  });
});

describe("Copy as CSV", () => {
  it("quotes fields the RFC 4180 way", () => {
    expect(toCsv([["a", 'say "hi"', "x,y"], ["line\nbreak", null, 3]])).toBe('a,"say ""hi""","x,y"\r\n"line\nbreak",,3');
  });

  it("keeps text that looks like a formula from running in a spreadsheet, and leaves numbers alone", () => {
    expect(toCsv([['=HYPERLINK("http://x","y")', "+1 fix", "-rf", "@here", "a=b", -3, 4]])).toBe(`"'=HYPERLINK(""http://x"",""y"")",'+1 fix,'-rf,'@here,a=b,-3,4`);
  });

  it("copies the header and every matching row, then says how many", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const tricky: Row[] = [...rows, { name: "docs", branch: 'fix "a", b', size: 7 }];
    renderScreen(<DataTable rows={tricky} rowKey={(r) => r.name} columns={columns} searchable initialSort={{ key: "size", desc: true }} />);
    await userEvent.click(screen.getByRole("button", { name: "Copy as CSV" }));
    expect(writeText).toHaveBeenCalledWith('Name,Branch,Size\r\nweb,feature,12\r\ndocs,"fix ""a"", b",7\r\napi,main,3');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copied 3 rows"));
    // Only the rows that match the filter, in the order shown.
    await userEvent.type(screen.getByRole("textbox", { name: "Filter rows" }), "api");
    await userEvent.click(screen.getByRole("button", { name: "Copy as CSV" }));
    expect(writeText).toHaveBeenLastCalledWith("Name,Branch,Size\r\napi,main,3");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copied 1 row"));
  });

  it("says so when the clipboard refuses", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn().mockRejectedValue(new Error("Not allowed")) }, configurable: true });
    renderScreen(<DataTable rows={rows} rowKey={(r) => r.name} columns={columns} searchable />);
    await userEvent.click(screen.getByRole("button", { name: "Copy as CSV" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not copy", { description: "Not allowed" }));
  });
});

describe("DataTable across records", () => {
  const many: Row[] = Array.from({ length: 20 }, (_, i) => ({ name: `row${i}`, branch: "main", size: i }));
  let go: (to: string) => void = () => {};
  function Record() {
    go = useNavigate();
    return <DataTable rows={many} rowKey={(r) => r.name} columns={columns} />;
  }
  const filter = () => screen.getByLabelText("Filter rows") as HTMLInputElement;
  const stored = (path: string) => window.sessionStorage.getItem(`bolt.table:${path}:Name||name,branch,size`);

  beforeEach(() => window.sessionStorage.clear());

  it("shows each record its own remembered view when the screen stays mounted across a record change", () => {
    renderScreen(<Record />, { path: "/repos/a", route: "/repos/:id" });
    fireEvent.change(filter(), { target: { value: "row1" } });
    act(() => go("/repos/b"));
    expect(filter().value).toBe("");
    expect(JSON.parse(stored("/repos/b")!).query).toBe("");
    fireEvent.change(filter(), { target: { value: "row2" } });
    act(() => go("/repos/a"));
    expect(filter().value).toBe("row1");
    expect(JSON.parse(stored("/repos/a")!).query).toBe("row1");
    expect(JSON.parse(stored("/repos/b")!).query).toBe("row2");
  });
});

describe("Cmd+Enter on a row whose next step is a link", () => {
  it("follows the Suggested link", { timeout: 60_000 }, async () => {
    const linked: Column<Row>[] = [columns[0], { key: "suggested", header: "Suggested", plain: true, cell: (r) => <Go to={`/compare/${r.name}`}>Compare</Go> }];
    renderScreen(<DataTable rows={rows} rowKey={(r) => r.name} columns={linked} onRowClick={vi.fn()} />, { route: "/" });
    screen.getAllByRole("row")[1].focus();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    expect(await screen.findByTestId("elsewhere", {}, { timeout: 10_000 })).toBeInTheDocument();
  });
});
