import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Bars, Donut, Empty, FieldTable, Go, Lines, Mono, Page, Section, Tag, fmt, useCall, type ActionDef, type FieldRow } from "@/components/bolt";
import {
  Body, CostValue, DaysTable, Facts, KIND_SERIES, ModelsTable, ProjectsTable, SessionsTable, chartRows, dayLong, dayShort, dollars, modelSeries, navAction,
  percent, pricesAction, rangeActions, rangeDays, rangeWords, rate, rebuildAction, sessionName, to, tokens, useRange,
} from "./parts";
import type { DayReport, ModelReport, ProjectReport, Report, SessionsReport, Totals } from "./types";

const HOME = [{ to: "/usage", label: "Usage and costs" }];

/** The rows every detail screen starts with: what was used and what it is estimated to cost. */
function totalRows(t: Totals, d: Pick<Report, "prices" | "index">): FieldRow[] {
  return [
    { field: "Estimated cost", value: <CostValue sum={t} />, source: d.prices.source, action: t.pricedShare < 1 ? pricesAction("Add missing prices") : undefined },
    { field: "Tokens", value: `${t.tokens.toLocaleString()} (${tokens(t.tokens)})`, source: d.index.path },
    { field: "Input", value: t.input.toLocaleString() },
    { field: "Output", value: t.output.toLocaleString() },
    { field: "Cache write", value: t.cacheWrite.toLocaleString() },
    { field: "Cache read", value: t.cacheRead.toLocaleString() },
    { field: "Requests", value: t.requests.toLocaleString() },
    { field: "Sessions", value: t.sessions.toLocaleString() },
    { field: "Active time", value: t.activeSeconds ? fmt.duration(t.activeSeconds) : "Under a minute" },
    { field: "By sub-agents", value: t.tokens ? `${percent(t.agentTokens / t.tokens)} of tokens` : "None" },
    { field: "First request", value: t.first ? fmt.dateTime(t.first) : "None" },
    { field: "Last request", value: t.last ? fmt.dateTime(t.last) : "None" },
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
    ...totalRows(t, d),
    { field: "Top project", value: topProjectLink && t.topProjectName ? <Go to={topProjectLink}>{t.topProjectName}</Go> : (t.topProjectName ?? "None") },
    { field: "Top model", value: t.topModel ? <Go to={to.model(t.topModel)}>{t.topModel}</Go> : "None" },
    { field: "Busiest hour", value: t.busiestHour ? `${t.busiestHour}:00` : "None" },
  ];
  return (
    <>
      <Section title="This day">
        <FieldTable rows={rows} />
      </Section>
      <Section title="Tokens by hour" note="Local time, stacked by model.">
        <Bars data={chartRows(d.byHour, "hour", d.series.map((x) => x.key))} series={modelSeries(d.series)} xKey="hour" format={tokens} formatX={(h) => `${h}:00`} />
      </Section>
      <Section title="Sessions" note={`${d.sessionCount} on this day, most tokens first`}>
        <SessionsTable rows={d.sessions} empty="No session on this day" />
      </Section>
      <Section title="By model">
        <ModelsTable rows={d.byModel} prices={d.prices} empty="No model was used on this day" />
      </Section>
      <Section title="By project" note="Click a bar or a row to open the project's usage.">
        <Bars
          data={d.byProject.slice(0, 12).map((p) => ({ name: p.projectName, tokens: p.tokens, project: p.project }))}
          series={[{ key: "tokens", label: "Tokens" }]}
          xKey="name"
          horizontal
          height={Math.max(100, Math.min(12, d.byProject.length) * 26 + 30)}
          format={tokens}
          onPick={(row) => {
            const link = to.project(row.project == null ? null : String(row.project));
            if (link) navigate(link);
          }}
        />
        <ProjectsTable rows={d.byProject} empty="No project was worked on this day" />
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
  return (
    <Page
      title={s?.name ?? id}
      sub="Every request this model answered, by day, project and session."
      crumbs={HOME}
      actions={s && !s.priced ? [pricesAction("Add price", null, true)] : s?.priceFile ? [pricesAction("Edit price", s.priceFile)] : undefined}
    >
      <Body q={q}>{(d) => <ModelBody d={d} />}</Body>
    </Page>
  );
}

function ModelBody({ d }: { d: ModelReport }) {
  const navigate = useNavigate();
  const s = d.scope;
  const t = d.totals;
  const source = s.priceSource ?? (s.priceFile ? `${d.prices.source}/${s.priceFile}` : d.prices.source);
  const priceRows: FieldRow[] = s.priced
    ? [
        { field: "Input price", value: `${rate(s.priceInput)} per 1M tokens`, source, action: pricesAction(s.pricePublished ? "Use your own price" : "Edit price", s.priceFile) },
        { field: "Output price", value: `${rate(s.priceOutput)} per 1M tokens` },
        { field: "Cache read price", value: `${rate(s.priceCacheRead)} per 1M tokens` },
        { field: "Cache write price", value: `${rate(s.priceInput)} per 1M tokens (the input price; the real charge may be higher)` },
        ...(s.priceLongOver ? [{ field: "Long prompts", value: `Cost more over ${s.priceLongOver.toLocaleString()} tokens. Counted in the estimate.` }] : []),
        { field: "Price checked", value: s.priceVerified ?? "Not recorded" },
      ]
    : [
        {
          field: "Price",
          value: <Tag tone="warn">No price</Tag>,
          source: d.prices.source,
          action: pricesAction("Add price", null, true),
        },
        { field: "Why", value: `No price file lists a model with the id ${s.id}, so its cost is not estimated.` },
      ];
  const about: FieldRow[] = [
    { field: "Model id", value: <Mono>{s.id}</Mono>, source: "message.model in each transcript" },
    { field: "Provider", value: s.provider ?? "Not in the price files" },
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
        <FieldTable rows={[...about, ...totalRows(t, d), { field: "Active days", value: t.activeDays }]} />
      </Section>
      <Section title="Tokens by day" note="Stacked by kind of token. Click a bar to open that day.">
        <Bars data={chartRows(d.byDay, "day", KIND_SERIES.map((k) => k.key))} series={KIND_SERIES} format={tokens} formatX={dayShort} onPick={(row) => navigate(to.day(String(row.day)))} />
      </Section>
      {anyCost ? (
        <Section title="Estimated cost by day" note={`API prices from ${source}. An estimate, not a bill.`}>
          <Lines data={d.byDay.map((x) => ({ day: x.day, cost: x.cost }))} series={[{ key: "cost", label: "Est. cost" }]} formatX={dayShort} format={dollars} height={180} />
        </Section>
      ) : null}
      <Section title="By project">
        <ProjectsTable rows={d.byProject} empty="No project used this model" />
      </Section>
      <Section title="By day" note={`${t.activeDays} active days`}>
        <DaysTable rows={d.byDay} empty="No day has usage of this model" />
      </Section>
      <Section title="Sessions" note={`${d.sessions.length} of ${d.sessionCount.toLocaleString()}, most tokens first`}>
        <SessionsTable rows={d.sessions} empty="No session used this model" />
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
  const s = d.scope;
  const t = d.totals;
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
    { field: "Folder", value: <Mono>{s.project}</Mono>, source: "cwd in each transcript" },
    {
      field: "Project",
      value: s.known ? <Go to={to.realProject(s.project)}>{s.projectName}</Go> : "Not one of the git projects MacBolt knows",
      action: s.known ? navAction("Open project", to.realProject(s.project)) : undefined,
    },
    ...totalRows(t, d),
    { field: "Active days", value: t.activeDays },
    { field: "Top model", value: t.topModel ? <Go to={to.model(t.topModel)}>{t.topModel}</Go> : "None" },
  ];
  const colors = modelSeries(d.series);
  const donut = d.series.map((x, i) => ({
    name: x.label,
    color: colors[i].color,
    value: x.id ? (d.byModel.find((m) => m.id === x.id)?.tokens ?? 0) : d.byModel.slice(d.series.length - 1).reduce((n, m) => n + m.tokens, 0),
  }));
  return (
    <>
      <Section title="This project">
        <FieldTable rows={rows} />
      </Section>
      <Section title="Tokens by day" note="Stacked by model. Click a bar to open that day.">
        <Bars data={chartRows(d.byDay, "day", d.series.map((x) => x.key))} series={modelSeries(d.series)} format={tokens} formatX={dayShort} onPick={(row) => navigate(to.day(String(row.day)))} />
      </Section>
      <Section title="By model">
        <div className="grid grid-cols-1 xl:grid-cols-[340px_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-hair xl:border-r xl:border-b-0">
            <Donut
              data={donut}
              format={tokens}
              onPick={(name) => {
                const id = d.series.find((x) => x.label === name)?.id;
                if (id) navigate(to.model(id));
              }}
            />
          </div>
          <div className="min-w-0">
            <ModelsTable rows={d.byModel} prices={d.prices} empty="No model was used in this project" />
          </div>
        </div>
      </Section>
      <Section title="Sessions" note={`${d.sessions.length} of ${d.sessionCount.toLocaleString()}, most tokens first`}>
        <SessionsTable rows={d.sessions} empty="No session ran in this project" />
      </Section>
      <Section title="By day" note={`${t.activeDays} active days`}>
        <DaysTable rows={d.byDay} empty="No day has usage in this project" />
      </Section>
    </>
  );
}

/** Every session in a range, most tokens first. */
export function UsageSessions() {
  const range = useRange();
  const [params] = useSearchParams();
  const runtime = params.get("runtime") ?? "";
  const q = useCall<SessionsReport>("usage.sessions", { days: rangeDays(range) });
  return (
    <Page
      title="Top sessions"
      sub="The sessions that used the most tokens. Open one to see what it did."
      crumbs={HOME}
      actions={[...rangeActions(range, (r) => to.sessions(r, runtime || undefined)), rebuildAction]}
    >
      <Body q={q}>
        {(d) => {
          const rows = runtime ? d.sessions.filter((s) => s.runtime === runtime) : d.sessions;
          const label = rows[0]?.runtimeLabel ?? runtime;
          return <SessionsBody d={d} rows={rows} runtime={runtime} label={label} words={rangeWords(range)} allLink={to.sessions(range)} wider={range === "all" ? undefined : to.sessions("all", runtime || undefined)} />;
        }}
      </Body>
    </Page>
  );
}

/** Short enough for one line beside a bar. */
const clip = (t: string) => (t.length > 20 ? `${t.slice(0, 19).trimEnd()}…` : t);

function SessionsBody({
  d, rows, runtime, label, words, allLink, wider,
}: {
  d: SessionsReport;
  rows: SessionsReport["sessions"];
  runtime: string;
  label: string;
  words: string;
  allLink: string;
  wider?: string;
}) {
  const navigate = useNavigate();
  const t = d.totals;
  const top = rows.slice(0, 12).map((s) => ({ name: clip(sessionName(s)), tokens: s.tokens, id: s.id }));
  return (
    <>
      <Facts
        facts={[
          { label: "Sessions", value: (runtime ? rows.length : d.sessionCount).toLocaleString(), note: runtime ? `${label} only` : undefined },
          { label: "Estimated cost", value: <CostValue sum={t} />, note: runtime ? "all runtimes" : undefined },
          { label: "Tokens", value: tokens(runtime ? rows.reduce((n, s) => n + s.tokens, 0) : t.tokens) },
          { label: "Range", value: words, to: "/usage" },
          ...(runtime ? [{ label: "Filter", value: "Show every runtime", to: allLink }] : []),
        ]}
      />
      {rows.length === 0 ? (
        <Empty title={`No session in ${words}`} body="No transcript holds a model request in this range." action={wider ? navAction("Show all time", wider) : rebuildAction} />
      ) : (
        <>
          <Section title="Most tokens" note="Click a bar to open the session.">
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
          <Section title="Sessions" note={d.sessionCount > d.sessions.length ? `The ${d.sessions.length.toLocaleString()} largest of ${d.sessionCount.toLocaleString()}` : `${rows.length.toLocaleString()} sessions`}>
            <SessionsTable rows={rows} empty="No session in this range" searchable />
          </Section>
        </>
      )}
    </>
  );
}
