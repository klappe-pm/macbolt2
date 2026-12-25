//! Rules edited in MacBolt (docs/config-store.md, "Editing rules"): the store owns rule text, so a rule is saved
//! into the `rules` table with a revision (actor `macbolt`) and marked as edited until shared-components/rules
//! holds it as saved. A project rule may override global or common rules: an entry of its `overrides`
//! (`[{rule, override, reason, setAt}]`, the shape `@shared-components/rules` gives) names the rule, and the rule
//! stops applying to the project rule's projects only while `override` is true. Without that, a global rule wins.
//! `effective` applies the same precedence as the component's `resolveFor`. Nothing here knows a real rule.

use super::related;
use super::rules;
use super::secrets;
use super::store::{self, Row, Tally};
use crate::util::{self, Preview};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

pub const TIERS: [&str; 3] = ["global", "common", "project"];
/// Tiers a project rule may override.
pub const OVERRIDABLE: [&str; 2] = ["global", "common"];

/// A rule id as the rules folder's tests require it: lower case words of letters and digits joined by dashes.
pub fn new_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 96 && id.split('-').all(|w| !w.is_empty() && w.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()))
}

/// One entry of a project rule's `overrides`.
#[derive(Debug, Clone, PartialEq)]
pub struct Override {
    pub rule: String,
    pub on: bool,
    pub reason: String,
    pub set_at: Option<String>,
}

impl Override {
    pub fn to_json(&self) -> Value {
        json!({ "rule": self.rule, "override": self.on, "reason": self.reason, "setAt": self.set_at })
    }
}

/// A live rule of the store.
#[derive(Debug, Clone)]
pub struct Live {
    pub row_id: i64,
    pub id: String,
    pub title: String,
    pub area: String,
    pub tier: String,
    pub projects: Vec<String>,
    pub opted_out: Vec<String>,
    pub value: Value,
    pub body_sha: Option<String>,
    pub withheld: bool,
    pub source_id: Option<i64>,
    pub ord: i64,
    pub edited: Option<Value>,
}

impl Live {
    pub fn overrides(&self) -> Vec<Override> {
        overrides_of(&self.value)
    }
    /// True when the rule reaches `project` by its tier and lists, before any override.
    pub fn reaches(&self, project: &str) -> bool {
        match self.tier.as_str() {
            "global" => true,
            "common" => !self.opted_out.iter().any(|p| p == project),
            "project" => self.projects.iter().any(|p| p == project),
            _ => false,
        }
    }
    pub fn short(&self) -> Value {
        json!({ "id": self.id, "title": self.title, "area": self.area, "tier": self.tier, "rowId": self.row_id })
    }
}

fn str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

fn list_col(s: Option<String>) -> Vec<String> {
    s.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()).map(|v| str_list(Some(&v))).unwrap_or_default()
}

pub fn overrides_of(value: &Value) -> Vec<Override> {
    value
        .get("overrides")
        .and_then(|o| o.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|o| {
                    Some(Override {
                        rule: o.get("rule")?.as_str()?.to_string(),
                        on: o.get("override").and_then(|b| b.as_bool()).unwrap_or(false),
                        reason: o.get("reason").and_then(|r| r.as_str()).unwrap_or("").to_string(),
                        set_at: o.get("setAt").and_then(|r| r.as_str()).map(String::from),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Every live rule, in index order (`ord`, which the import takes from rules.json's order and a new rule
/// extends), as `resolveFor` reads them.
pub fn live_rules(conn: &Connection) -> Result<Vec<Live>> {
    let mut st = conn.prepare(
        "SELECT id, key, title, area, tier, projects_json, opted_out_json, value_json, body_sha, withheld, source_id, ord, extra_json FROM rules WHERE deleted_at IS NULL ORDER BY ord, key",
    )?;
    let rows = st.query_map([], |r| {
        let value: Option<String> = r.get(7)?;
        let extra: Option<String> = r.get(12)?;
        Ok(Live {
            row_id: r.get(0)?,
            id: r.get(1)?,
            title: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            area: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
            tier: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
            projects: list_col(r.get(5)?),
            opted_out: list_col(r.get(6)?),
            value: value.as_deref().and_then(|v| serde_json::from_str(v).ok()).unwrap_or(Value::Null),
            body_sha: r.get(8)?,
            withheld: r.get::<_, Option<i64>>(9)?.unwrap_or(0) != 0,
            source_id: r.get(10)?,
            ord: r.get(11)?,
            edited: extra.as_deref().and_then(|e| serde_json::from_str::<Value>(e).ok()).and_then(|e| e.get("edit").cloned()),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn body_text(conn: &Connection, r: &Live) -> Option<String> {
    rules::body(conn, r.body_sha.as_deref()).map(|b| String::from_utf8_lossy(&b).to_string())
}

/// A section split as the editor shows it: the `## ` heading, the `Tier:` line under it (when there is one)
/// and the text after them.
pub struct Parts {
    pub tier_line: Option<String>,
    pub text: String,
}

pub fn split(section: &str) -> Parts {
    let mut lines = section.lines().peekable();
    if lines.peek().is_some_and(|l| l.starts_with("## ")) {
        lines.next();
    }
    while lines.peek().is_some_and(|l| l.trim().is_empty()) {
        lines.next();
    }
    let tier_line = if lines.peek().is_some_and(|l| l.starts_with("Tier:")) { lines.next().map(String::from) } else { None };
    while lines.peek().is_some_and(|l| l.trim().is_empty()) {
        lines.next();
    }
    let text: Vec<&str> = lines.collect();
    let text = text.join("\n");
    Parts { tier_line, text: if text.is_empty() { text } else { format!("{}\n", text.trim_end()) } }
}

fn join_words(items: &[String]) -> String {
    match items.len() {
        0 => String::new(),
        1 => items[0].clone(),
        n => format!("{} and {}", items[..n - 1].join(", "), items[n - 1]),
    }
}

/// The `Tier:` line the rules folder states first under each heading, naming every project, glob and the user
/// level, as its tests require.
pub fn tier_line(entry: &Value, overridden_titles: &[String]) -> String {
    let tier = entry.get("tier").and_then(|t| t.as_str()).unwrap_or("");
    let projects = str_list(entry.get("projects"));
    let opted = str_list(entry.get("optedOut"));
    let globs = str_list(entry.get("globs"));
    let user = entry.get("userLevel").and_then(|u| u.as_bool()).unwrap_or(false);
    match tier {
        "global" => "Tier: global. Every project receives it, and it overrides a project's own instruction files and plans.".into(),
        "common" if opted.is_empty() => "Tier: common. Every project receives it, and a project may opt out in its layer.".into(),
        "common" => format!("Tier: common. Every project receives it except these, which have opted out: {}.", join_words(&opted)),
        _ => {
            let mut s = format!("Tier: project. It reaches {}the projects {}.", if user { "the user level and " } else { "" }, join_words(&projects));
            if !globs.is_empty() {
                s.push_str(&format!(" It applies to files matching {}.", join_words(&globs.iter().map(|g| format!("`{g}`")).collect::<Vec<_>>())));
            }
            if !overridden_titles.is_empty() {
                s.push_str(&format!(" For these projects it replaces {}.", join_words(overridden_titles)));
            }
            s
        }
    }
}

/// The parts of an entry that the tier line states.
fn tier_facts(entry: &Value) -> Value {
    let on: Vec<String> = overrides_of(entry).into_iter().filter(|o| o.on).map(|o| o.rule).collect();
    json!([entry.get("tier"), entry.get("projects"), entry.get("optedOut"), entry.get("globs"), entry.get("userLevel"), on])
}

/// What one save asks for, checked.
pub struct Draft {
    pub id: String,
    pub title: String,
    pub area: String,
    pub tier: String,
    pub projects: Vec<String>,
    pub text: String,
    pub overrides: Vec<Override>,
}

impl Draft {
    /// What the related check reads of a draft, without its overrides: id, title, area, tier, projects and text.
    pub fn base_key(&self) -> String {
        let projects: Vec<&String> = if self.tier == "project" { self.projects.iter().collect() } else { Vec::new() };
        store::sha_hex(json!([self.id, self.title, self.area, self.tier, projects, self.text.trim_end()]).to_string().as_bytes())
    }
    /// Each override as `(rule, on)`. Reasons are not part of what was checked: they are never sent to the CLI.
    pub fn override_pairs(&self) -> Vec<(String, bool)> {
        self.overrides.iter().map(|o| (o.rule.clone(), o.on)).collect()
    }
    /// The draft as the related check saw it: `base_key` and the override pairs. Reasons are left out.
    pub fn check_key(&self) -> String {
        store::sha_hex(json!([self.base_key(), self.override_pairs()]).to_string().as_bytes())
    }
}

/// A stored rule as a draft, to tell whether a save changes what the related check reads.
pub fn draft_of(conn: &Connection, r: &Live) -> Draft {
    let text = body_text(conn, r).map(|b| split(&b).text).unwrap_or_default();
    Draft { id: r.id.clone(), title: r.title.clone(), area: r.area.clone(), tier: r.tier.clone(), projects: r.projects.clone(), text, overrides: r.overrides() }
}

/// A real calendar date written YYYY-MM-DD, as the component's `isDate` takes it.
pub fn is_date(s: &str) -> bool {
    s.len() == 10 && chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok_and(|d| d.format("%Y-%m-%d").to_string() == s)
}

fn s_field(v: &Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).map(str::trim).unwrap_or("").to_string()
}

/// Reads `rule` of a save or a related check. `strict` (a save) refuses what the rules folder would not take.
pub fn draft(rule: &Value, strict: bool) -> Result<Draft> {
    let id = s_field(rule, "id");
    let title = s_field(rule, "title");
    let area = s_field(rule, "area");
    let tier = s_field(rule, "tier");
    let projects: Vec<String> = str_list(rule.get("projects")).into_iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect();
    let mut text = rule.get("body").and_then(|b| b.as_str()).unwrap_or("").to_string();
    // A whole section given as the body: keep only what is under its heading and tier line.
    if text.trim_start().starts_with("## ") {
        text = split(text.trim_start()).text;
    }
    let mut overrides = Vec::new();
    if let Some(list) = rule.get("overrides") {
        let Some(list) = list.as_array() else { bail!("overrides is a list of {{rule, override, reason}}") };
        for o in list {
            overrides.push(Override {
                rule: s_field(o, "rule"),
                on: o.get("override").and_then(|b| b.as_bool()).unwrap_or(false),
                reason: o.get("reason").and_then(|r| r.as_str()).map(str::trim).unwrap_or("").to_string(),
                set_at: o.get("setAt").and_then(|r| r.as_str()).map(String::from),
            });
        }
    }
    if strict {
        if !new_id_ok(&id) {
            bail!("A rule id is lower case words of letters and digits joined by dashes, such as example-rule.");
        }
        if title.is_empty() || rules::slug(&title).trim_matches('-').is_empty() {
            bail!("A rule needs a title with at least one letter or digit.");
        }
        if title.contains('\n') {
            bail!("A title is one line.");
        }
        if !TIERS.contains(&tier.as_str()) {
            bail!("tier is global, common or project, not {tier}");
        }
        if tier == "project" && projects.is_empty() {
            bail!("A project rule names at least one project.");
        }
        if tier != "project" && !projects.is_empty() {
            bail!("Only a project rule names projects.");
        }
        if projects.iter().any(|p| !rules::id_ok(p)) {
            bail!("A project is named by its id: letters, digits, dashes, dots and underscores.");
        }
        if text.trim().is_empty() {
            bail!("A rule needs its text.");
        }
        if !overrides.is_empty() && tier != "project" {
            bail!("Only a project rule overrides other rules.");
        }
        let mut seen = BTreeSet::new();
        for o in &overrides {
            if o.rule.is_empty() {
                bail!("The override is on, but no rule is selected for it to override. Select a global or common rule, or turn the override off.");
            }
            if o.rule == id {
                bail!("A rule cannot override itself.");
            }
            if !seen.insert(o.rule.clone()) {
                bail!("{} is selected twice.", o.rule);
            }
            if o.reason.is_empty() {
                bail!("Say why {} overrides {}: each override gives a reason.", if id.is_empty() { "this rule" } else { id.as_str() }, o.rule);
            }
        }
    }
    Ok(Draft { id, title, area, tier, projects, text, overrides })
}

/// For each active override: the rule it names and the projects (of the draft's) where that rule stops applying.
pub fn stops_applying(all: &[Live], projects: &[String], overrides: &[Override]) -> Vec<Value> {
    overrides
        .iter()
        .filter(|o| o.on)
        .filter_map(|o| {
            let t = all.iter().find(|r| r.id == o.rule)?;
            let reached: Vec<&String> = projects.iter().filter(|p| t.reaches(p)).collect();
            Some(json!({ "rule": t.id, "title": t.title, "tier": t.tier, "projects": reached }))
        })
        .collect()
}

fn canonical_entry(d: &Draft, old: Option<&Value>, overrides: &[Override]) -> Value {
    let anchor = rules::slug(&d.title);
    let path = format!("{}/RULES.md", d.area);
    let get = |k: &str| old.and_then(|o| o.get(k)).cloned();
    let mut m = Map::new();
    m.insert("id".into(), json!(d.id));
    m.insert("title".into(), json!(d.title));
    m.insert("area".into(), json!(d.area));
    m.insert("tier".into(), json!(d.tier));
    if d.tier == "project" {
        m.insert("projects".into(), json!(d.projects));
        for k in ["globs", "userLevel"] {
            if let Some(v) = get(k) {
                m.insert(k.into(), v);
            }
        }
    }
    if d.tier == "common" {
        if let Some(v) = get("optedOut") {
            m.insert("optedOut".into(), v);
        }
    }
    if !overrides.is_empty() {
        m.insert("overrides".into(), Value::Array(overrides.iter().map(Override::to_json).collect()));
    }
    m.insert("path".into(), json!(path));
    m.insert("anchor".into(), json!(anchor));
    m.insert("sources".into(), get("sources").unwrap_or(json!([])));
    // Anything else the index holds for the rule stays, after the known keys.
    if let Some(Value::Object(o)) = old {
        for (k, v) in o {
            if !m.contains_key(k) && !["projects", "globs", "userLevel", "optedOut", "overrides"].contains(&k.as_str()) {
                m.insert(k.clone(), v.clone());
            }
        }
    }
    Value::Object(m)
}

/// Related check states in which the CLI could not be asked, so the pre-check alone may stand, if the save says
/// so (`checkSkipped` with a `reason`). `failed` and `invalid` are not among them: the check is run again.
pub const SKIPPABLE: [&str; 3] = ["missing", "timeout", "signed-out"];

/// The related check a save used, for its revision.
pub struct UsedCheck {
    pub id: String,
    pub note: String,
}

fn answer_of<'a>(answers: &'a Value, id: &str) -> Option<&'a str> {
    answers.as_array()?.iter().find(|a| a.get("id").and_then(|i| i.as_str()) == Some(id)).and_then(|a| a.get("answer")).and_then(|a| a.as_str())
}

/// A save that changes what the related check reads (a new rule, or another id, title, area, tier, projects,
/// text or override setting; a reason alone is not read) needs the check `configstore.rules.related` recorded
/// for that draft (`checkId`). The overrides may differ from those checked only by turning on a rule the check
/// named and the person answered "override". Each conflict and needs-override of the semantic check is answered
/// override or keep. When the CLI could not be asked (`SKIPPABLE`), the save says so with `checkSkipped: true`
/// and a `reason`, which the revision records.
pub fn enforce_check(conn: &Connection, d: &Draft, before: Option<&Draft>, answers: &Value, args: &Value) -> Result<Option<UsedCheck>> {
    if before.is_some_and(|b| b.check_key() == d.check_key()) {
        return Ok(None);
    }
    let Some(id) = args.get("checkId").and_then(|c| c.as_str()).filter(|c| !c.is_empty()) else {
        bail!("Check the related rules first (configstore.rules.related, confirmed), then save with the checkId it gives.");
    };
    let Some(c) = related::load_check(conn, id)? else { bail!("No related check {id} is recorded (each is used by one save): check again.") };
    if c.base != d.base_key() {
        bail!("The rule changed since the related check: check again before saving.");
    }
    let now = d.override_pairs();
    for (rule, on) in &now {
        let same = c.overrides.iter().any(|(r, o)| r == rule && o == on);
        let answered = *on && c.items.contains(rule) && answer_of(answers, rule) == Some("override");
        if !same && !answered {
            bail!("The overrides changed since the related check ({rule}): check again before saving.");
        }
    }
    if let Some((rule, _)) = c.overrides.iter().find(|(r, on)| *on && !now.iter().any(|(n, o)| n == r && *o)) {
        bail!("{rule} was overridden when the related check ran, so it was not checked: check again before saving.");
    }
    let open: Vec<&str> = c.must.iter().map(String::as_str).filter(|m| !matches!(answer_of(answers, m), Some("override") | Some("keep"))).collect();
    if !open.is_empty() {
        bail!("Answer each conflict and needs-override the related check found, override or keep: {}.", open.join(", "));
    }
    if let Some(m) = c.must.iter().find(|m| answer_of(answers, m) == Some("override") && !now.iter().any(|(r, o)| r == *m && *o)) {
        bail!("{m} is answered override, but this rule does not override it: select it, or answer keep.");
    }
    let skipped = args.get("checkSkipped").and_then(|b| b.as_bool()).unwrap_or(false);
    let reason = args.get("reason").and_then(|r| r.as_str()).map(str::trim).unwrap_or("");
    let note = match c.state.as_str() {
        "ok" => format!("related check {id}"),
        s if SKIPPABLE.contains(&s) => {
            if !skipped || reason.is_empty() {
                bail!("The related check could not ask the Claude Code CLI ({s}). To save on the pre-check alone, save with checkSkipped and a reason.");
            }
            format!("related check {id} skipped ({s}): {}", reason.chars().take(300).collect::<String>())
        }
        s => bail!("The related check did not finish ({s}): check again before saving."),
    };
    Ok(Some(UsedCheck { id: id.to_string(), note }))
}

/// `configstore.rules.save {rule: {id, title, area, tier, projects?, body, overrides?}, answers?, checkId?,
/// checkSkipped?, reason?, confirm?}`.
pub fn save(args: &Value) -> Result<Value> {
    if !store::exists() {
        return Ok(json!({ "available": false, "reason": "Nothing has been imported yet.", "fix": "Import first, with shared-components/rules on this Mac." }));
    }
    let conn = store::open(false)?;
    let rule = args.get("rule").cloned().unwrap_or(Value::Null);
    let d = draft(&rule, true)?;
    let all = live_rules(&conn)?;
    if all.is_empty() {
        return Ok(json!({ "available": false, "reason": "The store holds no rules yet.", "fix": rules::MERGE_FIX }));
    }
    let areas: BTreeSet<&str> = all.iter().map(|r| r.area.as_str()).filter(|a| !a.is_empty()).collect();
    if !areas.contains(d.area.as_str()) {
        bail!("{} is not an area of the rules. Pick one of: {}.", d.area, areas.into_iter().collect::<Vec<_>>().join(", "));
    }
    let existing = all.iter().find(|r| r.id == d.id);
    // "New project rule" sends `create: true`, so an id already taken is refused rather than overwriting that rule
    // (a global rule silently becoming this project rule).
    if existing.is_some() && args.get("create").and_then(|c| c.as_bool()).unwrap_or(false) {
        bail!("{} is already a rule of the store: pick another id, or edit that rule.", d.id);
    }
    if existing.is_some_and(|r| r.withheld) {
        bail!("The store keeps no text for {} (it looks like it holds a credential), so it cannot be edited here.", d.id);
    }
    if existing.is_some_and(|r| r.tier != d.tier) && !OVERRIDABLE.contains(&d.tier.as_str()) {
        if let Some(by) = all.iter().find(|r| r.overrides().iter().any(|o| o.rule == d.id)) {
            bail!("{} overrides {}, and only a global or common rule can be overridden: remove that override first.", by.id, d.id);
        }
    }
    let anchor = rules::slug(&d.title);
    if let Some(clash) = all.iter().find(|r| r.id != d.id && r.area == d.area && rules::slug(&r.title) == anchor) {
        bail!("{} in {} already has the title {}: two rules of one area cannot share a heading.", clash.id, d.area, clash.title);
    }
    for o in &d.overrides {
        let Some(t) = all.iter().find(|r| r.id == o.rule) else { bail!("No rule {} in the store to override.", o.rule) };
        if !OVERRIDABLE.contains(&t.tier.as_str()) {
            bail!("{} is a {} rule: a project rule overrides only a global or common rule.", t.id, if t.tier.is_empty() { "tierless" } else { t.tier.as_str() });
        }
    }
    // setAt (a date, YYYY-MM-DD, as the component requires): kept while an entry's switch is as it was, set to
    // today when it is new or flipped.
    let at = store::now();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let before = existing.map(|r| r.overrides()).unwrap_or_default();
    let overrides: Vec<Override> = d
        .overrides
        .iter()
        .map(|o| {
            let kept = before.iter().find(|b| b.rule == o.rule && b.on == o.on).and_then(|b| b.set_at.clone());
            Override { set_at: Some(kept.unwrap_or_else(|| today.clone())), ..o.clone() }
        })
        .collect();
    let entry = canonical_entry(&d, existing.map(|r| &r.value), &overrides);
    let titles: Vec<String> = overrides.iter().filter(|o| o.on).filter_map(|o| all.iter().find(|r| r.id == o.rule).map(|r| r.title.clone())).collect();
    let old_body = existing.and_then(|r| body_text(&conn, r));
    let reuse = existing.zip(old_body.as_deref()).and_then(|(r, b)| (tier_facts(&r.value) == tier_facts(&entry)).then(|| split(b).tier_line).flatten());
    let line = reuse.unwrap_or_else(|| tier_line(&entry, &titles));
    let section = format!("## {}\n\n{}\n\n{}\n", d.title, line, d.text.trim_end());
    if secrets::text_withheld(section.as_bytes()) {
        bail!("The rule text looks like it holds a credential. Name it by reference (secret://...), not by value.");
    }
    let stops = stops_applying(&all, &d.projects, &overrides);
    let changed_text = old_body.as_deref() != Some(section.as_str());
    let words = |s: &Value| {
        let projects = str_list(s.get("projects"));
        format!(
            "{} ({}) {}",
            s["title"].as_str().unwrap_or(""),
            s["tier"].as_str().unwrap_or(""),
            if projects.is_empty() { "for none of its projects (it does not reach them)".to_string() } else { format!("for {}", join_words(&projects)) }
        )
    };
    let stop_words = if stops.is_empty() { "No global or common rule stops applying.".to_string() } else { format!("While its override is on, these stop applying: {}.", stops.iter().map(words).collect::<Vec<_>>().join("; ")) };
    let preview = Preview {
        effect: format!(
            "{} the {} rule {} in MacBolt's configuration store, with a revision{}. shared-components/rules is not changed until the rules are exported. {}",
            if existing.is_some() { "Saves" } else { "Adds" },
            d.tier,
            d.id,
            if existing.is_some() && !changed_text { " (the text is as it was)" } else { "" },
            match existing.filter(|r| r.tier != d.tier) {
                Some(r) => format!("{stop_words} Its tier changes from {} to {}, so the projects it reaches change.", if r.tier.is_empty() { "none" } else { r.tier.as_str() }, d.tier),
                None => stop_words,
            }
        ),
        command: format!("configstore.rules.save {}", d.id),
        cwd: None,
        destructive: existing.is_some() || !stops.is_empty(),
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["stopsApplying"] = json!(stops);
        v["section"] = json!(section);
        return Ok(v);
    }
    let answers = args.get("answers").filter(|a| a.is_array()).cloned().unwrap_or(json!([]));
    let before_draft = existing.map(|r| draft_of(&conn, r));
    let check = enforce_check(&conn, &d, before_draft.as_ref(), &answers, args)?;
    let body_sha = store::put_blob(&conn, section.as_bytes())?;
    let source = existing.filter(|r| r.area == d.area).and_then(|r| r.source_id);
    let source_path: Option<String> = match source {
        Some(sid) => conn.query_row("SELECT origin || ':' || path FROM sources WHERE id = ?1", params![sid], |r| r.get(0)).optional()?,
        None => None,
    };
    let ord = match existing {
        Some(r) => r.ord,
        None => conn.query_row("SELECT coalesce(max(ord), -1) + 1 FROM rules", [], |r| r.get(0))?,
    };
    let j = |k: &str| entry.get(k).map(|v| v.to_string());
    let mut row = Row::new("rules", "global", &d.id)
        .col("title", d.title.as_str())
        .col("area", d.area.as_str())
        .col("tier", d.tier.as_str())
        .col("projects_json", j("projects"))
        .col("opted_out_json", j("optedOut"))
        .col("globs_json", j("globs"))
        .col("user_level", entry.get("userLevel").and_then(|v| v.as_bool()).map(|b| b as i64))
        .col("path", format!("{}/RULES.md", d.area))
        .col("anchor", anchor.as_str())
        .col("body_sha", body_sha.as_str())
        .col("size", section.len() as i64)
        .col("withheld", 0);
    row.value = Some(entry.clone());
    row.extra = Some(json!({ "edit": { "at": at, "actor": "macbolt", "answers": answers, "check": check.as_ref().map(|c| c.note.clone()) } }));
    row.source = None;
    row.pointer = Some(format!("#{anchor}"));
    row.ord = ord;
    let reason = format!(
        "Saved in MacBolt{}{}.",
        if stops.is_empty() { String::new() } else { format!("; overrides {}", stops.iter().filter_map(|s| s["rule"].as_str()).collect::<Vec<_>>().join(", ")) },
        check.as_ref().map(|c| format!("; {}", c.note.trim_end_matches('.'))).unwrap_or_default()
    );
    let tx = conn.unchecked_transaction()?;
    let mut tally = Tally::default();
    store::upsert_as(&tx, &row, source, source_path.as_deref(), None, "macbolt", Some(&reason), &at, &mut tally)?;
    // A check is used once.
    if let Some(c) = &check {
        related::forget_check(&tx, &c.id)?;
    }
    tx.commit()?;
    store::fix_modes()?;
    let row_id: i64 = conn.query_row("SELECT id FROM rules WHERE scope = 'global' AND key = ?1", params![d.id], |r| r.get(0))?;
    Ok(json!({
        "done": true,
        "ok": true,
        "message": format!("{} {}. Export the rules to put it in shared-components/rules.", if existing.is_some() { "Saved" } else { "Added" }, d.id),
        "id": d.id,
        "rowId": row_id,
        "stopsApplying": stops,
        "revision": tally.added + tally.changed > 0,
    }))
}

/// For the rule screen: the editable parts, its overrides with where each applies, the project rules that
/// override it, and whether it is edited in MacBolt and not yet exported.
pub fn item_more(conn: &Connection, key: &str) -> Result<Map<String, Value>> {
    let all = live_rules(conn)?;
    let mut out = Map::new();
    let Some(me) = all.iter().find(|r| r.id == key) else { return Ok(out) };
    let body = body_text(conn, me);
    let parts = body.as_deref().map(split);
    out.insert("parts".into(), json!(parts.map(|p| json!({ "tierLine": p.tier_line, "text": p.text }))));
    let overrides: Vec<Value> = me
        .overrides()
        .iter()
        .map(|o| {
            let t = all.iter().find(|r| r.id == o.rule);
            let projects: Vec<&String> = match t {
                Some(t) if o.on && OVERRIDABLE.contains(&t.tier.as_str()) => me.projects.iter().filter(|p| t.reaches(p)).collect(),
                _ => Vec::new(),
            };
            json!({
                "rule": o.rule, "override": o.on, "reason": o.reason, "setAt": o.set_at,
                "target": t.map(|t| t.short()),
                "projects": projects,
                "state": match t { None => "missing", Some(t) if !OVERRIDABLE.contains(&t.tier.as_str()) => "not-overridable", Some(_) if !o.on => "off", Some(_) => "active" },
            })
        })
        .collect();
    out.insert("overrides".into(), json!(overrides));
    let by: Vec<Value> = all
        .iter()
        .filter(|r| r.tier == "project")
        .filter_map(|r| {
            let o = r.overrides().into_iter().find(|o| o.rule == me.id)?;
            let projects: Vec<&String> = if o.on { r.projects.iter().filter(|p| me.reaches(p)).collect() } else { Vec::new() };
            Some(json!({ "rule": r.short(), "override": o.on, "reason": o.reason, "setAt": o.set_at, "projects": projects }))
        })
        .collect();
    out.insert("overriddenBy".into(), json!(by));
    out.insert("edited".into(), me.edited.clone().unwrap_or(Value::Null));
    Ok(out)
}

/// Every project the rules or the store name, sorted.
fn projects_known(conn: &Connection, all: &[Live]) -> Result<Vec<String>> {
    let mut set: BTreeSet<String> = BTreeSet::new();
    for r in all {
        set.extend(r.projects.iter().cloned());
        set.extend(r.opted_out.iter().cloned());
    }
    let mut st = conn.prepare("SELECT key FROM scopes WHERE deleted_at IS NULL")?;
    for k in st.query_map([], |r| r.get::<_, String>(0))? {
        let k = k?;
        if k != "global" {
            set.insert(k);
        }
    }
    Ok(set.into_iter().collect())
}

/// The precedence of `resolveFor`: the rules that reach a project by their tier, less each global or common
/// rule that a project rule reaching the same project names in `overrides` with the switch on. Index order
/// (`ord`) decides both lists' order and which rule is first in `by`. An override that is on but has no reason
/// or no `setAt` date is one the component's `validateRules` rejects: it is not applied (the rule it names
/// stays), and a note says so.
pub fn resolve(all: &[Live], project: &str) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    let mut reaching: Vec<&Live> = all.iter().filter(|r| r.reaches(project)).collect();
    reaching.sort_by_key(|r| r.ord);
    let mut overridden: Vec<(String, Vec<Value>)> = Vec::new();
    let mut notes: Vec<Value> = Vec::new();
    for r in reaching.iter().filter(|r| r.tier == "project") {
        for o in r.overrides() {
            let target = all.iter().find(|t| t.id == o.rule);
            match target {
                None => notes.push(json!({ "rule": r.id, "target": o.rule, "note": "names a rule the store does not hold" })),
                Some(t) if !OVERRIDABLE.contains(&t.tier.as_str()) => notes.push(json!({ "rule": r.id, "target": o.rule, "note": "names a rule that is not global or common, so it overrides nothing" })),
                Some(_) if !o.on => notes.push(json!({ "rule": r.id, "target": o.rule, "note": "names it with the override off, so both apply" })),
                Some(_) if o.reason.trim().is_empty() || !o.set_at.as_deref().is_some_and(is_date) => notes.push(json!({
                    "rule": r.id, "target": o.rule,
                    "note": "has the override on without a reason or a setAt date, which the rules component rejects, so it is not applied and both apply"
                })),
                Some(t) if !t.reaches(project) => {}
                Some(t) => {
                    let by = json!({ "id": r.id, "title": r.title, "rowId": r.row_id, "reason": o.reason, "setAt": o.set_at });
                    match overridden.iter_mut().find(|(id, _)| *id == t.id) {
                        Some((_, list)) => list.push(by),
                        None => overridden.push((t.id.clone(), vec![by])),
                    }
                }
            }
        }
    }
    let effective: Vec<Value> = reaching
        .iter()
        .filter(|r| !overridden.iter().any(|(id, _)| *id == r.id))
        .map(|r| {
            let mut v = r.short();
            v["via"] = json!(match r.tier.as_str() {
                "global" => "global: every project",
                "common" => "common: every project that has not opted out",
                _ => "project: names this project",
            });
            v
        })
        .collect();
    // In index order, as resolveFor lists them.
    let over: Vec<Value> = reaching
        .iter()
        .filter_map(|t| {
            let (_, by) = overridden.iter().find(|(id, _)| *id == t.id)?;
            let mut v = t.short();
            v["by"] = json!(by);
            Some(v)
        })
        .collect();
    (effective, over, notes)
}

/// `configstore.rules.effective {project?}`: without a project, the projects known; with one, its rules.
pub fn effective(args: &Value) -> Result<Value> {
    if !store::exists() {
        return Ok(json!({ "available": false, "exists": false, "reason": "Nothing has been imported yet.", "fix": "Import first.", "projects": [] }));
    }
    let conn = store::open(false)?;
    let all = live_rules(&conn)?;
    let projects = projects_known(&conn, &all)?;
    let Some(project) = util::arg_opt::<String>(args, "project").map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) else {
        return Ok(json!({ "available": true, "projects": projects, "rules": all.len() }));
    };
    if !rules::id_ok(&project) {
        bail!("not a project id: {project}");
    }
    let (effective, overridden, notes) = resolve(&all, &project);
    Ok(json!({ "available": true, "project": project, "known": projects.contains(&project), "projects": projects, "effective": effective, "overridden": overridden, "notes": notes }))
}
