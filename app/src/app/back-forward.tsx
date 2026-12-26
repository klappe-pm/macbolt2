import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { EMPTY_TRAIL, step, visit } from "@/lib/trail";

/** A dialog or sheet is open. Its question belongs to the screen behind it, so that screen must not change. */
const isAsking = () => !!document.querySelector('[data-slot="dialog-content"][data-state="open"], [data-slot="sheet-content"][data-state="open"]');

/** Back and Forward: the header buttons, Command-[ and Command-], and the two side buttons of a mouse. */
export function BackForward() {
  const location = useLocation();
  const how = useNavigationType();
  const navigate = useNavigate();
  const [trail, setTrail] = useState(EMPTY_TRAIL);
  const url = location.pathname + location.search + location.hash;

  // Before paint, so a quick second press never acts on the trail of the screen before.
  useLayoutEffect(() => {
    // The router numbers its entries in the browser's history state.
    const idx: unknown = (window.history.state as { idx?: unknown } | null)?.idx;
    if (typeof idx === "number") setTrail((t) => visit(t, how, idx, url));
  }, [location, how, url]);

  const back = step(trail, -1);
  const forward = step(trail, 1);
  const go = useCallback(
    (delta: number) => {
      if (delta !== 0 && !isAsking()) navigate(delta);
    },
    [navigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A text editor that used the key itself (to indent a line) has prevented the default.
      if (e.defaultPrevented || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "[" && e.key !== "]") return;
      e.preventDefault();
      go(e.key === "[" ? back : forward);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      // Without this the web view moves by itself, also behind a dialog.
      e.preventDefault();
      go(e.button === 3 ? back : forward);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [back, forward, go]);

  const button = "flex size-7 items-center justify-center rounded-sm hover:bg-band-on/15 disabled:opacity-40 disabled:hover:bg-transparent";
  return (
    // Under md the band has no room for them; the keys and mouse buttons still work.
    <div className="hidden shrink-0 items-center md:flex">
      <button className={button} aria-label="Back" title="Back (⌘[)" disabled={back === 0} onClick={() => go(back)}>
        <ArrowLeft className="size-4" aria-hidden />
      </button>
      <button className={button} aria-label="Forward" title="Forward (⌘])" disabled={forward === 0} onClick={() => go(forward)}>
        <ArrowRight className="size-4" aria-hidden />
      </button>
    </div>
  );
}
