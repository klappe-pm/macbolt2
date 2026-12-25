import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Empty, Loading, Page, Problem, call, fmt, useCall, useRunAction, type ActionDef } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { appendAction } from "@/lib/actionlog";
import { DATASETS } from "@/routes/registry";
import { AddPanelSheet } from "./add-panel";
import { ExportDialog } from "./export-dialog";
import { NewView } from "./new-view";
import { PanelView } from "./panel";
import { ViewRows } from "./rows";
import {
  addPanel, copyOf, movePanel, removePanel, resolveDataset, updatePanel, viewTo, type Move, type Panel, type SaveAnswer, type View, type ViewsList,
} from "./types";

const CRUMBS = [{ to: "/views", label: "Views" }];

/** `/views/:id`: a view and its panels. `/views/new` starts an empty one. */
export function ViewScreen() {
  const id = fmt.dec(useParams().id);
  return id === "new" ? <NewView /> : <ViewLoader key={id} id={id} />;
}

function ViewLoader({ id }: { id: string }) {
  // A view just saved (a starter's first copy, a new view) is handed over, so the screen does not read it again.
  const handed = (useLocation().state as { view?: View } | null)?.view;
  const seeded = handed?.id === id ? handed : undefined;
  // Handed views seed the cache, so a later change of the address (?add=1) that drops the state keeps the screen.
  const q = useCall<View>("views.get", { id }, { initialData: seeded, staleTime: Infinity, refetchOnWindowFocus: false });
  const initial = q.data ?? seeded;
  if (!initial) {
    return (
      <Page title="View" crumbs={CRUMBS}>
        {q.error ? (
          <>
            <Problem title="This view could not be read" error={q.error} retry={() => q.refetch()} />
            <Empty title="It may have been deleted, or views.json may need repair" action={{ label: "Go to Views", kind: "nav", to: "/views", tone: "primary" }} />
          </>
        ) : (
          <Loading what="Reading this view" />
        )}
      </Page>
    );
  }
  return <Editor initial={initial} justSaved={!!seeded} />;
}

type Status = { kind: "idle" | "pending" | "saving" | "saved" | "preview" } | { kind: "error"; message: string };

function StatusText({ status, builtIn }: { status: Status; builtIn?: boolean }) {
  if (status.kind === "pending" || status.kind === "saving") return <span>Saving…</span>;
  if (status.kind === "saved") return <span>Saved</span>;
  if (status.kind === "preview") return <span>Preview only: this window does not write, so the change is not saved</span>;
  if (status.kind === "error") return <span className="text-stop">Not saved: {status.message}</span>;
  return builtIn ? <span>A starter view. Your first change saves a copy of your own.</span> : null;
}

function Editor({ initial, justSaved }: { initial: View; justSaved?: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const run = useRunAction();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState(initial);
  // A view handed over from a save (a starter's copy, a new view) says it was saved.
  const [status, setStatus] = useState<Status>({ kind: justSaved ? "saved" : "idle" });
  const latest = useRef(view);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copying = useRef(false);
  const savedQ = useCall<ViewsList>("views.list", {}, { staleTime: 30_000 });
  const saved = useMemo(() => (savedQ.data?.views ?? []).filter((v) => !v.builtIn), [savedQ.data]);
  // Read here, not at the top of the file: the registry imports this domain.
  const resolve = useCallback((id: string) => resolveDataset(id, DATASETS), []);

  /** Saves the whole view now. Quiet: the sub line says how it went; the action log keeps it. */
  const persist = useCallback(
    async (v: View): Promise<SaveAnswer | undefined> => {
      setStatus({ kind: "saving" });
      const at = Date.now();
      const logged = { view: { id: v.id, name: v.name } };
      try {
        // A save of a view is not destructive; the core's preview is skipped as the confirm step would pass it.
        const r = await call<SaveAnswer>("views.save", { view: v, confirm: true });
        appendAction({ cmd: "views.save", args: logged, label: "Save view", at, ms: Date.now() - at, ok: r?.ok !== false, message: r?.dryRun ? "Preview only: nothing was changed" : r?.message });
        if (r?.dryRun) {
          setStatus({ kind: "preview" });
          return r;
        }
        setStatus({ kind: "saved" });
        void queryClient.invalidateQueries({ queryKey: ["views", "views.list"] });
        if (r?.view) queryClient.setQueryData(["views", "views.get", { id: r.view.id }], r.view);
        return r;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        appendAction({ cmd: "views.save", args: logged, label: "Save view", at, ms: Date.now() - at, ok: false, message });
        setStatus({ kind: "error", message });
        return undefined;
      }
    },
    [queryClient],
  );

  /** Sends what is waiting now, for actions that read the stored view (export, duplicate). */
  const flush = useCallback(async () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    await persist(latest.current);
  }, [persist]);

  // Leaving the screen sends what is still waiting.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        void persist(latest.current);
      }
    },
    [persist],
  );

  const change = (update: (v: View) => View) => {
    const next = update(latest.current);
    latest.current = next;
    setView(next);
    if (next.builtIn) {
      // A starter is not in the file: the first change saves a copy of it, and the screen moves to the copy.
      // Changes made while the copy is on its way are carried onto it when it lands (see below).
      if (copying.current) return;
      copying.current = true;
      const sent = next;
      const toCopy = (v: View) => copyOf(v, saved, (id) => resolve(id)?.id);
      void persist(toCopy(sent)).then(async (r) => {
        if (!r?.id || !r.view || r.dryRun) {
          copying.current = false;
          return;
        }
        let copy = r.view;
        const now = latest.current;
        if (now !== sent) {
          // The copy keeps its id and panel ids; only what changed after it was sent is saved again.
          const later = toCopy(now);
          const merged: View = { ...copy, rows: later.rows, about: now.about, name: now.name !== sent.name ? now.name : copy.name };
          const again = await persist(merged);
          copy = again?.view ?? merged;
        }
        copying.current = false;
        navigate(viewTo(r.id), { replace: true, state: { view: copy } });
      });
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    setStatus({ kind: "pending" });
    timer.current = setTimeout(() => {
      timer.current = null;
      void persist(latest.current);
    }, 500);
  };

  // A starter names some datasets before their domain had them: those panels are left out, and said so.
  const leftOut = view.builtIn ? view.rows.flatMap((r) => r.panels).filter((p) => !resolve(p.dataset)).map((p) => p.dataset) : [];
  const shown: View = view.builtIn
    ? { ...view, rows: view.rows.map((r) => ({ ...r, panels: r.panels.filter((p) => resolve(p.dataset)) })).filter((r) => r.panels.length) }
    : view;

  const close = (key: string) => {
    const next = new URLSearchParams(params);
    next.delete(key);
    setParams(next, { replace: true });
  };
  const here = `/views/${fmt.enc(view.id)}`;
  const actions: ActionDef[] = [
    { label: "Add panel", kind: "nav", to: `${here}?add=1`, tone: "primary" },
    { label: "Export as report", kind: "nav", to: `${here}?export=1`, disabled: !shown.rows.length, reason: "Add a panel first: there is nothing to export." },
  ];

  const duplicate = async () => {
    await flush();
    const r = (await run({ label: "Duplicate", kind: "change", cmd: "views.duplicate", args: { id: view.id } })) as SaveAnswer | undefined;
    if (r?.done && r.ok !== false && !r.dryRun && r.id) navigate(viewTo(r.id), { state: { view: r.view } });
  };
  const remove = async () => {
    // Send what is waiting first: if the delete is cancelled, nothing is lost; if not, saving it did no harm.
    await flush();
    const r = await run({ label: "Delete", kind: "change", cmd: "views.delete", args: { id: view.id }, tone: "stop" });
    if (r?.done && r.ok !== false && !r.dryRun) navigate("/views");
  };

  const onPanel = (id: string) => (next: Panel) => change((v) => updatePanel(v, id, () => next));
  const onMove = (id: string) => (m: Move) => change((v) => movePanel(v, id, m));
  const onRemove = (id: string) => () => change((v) => removePanel(v, id));

  return (
    <Page
      crumbs={CRUMBS}
      title={
        <span className="inline-flex items-baseline gap-1">
          <span>{view.name}</span>
          <ViewMenu view={view} onRename={(name) => change((v) => ({ ...v, name }))} onDuplicate={() => void duplicate()} onDelete={() => void remove()} />
        </span>
      }
      sub={
        <>
          {view.about ? <span>{view.about} </span> : null}
          <span className="text-xs" role="status">
            <StatusText status={status} builtIn={view.builtIn} />
          </span>
        </>
      }
      actions={actions}
    >
      {leftOut.length ? (
        <p className="border-b border-hair px-4 py-2 text-xs text-mute">
          Left out of this view: {leftOut.join(", ")}. MacBolt has no data source by that name yet, so a copy you save leaves it out too.
        </p>
      ) : null}
      {!shown.rows.length ? (
        <Empty
          title="This view has no panels yet"
          body="A panel shows one set of data MacBolt reads, such as servers, costs or drift, as a table, a count, bars by day, a share or a short list."
          action={{ label: "Add panel", kind: "nav", to: `${here}?add=1`, tone: "primary" }}
        />
      ) : (
        <ViewRows
          view={shown}
          onChange={(next) => change(() => (view.builtIn ? { ...next, builtIn: true } : next))}
          onLayout={(rowId, layout) => change((v) => ({ ...v, rows: v.rows.map((r) => (r.id === rowId ? { ...r, layout } : r)) }))}
          renderPanel={(row, id) => {
            const panel = row.panels.find((p) => p.id === id)!;
            return <PanelView view={shown} panel={panel} dataset={resolve(panel.dataset)} onChange={onPanel(id)} onMove={onMove(id)} onRemove={onRemove(id)} />;
          }}
        />
      )}
      <AddPanelSheet
        open={params.get("add") === "1"}
        onOpenChange={(open) => (open ? undefined : close("add"))}
        datasets={DATASETS}
        onPick={(id) => {
          close("add");
          change((v) => addPanel(v.builtIn ? shown : v, id).view);
        }}
      />
      {params.get("export") === "1" ? (
        <ExportDialog view={shown} resolve={resolve} open onOpenChange={(open) => (open ? undefined : close("export"))} beforeExport={flush} />
      ) : null}
    </Page>
  );
}

/** The title's menu: rename in place, duplicate, delete. */
function ViewMenu({ view, onRename, onDuplicate, onDelete }: { view: View; onRename: (name: string) => void; onDuplicate: () => void; onDelete: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(view.name);
  return (
    <Popover open={renaming} onOpenChange={setRenaming}>
      <DropdownMenu modal={false}>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button size="icon-xs" variant="ghost" aria-label="View options" title="View options" className="self-center">
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuItem
            onSelect={() => {
              setName(view.name);
              setTimeout(() => setRenaming(true), 0);
            }}
          >
            Rename…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onDuplicate}>Duplicate</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" disabled={view.builtIn} onSelect={onDelete}>
            <span className="flex flex-col">
              <span>Delete</span>
              {view.builtIn ? <span className="text-xs text-mute">A starter is not saved, so there is nothing to delete.</span> : null}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent align="start" className="w-72">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const next = name.trim();
            if (next && next !== view.name) onRename(next);
            setRenaming(false);
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="View name" maxLength={120} autoFocus />
          <Button type="submit" size="sm" disabled={!name.trim()}>
            Rename
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
