import { useNavigate, useSearchParams } from "react-router-dom";
import { ActionButton, Bars, DataTable, Donut, Empty, FieldTable, Flow, Go, Mono, Page, Section, Tag, fmt, useCall, useRunAction, type ActionDef, type Column, type FieldRow, type TabDef } from "@/components/bolt";
import {
  Body, Count, DaysTable, HoursTable, ModelsTable, NoPrice, ProjectsTable, SessionsTable, SourceLink, chartRows, costText, dayShort, dollars, modelSeries, modelsChips, modelsEmpty, navAction,
  openFileAction, percent, pickModels, plural, pricesAction, rangeActions, rangeDays, rangeWords, rate, rebuildAction, to, tokens, unit, useModelsPick, useRange, useTab, type ModelsPick, type Range, type Tab,
} from "./parts";
import type { Budget, LedgerRow, ModelRow, PriceRow, RuntimeRow, Sum, Summary } from "./types";

/** The tabs every usage screen shows, each carrying the range. The lists are screens of their own. */
export function usageTabs(range: Range): TabDef[] {
  return [
    { to: to.home(range), label: "Overview" },
    { to: to.tab("days", range), label: "Days" },
    { to: to.tab("models", range), label: "Models" },
    { to: to.tab("projects", range), label: "Projects" },
    { to: to.sessions({ range }), label: "Sessions" },
    { to: to.requests({ range }), label: "Requests" },
    { to: to.tab("prices", range), label: "Prices" },
    { to: to.tab("counting", range), label: "How counted" },
  ];
}

/** One thin line: how much of this month's budget is spent. Amber from 80 per cent, red once over. */
export function BudgetLine({ budget }: { budget: Budget | null | undefined }) {
  if (!budget) return null;
  const pct = Math.round(budget.share * 100);
  const bar = budget.share >= 1 ? "bg-stop" : budget.share >= 0.8 ? "bg-warn" : "bg-act";
  return (
    <div className="border-b border-hair px-4 py-2 text-sm" role="group" aria-label="Monthly budget">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className={budget.share >= 1 ? "font-semibold text-stop" : budget.share >= 0.8 ? "font-semibold text-warn" : undefined}>
          <Go to={to.sessions({ from: budget.from, to: budget.to })}>
            {dollars(budget.spentThisMonthUsd)} of {dollars(budget.monthlyUsd)} this month ({percent(budget.share)})
          </Go>
        </span>
        <span className="text-xs text-mute">
          {budget.share >= 1 ? "Over budget. " : ""}
          {budget.unpricedTokens > 0 ? `${tokens(budget.unpricedTokens)} tokens have no price and are not counted. ` : ""}
          <Go to="/settings">Change the budget</Go>
        </span>
      </div>
      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-tint" role="progressbar" aria-label="Spent of budget" aria-valuenow={Math.min(100, pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-1 rounded-full ${bar}`} style={{ width: `${Math.min(100, Math.max(0, budget.share * 100))}%` }} />
      </div>
    </div>
  );
}

interface PeriodRow {
  period: string;
  sum: Sum;
  /** The record for the period: a day screen, or the sessions of exactly those days. */
  link?: string;
  /** The requests of exactly those days. */
  requests?: string;
  action: string;
}

/** One row per period, so costs can be compared down a column. Each links to exactly the days it describes. */
function Periods({ d, range }: { d: Summary; range: Range }) {
  const rows: PeriodRow[] = [
    { period: "Today", sum: d.now.today, link: to.day(d.today), requests: to.requests({ day: d.today }), action: "Open day" },
    { period: "Yesterday", sum: d.now.yesterday, link: to.day(d.now.yesterday.from), requests: to.requests({ day: d.now.yesterday.from }), action: "Open day" },
    { period: "This week", sum: d.now.week, link: to.sessions({ from: d.now.week.from, to: d.now.week.to }), requests: to.requests({ from: d.now.week.from, to: d.now.week.to }), action: "See sessions" },
    { period: "This month", sum: d.now.month, link: to.sessions({ from: d.now.month.from, to: d.now.month.to }), requests: to.requests({ from: d.now.month.from, to: d.now.month.to }), action: "See sessions" },
    { period: range === "all" ? "All time" : `Last ${range} days`, sum: d.totals, link: to.sessions({ range }), requests: to.requests({ range }), action: "See sessions" },
  ];
  const has = (r: PeriodRow) => r.sum.tokens > 0;
  const columns: Column<PeriodRow>[] = [
    { key: "period", header: "Period", value: (r) => r.period },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => (has(r) && r.link ? <ActionButton action={navAction(r.action, r.link)} /> : null) },
    { key: "cost", header: "Est. cost", value: (r) => r.sum.cost, cell: (r) => (has(r) ? r.sum.cost == null ? <NoPrice model={r.sum.topModel} range={range} /> : costText(r.sum) : <span className="text-mute">No usage</span>), align: "right" },
    { key: "priced", header: "Priced", value: (r) => (has(r) ? r.sum.pricedShare : null), cell: (r) => (has(r) ? percent(r.sum.pricedShare) : null), align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.sum.tokens, cell: (r) => tokens(r.sum.tokens), align: "right" },
    { key: "input", header: "Input", value: (r) => r.sum.input, cell: (r) => tokens(r.sum.input), align: "right" },
    { key: "output", header: "Output", value: (r) => r.sum.output, cell: (r) => tokens(r.sum.output), align: "right" },
    { key: "cacheWrite", header: "Cache write", value: (r) => r.sum.cacheWrite, cell: (r) => tokens(r.sum.cacheWrite), align: "right" },
    { key: "cacheRead", header: "Cache read", value: (r) => r.sum.cacheRead, cell: (r) => tokens(r.sum.cacheRead), align: "right" },
    { key: "requests", header: "Requests", value: (r) => r.sum.requests, cell: (r) => <Count n={r.sum.requests} link={has(r) ? r.requests : undefined} label={`${unit(r.sum.requests, "request")} ${r.period.toLowerCase()}`} />, align: "right" },
    { key: "sessions", header: "Sessions", value: (r) => r.sum.sessions, cell: (r) => <Count n={r.sum.sessions} link={has(r) ? r.link : undefined} label={`${unit(r.sum.sessions, "session")} ${r.period.toLowerCase()}`} />, align: "right" },
  ];
  return <DataTable id="usage.periods" rows={rows} columns={columns} rowKey={(r) => r.period} rowTo={(r) => (has(r) ? r.link : undefined)} searchable={false} empty={{ title: "No usage yet" }} />;
}

/** Usage and costs: where the tokens went, by day, model, project and session. */
export function UsageSummary() {
  const range = useRange();
  const tab = useTab();
  const q = useCall<Summary>("usage.summary", { days: rangeDays(range) });
  return (
    <Page
      title="Usage and costs"
      sub="Where your Claude Code and Codex tokens went, and what they would cost at API prices."
      tabs={usageTabs(range)}
      actions={[...rangeActions(range, (r) => to.home(r, tab)), rebuildAction]}
    >
      <Body q={q}>{(d) => <SummaryBody d={d} range={range} tab={tab} />}</Body>
    </Page>
  );
}

function SummaryBody({ d, range, tab }: { d: Summary; range: Range; tab: Tab }) {
  const t = d.totals;
  const words = rangeWords(range);
  if (tab === "prices") return <PricesTab d={d} range={range} />;
  if (tab === "counting") return <Counting d={d} range={range} />;
  if (t.requests === 0) {
    return (
      <>
        <BudgetLine budget={d.budget} />
        <Periods d={d} range={range} />
        <Empty
          title={`No usage in ${words}`}
          body={
            <>
              <Go to={to.files()}>{d.index.files.toLocaleString()} transcripts</Go> were read and none holds a model request in this range.
            </>
          }
          action={range === "all" ? rebuildAction : navAction("Show all time", to.home("all"))}
        />
      </>
    );
  }
  if (tab === "days") return <DaysTab d={d} range={range} />;
  if (tab === "models") return <ModelsTab d={d} range={range} />;
  if (tab === "projects") return <ProjectsTab d={d} range={range} />;
  return <Overview d={d} range={range} />;
}

function Overview({ d, range }: { d: Summary; range: Range }) {
  const navigate = useNavigate();
  const t = d.totals;
  const scope = { range };
  // A priced free model costs 0, not null: that is a price, and the chart says so instead of "no price".
  const anyCost = d.byDay.some((x) => x.tokens > 0 && x.cost != null);
  const allFree = anyCost && d.byDay.every((x) => !x.cost);
  const busiest = t.busiestHour;
  return (
    <>
      <BudgetLine budget={d.budget} />
      <Periods d={d} range={range} />

      <Section
        title="Tokens by day"
        note={
          <>
            Stacked by model. Click a bar to open that day; the <Go to={to.tab("days", range)}>Days</Go> tab lists them.
          </>
        }
      >
        <Bars
          data={chartRows(d.byDay, "day", d.series.map((s) => s.key))}
          series={modelSeries(d.series)}
          format={tokens}
          formatX={dayShort}
          onPick={(row) => navigate(to.day(String(row.day)))}
        />
      </Section>

      <Section
        title="Estimated cost by day"
        note={
          <>
            {t.pricedShare < 1 ? `Covers ${percent(t.pricedShare)} of tokens. ` : "API prices. "}An estimate, not a bill. Click a bar to open that day.
          </>
        }
      >
        {allFree ? (
          <Empty title="Every priced model used in this range is free" body={`Their prices in ${d.prices.source} mark them free, so the estimated cost is $0.`} action={pricesAction(d.prices, "Open price files", null, true)} />
        ) : anyCost ? (
          <Bars data={d.byDay.map((x) => ({ day: x.day, cost: x.cost }))} series={[{ key: "cost", label: "Est. cost" }]} format={dollars} formatX={dayShort} height={180} onPick={(row) => navigate(to.day(String(row.day)))} />
        ) : (
          <Empty
            title="No cost can be estimated for this range"
            body={`None of the models used in ${rangeWords(range)} has a price in ${d.prices.source}. Add a pricing block for a model there and its cost appears here.`}
            action={pricesAction(d.prices, "Open price files", null, true)}
          />
        )}
      </Section>

      <Section title="By runtime">
        <RuntimeTable rows={d.byRuntime} range={range} />
      </Section>

      <Section
        title="Busiest hours"
        note={
          <>
            Tokens by hour of the day, local time{busiest ? <>; busiest at <Go to={to.sessions({ ...scope, hour: busiest })}>{busiest}:00</Go></> : null}. Click a bar for the sessions in that hour.
          </>
        }
      >
        <Bars
          data={chartRows(d.byHour, "hour", d.series.map((s) => s.key))}
          series={modelSeries(d.series)}
          xKey="hour"
          format={tokens}
          formatX={(h) => `${h}:00`}
          height={180}
          onPick={(row) => navigate(to.sessions({ ...scope, hour: String(row.hour) }))}
        />
        <HoursTable rows={d.byHour} scope={scope} empty="No hour in this range has usage" />
      </Section>

      <Section title="Top sessions" note={`${Math.min(d.sessions.length, d.sessionCount)} of ${d.sessionCount.toLocaleString()} by tokens`} actions={[navAction("See all sessions", to.sessions(scope))]}>
        <SessionsTable rows={d.sessions} empty="No session in this range" searchable={false} scope={scope} />
      </Section>
    </>
  );
}

function DaysTab({ d, range }: { d: Summary; range: Range }) {
  const t = d.totals;
  return (
    <Section title="By day" note={`${t.activeDays} active days in ${rangeWords(range)}`}>
      <DaysTable rows={d.byDay} empty="No day in this range has usage" scope={{ range }} />
    </Section>
  );
}

function ModelsTab({ d, range }: { d: Summary; range: Range }) {
  const navigate = useNavigate();
  const pick = useModelsPick();
  const colors = modelSeries(d.series);
  const own = new Set(d.series.map((s) => s.id).filter(Boolean));
  const donut = d.series.map((s, i) => ({
    name: s.label,
    color: colors[i].color,
    value: s.id ? (d.byModel.find((m) => m.id === s.id)?.tokens ?? 0) : d.byModel.filter((m) => !own.has(m.id)).reduce((n, m) => n + m.tokens, 0),
  }));
  const unpriced = d.byModel.filter((m) => !m.priced);
  const rows = pickModels(d.byModel, pick, own);
  const chips = modelsChips(d.byModel, own, pick, (p: ModelsPick) => to.tab("models", range, { models: p === "all" ? undefined : p }));
  return (
    <Section
      title="By model"
      note={
        unpriced.length ? (
          <>
            <Go to={to.tab("models", range, { models: "unpriced" })}>
              {unpriced.length} of {d.byModel.length} models
            </Go>{" "}
            have no price in <SourceLink path={d.prices.source} folder />
          </>
        ) : (
          "Your prices first, then the providers' published prices"
        )
      }
      actions={chips}
    >
      <div className="grid grid-cols-1 xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="min-w-0 border-b border-hair xl:border-r xl:border-b-0">
          <Donut
            data={donut}
            format={tokens}
            onPick={(name) => {
              const s = d.series.find((x) => x.label === name);
              if (s?.id) navigate(to.model(s.id));
              else if (s) navigate(to.tab("models", range, { models: "other" }));
            }}
          />
        </div>
        <div className="min-w-0">
          <ModelsTable rows={rows} prices={d.prices} empty={modelsEmpty(pick, "No model was used in this range")} scope={{ range }} />
        </div>
      </div>
    </Section>
  );
}

function ProjectsTab({ d, range }: { d: Summary; range: Range }) {
  const navigate = useNavigate();
  const scope = { range };
  const projectBars = d.byProject.slice(0, 12).map((p) => ({ name: p.projectName, tokens: p.tokens, project: p.project }));
  return (
    <Section title="By project" note="Click a bar or a row to open the project's usage. Requests with no folder recorded open as a list of their sessions.">
      <Bars
        data={projectBars}
        series={[{ key: "tokens", label: "Tokens" }]}
        xKey="name"
        horizontal
        height={Math.max(120, projectBars.length * 26 + 30)}
        format={tokens}
        onPick={(row) => navigate(to.project(row.project == null ? null : String(row.project)) ?? to.sessions({ ...scope, project: "" }))}
      />
      <ProjectsTable rows={d.byProject} empty="No project was worked on in this range" scope={scope} />
    </Section>
  );
}

function RuntimeTable({ rows, range }: { rows: RuntimeRow[]; range: Range }) {
  const link = (r: RuntimeRow) => to.sessions({ range, runtime: r.runtime });
  const columns: Column<RuntimeRow>[] = [
    { key: "runtime", header: "Runtime", value: (r) => r.label },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={navAction("See sessions", link(r))} /> },
    { key: "sessions", header: "Sessions", value: (r) => r.sessions, cell: (r) => <Count n={r.sessions} link={link(r)} label={`${unit(r.sessions, "session")} for ${r.label}`} />, align: "right" },
    { key: "requests", header: "Requests", value: (r) => r.requests, cell: (r) => <Count n={r.requests} link={to.requests({ range, runtime: r.runtime })} label={`${unit(r.requests, "request")} for ${r.label}`} />, align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.tokens, cell: (r) => tokens(r.tokens), align: "right" },
    { key: "cost", header: "Est. cost", value: (r) => r.cost, cell: (r) => (r.cost == null && r.tokens > 0 ? <NoPrice model={r.topModel} range={range} /> : costText(r)), align: "right" },
    { key: "priced", header: "Priced", value: (r) => r.pricedShare, cell: (r) => percent(r.pricedShare), align: "right" },
    { key: "share", header: "Share", value: (r) => r.share, cell: (r) => percent(r.share), align: "right" },
    { key: "topModel", header: "Top model", value: (r) => r.topModel, cell: (r) => (r.topModel ? <Go to={to.model(r.topModel)}>{r.topModel}</Go> : null), mono: true },
    { key: "last", header: "Last used", value: (r) => r.last, cell: (r) => fmt.ago(r.last) },
  ];
  return <DataTable id="usage.runtimes" rows={rows} columns={columns} rowKey={(r) => r.runtime} rowTo={link} searchable={false} empty={{ title: "No runtime was used in this range" }} />;
}

const price = (n: number | null | undefined) => (n === 0 ? "Free" : rate(n));

/** The price table, with the model the address names marked or, when it has no price, explained at the top. */
function PricesTab({ d, range }: { d: Summary; range: Range }) {
  const [params] = useSearchParams();
  const asked = params.get("model") ?? "";
  const askedRow = asked ? d.byModel.find((m) => m.id === asked) : undefined;
  const mark = askedRow?.priceModel ?? (asked && d.prices.rows.some((p) => p.model === asked) ? asked : undefined);
  // The usage rows each price covers: a price matches by exact id, alias or dated name, so one price can cover several.
  const usedBy = new Map<string, ModelRow[]>();
  for (const m of d.byModel) if (m.priceModel) usedBy.set(m.priceModel, [...(usedBy.get(m.priceModel) ?? []), m]);
  const columns: Column<PriceRow>[] = [
    { key: "model", header: "Model", value: (p) => p.name },
    { key: "suggested", header: "Suggested", plain: true, cell: (p) => <ActionButton action={p.published ? pricesAction(d.prices, "Use your own price") : pricesAction(d.prices, "Edit price", p.file)} /> },
    { key: "input", header: "Input / 1M", value: (p) => p.input, cell: (p) => price(p.input), align: "right" },
    { key: "output", header: "Output / 1M", value: (p) => p.output, cell: (p) => price(p.output), align: "right" },
    { key: "cacheRead", header: "Cache read / 1M", value: (p) => p.cacheRead, cell: (p) => price(p.cacheRead), align: "right" },
    { key: "long", header: "Costs more over", value: (p) => p.longOver ?? null, cell: (p) => (p.longOver ? tokens(p.longOver) : null), align: "right" },
    {
      key: "used",
      header: "Used here",
      value: (p) => (usedBy.has(p.model) ? "Yes" : "No"),
      cell: (p) => {
        const rows = usedBy.get(p.model);
        if (!rows) return "No";
        return (
          <span className="inline-flex flex-wrap gap-x-2">
            {rows.map((m) => (
              <Go key={m.id} to={to.model(m.id)}>
                {m.id === p.model ? "Yes" : m.id}
              </Go>
            ))}
          </span>
        );
      },
    },
    { key: "provider", header: "Provider", value: (p) => p.provider },
    { key: "published", header: "From", value: (p) => (p.published ? "Published list" : "Your file") },
    { key: "verified", header: "Checked", value: (p) => p.verified },
    { key: "id", header: "Id", value: (p) => p.model, mono: true },
    { key: "source", header: "Source", value: (p) => p.source, cell: (p) => <SourceLink path={p.source} />, mono: true },
  ];
  const sorted = [...d.prices.rows].sort((a, b) => Number(b.model === mark) - Number(a.model === mark) || Number(usedBy.has(b.model)) - Number(usedBy.has(a.model)));
  const lead: FieldRow[] =
    asked && !mark
      ? [
          { field: "Model", value: <Mono>{asked}</Mono>, source: askedRow ? <Go to={to.model(asked)}>{askedRow.requests.toLocaleString()} requests in {rangeWords(range)}</Go> : "not used in this range" },
          { field: "Price", value: <Tag tone="warn">No price</Tag>, source: <SourceLink path={d.prices.source} folder />, action: pricesAction(d.prices, "Add price", d.prices.files.length === 1 ? d.prices.files[0] : null, true) },
          { field: "Why", value: `No price file lists a model with the id ${asked}, so its cost is not estimated.`, source: "usage.summary" },
          { field: "Fix", value: `Add a pricing block with model_id ${asked} to a <provider>.json file in ${d.prices.source}, then rebuild.` },
        ]
      : [];
  return (
    <>
      {lead.length ? (
        <Section title="Asked for">
          <FieldTable rows={lead} />
        </Section>
      ) : null}
      <Section title="Prices" note={d.prices.basis} actions={[pricesAction(d.prices, "Open price files")]}>
        <DataTable
          id="usage.prices"
          rows={sorted}
          columns={columns}
          rowKey={(p) => `${p.file}:${p.model}`}
          // A price row's record is the usage of the models it covers; a price nobody used has none.
          rowTo={(p) => {
            const rows = usedBy.get(p.model);
            return rows?.length ? to.model(rows[0].id) : undefined;
          }}
          tone={(p) => (p.model === mark ? "act" : undefined)}
          empty={{ title: "The price files list no model with a price" }}
        />
        <p className="max-w-[90ch] px-4 py-1.5 text-xs text-mute">{d.prices.cacheWriteRule}</p>
        <p className="max-w-[90ch] px-4 pb-1.5 text-xs text-mute">
          A published list price is replaced by a pricing block with the same model_id in a &lt;provider&gt;.json file in <SourceLink path={d.prices.source} folder />.
        </p>
      </Section>
    </>
  );
}

/** The ledger lines the address narrows to: `?class=` and `?chargedTo=`, sent by a row of the usage.ledger dataset. */
export function narrowLedger(rows: LedgerRow[], cls: string | null, chargedTo: string | null): LedgerRow[] {
  return rows.filter((r) => (!cls || r.class === cls) && (!chargedTo || r.chargedTo === chargedTo));
}

function LedgerTable({ rows: all }: { rows: LedgerRow[] }) {
  const [params] = useSearchParams();
  const cls = params.get("class");
  const chargedTo = params.get("chargedTo");
  const rows = narrowLedger(all, cls, chargedTo);
  const wide = new URLSearchParams(params);
  wide.delete("class");
  wide.delete("chargedTo");
  const columns: Column<LedgerRow>[] = [
    { key: "class", header: "Class", value: (r) => r.class },
    { key: "chargedTo", header: "Charged to", value: (r) => r.chargedTo ?? "", mono: true },
    { key: "basis", header: "Basis", value: (r) => r.basis },
    { key: "resource", header: "Resource", value: (r) => r.resource },
    { key: "value", header: "Value", value: (r) => r.value, cell: (r) => r.value.toLocaleString(), align: "right" },
    { key: "unit", header: "Unit", value: (r) => r.unit },
    { key: "events", header: "Events", value: (r) => r.events, align: "right" },
  ];
  const table = <DataTable id="usage.ledger" rows={rows} columns={columns} rowKey={(r) => [r.class, r.chargedTo ?? "", r.basis, r.resource, r.unit].join("|")} searchable={false} empty={{ title: cls || chargedTo ? "No ledger line matches" : "No ledger line has a recorded amount" }} />;
  if (!cls && !chargedTo) return table;
  return (
    <>
      <p className="px-4 py-1.5 text-xs text-mute">
        {`${rows.length} of ${all.length} lines · only `}
        {[cls ? `class ${cls}` : null, chargedTo ? `charged to ${chargedTo}` : null].filter(Boolean).join(", ")}
        {" · "}
        <Go to={`/usage?${wide.toString()}`}>show every line</Go>
      </p>
      {table}
    </>
  );
}

/** Where the numbers come from, step by step, with each source file. One fact per row; every count leads to its rows. */
function Counting({ d, range }: { d: Summary; range: Range }) {
  const navigate = useNavigate();
  const run = useRunAction();
  const i = d.index;
  const published = d.prices.rows.filter((p) => p.published).length;
  const rows: FieldRow[] = [
    ...i.sources.map((s) => ({
      field: `${s.label} transcripts`,
      value: s.exists ? <Go to={to.files({ runtime: s.runtime })}>{s.files.toLocaleString()} files</Go> : "Folder not found",
      source: <SourceLink path={s.path} folder missing={!s.exists} />,
    })),
    { field: "Usage index", value: <Go to={to.requests({ range: "all" })}>{plural(i.requests, "request")}</Go>, source: <SourceLink path={i.path} />, action: rebuildAction },
    { field: "Index size", value: fmt.bytes(i.bytes), source: <SourceLink path={i.path} /> },
    { field: "Index built", value: fmt.ago(i.builtAt), source: i.builtAt },
    // Each file remembers the refresh that read it, so this list holds exactly these files whichever call read them.
    { field: "Read at the last refresh", value: i.readLast ? <Go to={to.files({ changed: true })}>{plural(i.readLast, "file")}</Go> : "No file", source: i.builtAt },
    { field: "Read by this call", value: i.readNow ? plural(i.readNow, "file") : "Nothing had changed", source: `${i.tookMs} ms` },
    { field: "Counted once", value: i.duplicates ? <Go to={to.files({ duplicates: true })}>{plural(i.duplicates, "request")}</Go> : "0 requests", source: "found in more than one transcript; see each file's Duplicates" },
    ...(d.prices.files.length
      ? d.prices.files.map((file) => ({
          field: "Price file",
          key: `price-file-${file}`,
          value: <SourceLink path={`${d.prices.source}/${file}`}>{file}</SourceLink>,
          source: <SourceLink path={d.prices.source} folder missing={d.prices.dirExists === false} />,
          action: pricesAction(d.prices, "Edit price file", file),
        }))
      : [{ field: "Price files", value: `None in ${d.prices.source}`, source: <SourceLink path={d.prices.source} folder missing={d.prices.dirExists === false} />, action: pricesAction(d.prices, "Open price files") }]),
    { field: "Priced models", value: <Go to={to.tab("prices", range)}>{d.prices.rows.length.toLocaleString()}</Go>, source: `${published.toLocaleString()} from the providers' published lists` },
    { field: "Cache writes", value: d.prices.cacheWriteRule, source: "usage.summary" },
    {
      field: "Workbench cost ledger",
      value: d.ledger.available ? `${plural(d.ledger.events, "event")} in the ledger` : (d.ledger.reason ?? "No receipts recorded"),
      source: <SourceLink path={d.ledger.path} folder missing={!d.ledger.available} />,
    },
    ...(d.ledger.problems ?? []).map((p) => ({ field: "Not read", key: `ledger-problem-${p.file}`, value: <Tag tone="warn">{`${p.file} ${p.reason}`}</Tag>, source: <SourceLink path={p.path} /> })),
    ...(d.ledger.available
      ? [
          { field: "With an amount", key: "ledger-recorded", value: (d.ledger.recorded ?? 0).toLocaleString(), source: "events counted into the ledger lines below" },
          { field: "Dispatches", value: d.ledger.dispatches.toLocaleString(), source: <SourceLink path={`${d.ledger.path}/dispatches.json`} /> },
          { field: "Without an amount", value: d.ledger.unrecorded.toLocaleString(), source: "events whose amount was not recorded; never valued as zero" },
          { field: "Counted once", key: "ledger-dups", value: d.ledger.duplicates.toLocaleString(), source: "repeated event ids and requests" },
          { field: "Invalid", key: "ledger-invalid", value: d.ledger.invalid.toLocaleString(), source: "lines that are not JSON or lack an id, basis, resource or amount" },
        ]
      : d.ledger.fix
        ? [{ field: "Fix", key: "ledger-fix", value: d.ledger.fix }]
        : []),
  ];
  const priced = d.byModel.filter((m) => m.priced).length;
  return (
    <>
      <Section title="How this is counted" note="Every number on these screens comes from these files. Click a step to open it.">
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
          onPick={(id) => {
            if (id === "transcripts") navigate(to.files());
            else if (id === "index") void run(openFileAction("Open the usage index", i.path));
            else if (id === "prices") navigate(to.tab("prices", range));
            else navigate(to.tab("models", range));
          }}
        />
        <FieldTable rows={rows} />
      </Section>
      {d.ledger.available ? (
        <Section title="Ledger lines" note="Totals per class, basis, resource and unit, as the Workbench reconciles them. Charged to is a repository, not a folder.">
          <LedgerTable rows={d.ledger.rows} />
        </Section>
      ) : null}
    </>
  );
}
