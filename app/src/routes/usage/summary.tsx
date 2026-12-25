import { useNavigate } from "react-router-dom";
import { ActionButton, Bars, DataTable, Donut, Empty, FieldTable, Flow, Go, Lines, Mono, Page, Section, fmt, useCall, type Column, type FieldRow } from "@/components/bolt";
import {
  Body, DaysTable, ModelsTable, ProjectsTable, SessionsTable, chartRows, costText, dayShort, dollars, modelSeries, navAction,
  percent, pricesAction, rangeActions, rangeDays, rangeWords, rate, rebuildAction, to, tokens, useRange, type Range,
} from "./parts";
import type { PriceRow, RuntimeRow, Sum, Summary } from "./types";

interface PeriodRow {
  period: string;
  sum: Sum;
  link?: string;
}

const PERIOD_COLUMNS: Column<PeriodRow>[] = [
  { key: "period", header: "Period", value: (r) => r.period, cell: (r) => (r.link && r.sum.tokens ? <Go to={r.link}>{r.period}</Go> : r.period) },
  { key: "cost", header: "Est. cost", value: (r) => r.sum.cost, cell: (r) => costText(r.sum) || <span className="text-mute">No usage</span>, align: "right" },
  { key: "priced", header: "Priced", value: (r) => (r.sum.tokens ? r.sum.pricedShare : null), cell: (r) => (r.sum.tokens ? percent(r.sum.pricedShare) : null), align: "right" },
  { key: "tokens", header: "Tokens", value: (r) => r.sum.tokens, cell: (r) => tokens(r.sum.tokens), align: "right" },
  { key: "input", header: "Input", value: (r) => r.sum.input, cell: (r) => tokens(r.sum.input), align: "right" },
  { key: "output", header: "Output", value: (r) => r.sum.output, cell: (r) => tokens(r.sum.output), align: "right" },
  { key: "cacheWrite", header: "Cache write", value: (r) => r.sum.cacheWrite, cell: (r) => tokens(r.sum.cacheWrite), align: "right" },
  { key: "cacheRead", header: "Cache read", value: (r) => r.sum.cacheRead, cell: (r) => tokens(r.sum.cacheRead), align: "right" },
  { key: "sessions", header: "Sessions", value: (r) => r.sum.sessions, align: "right" },
];

/** One row per period, so costs can be compared down a column. */
function Periods({ d, range }: { d: Summary; range: Range }) {
  const rows: PeriodRow[] = [
    { period: "Today", sum: d.now.today, link: to.day(d.today) },
    { period: "Yesterday", sum: d.now.yesterday, link: to.day(d.now.yesterday.from) },
    { period: "This week", sum: d.now.week, link: to.home("7") },
    { period: "This month", sum: d.now.month, link: to.home("30") },
    { period: range === "all" ? "All time" : `Last ${range} days`, sum: d.totals, link: to.sessions(range) },
  ];
  return <DataTable rows={rows} columns={PERIOD_COLUMNS} rowKey={(r) => r.period} searchable={false} empty={{ title: "No usage yet" }} />;
}

/** Usage and costs: where the tokens went, by day, model, project and session. */
export function UsageSummary() {
  const range = useRange();
  const q = useCall<Summary>("usage.summary", { days: rangeDays(range) });
  return (
    <Page
      title="Usage and costs"
      sub="Where your Claude Code and Codex tokens went, and what they would cost at API prices."
      actions={[...rangeActions(range, to.home), navAction("All sessions", to.sessions(range)), rebuildAction]}
    >
      <Body q={q}>{(d) => <SummaryBody d={d} range={range} />}</Body>
    </Page>
  );
}

function SummaryBody({ d, range }: { d: Summary; range: Range }) {
  const navigate = useNavigate();
  const t = d.totals;
  const words = rangeWords(range);
  if (t.requests === 0) {
    return (
      <>
        <Periods d={d} range={range} />
        <Empty
          title={`No usage in ${words}`}
          body={`${d.index.files.toLocaleString()} transcripts were read and none holds a model request in this range.`}
          action={range === "all" ? rebuildAction : navAction("Show all time", to.home("all"))}
        />
        <Counting d={d} />
      </>
    );
  }

  const colors = modelSeries(d.series);
  const donut = d.series.map((s, i) => ({
    name: s.label,
    color: colors[i].color,
    value: s.id ? (d.byModel.find((m) => m.id === s.id)?.tokens ?? 0) : d.byModel.slice(d.series.length - 1).reduce((n, m) => n + m.tokens, 0),
  }));
  const projectBars = d.byProject.slice(0, 12).map((p) => ({ name: p.projectName, tokens: p.tokens, project: p.project }));
  const anyCost = d.byDay.some((x) => (x.cost ?? 0) > 0);
  const costRows = d.byDay.map((x) => ({ day: x.day, cost: x.cost }));
  const unpriced = d.byModel.filter((m) => !m.priced);

  return (
    <>
      <Periods d={d} range={range} />

      <Section title="Tokens by day" note="Stacked by model. Click a bar to open that day.">
        <Bars
          data={chartRows(d.byDay, "day", d.series.map((s) => s.key))}
          series={modelSeries(d.series)}
          format={tokens}
          formatX={dayShort}
          onPick={(row) => navigate(to.day(String(row.day)))}
        />
      </Section>

      <Section
        title="By model"
        note={unpriced.length ? `${unpriced.length} of ${d.byModel.length} models have no price in ${d.prices.source}` : `Your prices first, then the providers' published prices`}
        actions={unpriced.length ? [pricesAction("Open price files")] : undefined}
      >
        <div className="grid grid-cols-1 xl:grid-cols-[340px_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-hair xl:border-r xl:border-b-0">
            <Donut
              data={donut}
              format={tokens}
              onPick={(name) => {
                const id = d.series.find((s) => s.label === name)?.id;
                if (id) navigate(to.model(id));
              }}
            />
          </div>
          <div className="min-w-0">
            <ModelsTable rows={d.byModel} prices={d.prices} empty="No model was used in this range" />
          </div>
        </div>
      </Section>

      <Section title="By project" note="Click a bar or a row to open the project's usage.">
        <Bars
          data={projectBars}
          series={[{ key: "tokens", label: "Tokens" }]}
          xKey="name"
          horizontal
          height={Math.max(120, projectBars.length * 26 + 30)}
          format={tokens}
          onPick={(row) => {
            const link = to.project(row.project == null ? null : String(row.project));
            if (link) navigate(link);
          }}
        />
        <ProjectsTable rows={d.byProject} empty="No project was worked on in this range" />
      </Section>

      <Section title="Estimated cost by day" note={t.pricedShare < 1 ? `Covers ${percent(t.pricedShare)} of tokens. An estimate, not a bill.` : "API prices. An estimate, not a bill."}>
        {anyCost ? (
          <Lines data={costRows} series={[{ key: "cost", label: "Est. cost" }]} formatX={dayShort} format={dollars} />
        ) : (
          <Empty
            title="No cost can be estimated for this range"
            body={`None of the models used in ${words} has a price in ${d.prices.source}. Add a pricing block for a model there and its cost appears here.`}
            action={pricesAction("Open price files", null, true)}
          />
        )}
      </Section>

      <Section title="By day" note={`${t.activeDays} active days${t.busiestHour ? `, busiest at ${t.busiestHour}:00` : ""}`}>
        <DaysTable rows={d.byDay} empty="No day in this range has usage" />
      </Section>

      <Section title="Top sessions" note={`${Math.min(d.sessions.length, d.sessionCount)} of ${d.sessionCount.toLocaleString()} by tokens`} actions={[navAction("See all sessions", to.sessions(range))]}>
        <SessionsTable rows={d.sessions} empty="No session in this range" searchable={false} />
      </Section>

      <Section title="Busiest hours" note="Tokens by hour of the day, local time.">
        <Bars data={chartRows(d.byHour, "hour", d.series.map((s) => s.key))} series={modelSeries(d.series)} xKey="hour" format={tokens} formatX={(h) => `${h}:00`} height={180} />
      </Section>

      <Section title="By runtime">
        <RuntimeTable rows={d.byRuntime} range={range} />
      </Section>

      <Section title="Prices" note={d.prices.basis} actions={[pricesAction("Open price files")]}>
        <PriceTable d={d} />
      </Section>

      <Counting d={d} />
    </>
  );
}

function RuntimeTable({ rows, range }: { rows: RuntimeRow[]; range: Range }) {
  const columns: Column<RuntimeRow>[] = [
    { key: "runtime", header: "Runtime", value: (r) => r.label },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => <Go to={to.sessions(range, r.runtime)}>See its sessions</Go> },
    { key: "sessions", header: "Sessions", value: (r) => r.sessions, align: "right" },
    { key: "requests", header: "Requests", value: (r) => r.requests, cell: (r) => r.requests.toLocaleString(), align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.tokens, cell: (r) => tokens(r.tokens), align: "right" },
    { key: "cost", header: "Est. cost", value: (r) => r.cost, cell: (r) => costText(r), align: "right" },
    { key: "priced", header: "Priced", value: (r) => r.pricedShare, cell: (r) => percent(r.pricedShare), align: "right" },
    { key: "share", header: "Share", value: (r) => r.share, cell: (r) => percent(r.share), align: "right" },
    { key: "topModel", header: "Top model", value: (r) => r.topModel, cell: (r) => (r.topModel ? <Go to={to.model(r.topModel)}>{r.topModel}</Go> : null), mono: true },
    { key: "last", header: "Last used", value: (r) => r.last, cell: (r) => fmt.ago(r.last) },
  ];
  return <DataTable rows={rows} columns={columns} rowKey={(r) => r.runtime} rowTo={(r) => to.sessions(range, r.runtime)} searchable={false} empty={{ title: "No runtime was used in this range" }} />;
}

const price = (n: number | null | undefined) => (n === 0 ? "Free" : rate(n));

function PriceTable({ d }: { d: Summary }) {
  if (!d.prices.available) return <Empty title={d.prices.reason ?? "No price files were found"} body={d.prices.fix ?? undefined} />;
  const used = new Set(d.byModel.filter((m) => m.priceModel).map((m) => m.priceModel));
  const columns: Column<PriceRow>[] = [
    { key: "model", header: "Model", value: (p) => p.name },
    { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={p.published ? pricesAction("Use your own price") : pricesAction("Edit price", p.file)} /> },
    { key: "input", header: "Input / 1M", value: (p) => p.input, cell: (p) => price(p.input), align: "right" },
    { key: "output", header: "Output / 1M", value: (p) => p.output, cell: (p) => price(p.output), align: "right" },
    { key: "cacheRead", header: "Cache read / 1M", value: (p) => p.cacheRead, cell: (p) => price(p.cacheRead), align: "right" },
    { key: "long", header: "Costs more over", value: (p) => p.longOver ?? null, cell: (p) => (p.longOver ? tokens(p.longOver) : null), align: "right" },
    { key: "used", header: "Used here", value: (p) => (used.has(p.model) ? "Yes" : "No") },
    { key: "provider", header: "Provider", value: (p) => p.provider },
    { key: "verified", header: "Checked", value: (p) => p.verified },
    { key: "id", header: "Id", value: (p) => p.model, mono: true },
    { key: "source", header: "Source", value: (p) => p.source, mono: true },
  ];
  return (
    <>
      <DataTable rows={[...d.prices.rows].sort((a, b) => Number(used.has(b.model)) - Number(used.has(a.model)))} columns={columns} rowKey={(p) => `${p.file}:${p.model}`} rowTo={(p) => to.model(p.model)} empty={{ title: "The price files list no model with a price" }} />
      <p className="max-w-[90ch] px-4 py-1.5 text-xs text-mute">{d.prices.cacheWriteRule}</p>
    </>
  );
}

/** Where the numbers come from, step by step, with each source file. */
function Counting({ d }: { d: Summary }) {
  const i = d.index;
  const rows: FieldRow[] = [
    ...i.sources.map((s) => ({
      field: `${s.label} transcripts`,
      value: s.exists ? `${s.files.toLocaleString()} files` : "Folder not found",
      source: s.path,
    })),
    {
      field: "Usage index",
      value: `${i.requests.toLocaleString()} requests, ${fmt.bytes(i.bytes)}, built ${fmt.ago(i.builtAt)}`,
      source: i.path,
      action: rebuildAction,
    },
    { field: "This read", value: i.readNow ? `${i.readNow.toLocaleString()} changed files read in ${i.tookMs} ms` : `Nothing had changed (${i.tookMs} ms)` },
    { field: "Counted once", value: `${i.duplicates.toLocaleString()} requests found in more than one transcript` },
    {
      field: "Price files",
      value: d.prices.available ? `${d.prices.rows.length} priced models in ${d.prices.files.join(", ")}` : (d.prices.reason ?? "None found"),
      source: d.prices.source,
      action: pricesAction("Open price files"),
    },
    { field: "Cache writes", value: d.prices.cacheWriteRule },
    {
      field: "Workbench cost ledger",
      value: d.ledger.available
        ? `${d.ledger.events.toLocaleString()} recorded events, ${d.ledger.dispatches.toLocaleString()} dispatches, ${d.ledger.unrecorded.toLocaleString()} without an amount`
        : (d.ledger.reason ?? "No receipts recorded"),
      source: d.ledger.path,
    },
    ...d.ledger.rows.map((r) => ({
      field: `Ledger: ${r.chargedTo ?? r.class}`,
      value: `${r.value.toLocaleString()} ${r.unit} (${r.basis}, ${r.events} events)`,
      source: <Mono>{r.class}</Mono>,
    })),
  ];
  const priced = d.byModel.filter((m) => m.priced).length;
  return (
    <Section title="How this is counted" note="Every number above comes from these files.">
      <Flow
        height={110}
        nodes={[
          { id: "transcripts", label: "Transcripts", detail: `${i.files.toLocaleString()} files` },
          { id: "index", label: "Usage index", detail: `${i.requests.toLocaleString()} requests, each counted once`, tone: "go" },
          { id: "prices", label: "Price files", detail: `${priced} of ${d.byModel.length} models priced`, tone: priced < d.byModel.length ? "warn" : "go" },
          { id: "estimate", label: "Estimated cost", detail: d.totals.tokens ? `covers ${percent(d.totals.pricedShare)} of tokens` : "no usage in range", tone: "act" },
        ]}
        edges={[
          { from: "transcripts", to: "index" },
          { from: "index", to: "prices" },
          { from: "prices", to: "estimate" },
        ]}
      />
      <FieldTable rows={rows} />
    </Section>
  );
}
