import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ActionButton, Bars, DataTable, Donut, Empty, FieldTable, Go, Mono, Page, Section, Tag, fmt, useCall, type ActionDef, type Column, type FieldRow } from "@/components/bolt";
import {
  Body, CostValue, DaysTable, HoursTable, KIND_SERIES, ModelsTable, NoPrice, ProjectsTable, SessionsTable, SourceLink, chartRows, dayLong, dayShort, dollars, filterArgs, filterWords,
  isNarrowed, modelSeries, unpricedTo, modelsChips, modelsEmpty, navAction, openFileAction, percent, pickModels, plural, pricesAction, rangeActions, rate, rebuildAction, runtimeLabel, sessionName, spanWords, to, tokens,
  useListFilter, useModelsPick, type ListFilter, type ModelsPick, type Range,
} from "./parts";
import { usageTabs } from "./summary";
import type { DayReport, FileRow, FilesReport, ModelReport, Prices, ProjectReport, Report, RequestRow, RequestsReport, SessionsReport, Totals } from "./types";

const HOME = [{ to: "/usage", label: "Usage and costs" }];

/**
 * The rows every detail screen starts with: what was used and what it is estimated to cost. `scope` is the
 * filter that picks exactly these requests, so every count leads to the rows it sums.
 */
function totalRows(t: Totals, d: Pick<Report, "prices" | "index">, scope: ListFilter): FieldRow[] {
  const from = <Go to={to.requests(scope)}>{plural(t.requests, "request")}</Go>;
  return [
    ...costRows(t, d.prices, scope),
    { field: "Tokens", value: t.tokens.toLocaleString(), source: <SourceLink path={d.index.path} /> },
    { field: "Input", value: t.input.toLocaleString(), source: from },
    { field: "Output", value: t.output.toLocaleString(), source: from },
    { field: "Cache write", value: t.cacheWrite.toLocaleString(), source: from },
    { field: "Cache read", value: t.cacheRead.toLocaleString(), source: from },
    { field: "Requests", value: <Go to={to.requests(scope)}>{t.requests.toLocaleString()}</Go>, source: <SourceLink path={d.index.path} /> },
    { field: "Sessions", value: <Go to={to.sessions(scope)}>{t.sessions.toLocaleString()}</Go>, source: <SourceLink path={d.index.path} /> },
    { field: "Active time", value: t.activeSeconds ? fmt.duration(t.activeSeconds) : "Under a minute", source: "gaps of five minutes or less between a session's requests" },
    { field: "By sub-agents", value: t.tokens && t.agentTokens ? <Go to={to.requests({ ...scope, agent: true })}>{percent(t.agentTokens / t.tokens)} of tokens</Go> : "None", source: "requests in sub-agent transcripts" },
    { field: "First request", value: t.first ? fmt.dateTime(t.first) : "None", source: from },
    { field: "Last request", value: t.last ? fmt.dateTime(t.last) : "None", source: from },
  ];
}

/** The estimated cost and, as its own row, how much of the tokens a price was found for. */
function costRows(t: Pick<Totals, "tokens" | "cost" | "pricedShare" | "topModel">, prices: Prices, scope: ListFilter): FieldRow[] {
  const folder = <SourceLink path={prices.source} folder missing={prices.dirExists === false} />;
  const unpriced = unpricedTo(scope);
  const share = `${percent(t.pricedShare)} of tokens`;
  return [
    { field: "Estimated cost", value: <CostValue sum={t} range={scope.range} />, source: folder, action: t.tokens > 0 && t.pricedShare < 1 ? pricesAction(prices, "Add missing prices") : undefined },
    ...(t.tokens > 0 ? [{ field: "Priced", value: t.pricedShare < 1 ? (unpriced ? <Go to={unpriced}>{share}</Go> : share) : "Every token", source: "tokens of a model with a price" }] : []),
  ];
}

/** One day: its hours, sessions, models and projects. */
export function UsageDay() {
  const { day = "" } = useParams();
  const q = useCall<DayReport>("usage.day", { day });
  const s = q.data?.scope;
  const actions: ActionDef[] = [
    { label: "Previous day", kind: "nav", to: s?.previous ? to.day(s.previous) : undefined, disabled: !s?.previous, reason: "No earlier day has usage" },
    { label: "Next day", kind: "nav", to: s?.next ? to.day(s.next) : undefined, disabled: !s?.next, reason: "No later day has usage" },
  ];
  return (
    <Page title={s ? dayLong(s.day) : dayLong(day)} sub={s?.isToday ? "Today so far." : "What was used on this day."} crumbs={HOME} actions={actions}>
      <Body q={q}>{(d) => <DayBody d={d} />}</Body>
    </Page>
  );
}

function DayBody({ d }: { d: DayReport }) {
  const navigate = useNavigate();
  const t = d.totals;
  const scope: ListFilter = { day: d.scope.day };
  if (t.requests === 0) {
    return (
      <Empty
        title={`No usage on ${dayLong(d.scope.day)}`}
        body="No transcript holds a model request from this day."
        action={d.scope.previous ? navAction("Open the last day with usage", to.day(d.scope.previous)) : navAction("Back to usage", "/usage")}
      />
    );
  }
  const topProjectLink = to.project(t.topProject);
  const rows: FieldRow[] = [
    ...totalRows(t, d, scope),
    { field: "Top project", value: topProjectLink && t.topProjectName ? <Go to={topProjectLink}>{t.topProjectName}</Go> : (t.topProjectName ?? "None"), source: "usage.day" },
    { field: "Top model", value: t.topModel ? <Go to={to.model(t.topModel)}>{t.topModel}</Go> : "None", source: "usage.day" },
    { field: "Busiest hour", value: t.busiestHour ? <Go to={to.sessions({ ...scope, hour: t.busiestHour })}>{t.busiestHour}:00</Go> : "None", source: "usage.day" },
  ];
  return (
    <>
      <Section title="This day">
        <FieldTable rows={rows} />
      </Section>
      <Section title="Tokens by hour" note="Local time, stacked by model. Click a bar for the sessions in that hour.">
        <Bars
          data={chartRows(d.byHour, "hour", d.series.map((x) => x.key))}
          series={modelSeries(d.series)}
          xKey="hour"
          format={tokens}
          formatX={(h) => `${h}:00`}
          onPick={(row) => navigate(to.sessions({ ...scope, hour: String(row.hour) }))}
        />
        <HoursTable rows={d.byHour} scope={scope} empty="No hour of this day has usage" />
      </Section>
      <Section title="Sessions" note={`${d.sessionCount} on this day, most tokens first`} actions={[navAction("See requests", to.requests(scope))]}>
        <SessionsTable rows={d.sessions} empty="No session on this day" scope={scope} />
      </Section>
      <Section title="By model">
        <ModelsTable rows={d.byModel} prices={d.prices} empty="No model was used on this day" scope={scope} />
      </Section>
      <Section title="By project" note="Click a bar or a row to open the project's usage.">
        <Bars
          data={d.byProject.slice(0, 12).map((p) => ({ name: p.projectName, tokens: p.tokens, project: p.project }))}
          series={[{ key: "tokens", label: "Tokens" }]}
          xKey="name"
          horizontal
          height={Math.max(100, Math.min(12, d.byProject.length) * 26 + 30)}
          format={tokens}
          onPick={(row) => navigate(to.project(row.project == null ? null : String(row.project)) ?? to.sessions({ ...scope, project: "" }))}
        />
        <ProjectsTable rows={d.byProject} empty="No project was worked on this day" scope={scope} />
      </Section>
    </>
  );
}

/** One model: its price, where it was used and when. */
export function UsageModel() {
  const { id: raw } = useParams();
  const id = fmt.dec(raw);
  const q = useCall<ModelReport>("usage.model", { id });
  const s = q.data?.scope;
  const prices = q.data?.prices;
  return (
    <Page
      title={s?.name ?? id}
      sub="Every request this model answered, by day, project and session."
      crumbs={HOME}
      actions={s && prices ? (!s.priced ? [pricesAction(prices, "Add price", null, true)] : s.priceFile ? [pricesAction(prices, "Edit price", s.priceFile)] : undefined) : undefined}
    >
      <Body q={q}>{(d) => <ModelBody d={d} />}</Body>
    </Page>
  );
}

function ModelBody({ d }: { d: ModelReport }) {
  const navigate = useNavigate();
  const s = d.scope;
  const t = d.totals;
  const scope: ListFilter = { range: "all", model: s.id };
  const source = s.priceSource ?? (s.priceFile ? `${d.prices.source}/${s.priceFile}` : d.prices.source);
  const priceRows: FieldRow[] = s.priced
    ? [
        { field: "Input price", value: `${rate(s.priceInput)} per 1M tokens`, source: <SourceLink path={source} />, action: pricesAction(d.prices, s.pricePublished ? "Use your own price" : "Edit price", s.priceFile) },
        { field: "Output price", value: `${rate(s.priceOutput)} per 1M tokens`, source: <SourceLink path={source} /> },
        { field: "Cache read price", value: `${rate(s.priceCacheRead)} per 1M tokens`, source: <SourceLink path={source} /> },
        { field: "Cache write price", value: `${rate(s.priceInput)} per 1M tokens`, source: "the input price stands in; the price files carry no cache-write price" },
        ...(s.priceLongOver ? [{ field: "Long prompts", value: `Cost more over ${s.priceLongOver.toLocaleString()} tokens`, source: "counted in the estimate" }] : []),
        { field: "Price checked", value: s.priceVerified ?? "Not recorded", source: <SourceLink path={source} /> },
        ...(s.priceModel && s.priceModel !== s.id ? [{ field: "Priced as", value: <Go to={to.prices(undefined, s.priceModel)}>{s.priceModel}</Go>, source: "matched by alias or without its date" }] : []),
      ]
    : [
        {
          field: "Price",
          value: <NoPrice model={s.id} />,
          source: <SourceLink path={d.prices.source} folder />,
          action: pricesAction(d.prices, "Add price", null, true),
        },
        { field: "Why", value: `No price file lists a model with the id ${s.id}, so its cost is not estimated.`, source: "usage.model" },
      ];
  const about: FieldRow[] = [
    { field: "Model id", value: <Mono>{s.id}</Mono>, source: s.seen ? <Go to={to.requests(scope)}>message.model in {t.requests.toLocaleString()} requests</Go> : "message.model in each transcript" },
    { field: "Provider", value: s.provider ?? "Not in the price files", source: "usage.model" },
    ...priceRows,
  ];
  if (!s.seen || t.requests === 0) {
    return (
      <>
        <Section title="This model">
          <FieldTable rows={about} />
        </Section>
        <Empty title={`No transcript on this Mac used ${s.name}`} body="It may be listed in the price files without having been used yet." action={navAction("Back to usage", "/usage")} />
      </>
    );
  }
  const anyCost = d.byDay.some((x) => (x.cost ?? 0) > 0);
  return (
    <>
      <Section title="This model">
        <FieldTable rows={[...about, ...totalRows(t, d, scope), { field: "Active days", value: t.activeDays, source: "the By day table below" }]} />
      </Section>
      <Section title="Tokens by day" note="Stacked by kind of token. Click a bar to open that day.">
        <Bars data={chartRows(d.byDay, "day", KIND_SERIES.map((k) => k.key))} series={KIND_SERIES} format={tokens} formatX={dayShort} onPick={(row) => navigate(to.day(String(row.day)))} />
      </Section>
      {anyCost ? (
        <Section title="Estimated cost by day" note={`API prices from ${source}. An estimate, not a bill. Click a bar to open that day.`}>
          <Bars data={d.byDay.map((x) => ({ day: x.day, cost: x.cost }))} series={[{ key: "cost", label: "Est. cost" }]} format={dollars} formatX={dayShort} height={180} onPick={(row) => navigate(to.day(String(row.day)))} />
        </Section>
      ) : null}
      <Section title="By project">
        <ProjectsTable rows={d.byProject} empty="No project used this model" scope={scope} />
      </Section>
      <Section title="By day" note={`${t.activeDays} active days`}>
        <DaysTable rows={d.byDay} empty="No day has usage of this model" scope={scope} />
      </Section>
      <Section title="Sessions" note={`${d.sessions.length} of ${d.sessionCount.toLocaleString()}, most tokens first`} actions={[navAction("See all sessions", to.sessions(scope))]}>
        <SessionsTable rows={d.sessions} empty="No session used this model" scope={scope} />
      </Section>
    </>
  );
}

/** One project: what was spent in it, by day, model and session. */
export function UsageProject() {
  const { id: raw } = useParams();
  const id = fmt.dec(raw);
  const q = useCall<ProjectReport>("usage.project", { id });
  const s = q.data?.scope;
  return (
    <Page
      title={s?.projectName ?? id.split("/").pop() ?? id}
      sub="Tokens and estimated cost of the sessions that ran in this folder."
      crumbs={HOME}
      actions={s?.known ? [{ label: "Open project", kind: "nav", to: to.realProject(s.project), tone: "primary" }] : undefined}
    >
      <Body q={q}>{(d) => <ProjectBody d={d} />}</Body>
    </Page>
  );
}

function ProjectBody({ d }: { d: ProjectReport }) {
  const navigate = useNavigate();
  const pick = useModelsPick();
  const s = d.scope;
  const t = d.totals;
  const scope: ListFilter = { range: "all", project: s.project };
  const modelsLink = (p: ModelsPick) => `/usage/projects/${fmt.enc(s.project)}${p === "all" ? "" : `?models=${p}`}`;
  if (!s.seen || t.requests === 0) {
    return (
      <Empty
        title={`No session ran in ${s.projectName}`}
        body={
          <>
            No transcript records a model request with <Mono>{s.project}</Mono> as its folder.
          </>
        }
        action={navAction("Back to usage", "/usage")}
      />
    );
  }
  const rows: FieldRow[] = [
    { field: "Folder", value: <Mono>{s.project}</Mono>, source: <Go to={to.requests(scope)}>cwd in {t.requests.toLocaleString()} requests</Go> },
    {
      field: "Project",
      value: s.known ? <Go to={to.realProject(s.project)}>{s.projectName}</Go> : "Not one of the git projects MacBolt knows",
      source: "the folder, matched against your projects",
      action: s.known ? navAction("Open project", to.realProject(s.project)) : undefined,
    },
    ...totalRows(t, d, scope),
    { field: "Active days", value: t.activeDays, source: "usage.project" },
    { field: "Top model", value: t.topModel ? <Go to={to.model(t.topModel)}>{t.topModel}</Go> : "None", source: "usage.project" },
  ];
  const colors = modelSeries(d.series);
  const own = new Set(d.series.map((x) => x.id).filter(Boolean));
  const donut = d.series.map((x, i) => ({
    name: x.label,
    color: colors[i].color,
    value: x.id ? (d.byModel.find((m) => m.id === x.id)?.tokens ?? 0) : d.byModel.filter((m) => !own.has(m.id)).reduce((n, m) => n + m.tokens, 0),
  }));
  return (
    <>
      <Section title="This project">
        <FieldTable rows={rows} />
      </Section>
      <Section title="Tokens by day" note="Stacked by model. Click a bar to open that day.">
        <Bars data={chartRows(d.byDay, "day", d.series.map((x) => x.key))} series={modelSeries(d.series)} format={tokens} formatX={dayShort} onPick={(row) => navigate(to.day(String(row.day)))} />
      </Section>
      <Section title="By model" note="Click a slice to open the model; the grey slice narrows the table to the models past the first five." actions={modelsChips(d.byModel, own, pick, modelsLink)}>
        <div className="grid grid-cols-1 xl:grid-cols-[340px_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-hair xl:border-r xl:border-b-0">
            <Donut
              data={donut}
              format={tokens}
              onPick={(name) => {
                const x = d.series.find((x) => x.label === name);
                if (x?.id) navigate(to.model(x.id));
                else if (x) navigate(modelsLink("other"));
              }}
            />
          </div>
          <div className="min-w-0">
            <ModelsTable rows={pickModels(d.byModel, pick, own)} prices={d.prices} empty={modelsEmpty(pick, "No model was used in this project")} scope={scope} />
          </div>
        </div>
      </Section>
      <Section title="Sessions" note={`${d.sessions.length} of ${d.sessionCount.toLocaleString()}, most tokens first`} actions={[navAction("See all sessions", to.sessions(scope))]}>
        <SessionsTable rows={d.sessions} empty="No session ran in this project" scope={scope} />
      </Section>
      <Section title="By day" note={`${t.activeDays} active days`}>
        <DaysTable rows={d.byDay} empty="No day has usage in this project" scope={scope} />
      </Section>
    </>
  );
}

/** The range buttons for a list: they keep the filter and swap the days (a day or span filter gives way to the range). */
const listRangeActions = (f: ListFilter, link: (g: ListFilter) => string): ActionDef[] =>
  rangeActions(f.day || f.from || f.to ? undefined : (f.range ?? "30"), (r) => link({ ...f, day: undefined, from: undefined, to: undefined, range: r }));

/**
 * The header of a list: what it covers, how it is narrowed, and the totals over exactly these rows. The count
 * that names this very list is plain text; the other one leads to its list with the same filter. The range is
 * changed with the chips in the header, so no row offers that again.
 */
function ListFacts({ f, d, count, self, allLink, allLabel }: { f: ListFilter; d: SessionsReport | RequestsReport; count: FieldRow; self: "sessions" | "requests"; allLink: string; allLabel: string }) {
  const t = d.totals;
  const narrowed = filterWords(d.filter ?? f);
  const index = <SourceLink path={d.index.path} />;
  const rows: FieldRow[] = [
    { field: "Days", value: spanWords(f), source: d.scope.kind === "range" && d.scope.from && d.scope.to ? `${d.scope.from} to ${d.scope.to}` : d.scope.kind === "day" ? d.scope.day : "all time" },
    ...(narrowed.length ? [{ field: "Narrowed to", value: narrowed.join(", "), action: navAction(allLabel, allLink) }] : []),
    count,
    { field: "Requests", value: self === "requests" ? t.requests.toLocaleString() : <Go to={to.requests(f)}>{t.requests.toLocaleString()}</Go>, source: index },
    { field: "Sessions", value: self === "sessions" ? t.sessions.toLocaleString() : <Go to={to.sessions(f)}>{t.sessions.toLocaleString()}</Go>, source: index },
    { field: "Tokens", value: t.tokens.toLocaleString(), source: index },
    ...costRows(t, d.prices, f),
  ];
  return <FieldTable rows={rows} />;
}

/** Every session in a scope, most tokens first, narrowed by whatever the address asks for. */
export function UsageSessions() {
  const f = useListFilter();
  const q = useCall<SessionsReport>("usage.sessions", filterArgs(f));
  const narrowed = isNarrowed(f);
  return (
    <Page
      title="Sessions"
      sub={`Sessions ${spanWords(f)}${narrowed ? `, ${filterWords(f).join(", ")}` : ""}. Most tokens first; open one to see what it did.`}
      crumbs={HOME}
      tabs={usageTabs(f.range ?? "30")}
      actions={[...listRangeActions(f, to.sessions), ...(narrowed ? [navAction("Show every session", to.sessions({ range: f.range }))] : []), rebuildAction]}
    >
      <Body q={q}>{(d) => <SessionsBody d={d} f={f} />}</Body>
    </Page>
  );
}

/** Short enough for one line beside a bar. */
const clip = (t: string) => (t.length > 20 ? `${t.slice(0, 19).trimEnd()}…` : t);

function SessionsBody({ d, f }: { d: SessionsReport; f: ListFilter }) {
  const navigate = useNavigate();
  const rows = d.sessions;
  const top = rows.slice(0, 12).map((s) => ({ name: clip(sessionName(s)), tokens: s.tokens, id: s.id }));
  const wider = f.range === "all" || f.day || f.from || f.to ? undefined : to.sessions({ ...f, range: "all" });
  return (
    <>
      <ListFacts
        f={f}
        d={d}
        count={{ field: "Listed", value: d.sessionCount > rows.length ? `The ${rows.length.toLocaleString()} largest of ${d.sessionCount.toLocaleString()}` : plural(rows.length, "session"), source: "usage.sessions" }}
        self="sessions"
        allLink={to.sessions({ range: f.range })}
        allLabel="Show every session"
      />
      {rows.length === 0 ? (
        <Empty title={`No session ${spanWords(f)}${isNarrowed(f) ? ` ${filterWords(f).join(", ")}` : ""}`} body="No transcript holds a model request that matches." action={wider ? navAction("Show all time", wider) : isNarrowed(f) ? navAction("Show every session", to.sessions({ range: f.range })) : rebuildAction} />
      ) : (
        <>
          <Section title="Most tokens" note="Click a bar to open the session; the table below has the same rows.">
            <Bars
              data={top}
              series={[{ key: "tokens", label: "Tokens" }]}
              xKey="name"
              horizontal
              height={Math.max(100, top.length * 26 + 30)}
              format={tokens}
              onPick={(row) => navigate(to.session(String(row.id)))}
            />
          </Section>
          <Section title="Sessions" note={d.sessionCount > rows.length ? `The ${rows.length.toLocaleString()} largest of ${d.sessionCount.toLocaleString()}` : `${rows.length.toLocaleString()} sessions`} actions={[navAction("See requests", to.requests(f))]}>
            <SessionsTable rows={rows} empty="No session matches" searchable scope={f} />
          </Section>
        </>
      )}
    </>
  );
}

/** Every model request in a scope, newest first: the lowest record behind each count. */
export function UsageRequests() {
  const f = useListFilter();
  const q = useCall<RequestsReport>("usage.requests", filterArgs(f));
  const narrowed = isNarrowed(f);
  return (
    <Page
      title="Requests"
      sub={`Model calls ${spanWords(f)}${narrowed ? `, ${filterWords(f).join(", ")}` : ""}, newest first. Each is one line of a transcript, counted once.`}
      crumbs={HOME}
      tabs={usageTabs(f.range ?? "30")}
      actions={[...listRangeActions(f, to.requests), ...(narrowed ? [navAction("Show every request", to.requests({ range: f.range }))] : []), rebuildAction]}
    >
      <Body q={q}>{(d) => <RequestsBody d={d} f={f} />}</Body>
    </Page>
  );
}

function RequestsBody({ d, f }: { d: RequestsReport; f: ListFilter }) {
  const rows = d.requests;
  const columns: Column<RequestRow>[] = [
    { key: "time", header: "Time", value: (r) => r.time, cell: (r) => fmt.dateTime(r.time) },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={navAction("Open session", to.session(r.session))} /> },
    { key: "model", header: "Model", value: (r) => r.modelName, cell: (r) => <Go to={to.model(r.model)}>{r.modelName}</Go> },
    {
      key: "project",
      header: "Project",
      value: (r) => r.projectName,
      cell: (r) => {
        const link = to.project(r.project);
        return link ? <Go to={link}>{r.projectName}</Go> : r.projectName;
      },
    },
    { key: "session", header: "Session", value: (r) => r.session, cell: (r) => <Go to={to.sessions({ session: r.session, range: "all" })}>{r.session.slice(0, 8)}</Go>, mono: true },
    { key: "runtime", header: "Runtime", value: (r) => r.runtimeLabel, cell: (r) => <Go to={to.requests({ ...f, runtime: r.runtime })}>{r.runtimeLabel}</Go> },
    { key: "agent", header: "By agent", value: (r) => (r.agent ? "Yes" : ""), cell: (r) => (r.agent ? <Go to={to.requests({ ...f, agent: true })}>Yes</Go> : "") },
    { key: "input", header: "Input", value: (r) => r.input, cell: (r) => tokens(r.input), align: "right" },
    { key: "output", header: "Output", value: (r) => r.output, cell: (r) => tokens(r.output), align: "right" },
    { key: "cacheWrite", header: "Cache write", value: (r) => r.cacheWrite, cell: (r) => tokens(r.cacheWrite), align: "right" },
    { key: "cacheRead", header: "Cache read", value: (r) => r.cacheRead, cell: (r) => tokens(r.cacheRead), align: "right" },
    { key: "tokens", header: "Tokens", value: (r) => r.tokens, cell: (r) => tokens(r.tokens), align: "right" },
    { key: "cost", header: "Est. cost", value: (r) => r.cost, cell: (r) => (r.cost == null ? <NoPrice model={r.model} range={f.range} /> : dollars(r.cost)), align: "right" },
    { key: "hour", header: "Hour", value: (r) => r.hour, cell: (r) => <Go to={to.requests({ ...f, hour: r.hour })}>{r.hour}:00</Go> },
  ];
  return (
    <>
      <ListFacts
        f={f}
        d={d}
        count={{ field: "Listed", value: d.requestCount > rows.length ? `The newest ${rows.length.toLocaleString()} of ${d.requestCount.toLocaleString()}` : plural(rows.length, "request"), source: "usage.requests" }}
        self="requests"
        allLink={to.requests({ range: f.range })}
        allLabel="Show every request"
      />
      <Section title="Requests" note="Click a row to open its session. A model, project, runtime or hour narrows the list to it.">
        <DataTable
          id="usage.requests"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.key}
          rowTo={(r) => to.session(r.session)}
          projectOf={(r) => r.project || null}
          tone={(r) => (r.priced ? undefined : "warn")}
          empty={{ title: `No request ${spanWords(f)}${isNarrowed(f) ? ` ${filterWords(f).join(", ")}` : ""}`, body: "No transcript holds a model request that matches.", action: isNarrowed(f) ? navAction("Show every request", to.requests({ range: f.range })) : rebuildAction }}
        />
      </Section>
    </>
  );
}

/** Every transcript the index read, with what was counted from each. */
export function UsageFiles() {
  const [params] = useSearchParams();
  const runtime = params.get("runtime") || undefined;
  const session = params.get("session") || undefined;
  const changed = params.get("changed") === "yes";
  const duplicates = params.get("duplicates") === "yes";
  const args: Record<string, unknown> = {};
  if (runtime) args.runtime = runtime;
  if (session) args.session = session;
  if (changed) args.changed = true;
  if (duplicates) args.duplicates = true;
  const q = useCall<FilesReport>("usage.files", args);
  const narrowed = !!(runtime || session || changed || duplicates);
  return (
    <Page
      title="Transcript files"
      sub="Every Claude Code and Codex transcript the usage index read. Only token counts, model names, folders and times are kept from them."
      crumbs={HOME}
      actions={[...(narrowed ? [navAction("Show every file", to.files())] : []), rebuildAction]}
    >
      <Body q={q}>{(d) => <FilesBody d={d} />}</Body>
    </Page>
  );
}

function FilesBody({ d }: { d: FilesReport }) {
  const rows = d.files;
  const f = d.filter;
  const narrowed = [
    f.runtime ? `${runtimeLabel(f.runtime)} only` : "",
    f.session ? `session ${f.session.slice(0, 8)}` : "",
    f.changed ? "read at the last refresh" : "",
    f.duplicates ? "with a duplicate" : "",
  ].filter(Boolean);
  const duplicates = rows.reduce((n, r) => n + r.duplicates, 0);
  const counted = rows.reduce((n, r) => n + r.counted, 0);
  const facts: FieldRow[] = [
    ...(narrowed.length ? [{ field: "Narrowed to", value: narrowed.join(", "), action: navAction("Show every file", to.files()) }] : []),
    { field: "Files", value: d.fileCount.toLocaleString(), source: "usage.files" },
    {
      field: "Requests",
      // The requests list cannot narrow to these files when only some are kept (changed, duplicates), so the sum is plain then.
      value: f.changed || f.duplicates ? counted.toLocaleString() : <Go to={to.requests({ range: "all", runtime: f.runtime ?? undefined, session: f.session ?? undefined })}>{counted.toLocaleString()}</Go>,
      source: "counted from these files",
    },
    { field: "Duplicates", value: duplicates && !f.duplicates ? <Go to={to.files({ runtime: f.runtime ?? undefined, session: f.session ?? undefined, duplicates: true })}>{duplicates.toLocaleString()}</Go> : duplicates.toLocaleString(), source: "requests already counted from another file" },
    { field: "Usage index", value: <SourceLink path={d.index.path} />, source: fmt.ago(d.index.builtAt), action: rebuildAction },
    { field: "Read at the last refresh", value: d.index.readLast ? <Go to={to.files({ changed: true })}>{plural(d.index.readLast, "file")}</Go> : "No file", source: d.index.builtAt },
    ...d.index.sources.map((s) => ({ field: `${s.label} transcripts`, value: s.exists ? <Go to={to.files({ runtime: s.runtime })}>{plural(s.files, "file")}</Go> : "Folder not found", source: <SourceLink path={s.path} folder missing={!s.exists} /> })),
  ];
  const columns: Column<FileRow>[] = [
    { key: "name", header: "File", value: (r) => r.name },
    { key: "suggested", header: "Suggested", plain: true, cell: (r) => <ActionButton action={openFileAction("Open file", r.fullPath)} /> },
    { key: "runtime", header: "Runtime", value: (r) => r.runtimeLabel, cell: (r) => <Go to={to.files({ runtime: r.runtime })}>{r.runtimeLabel}</Go> },
    { key: "session", header: "Session", value: (r) => r.session, cell: (r) => <Go to={to.session(r.session)}>{r.session.slice(0, 8)}</Go>, mono: true },
    { key: "agent", header: "Sub-agent", value: (r) => (r.agent ? "Yes" : ""), cell: (r) => (r.agent ? <Tag tone="none">Sub-agent</Tag> : "") },
    {
      key: "project",
      header: "Project",
      value: (r) => r.projectName,
      cell: (r) => {
        const link = to.project(r.project);
        return link && r.projectName ? <Go to={link}>{r.projectName}</Go> : r.projectName;
      },
    },
    // One file's events; the requests list can only narrow to the whole session, so the number is not a link.
    { key: "requests", header: "Requests", value: (r) => r.requests, align: "right" },
    { key: "counted", header: "Counted", value: (r) => r.counted, align: "right" },
    { key: "duplicates", header: "Duplicates", value: (r) => r.duplicates, cell: (r) => (r.duplicates ? r.duplicates.toLocaleString() : ""), align: "right" },
    { key: "models", header: "Models", value: (r) => r.models, align: "right" },
    { key: "size", header: "Size", value: (r) => r.size, cell: (r) => fmt.bytes(r.size), align: "right" },
    { key: "modified", header: "Modified", value: (r) => r.modified, cell: (r) => fmt.dateTime(r.modified) },
    { key: "readAt", header: "Read at", value: (r) => r.readAt, cell: (r) => (r.readAt ? fmt.dateTime(r.readAt) : "") },
    { key: "path", header: "Path", value: (r) => r.path, mono: true },
  ];
  return (
    <>
      <FieldTable rows={facts} />
      <Section title="Files" note="Click a row to open its session. Counted is what this file added; Duplicates were already counted from another file.">
        <DataTable
          id="usage.files"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.fullPath}
          rowTo={(r) => to.session(r.session)}
          projectOf={(r) => r.project}
          empty={{ title: narrowed.length ? "No transcript matches" : "No transcript has been read", body: narrowed.length ? undefined : "Run a Claude Code or Codex session, then rebuild the index.", action: narrowed.length ? navAction("Show every file", to.files()) : rebuildAction }}
        />
      </Section>
    </>
  );
}
