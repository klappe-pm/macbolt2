import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import { ActionButton, DataTable, Empty, Go, Loading, Page, Problem, Section, Source, call, fmt, useCall, type Column } from "@/components/bolt";
import { DATASETS } from "@/routes/registry";
import { STARTER_IDS, copyOf, panelCount, resolveDataset, viewTo, type SaveAnswer, type View, type ViewsList } from "./types";

/** `/views`: the saved views, and the four starters MacBolt ships. */

const name: Column<View> = { key: "name", header: "Name", value: (v) => v.name, cell: (v) => <Go to={viewTo(v.id)} className="font-bold">{v.name}</Go> };
const panels: Column<View> = { key: "panels", header: "Panels", align: "right", value: (v) => panelCount(v) };

function contextName(v: View): string | null {
  const c = v.context as { name?: unknown } | null | undefined;
  return c && typeof c.name === "string" ? c.name : null;
}

export function ViewsScreen() {
  const navigate = useNavigate();
  const q = useCall<ViewsList>("views.list");
  const listed = q.data?.views ?? [];
  const saved = listed.filter((v) => !v.builtIn);
  const listedStarters = listed.filter((v) => v.builtIn);
  // views.list shows the starters only while nothing is saved; views.get always answers for them.
  const fetched = useQueries({
    queries: STARTER_IDS.map((id) => ({
      queryKey: ["views", "views.get", { id }],
      queryFn: () => call<View>("views.get", { id }),
      // A broken views file breaks views.get too, so there is nothing to ask for.
      enabled: q.isSuccess && q.data?.available !== false && listedStarters.length === 0,
      staleTime: 5 * 60_000,
    })),
  });
  const starters = listedStarters.length ? listedStarters : fetched.flatMap((f) => (f.data ? [{ ...f.data, builtIn: true }] : []));

  const savedColumns = useMemo<Column<View>[]>(
    () => [
      name,
      { key: "suggested", header: "Suggested", plain: true, cell: (v) => <ActionButton action={{ label: "Open", kind: "nav", to: viewTo(v.id), subject: v.name }} /> },
      panels,
      { key: "context", header: "Context", value: (v) => contextName(v), hideBlank: true },
      { key: "updated", header: "Updated", value: (v) => v.updated, cell: (v) => (v.updated ? <span title={fmt.dateTime(v.updated)}>{fmt.ago(v.updated)}</span> : null) },
    ],
    [],
  );

  const starterColumns: Column<View>[] = [
    name,
    {
      key: "suggested",
      header: "Suggested",
      plain: true,
      cell: (v) => (
        <ActionButton
          action={{
            label: "Save a copy",
            kind: "change",
            cmd: "views.save",
            args: { view: copyOf(v, saved, (id) => resolveDataset(id, DATASETS)?.id) },
            subject: v.name,
          }}
          onDone={(r) => {
            const answer = r as SaveAnswer;
            if (answer.id) navigate(viewTo(answer.id), { state: { view: answer.view } });
          }}
        />
      ),
    },
    panels,
    { key: "about", header: "About", value: (v) => v.about },
  ];

  if (q.isLoading) {
    return (
      <Page title="Views" sub="Saved pages of panels over anything MacBolt reads.">
        <Loading what="Reading your views" />
      </Page>
    );
  }
  if (q.error) {
    return (
      <Page title="Views" sub="Saved pages of panels over anything MacBolt reads.">
        <Problem title="Your views could not be read" error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  }

  const broken = q.data?.available === false;
  if (broken) {
    // The saved views are in the broken file, and the starters read it too: the file is the whole answer.
    return (
      <Page title="Views" sub="Saved pages of panels over anything MacBolt reads: servers, costs, drift, pull requests.">
        <Empty
          title="The views file could not be read"
          body={
            <>
              {q.data?.reason} Fix or move the file, and the views in it come back.{" "}
              {q.data?.path ? <Source value={q.data.path} className="font-mono text-xs" /> : null}
            </>
          }
        />
      </Page>
    );
  }
  return (
    <Page
      title="Views"
      sub="Saved pages of panels over anything MacBolt reads: servers, costs, drift, pull requests."
      actions={[{ label: "New view", kind: "nav", to: "/views/new", tone: "primary" }]}
    >
      <Section title="Saved views" note={q.data?.path ? <span className="font-mono">{q.data.path}</span> : undefined}>
        {saved.length ? (
          <DataTable id="views" rows={saved} columns={savedColumns} rowKey={(v) => v.id} rowTo={(v) => viewTo(v.id)} initialSort={{ key: "updated", desc: true }} />
        ) : (
          <Empty
            title="No saved views yet"
            body="A view is a page of panels you put together from anything MacBolt reads, each a table, a count, bars by day, a share or a short list. Start from a starter below, or make a new one."
            action={{ label: "Open the Running starter", kind: "nav", to: "/views/default-running", tone: "primary" }}
          />
        )}
      </Section>
      <Section title="Starter views" note="Ship with MacBolt. Your first change saves a copy.">
        {starters.length ? (
          <DataTable id="views:starters" rows={starters} columns={starterColumns} rowKey={(v) => v.id} rowTo={(v) => viewTo(v.id)} searchable={false} />
        ) : fetched.some((f) => f.isLoading) ? (
          <Loading what="Reading the starter views" />
        ) : (
          <Empty title="The starter views could not be read" body={fetched.find((f) => f.error)?.error?.message} />
        )}
      </Section>
    </Page>
  );
}
