import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Group, Panel, Separator, useGroupRef, type Layout, type LayoutChangedMeta, type PanelProps } from "react-resizable-panels";
import { cn } from "@/lib/utils";
import { useUi } from "@/lib/store";

/**
 * Thin wrappers around react-resizable-panels that carry MacBolt's look: a 2px ink rule between
 * panels, a wider hit area, soft blue while hovered, focused or dragged, no motion.
 *
 * A `ResizableGroup` saves its sizes in the store under its `id` (`splits[id]`), so saving the
 * workspace saves them. Only a change the person made is saved; the layout the library computes
 * on mount or on a window resize is not, so a screen visit does not mark the workspace unsaved.
 * When the store changes under the group (a workspace is applied or its changes discarded) the
 * group moves to the stored sizes in place, without remounting what is inside its panels.
 */

/** True while the window matches a media query. Re-renders when it changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia?.(query);
      if (!mq?.addEventListener) return () => {};
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}

/**
 * A saved layout the library can take: an object of finite numbers. A workspace file is JSON, so a
 * split can hold anything; a bad one would throw inside the library on mount and send the screen to
 * its boundary on every visit. Returns the same object when it is sound, so identity checks hold.
 */
function soundLayout(saved: unknown): Layout | undefined {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return undefined;
  const values = Object.values(saved as Record<string, unknown>);
  if (values.length === 0) return undefined;
  return values.every((v) => typeof v === "number" && Number.isFinite(v)) ? (saved as Layout) : undefined;
}

interface GroupOwnProps {
  /** Where the sizes are saved: a screen path or a panel row's id. */
  id: string;
  orientation?: "horizontal" | "vertical";
  className?: string;
  children: ReactNode;
  /** Fill the parent's height and let each panel scroll on its own. Off, the group grows with its content and scrolls with the page. */
  fill?: boolean;
  /**
   * The sizes to go back to when the store no longer holds any for this group (a workspace without
   * an entry for it is applied). Without it the group starts again from its panels' default sizes,
   * which also starts what is inside the panels again.
   */
  resetLayout?: Layout;
}

export function ResizableGroup(props: GroupOwnProps) {
  // Keyed on the id alone: the next record on the same route starts from what is saved for it.
  // Not on the workspace: saving or switching one must not start the panels' contents again.
  return <StoredGroup key={props.id} {...props} />;
}

function StoredGroup({ id, orientation = "horizontal", className, children, fill = false, resetLayout }: GroupOwnProps) {
  const saved = useUi((s) => s.splits?.[id]);
  const setSplit = useUi((s) => s.setSplit);
  const layout = soundLayout(saved);
  const groupRef = useGroupRef();
  // The layout this group mounted with or wrote itself; anything else in the store came from outside.
  const known = useRef(layout);
  // Bumped to start again from the panels' defaults when nothing is saved and there is no resetLayout.
  const [generation, setGeneration] = useState(0);

  const onLayoutChanged = (current: Layout, meta: LayoutChangedMeta) => {
    // The library also reports the layout it computes on mount, on a window resize and after setLayout.
    if (!meta.isUserInteraction) return;
    // What the person asked for; the validated layout may be squeezed by a minimum size for now.
    const next = meta.requestedLayout ?? current;
    known.current = next;
    setSplit(id, next);
  };

  useEffect(() => {
    if (layout === known.current) return;
    known.current = layout;
    const target = layout ?? resetLayout;
    if (target) {
      // Equal sizes are a no-op inside the library, and it reports this change as not the person's.
      groupRef.current?.setLayout(target);
    } else {
      setGeneration((g) => g + 1);
    }
    // resetLayout is a constant of the caller, not a reason to move.
  }, [layout]);

  return (
    <Group
      key={generation}
      id={id}
      groupRef={groupRef}
      orientation={orientation}
      // Read once at mount; later changes from the store go through setLayout above.
      defaultLayout={layout}
      onLayoutChanged={onLayoutChanged}
      className={cn("min-w-0", className)}
      // The library's defaults fill the parent and hide overflow; a group inside a page scrolls with it instead.
      style={fill ? undefined : { height: "auto", minHeight: "100%", overflow: "visible" }}
    >
      {children}
    </Group>
  );
}

export function ResizablePanel({
  id,
  className,
  children,
  fill = false,
  ...rest
}: Pick<PanelProps, "minSize" | "maxSize" | "defaultSize" | "collapsible" | "collapsedSize"> & {
  id: string;
  className?: string;
  children: ReactNode;
  /** Match the group's `fill`. */
  fill?: boolean;
}) {
  return (
    <Panel
      id={id}
      {...rest}
      className={cn("min-w-0 min-h-0", className)}
      // The library's inner div caps its height and scrolls; in a group that grows with the page it must not.
      style={fill ? undefined : { maxHeight: "none", maxWidth: "none", overflow: "visible" }}
    >
      {children}
    </Panel>
  );
}

/**
 * The 2px ink rule between two panels. Its hit area is 8px wide; the band turns soft blue and the
 * rule blue while hovered or dragged; keyboard focus fills the band with the same blue.
 * Arrow keys move it (the library does this), Home and End go to the ends. Pass the group's
 * `orientation` when it is vertical.
 */
export function ResizableHandle({
  orientation = "horizontal",
  label = "Resize",
  className,
}: {
  /** The parent group's orientation. */
  orientation?: "horizontal" | "vertical";
  label?: string;
  className?: string;
}) {
  const horizontal = orientation === "horizontal";
  return (
    <Separator
      aria-label={label}
      className={cn(
        "relative z-[1] shrink-0",
        // The band is the hit area (before); the rule is drawn over it (after) so it stays visible on hover.
        "before:absolute before:content-[''] after:absolute after:content-[''] after:bg-rule",
        horizontal
          ? "w-[2px] cursor-col-resize before:inset-y-0 before:-left-[3px] before:w-[8px] after:inset-y-0 after:left-0 after:w-[2px]"
          : "h-[2px] cursor-row-resize before:inset-x-0 before:-top-[3px] before:h-[8px] after:inset-x-0 after:top-0 after:h-[2px]",
        // The library hit-tests by geometry and sets the state itself; CSS :hover alone would miss a 2px rule.
        "data-[separator=hover]:before:bg-act-soft data-[separator=hover]:after:bg-act",
        "data-[separator=active]:before:bg-act-soft data-[separator=active]:after:bg-act",
        "hover:before:bg-act-soft hover:after:bg-act",
        // Keyboard focus: the whole band in the button blue, so the change is plain in both themes; the
        // page's focus ring (2px, 1px out from this 2px root) lands inside the band. The library's own
        // focus state is left alone: a click leaves the separator focused too.
        "focus-visible:before:bg-act focus-visible:after:bg-act",
        className,
      )}
    />
  );
}
