import { useEffect } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useContextList, type ActionDef } from "@/lib/actions";
import { useUi, type WorkContext } from "@/lib/store";

/** The query a "Set as context" page action leads to; the screen that offers it reads it, applies it and drops it. */
export const CONTEXT_PARAM = "context";

/**
 * The "Set as context" page action of a project or space screen, and the half that carries it out. The action is a
 * `nav` to this same screen with `?context=set` (or `clear` when this is already the context); the hook sees that,
 * sets the header context to the same object the context picker would set, and takes the parameter away again.
 *
 * The context must be one the picker lists: the header clears any other once its list has answered. Until the list
 * is read, or when it does not have this one, the action is disabled with the reason.
 */
export function useSetAsContext(target: { kind: WorkContext["kind"]; id: string } | null | undefined): ActionDef {
  const context = useUi((s) => s.context);
  const setContext = useUi((s) => s.setContext);
  const { list, ready } = useContextList();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const intent = params.get(CONTEXT_PARAM);
  const found = target ? list.find((c) => c.kind === target.kind && c.id === target.id) : undefined;
  const isCurrent = !!target && context?.kind === target.kind && context.id === target.id;
  const answered = target?.kind === "space" ? ready.spaces : ready.projects;

  useEffect(() => {
    if (intent !== "set" && intent !== "clear") return;
    if (intent === "set" && !found) {
      // Wait for the list; once it has answered without this one, there is nothing to set.
      if (!answered) return;
    } else if (intent === "set" && found) {
      setContext(found);
    } else if (intent === "clear" && isCurrent) {
      setContext(null);
    }
    const next = new URLSearchParams(params);
    next.delete(CONTEXT_PARAM);
    setParams(next, { replace: true });
  }, [intent, found, answered, isCurrent, setContext, params, setParams]);

  const rest = new URLSearchParams(params);
  rest.delete(CONTEXT_PARAM);
  const to = (value: "set" | "clear") => {
    rest.set(CONTEXT_PARAM, value);
    return `${pathname}?${rest.toString()}`;
  };
  const what = target?.kind === "space" ? "space" : "project";
  if (isCurrent)
    return { label: "Clear context", kind: "nav", to: to("clear"), subject: context?.name };
  return {
    label: "Set as context",
    kind: "nav",
    to: to("set"),
    disabled: !found,
    reason: !target
      ? `Reading this ${what}`
      : !answered
        ? "Reading your spaces and projects"
        : `This ${what} is not in the context list. Find it in the picker at the top of the window.`,
    subject: found?.name,
  };
}

/** The value a row's "Set as context" carries in `?context=`: what to do and to which space or project. */
export function rowIntent(value: "set" | "clear", target: { kind: WorkContext["kind"]; id: string }): string {
  return `${value}:${target.kind}:${target.id}`;
}

/** Reads a row's `?context=` value back; anything else (the detail screens' plain `set`/`clear`) is null. */
export function parseRowIntent(raw: string | null): { value: "set" | "clear"; kind: WorkContext["kind"]; id: string } | null {
  const m = raw?.match(/^(set|clear):(space|project):(.+)$/s);
  return m ? { value: m[1] as "set" | "clear", kind: m[2] as WorkContext["kind"], id: m[3] } : null;
}

/**
 * "Set as context" (or "Clear context") for each row of a list of projects or spaces, and the half that carries it
 * out. It works like `useSetAsContext`, but the address names the row (`?context=set:project:<id>`), so one list can
 * offer it on every row. Call the hook once per screen and the answer once per row.
 */
export function useRowContextAction(): (target: { kind: WorkContext["kind"]; id: string }, name?: string) => ActionDef {
  const context = useUi((s) => s.context);
  const setContext = useUi((s) => s.setContext);
  const { list, ready } = useContextList();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const raw = params.get(CONTEXT_PARAM);
  const intent = parseRowIntent(raw);
  const found = intent ? list.find((c) => c.kind === intent.kind && c.id === intent.id) : undefined;
  const answered = intent?.kind === "space" ? ready.spaces : ready.projects;
  const isCurrent = !!intent && context?.kind === intent.kind && context.id === intent.id;

  useEffect(() => {
    if (!intent) return;
    if (intent.value === "set" && !found) {
      if (!answered) return;
    } else if (intent.value === "set" && found) {
      setContext(found);
    } else if (intent.value === "clear" && isCurrent) {
      setContext(null);
    }
    const next = new URLSearchParams(params);
    next.delete(CONTEXT_PARAM);
    setParams(next, { replace: true });
    // `intent` is rebuilt each render from `raw`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, found, answered, isCurrent, setContext, params, setParams]);

  const rest = new URLSearchParams(params);
  rest.delete(CONTEXT_PARAM);
  const to = (value: string) => {
    const q = new URLSearchParams(rest);
    q.set(CONTEXT_PARAM, value);
    return `${pathname}?${q.toString()}`;
  };
  return (target, name) => {
    const subject = name ?? list.find((c) => c.kind === target.kind && c.id === target.id)?.name;
    if (context?.kind === target.kind && context.id === target.id)
      return { label: "Clear context", kind: "nav", to: to(rowIntent("clear", target)), subject: subject ?? context.name };
    const inList = list.some((c) => c.kind === target.kind && c.id === target.id);
    const what = target.kind === "space" ? "space" : "project";
    const readyFor = target.kind === "space" ? ready.spaces : ready.projects;
    return {
      label: "Set as context",
      kind: "nav",
      to: to(rowIntent("set", target)),
      disabled: !inList,
      reason: !readyFor ? "Reading your spaces and projects" : `This ${what} is not in the context list. Find it in the picker at the top of the window.`,
      subject,
    };
  };
}
