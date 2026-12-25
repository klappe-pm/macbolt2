//! Turns the index into the breakdowns the screens show: totals, by day, model, project, runtime, hour and
//! session, for a range of days or scoped to one day, one model or one project.

use super::index::Index;
use super::prices::{Price, Prices};
use chrono::{Datelike, Duration, NaiveDate};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Gaps between two requests of one session count as active time up to this many seconds.
const ACTIVE_GAP: i64 = 300;
/// Most models drawn as their own series in a chart; the rest are summed as "Other".
const SERIES: usize = 5;

#[derive(Clone, Debug)]
pub struct Flat {
    pub ts: i64,
    pub day: NaiveDate,
    pub hour: u8,
    pub model: u32,
    pub project: u32,
    pub session: u32,
    pub runtime: u8,
    pub agent: bool,
    pub t: [u64; 4],
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectRef {
    pub path: String,
    pub name: String,
    pub known: bool,
}

#[derive(Clone, Debug)]
pub struct SessionRef {
    pub id: String,
    pub runtime: u8,
}

#[derive(Default, Debug)]
pub struct Data {
    pub events: Vec<Flat>,
    pub models: Vec<String>,
    pub projects: Vec<ProjectRef>,
    pub sessions: Vec<SessionRef>,
    /// Requests that appeared in more than one transcript (a resumed session copies its history) and were counted once.
    pub duplicates: usize,
    /// Per transcript file: how many of its requests were already counted from another file.
    pub duplicates_by_file: HashMap<String, usize>,
    /// Per transcript file: how many of its requests were counted from it.
    pub counted_by_file: HashMap<String, usize>,
}

/// Narrows the requests a report or a session list is built from. Every field is optional; `project`
/// set to `Some("")` means the requests with no folder recorded.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Filter {
    /// 0 for Claude Code, 1 for Codex (the order of `RUNTIMES`).
    pub runtime: Option<u8>,
    pub hour: Option<u8>,
    pub model: Option<String>,
    pub project: Option<String>,
    pub session: Option<String>,
    /// Only requests made by sub-agents (true) or by the main transcript (false).
    pub agent: Option<bool>,
}

impl Filter {
    fn keeps(&self, e: &Flat, data: &Data) -> bool {
        if self.runtime.is_some_and(|r| r != e.runtime) || self.hour.is_some_and(|h| h != e.hour) || self.agent.is_some_and(|a| a != e.agent) {
            return false;
        }
        if self.model.as_ref().is_some_and(|m| &data.models[e.model as usize] != m) {
            return false;
        }
        if self.project.as_ref().is_some_and(|p| &data.projects[e.project as usize].path != p) {
            return false;
        }
        if self.session.as_ref().is_some_and(|s| &data.sessions[e.session as usize].id != s) {
            return false;
        }
        true
    }
}

pub const RUNTIMES: [(&str, &str); 2] = [("claude", "Claude Code"), ("codex", "Codex")];

/// The project a working folder belongs to: the known git project that contains it, else the folder a
/// Claude worktree was made from, else the folder itself.
pub fn resolve_project(folder: &str, repos: &[PathBuf]) -> ProjectRef {
    if folder.is_empty() {
        return ProjectRef { path: String::new(), name: "No folder recorded".into(), known: false };
    }
    let path = Path::new(folder);
    let best = repos.iter().filter(|r| path.starts_with(r)).max_by_key(|r| r.components().count());
    let (root, known) = match best {
        Some(r) => (r.to_string_lossy().to_string(), true),
        None => match folder.find("/.claude/worktrees/") {
            Some(i) => (folder[..i].to_string(), false),
            // "/" stays "/": trimmed to "" it would join the group with no folder recorded.
            None => match folder.trim_end_matches('/') {
                "" => ("/".to_string(), false),
                trimmed => (trimmed.to_string(), false),
            },
        },
    };
    let name = Path::new(&root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.clone());
    ProjectRef { path: root, name, known }
}

/// Lays every request out flat, counted once even when two transcripts hold it. `clock` turns a time into
/// the local day and hour.
pub fn flatten(index: &Index, repos: &[PathBuf], clock: &dyn Fn(i64) -> (NaiveDate, u32)) -> Data {
    let mut data = Data::default();
    let mut model_at: HashMap<String, u32> = HashMap::new();
    let mut project_at: HashMap<String, u32> = HashMap::new();
    let mut folder_at: HashMap<String, u32> = HashMap::new();
    let mut session_at: HashMap<(u8, String), u32> = HashMap::new();
    let mut seen: HashSet<u64> = HashSet::new();
    // Main transcripts first, so a request copied into a sub-agent file stays with its session.
    let mut files: Vec<_> = index.files.iter().collect();
    files.sort_by_key(|(path, f)| (f.agent, path.as_str()));
    for (path, file) in files {
        let runtime = if file.runtime == "codex" { 1u8 } else { 0u8 };
        let session = *session_at.entry((runtime, file.session.clone())).or_insert_with(|| {
            data.sessions.push(SessionRef { id: file.session.clone(), runtime });
            (data.sessions.len() - 1) as u32
        });
        let models: Vec<u32> = file
            .models
            .iter()
            .map(|m| {
                *model_at.entry(m.clone()).or_insert_with(|| {
                    data.models.push(m.clone());
                    (data.models.len() - 1) as u32
                })
            })
            .collect();
        let projects: Vec<u32> = file
            .folders
            .iter()
            .map(|folder| {
                *folder_at.entry(folder.clone()).or_insert_with(|| {
                    let p = resolve_project(folder, repos);
                    *project_at.entry(p.path.clone()).or_insert_with(|| {
                        data.projects.push(p);
                        (data.projects.len() - 1) as u32
                    })
                })
            })
            .collect();
        for e in &file.events {
            if !seen.insert(e.0) {
                data.duplicates += 1;
                *data.duplicates_by_file.entry(path.clone()).or_default() += 1;
                continue;
            }
            let (Some(model), Some(project)) = (models.get(e.2 as usize), projects.get(e.3 as usize)) else { continue };
            *data.counted_by_file.entry(path.clone()).or_default() += 1;
            let (day, hour) = clock(e.1);
            data.events.push(Flat { ts: e.1, day, hour: hour.min(23) as u8, model: *model, project: *project, session, runtime, agent: file.agent, t: [e.4, e.5, e.6, e.7] });
        }
    }
    data
}

#[derive(Default, Clone)]
struct Group {
    t: [u64; 4],
    requests: u64,
    cost: f64,
    priced: u64,
    active: i64,
    agent: u64,
    first: i64,
    last: i64,
    sessions: HashSet<u32>,
    models: HashMap<u32, u64>,
    projects: HashMap<u32, u64>,
}

impl Group {
    fn add(&mut self, e: &Flat, cost: Option<f64>, active: i64) {
        let tokens: u64 = e.t.iter().sum();
        for i in 0..4 {
            self.t[i] += e.t[i];
        }
        self.requests += 1;
        if let Some(c) = cost {
            self.cost += c;
            self.priced += tokens;
        }
        self.active += active;
        if e.agent {
            self.agent += tokens;
        }
        if self.first == 0 || e.ts < self.first {
            self.first = e.ts;
        }
        if e.ts > self.last {
            self.last = e.ts;
        }
        self.sessions.insert(e.session);
        *self.models.entry(e.model).or_default() += tokens;
        *self.projects.entry(e.project).or_default() += tokens;
    }

    fn tokens(&self) -> u64 {
        self.t.iter().sum()
    }

    /// Dollars, or nothing when tokens were used and none of them has a price.
    fn cost(&self) -> Option<f64> {
        if self.tokens() > 0 && self.priced == 0 {
            None
        } else {
            Some((self.cost * 10_000.0).round() / 10_000.0)
        }
    }

    fn top(map: &HashMap<u32, u64>) -> Option<u32> {
        map.iter().max_by_key(|(id, n)| (**n, std::cmp::Reverse(**id))).map(|(id, _)| *id)
    }

    fn json(&self, data: &Data, total: u64) -> Map<String, Value> {
        let tokens = self.tokens();
        let mut m = Map::new();
        m.insert("input".into(), json!(self.t[0]));
        m.insert("output".into(), json!(self.t[1]));
        m.insert("cacheWrite".into(), json!(self.t[2]));
        m.insert("cacheRead".into(), json!(self.t[3]));
        m.insert("tokens".into(), json!(tokens));
        m.insert("requests".into(), json!(self.requests));
        m.insert("sessions".into(), json!(self.sessions.len()));
        m.insert("cost".into(), json!(self.cost()));
        m.insert("pricedShare".into(), json!(share(self.priced, tokens, 1.0)));
        m.insert("unpricedTokens".into(), json!(tokens - self.priced));
        m.insert("share".into(), json!(share(tokens, total, 0.0)));
        m.insert("activeSeconds".into(), json!(self.active));
        m.insert("agentTokens".into(), json!(self.agent));
        m.insert("first".into(), json!(iso(self.first)));
        m.insert("last".into(), json!(iso(self.last)));
        let top_model = Self::top(&self.models).map(|i| data.models[i as usize].clone());
        m.insert("topModel".into(), json!(top_model));
        let top_project = Self::top(&self.projects).map(|i| &data.projects[i as usize]);
        m.insert("topProject".into(), json!(top_project.map(|p| p.path.clone())));
        m.insert("topProjectName".into(), json!(top_project.map(|p| p.name.clone())));
        m.insert("topProjectKnown".into(), json!(top_project.map(|p| p.known).unwrap_or(false)));
        m
    }
}

fn share(part: u64, whole: u64, when_empty: f64) -> f64 {
    if whole == 0 {
        when_empty
    } else {
        ((part as f64 / whole as f64) * 10_000.0).round() / 10_000.0
    }
}

fn iso(ts: i64) -> Option<String> {
    if ts == 0 {
        return None;
    }
    chrono::DateTime::from_timestamp(ts, 0).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

#[derive(Clone, Debug, PartialEq)]
pub enum Scope {
    /// The last N days including today, or everything.
    Range(Option<i64>),
    /// The days `from..=to`.
    Span(NaiveDate, NaiveDate),
    Day(NaiveDate),
    Model(String),
    Project(String),
}

pub struct Ctx<'a> {
    pub data: &'a Data,
    pub prices: &'a Prices,
    pub today: NaiveDate,
}

impl Ctx<'_> {
    fn picked(&self, scope: &Scope, filter: &Filter) -> Vec<&Flat> {
        let data = self.data;
        let events = data.events.iter().filter(|e| filter.keeps(e, data));
        match scope {
            Scope::Range(None) => events.collect(),
            Scope::Range(Some(days)) => {
                let from = self.today - Duration::days((*days - 1).max(0));
                events.filter(|e| e.day >= from).collect()
            }
            Scope::Span(from, to) => events.filter(|e| e.day >= *from && e.day <= *to).collect(),
            Scope::Day(day) => events.filter(|e| e.day == *day).collect(),
            Scope::Model(id) => match data.models.iter().position(|m| m == id) {
                Some(i) => events.filter(|e| e.model == i as u32).collect(),
                None => Vec::new(),
            },
            Scope::Project(path) => match data.projects.iter().position(|p| &p.path == path) {
                Some(i) => events.filter(|e| e.project == i as u32).collect(),
                None => Vec::new(),
            },
        }
    }

    fn model_row(&self, id: &str) -> Map<String, Value> {
        let mut m = Map::new();
        let price = self.prices.find(id);
        m.insert("id".into(), json!(id));
        m.insert("name".into(), json!(price.map(|p| p.name.as_str()).unwrap_or(id)));
        m.insert("provider".into(), json!(price.map(|p| p.provider.clone())));
        m.insert("priced".into(), json!(price.is_some()));
        m.insert("priceInput".into(), json!(price.map(|p| p.input)));
        m.insert("priceOutput".into(), json!(price.map(|p| p.output)));
        m.insert("priceCacheRead".into(), json!(price.map(|p| p.cache_read)));
        m.insert("priceModel".into(), json!(price.map(|p| p.model.clone())));
        m.insert("priceFile".into(), json!(price.filter(|p| !p.published).map(|p| p.file.clone())));
        m.insert("pricePublished".into(), json!(price.is_some_and(|p| p.published)));
        m.insert("priceSource".into(), json!(price.map(|p| p.source(&self.prices.dir))));
        m.insert("priceLongOver".into(), json!(price.and_then(|p| p.long).map(|l| l.0)));
        m.insert("priceVerified".into(), json!(price.and_then(|p| p.verified.clone())));
        m
    }

    /// Totals only, for the days `from..=to`.
    pub fn quick(&self, from: NaiveDate, to: NaiveDate) -> Value {
        let rates = self.rates();
        let mut g = Group::default();
        for e in self.data.events.iter().filter(|e| e.day >= from && e.day <= to) {
            g.add(e, rates[e.model as usize].map(|p| p.request(e.t)), 0);
        }
        let mut m = g.json(self.data, g.tokens());
        m.insert("from".into(), json!(from.to_string()));
        m.insert("to".into(), json!(to.to_string()));
        Value::Object(m)
    }

    /// Per model, in the order of `data.models`.
    fn rates(&self) -> Vec<Option<&Price>> {
        self.data.models.iter().map(|m| self.prices.find(m)).collect()
    }


    fn scope_json(&self, scope: &Scope, span: Option<(NaiveDate, NaiveDate)>) -> Value {
        let data = self.data;
        let today = self.today;
        match scope {
            Scope::Range(days) => json!({ "kind": "range", "days": days, "from": span.map(|s| s.0.to_string()), "to": span.map(|s| s.1.to_string()) }),
            Scope::Span(from, to) => json!({ "kind": "range", "days": Value::Null, "from": from.to_string(), "to": to.to_string() }),

            Scope::Day(day) => {
                let mut known: Vec<NaiveDate> = data.events.iter().map(|e| e.day).collect::<HashSet<_>>().into_iter().collect();
                known.sort();
                json!({
                    "kind": "day", "day": day.to_string(), "weekday": day.weekday().to_string(),
                    "previous": known.iter().rev().find(|d| *d < day).map(|d| d.to_string()),
                    "next": known.iter().find(|d| *d > day).map(|d| d.to_string()),
                    "isToday": *day == today,
                })
            }
            Scope::Model(id) => {
                let mut m = self.model_row(id);
                m.insert("kind".into(), json!("model"));
                m.insert("seen".into(), json!(data.models.iter().any(|x| x == id)));
                Value::Object(m)
            }
            Scope::Project(path) => {
                let p = data.projects.iter().find(|p| &p.path == path);
                json!({
                    "kind": "project", "project": path,
                    "projectName": p.map(|p| p.name.clone()).unwrap_or_else(|| Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.clone())),
                    "known": p.map(|p| p.known).unwrap_or(false),
                    "seen": p.is_some(),
                })
            }
        }
    }

    /// The filter as the page sent it, so a list can say what it is narrowed to.
    fn filter_json(filter: &Filter) -> Value {
        json!({
            "runtime": filter.runtime.map(|r| RUNTIMES[r as usize].0),
            "hour": filter.hour.map(|h| format!("{h:02}")),
            "model": filter.model,
            "project": filter.project,
            "session": filter.session,
            "agent": filter.agent,
        })
    }

    /// The full breakdown for a scope, narrowed by `filter`. `session_cap` limits the session rows (most tokens first).
    pub fn report(&self, scope: &Scope, filter: &Filter, session_cap: usize) -> Value {
        let data = self.data;
        let rates = self.rates();
        let mut picked = self.picked(scope, filter);

        // Active time: within one session, the gap before each request when it is short.
        picked.sort_by_key(|e| (e.session, e.ts));
        let mut total = Group::default();
        let mut by_day: BTreeMap<NaiveDate, Group> = BTreeMap::new();
        let mut by_model: HashMap<u32, Group> = HashMap::new();
        let mut by_project: HashMap<u32, Group> = HashMap::new();
        let mut by_runtime: HashMap<u8, Group> = HashMap::new();
        let mut by_session: HashMap<u32, Group> = HashMap::new();
        let mut by_hour: Vec<Group> = vec![Group::default(); 24];
        let mut before: Option<(u32, i64)> = None;
        for e in &picked {
            let active = match before {
                Some((session, ts)) if session == e.session && e.ts - ts <= ACTIVE_GAP => (e.ts - ts).max(0),
                _ => 0,
            };
            before = Some((e.session, e.ts));
            let cost = rates[e.model as usize].map(|p| p.request(e.t));
            total.add(e, cost, active);
            by_day.entry(e.day).or_default().add(e, cost, active);
            by_model.entry(e.model).or_default().add(e, cost, active);
            by_project.entry(e.project).or_default().add(e, cost, active);
            by_runtime.entry(e.runtime).or_default().add(e, cost, active);
            by_session.entry(e.session).or_default().add(e, cost, active);
            by_hour[e.hour as usize].add(e, cost, active);
        }
        let all = total.tokens();

        // Models, most tokens first. The first few get their own chart series.
        let mut models: Vec<(u32, Group)> = by_model.into_iter().collect();
        models.sort_by(|a, b| b.1.tokens().cmp(&a.1.tokens()).then(data.models[a.0 as usize].cmp(&data.models[b.0 as usize])));
        let own: Vec<u32> = models.iter().take(SERIES).map(|(id, _)| *id).collect();
        let has_other = models.len() > SERIES;
        let mut series: Vec<Value> = own
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let name = &data.models[*id as usize];
                json!({ "key": format!("m{i}"), "id": name, "label": self.prices.find(name).map(|p| p.name.as_str()).unwrap_or(name) })
            })
            .collect();
        if has_other {
            series.push(json!({ "key": "other", "id": Value::Null, "label": "Other models" }));
        }
        let spread = |g: &Group, row: &mut Map<String, Value>| {
            let mut rest = g.tokens();
            for (i, id) in own.iter().enumerate() {
                let n = g.models.get(id).copied().unwrap_or(0);
                rest -= n;
                row.insert(format!("m{i}"), json!(n));
            }
            if has_other {
                row.insert("other".into(), json!(rest));
            }
        };

        // Days, oldest first, with the quiet days in between filled in so charts keep their shape.
        let span: Option<(NaiveDate, NaiveDate)> = match scope {
            Scope::Range(Some(days)) => Some((self.today - Duration::days((*days - 1).max(0)), self.today)),
            Scope::Span(from, to) => Some((*from, *to)),
            Scope::Day(day) => Some((*day, *day)),
            _ => by_day.keys().next().zip(by_day.keys().next_back()).map(|(a, b)| (*a, *b)),
        };
        if let Some((from, to)) = span {
            if (to - from).num_days() <= 400 {
                let mut day = from;
                while day <= to {
                    by_day.entry(day).or_default();
                    day += Duration::days(1);
                }
            }
        }
        let days: Vec<Value> = by_day
            .iter()
            .map(|(day, g)| {
                let mut row = g.json(data, all);
                row.insert("day".into(), json!(day.to_string()));
                row.insert("weekday".into(), json!(day.weekday().to_string()));
                spread(g, &mut row);
                Value::Object(row)
            })
            .collect();
        let active_days = by_day.values().filter(|g| g.requests > 0).count();

        let model_rows: Vec<Value> = models
            .iter()
            .map(|(id, g)| {
                let mut row = self.model_row(&data.models[*id as usize]);
                row.extend(g.json(data, all));
                let mut runtimes: Vec<u8> = g.sessions.iter().map(|s| data.sessions[*s as usize].runtime).collect::<HashSet<u8>>().into_iter().collect();
                runtimes.sort();
                let labels: Vec<&str> = runtimes.iter().map(|r| RUNTIMES[*r as usize].1).collect();
                row.insert("runtime".into(), json!(labels.join(", ")));
                // One value per cell on the page: the runtime ids, each a link to that runtime's sessions.
                row.insert("runtimes".into(), json!(runtimes.iter().map(|r| RUNTIMES[*r as usize].0).collect::<Vec<_>>()));
                Value::Object(row)
            })
            .collect();

        let mut projects: Vec<(u32, Group)> = by_project.into_iter().collect();
        projects.sort_by(|a, b| b.1.tokens().cmp(&a.1.tokens()).then(data.projects[a.0 as usize].path.cmp(&data.projects[b.0 as usize].path)));
        let project_rows: Vec<Value> = projects
            .iter()
            .map(|(id, g)| {
                let p = &data.projects[*id as usize];
                let mut row = g.json(data, all);
                row.insert("project".into(), json!(p.path));
                row.insert("projectName".into(), json!(p.name));
                row.insert("known".into(), json!(p.known));
                Value::Object(row)
            })
            .collect();

        let mut runtimes: Vec<(u8, Group)> = by_runtime.into_iter().collect();
        runtimes.sort_by(|a, b| b.1.tokens().cmp(&a.1.tokens()).then(a.0.cmp(&b.0)));
        let runtime_rows: Vec<Value> = runtimes
            .iter()
            .map(|(id, g)| {
                let mut row = g.json(data, all);
                row.insert("runtime".into(), json!(RUNTIMES[*id as usize].0));
                row.insert("label".into(), json!(RUNTIMES[*id as usize].1));
                Value::Object(row)
            })
            .collect();

        let hour_rows: Vec<Value> = by_hour
            .iter()
            .enumerate()
            .map(|(hour, g)| {
                let mut row = Map::new();
                row.insert("hour".into(), json!(format!("{hour:02}")));
                row.insert("tokens".into(), json!(g.tokens()));
                row.insert("requests".into(), json!(g.requests));
                row.insert("sessions".into(), json!(g.sessions.len()));
                row.insert("cost".into(), json!(g.cost()));
                spread(g, &mut row);
                Value::Object(row)
            })
            .collect();
        let busiest = by_hour.iter().enumerate().filter(|(_, g)| g.requests > 0).max_by_key(|(h, g)| (g.tokens(), std::cmp::Reverse(*h))).map(|(h, _)| format!("{h:02}"));

        let mut sessions: Vec<(u32, Group)> = by_session.into_iter().collect();
        sessions.sort_by(|a, b| b.1.tokens().cmp(&a.1.tokens()).then(data.sessions[a.0 as usize].id.cmp(&data.sessions[b.0 as usize].id)));
        let session_count = sessions.len();
        let session_rows: Vec<Value> = sessions
            .iter()
            .take(session_cap)
            .map(|(id, g)| {
                let s = &data.sessions[*id as usize];
                let mut row = g.json(data, all);
                // A session is listed under the project most of its tokens went to.
                let p = Group::top(&g.projects).map(|i| &data.projects[i as usize]);
                row.insert("id".into(), json!(s.id));
                row.insert("runtime".into(), json!(RUNTIMES[s.runtime as usize].0));
                row.insert("runtimeLabel".into(), json!(RUNTIMES[s.runtime as usize].1));
                row.insert("project".into(), json!(p.map(|p| p.path.clone())));
                row.insert("projectName".into(), json!(p.map(|p| p.name.clone())));
                row.insert("known".into(), json!(p.map(|p| p.known).unwrap_or(false)));
                row.insert("models".into(), json!(g.models.len()));
                Value::Object(row)
            })
            .collect();

        let mut totals = total.json(data, all);
        totals.insert("activeDays".into(), json!(active_days));
        totals.insert("models".into(), json!(models.len()));
        totals.insert("projects".into(), json!(projects.len()));
        totals.insert("firstDay".into(), json!(by_day.iter().find(|(_, g)| g.requests > 0).map(|(d, _)| d.to_string())));
        totals.insert("lastDay".into(), json!(by_day.iter().rev().find(|(_, g)| g.requests > 0).map(|(d, _)| d.to_string())));
        totals.insert("busiestHour".into(), json!(busiest));

        let scope_json = self.scope_json(scope, span);
        let filter_json = Self::filter_json(filter);

        json!({
            "scope": scope_json,
            "filter": filter_json,
            "totals": totals,
            "series": series,
            "byDay": days,
            "byModel": model_rows,
            "byProject": project_rows,
            "byRuntime": runtime_rows,
            "byHour": hour_rows,
            "sessions": session_rows,
            "sessionCount": session_count,
        })
    }

    /// Every request in a scope, newest first, narrowed by `filter` and capped at `cap`. The lowest record the
    /// index holds: one model call with its tokens and estimated cost. `requestCount` is the true number.
    pub fn requests(&self, scope: &Scope, filter: &Filter, cap: usize) -> Value {
        let data = self.data;
        let rates = self.rates();
        let mut picked = self.picked(scope, filter);
        picked.sort_by(|a, b| b.ts.cmp(&a.ts).then(a.session.cmp(&b.session)));
        let mut total = Group::default();
        for e in &picked {
            total.add(e, rates[e.model as usize].map(|p| p.request(e.t)), 0);
        }
        let all = total.tokens();
        let rows: Vec<Value> = picked
            .iter()
            .take(cap)
            .enumerate()
            .map(|(i, e)| {
                let model = &data.models[e.model as usize];
                let p = &data.projects[e.project as usize];
                let s = &data.sessions[e.session as usize];
                let price = rates[e.model as usize];
                let tokens: u64 = e.t.iter().sum();
                json!({
                    "key": format!("{}:{}:{}", s.id, e.ts, i),
                    "time": iso(e.ts),
                    "day": e.day.to_string(),
                    "hour": format!("{:02}", e.hour),
                    "model": model,
                    "modelName": price.map(|p| p.name.as_str()).unwrap_or(model),
                    "priced": price.is_some(),
                    "project": p.path,
                    "projectName": p.name,
                    "known": p.known,
                    "session": s.id,
                    "runtime": RUNTIMES[s.runtime as usize].0,
                    "runtimeLabel": RUNTIMES[s.runtime as usize].1,
                    "agent": e.agent,
                    "input": e.t[0],
                    "output": e.t[1],
                    "cacheWrite": e.t[2],
                    "cacheRead": e.t[3],
                    "tokens": tokens,
                    "cost": price.map(|p| (p.request(e.t) * 1_000_000.0).round() / 1_000_000.0),
                })
            })
            .collect();
        let span = match scope {
            Scope::Range(Some(days)) => Some((self.today - Duration::days((*days - 1).max(0)), self.today)),
            Scope::Span(from, to) => Some((*from, *to)),
            Scope::Day(day) => Some((*day, *day)),
            _ => None,
        };
        json!({
            "scope": self.scope_json(scope, span),
            "filter": Self::filter_json(filter),
            "totals": total.json(data, all),
            "requests": rows,
            "requestCount": picked.len(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::index::{fnv, FileEntry, Index};
    use super::super::prices::tests::sample as sample_prices;
    use super::*;
    use chrono::Timelike;

    fn utc(ts: i64) -> (NaiveDate, u32) {
        let t = chrono::DateTime::from_timestamp(ts, 0).unwrap();
        (t.date_naive(), t.hour())
    }

    fn at(text: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(text).unwrap().timestamp()
    }

    fn sample_index() -> Index {
        let mut index = Index::default();
        index.files.insert(
            "/c/-w-app/s1.jsonl".into(),
            FileEntry {
                runtime: "claude".into(),
                session: "s1".into(),
                models: vec!["model-a".into(), "model-b".into()],
                folders: vec!["/w/app".into(), "/w/app/.claude/worktrees/x".into()],
                events: vec![
                    (fnv("r1"), at("2026-03-01T09:00:00Z"), 0, 0, 1_000_000, 0, 0, 0),
                    (fnv("r2"), at("2026-03-01T09:02:00Z"), 0, 1, 0, 1_000_000, 0, 0),
                    (fnv("r3"), at("2026-03-01T15:00:00Z"), 1, 0, 100, 0, 0, 0),
                ],
                ..Default::default()
            },
        );
        // A resumed session repeats r2 and adds one request the next day.
        index.files.insert(
            "/c/-w-app/s2.jsonl".into(),
            FileEntry {
                runtime: "claude".into(),
                session: "s2".into(),
                models: vec!["model-a".into()],
                folders: vec!["/elsewhere/tool".into()],
                events: vec![(fnv("r2"), at("2026-03-01T09:02:00Z"), 0, 0, 0, 1_000_000, 0, 0), (fnv("r4"), at("2026-03-03T10:00:00Z"), 0, 0, 0, 0, 1_000_000, 1_000_000)],
                ..Default::default()
            },
        );
        index.files.insert(
            "/c/-w-app/s1/subagents/agent-1.jsonl".into(),
            FileEntry { runtime: "claude".into(), session: "s1".into(), agent: true, models: vec!["model-b".into()], folders: vec!["/w/app".into()], events: vec![(fnv("r5"), at("2026-03-01T09:03:00Z"), 0, 0, 50, 0, 0, 0)], ..Default::default() },
        );
        index.files.insert(
            "/x/rollout.jsonl".into(),
            FileEntry { runtime: "codex".into(), session: "cx1".into(), models: vec!["gpt-x".into()], folders: vec!["/w/app/sub".into()], events: vec![(fnv("c1"), at("2026-03-03T23:30:00Z"), 0, 0, 10, 20, 0, 30)], ..Default::default() },
        );
        index
    }

    fn sample_data() -> Data {
        flatten(&sample_index(), &[PathBuf::from("/w/app")], &utc)
    }

    #[test]
    fn folders_resolve_to_projects() {
        let repos = [PathBuf::from("/w/app"), PathBuf::from("/w/app/nested")];
        assert_eq!(resolve_project("/w/app/nested/src", &repos), ProjectRef { path: "/w/app/nested".into(), name: "nested".into(), known: true });
        assert_eq!(resolve_project("/w/app/.claude/worktrees/x", &repos).path, "/w/app");
        assert_eq!(resolve_project("/w/application", &repos), ProjectRef { path: "/w/application".into(), name: "application".into(), known: false });
        assert_eq!(resolve_project("/gone/repo/.claude/worktrees/y", &repos).path, "/gone/repo");
        assert_eq!(resolve_project("", &repos).name, "No folder recorded");
        // The root folder is a folder, not "no folder recorded".
        assert_eq!(resolve_project("/", &repos), ProjectRef { path: "/".into(), name: "/".into(), known: false });
    }

    #[test]
    fn a_request_in_two_transcripts_counts_once() {
        let data = sample_data();
        assert_eq!(data.duplicates, 1);
        assert_eq!(data.events.len(), 6);
        assert_eq!(data.sessions.len(), 3);
        assert_eq!(data.projects.iter().map(|p| p.path.as_str()).collect::<Vec<_>>(), vec!["/w/app", "/elsewhere/tool"]);
    }

    #[test]
    fn everything_adds_up() {
        let data = sample_data();
        let prices = sample_prices();
        let ctx = Ctx { data: &data, prices: &prices, today: NaiveDate::from_ymd_opt(2026, 3, 4).unwrap() };
        let r = ctx.report(&Scope::Range(None), &Filter::default(), 20);
        let t = &r["totals"];
        assert_eq!(t["input"], 1_000_160);
        assert_eq!(t["output"], 1_000_020);
        assert_eq!(t["cacheWrite"], 1_000_000);
        assert_eq!(t["cacheRead"], 1_000_030);
        assert_eq!(t["requests"], 6);
        assert_eq!(t["sessions"], 3);
        assert_eq!(t["activeDays"], 2);
        assert_eq!(t["firstDay"], "2026-03-01");
        assert_eq!(t["lastDay"], "2026-03-03");
        // model-a is priced: 1M input (4) + 1M output (20) + 1M cache write at input (4) + 1M cache read (0.2).
        assert!((t["cost"].as_f64().unwrap() - 28.2).abs() < 1e-6);
        assert_eq!(t["unpricedTokens"], 150 + 60);
        // r1 -> r2 is two minutes, r2 -> r5 one minute; the afternoon request is too far away to count.
        assert_eq!(t["activeSeconds"], 180);
        assert_eq!(t["agentTokens"], 50);

        let days = r["byDay"].as_array().unwrap();
        assert_eq!(days.len(), 3);
        assert_eq!(days[1]["day"], "2026-03-02");
        assert_eq!(days[1]["tokens"], 0);
        assert_eq!(days[1]["cost"], 0.0);
        assert_eq!(days[0]["m0"], 2_000_000);
        assert_eq!(days[0]["topProjectName"], "app");

        let models = r["byModel"].as_array().unwrap();
        assert_eq!(models[0]["id"], "model-a");
        assert_eq!(models[0]["name"], "Model A");
        assert_eq!(models[0]["priced"], true);
        assert_eq!(models[0]["priceFile"], "acme.json");
        let unpriced = models.iter().find(|m| m["id"] == "gpt-x").unwrap();
        assert_eq!(unpriced["cost"], Value::Null);
        assert_eq!(unpriced["priced"], false);
        assert_eq!(unpriced["runtime"], "Codex");
        assert_eq!(r["series"].as_array().unwrap().len(), 3);

        let projects = r["byProject"].as_array().unwrap();
        assert_eq!(projects[0]["project"], "/w/app");
        assert_eq!(projects[0]["known"], true);
        assert_eq!(projects[0]["sessions"], 2);
        assert_eq!(projects[1]["project"], "/elsewhere/tool");

        assert_eq!(r["byRuntime"][0]["label"], "Claude Code");
        assert_eq!(r["byHour"].as_array().unwrap().len(), 24);
        assert_eq!(r["byHour"][9]["requests"], 3);
        assert_eq!(t["busiestHour"], "09");

        let sessions = r["sessions"].as_array().unwrap();
        assert_eq!(r["sessionCount"], 3);
        assert_eq!(sessions[0]["id"], "s1");
        assert_eq!(sessions[0]["project"], "/w/app");
        assert_eq!(sessions[0]["first"], "2026-03-01T09:00:00Z");
        assert_eq!(sessions[2]["runtimeLabel"], "Codex");
    }

    #[test]
    fn filters_keep_only_the_matching_requests() {
        let data = sample_data();
        let prices = sample_prices();
        let ctx = Ctx { data: &data, prices: &prices, today: NaiveDate::from_ymd_opt(2026, 3, 4).unwrap() };

        let codex = ctx.report(&Scope::Range(None), &Filter { runtime: Some(1), ..Filter::default() }, 20);
        assert_eq!(codex["totals"]["requests"], 1);
        assert_eq!(codex["sessions"][0]["id"], "cx1");
        assert_eq!(codex["filter"]["runtime"], "codex");

        let nine = ctx.report(&Scope::Range(None), &Filter { hour: Some(9), ..Filter::default() }, 20);
        assert_eq!(nine["totals"]["requests"], 3);
        assert_eq!(nine["filter"]["hour"], "09");

        let agents = ctx.report(&Scope::Range(None), &Filter { agent: Some(true), ..Filter::default() }, 20);
        assert_eq!(agents["totals"]["tokens"], 50);

        let both = ctx.report(&Scope::Day(NaiveDate::from_ymd_opt(2026, 3, 1).unwrap()), &Filter { model: Some("model-b".into()), ..Filter::default() }, 20);
        assert_eq!(both["totals"]["requests"], 2);
        assert_eq!(both["byModel"].as_array().unwrap().len(), 1);

        let span = ctx.report(&Scope::Span(NaiveDate::from_ymd_opt(2026, 3, 2).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 3).unwrap()), &Filter::default(), 20);
        assert_eq!(span["totals"]["requests"], 2);
        assert_eq!(span["byDay"].as_array().unwrap().len(), 2);
        assert_eq!((span["scope"]["kind"].as_str(), span["scope"]["days"].is_null(), span["scope"]["to"].as_str()), (Some("range"), true, Some("2026-03-03")));

        // Models say which runtimes used them, one id per entry.
        let r = ctx.report(&Scope::Range(None), &Filter::default(), 20);
        assert_eq!(r["byModel"][0]["runtimes"], json!(["claude"]));
        assert_eq!(data.duplicates_by_file.get("/c/-w-app/s2.jsonl"), Some(&1));
        assert_eq!(data.counted_by_file.get("/c/-w-app/s1.jsonl"), Some(&3));
    }

    #[test]
    fn requests_are_the_lowest_record() {
        let data = sample_data();
        let prices = sample_prices();
        let ctx = Ctx { data: &data, prices: &prices, today: NaiveDate::from_ymd_opt(2026, 3, 4).unwrap() };
        let r = ctx.requests(&Scope::Range(None), &Filter::default(), 4);
        assert_eq!(r["requestCount"], 6);
        let rows = r["requests"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0]["time"], "2026-03-03T23:30:00Z");
        assert_eq!(rows[0]["runtime"], "codex");
        assert_eq!(rows[0]["cost"], Value::Null);
        assert_eq!(rows[0]["tokens"], 60);
        assert_eq!(r["totals"]["requests"], 6);
        let agent = ctx.requests(&Scope::Range(None), &Filter { agent: Some(true), ..Filter::default() }, 10);
        assert_eq!(agent["requests"][0]["session"], "s1");
        assert_eq!(agent["requests"][0]["agent"], true);
        let priced = ctx.requests(&Scope::Range(None), &Filter { model: Some("model-a".into()), ..Filter::default() }, 10);
        assert!((priced["requests"][0]["cost"].as_f64().unwrap() - 4.2).abs() < 1e-9); // 1M cache write at 4 + 1M cache read at 0.2
    }

    #[test]
    fn scopes_narrow_the_report() {
        let data = sample_data();
        let prices = sample_prices();
        let ctx = Ctx { data: &data, prices: &prices, today: NaiveDate::from_ymd_opt(2026, 3, 4).unwrap() };

        let recent = ctx.report(&Scope::Range(Some(2)), &Filter::default(), 20);
        assert_eq!(recent["totals"]["requests"], 2);
        assert_eq!(recent["byDay"].as_array().unwrap().len(), 2);
        assert_eq!(recent["scope"]["from"], "2026-03-03");

        let day = ctx.report(&Scope::Day(NaiveDate::from_ymd_opt(2026, 3, 3).unwrap()), &Filter::default(), 20);
        assert_eq!(day["totals"]["requests"], 2);
        assert_eq!(day["scope"]["previous"], "2026-03-01");
        assert_eq!(day["scope"]["next"], Value::Null);
        assert_eq!(day["byHour"][23]["requests"], 1);

        let model = ctx.report(&Scope::Model("model-b".into()), &Filter::default(), 20);
        assert_eq!(model["totals"]["tokens"], 150);
        assert_eq!(model["scope"]["priced"], false);
        assert_eq!(model["scope"]["seen"], true);
        assert_eq!(ctx.report(&Scope::Model("nope".into()), &Filter::default(), 20)["scope"]["seen"], false);

        let project = ctx.report(&Scope::Project("/elsewhere/tool".into()), &Filter::default(), 20);
        assert_eq!(project["totals"]["requests"], 1);
        assert_eq!(project["scope"]["known"], false);
        assert_eq!(project["sessions"][0]["id"], "s2");
        let none = ctx.report(&Scope::Project("/nowhere".into()), &Filter::default(), 20);
        assert_eq!(none["scope"]["seen"], false);
        assert_eq!(none["totals"]["tokens"], 0);

        let capped = ctx.report(&Scope::Range(None), &Filter::default(), 1);
        assert_eq!(capped["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(capped["sessionCount"], 3);

        let week = ctx.quick(NaiveDate::from_ymd_opt(2026, 3, 2).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 4).unwrap());
        assert_eq!(week["requests"], 2);
        assert_eq!(week["sessions"], 2);
    }
}
