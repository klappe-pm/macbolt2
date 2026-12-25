import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { DndContext, PointerSensor, closestCenter, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy } from "@dnd-kit/sortable";
import { ResizableGroup, ResizableHandle, ResizablePanel, useMediaQuery, useUi } from "@/components/bolt";
import { locate, placePanel, type Row, type View } from "./types";

/**
 * The body of a view: its rows in a vertical list, each row a horizontal resizable group of panels. A panel's
 * grip drags it to another place in any row. Sizes live in the store under `view:<viewId>:<rowId>` while the
 * window is open (so a workspace keeps them) and in the view's row `layout` (so the view keeps them).
 */

/** True when a saved layout names exactly these panels: the resizing library throws on any other. */
export function fits(layout: unknown, ids: string[]): layout is Record<string, number> {
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return false;
  const keys = Object.keys(layout as object);
  return keys.length === ids.length && ids.every((id) => typeof (layout as Record<string, unknown>)[id] === "number");
}

const sameLayout = (a: Record<string, number>, b: Record<string, number>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

export const groupId = (viewId: string, rowId: string) => `view:${viewId}:${rowId}`;

export function ViewRows({
  view,
  onChange,
  onLayout,
  renderPanel,
}: {
  view: View;
  onChange: (next: View) => void;
  onLayout: (rowId: string, layout: Record<string, number>) => void;
  renderPanel: (row: Row, panelId: string) => ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const target = String(over.id);
    if (target.startsWith("row:")) return onChange(placePanel(view, String(active.id), target.slice(4)));
    const at = locate(view, target);
    if (at) onChange(placePanel(view, String(active.id), view.rows[at.r].id, at.i));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <div className="flex flex-col pb-6">
        {view.rows.map((row) => (
          <RowView key={row.id} viewId={view.id} row={row} onLayout={(l) => onLayout(row.id, l)}>
            {(id) => renderPanel(row, id)}
          </RowView>
        ))}
      </div>
    </DndContext>
  );
}

function RowView({ viewId, row, onLayout, children }: { viewId: string; row: Row; onLayout: (l: Record<string, number>) => void; children: (panelId: string) => ReactNode }) {
  const wide = useMediaQuery("(min-width: 1024px)");
  const { setNodeRef } = useDroppable({ id: `row:${row.id}` });
  const ids = row.panels.map((p) => p.id);
  return (
    <div ref={setNodeRef} className="min-w-0">
      <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
        {wide && ids.length > 1 ? (
          <RowGroup gid={groupId(viewId, row.id)} row={row} onLayout={onLayout}>
            {children}
          </RowGroup>
        ) : (
          <div className="grid grid-cols-1">
            {ids.map((id) => (
              <div key={id} className="min-w-0">
                {children(id)}
              </div>
            ))}
          </div>
        )}
      </SortableContext>
    </div>
  );
}

function RowGroup({ gid, row, onLayout, children }: { gid: string; row: Row; onLayout: (l: Record<string, number>) => void; children: (panelId: string) => ReactNode }) {
  const stored = useUi((s) => s.splits?.[gid]);
  const ids = row.panels.map((p) => p.id);
  const sig = ids.join(",");
  /** The layout this row put in the store itself; anything else there came from a drag. */
  const baseline = useRef<unknown>(undefined);

  // The view's own sizes go into the store when the row mounts or its panels change; a stale or foreign
  // entry is dropped. Set without marking the workspace changed: opening a view is not a change.
  useLayoutEffect(() => {
    const want = fits(row.layout, ids) ? row.layout : undefined;
    baseline.current = want;
    useUi.setState((s) => {
      const splits = { ...s.splits };
      if (want) splits[gid] = want;
      else delete splits[gid];
      return { splits };
    });
    // Keyed on the panels, not on every layout the drag writes back.
  }, [gid, sig]);

  // A drag of a handle writes the store; the view takes it from there and saves it.
  useEffect(() => {
    if (!stored || stored === baseline.current || !fits(stored, ids)) return;
    baseline.current = stored;
    if (!fits(row.layout, ids) || !sameLayout(stored, row.layout)) onLayout(stored);
  }, [stored]);

  if (stored && !fits(stored, ids)) return null;
  return (
    <ResizableGroup id={gid} orientation="horizontal">
      {ids.flatMap((id, i) => [
        i > 0 ? <ResizableHandle key={`h-${id}`} label="Resize the panels" /> : null,
        <ResizablePanel key={id} id={id} minSize="240px">
          {children(id)}
        </ResizablePanel>,
      ])}
    </ResizableGroup>
  );
}
