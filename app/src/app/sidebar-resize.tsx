import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { DEFAULT_LAYOUT, useUi } from "@/lib/store";

export const SIDEBAR_MIN = 140;
export const SIDEBAR_MAX = 420;
const STEP = 8;

/**
 * The drag handle on the sidebar's right edge. The shell mounts it inside the (relative) `<aside>`
 * while the sidebar is open. Dragging sets the width between 140 and 420px; a double-click puts it
 * back to 200; the arrow keys move it 8px, Home and End go to the ends.
 *
 * It looks like the rule between two panels: an 8px band over the aside's 2px edge rule. While
 * hovered or dragged the band is soft blue and the rule blue; keyboard focus fills the band with
 * the same blue (the page's own focus ring falls inside it).
 */
export function SidebarResizeHandle() {
  const width = useUi((s) => s.sidebarWidth);
  const setSidebarWidth = useUi((s) => s.setSidebarWidth);
  const drag = useRef<{ x: number; width: number; aside: HTMLElement | null } | null>(null);
  const [dragging, setDragging] = useState(false);

  // The sidebar animates its width when it folds (a class on the aside); while dragging it must
  // follow the pointer at once. The inline override is cleared when the drag ends, and also if the
  // handle goes away mid-drag (the sidebar folded or the window got narrow), so it cannot stick.
  const stop = () => {
    const d = drag.current;
    if (!d) return;
    if (d.aside) d.aside.style.transition = "";
    drag.current = null;
    setDragging(false);
  };
  useEffect(() => stop, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const aside = e.currentTarget.parentElement;
    drag.current = { x: e.clientX, width: useUi.getState().sidebarWidth, aside };
    if (aside) aside.style.transition = "none";
    setDragging(true);
    // Keep the moves coming while the pointer is off the band. Released on its own at pointer-up.
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setSidebarWidth(d.width + (e.clientX - d.x));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const w = useUi.getState().sidebarWidth;
    const next =
      e.key === "ArrowRight" ? w + STEP
      : e.key === "ArrowLeft" ? w - STEP
      : e.key === "Home" ? SIDEBAR_MIN
      : e.key === "End" ? SIDEBAR_MAX
      : e.key === "Enter" ? DEFAULT_LAYOUT.sidebarWidth
      : null;
    if (next == null) return;
    e.preventDefault();
    setSidebarWidth(next);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize the sidebar"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      title="Drag to resize. Double-click to reset."
      data-resizing={dragging ? "" : undefined}
      className={cn(
        // Sits on the aside's 2px edge rule; the band (before) is the hit area, 3px inside to 5px outside,
        // and the rule (after) is drawn over the aside's own so it can change colour. Clear at rest.
        "absolute inset-y-0 -right-[2px] z-10 w-[2px] cursor-col-resize touch-none select-none",
        "before:absolute before:inset-y-0 before:-left-[3px] before:w-[8px] before:content-['']",
        "after:absolute after:inset-y-0 after:left-0 after:w-[2px] after:content-['']",
        "hover:before:bg-act-soft hover:after:bg-act",
        "data-[resizing]:before:bg-act-soft data-[resizing]:after:bg-act",
        // Keyboard focus: the band in the button blue; the page's focus ring lands inside it.
        "focus-visible:before:bg-act focus-visible:after:bg-act",
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => setSidebarWidth(DEFAULT_LAYOUT.sidebarWidth)}
      onKeyDown={onKeyDown}
    />
  );
}
