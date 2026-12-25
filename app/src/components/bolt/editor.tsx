import { useEffect, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorView } from "@codemirror/view";
import { EditorState, Prec } from "@codemirror/state";
import { useUi } from "@/lib/store";
import { cn } from "@/lib/utils";

/** The page's own colours, so the editor is part of the page in light and dark. */
const surface = Prec.highest(
  EditorView.theme({
    "&": { backgroundColor: "var(--ds-role-surface)", color: "var(--ds-role-on-surface)" },
    ".cm-gutters": { backgroundColor: "var(--ds-role-surface)", color: "var(--ds-role-outline)", border: "none" },
  }),
);

const lang = (language?: string) => (language === "json" ? [json()] : language === "text" ? [] : [markdown()]);

/** An editor for a source file (an agent file, a rule, a config). The caller saves it with a `change` action. */
export function CodeEditor({
  value,
  onChange,
  language,
  height = "360px",
  readOnly,
  label,
}: {
  value: string;
  /** The editor's name for screen readers, e.g. "Command text". */
  label?: string;
  onChange?: (value: string) => void;
  language?: "markdown" | "json" | "text";
  height?: string;
  readOnly?: boolean;
}) {
  const theme = useUi((s) => s.theme);
  return (
    <CodeMirror
      value={value}
      height={height}
      theme={theme}
      extensions={[...lang(language), EditorView.lineWrapping, surface, ...(label ? [EditorView.contentAttributes.of({ "aria-label": label })] : [])]}
      editable={!readOnly}
      onChange={onChange}
      basicSetup={{ foldGutter: false, highlightActiveLine: !readOnly }}
      className="border-b border-hair font-mono text-xs"
    />
  );
}

/** Two versions with the differences marked: side by side, or as one column where there is no room for two. */
export function DiffView({
  left,
  right,
  leftLabel = "Loaded",
  rightLabel = "Source",
  language,
  height = 360,
}: {
  left: string;
  right: string;
  leftLabel?: string;
  rightLabel?: string;
  language?: "markdown" | "json" | "text";
  height?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(() => el.clientWidth > 0 && setNarrow(el.clientWidth < 560));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (!host.current) return;
    const common = [EditorView.editable.of(false), EditorState.readOnly.of(true), EditorView.lineWrapping, surface, ...lang(language)];
    if (narrow) {
      const one = new EditorView({
        doc: right,
        extensions: [...common, unifiedMergeView({ original: left, mergeControls: false, collapseUnchanged: { margin: 3, minSize: 6 } })],
        parent: host.current,
      });
      return () => one.destroy();
    }
    const view = new MergeView({
      a: { doc: left, extensions: common },
      b: { doc: right, extensions: common },
      parent: host.current,
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    return () => view.destroy();
  }, [left, right, language, narrow]);
  return (
    <div className="border-b border-hair">
      <div className={cn("grid border-b border-hair bg-tint text-xs font-bold", narrow ? "grid-cols-1" : "grid-cols-2")}>
        <div className="px-4 py-1 break-words">{narrow ? "Removed: " : ""}{leftLabel}</div>
        <div className="px-4 py-1 break-words">{narrow ? "Added: " : ""}{rightLabel}</div>
      </div>
      <div ref={host} style={{ maxHeight: height }} className="overflow-auto font-mono text-xs" />
    </div>
  );
}
