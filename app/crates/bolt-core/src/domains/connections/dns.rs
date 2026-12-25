//! dns: domains and DNS records across Porkbun, GoDaddy, Cloudflare, Namecheap and Vercel.
//! Keys live in the Keychain; requests are built and read by the pure functions in `providers`.

use super::http;
use super::providers::{self, Creds, Domain, Plan, ProviderDef, Record, RecordInput, Send, PROVIDERS};
use super::vercel::{self, Off};
use super::{cache_clear, cache_read, cache_write, now_iso, CACHE_SECS};
use crate::util::{self, arg, arg_opt};
use anyhow::{anyhow, Result};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "dns.providers" => Some(providers_list(args)),
        "dns.setKey" => Some(set_key(args)),
        "dns.removeKey" => Some(remove_key(args)),
        "dns.domains" => Some(domains(args)),
        "dns.records" => Some(records(args)),
        "dns.saveRecord" => Some(save_record(args)),
        "dns.deleteRecord" => Some(delete_record(args)),
        _ => None,
    }
}

fn missing_fields(p: &ProviderDef) -> Vec<&'static str> {
    p.fields.iter().filter(|f| !util::secret_exists(&providers::keychain_account(p.id, f.key))).map(|f| f.label).collect()
}

/// The stored key for a provider, or `None` when any part is missing. Never returned to the page.
fn creds_for(p: &ProviderDef) -> Option<Creds> {
    let mut out = Creds::new();
    for f in p.fields {
        out.insert(f.key.to_string(), util::secret_get(&providers::keychain_account(p.id, f.key))?);
    }
    Some(out)
}

/// Whether the `vercel` CLI is signed in, from the answer `vercel::whoami` keeps for five minutes.
fn vercel_signed_in(refresh: bool) -> (&'static str, Option<String>) {
    if !util::has_tool("vercel") {
        return ("not-installed", None);
    }
    match vercel::whoami(refresh) {
        Ok(Some(v)) => ("signed-in", super::str_of(&v, "username")),
        Ok(None) => ("signed-out", None),
        Err(_) => ("unknown", None),
    }
}

/// The domain list of the last `dns.domains` read, kept even when a provider failed or the Vercel projects were not
/// read (`complete: false` then says so). The counts and per-provider lists read this, so they always agree with
/// the list on screen. Falls back to the whole-answer cache written before this index existed.
pub(crate) fn last_read(max_age: i64) -> Option<Value> {
    cache_read("dns-index", max_age).or_else(|| cache_read("dns", max_age))
}

/// Whether the last read found domains, but none at this provider: then its key is an option, not the next step.
pub(crate) fn not_needed(provider_id: &str) -> bool {
    let Some(cached) = last_read(60 * 60 * 24 * 30) else { return false };
    let Some(list) = cached.get("domains").and_then(|d| d.as_array()) else { return false };
    !list.is_empty() && !list.iter().any(|d| at_provider(d, provider_id))
}

/// True when a domain row names this provider as its DNS host, its registrar, or one of the providers that reported it.
/// The one rule behind every "domains at this provider" count, so the counts agree with the filtered list.
pub(crate) fn at_provider(d: &Value, id: &str) -> bool {
    d["dnsHostId"].as_str() == Some(id) || d["registrarId"].as_str() == Some(id) || d["sources"].as_array().map(|s| s.iter().any(|x| x.as_str() == Some(id))).unwrap_or(false)
}

fn provider_row(p: &ProviderDef, refresh: bool) -> Value {
    let fields: Vec<Value> = p.fields.iter().map(|f| json!({ "key": f.key, "label": f.label, "secret": f.secret })).collect();
    let (state, state_label, who, missing, checked_with): (&str, &str, Option<String>, Vec<&str>, String) = if p.fields.is_empty() {
        let (state, who) = vercel_signed_in(refresh);
        let label = match state {
            "signed-in" => "Signed in",
            "signed-out" => "Signed out",
            "not-installed" => "Not installed",
            _ => "Could not check",
        };
        (state, label, who, vec![], "vercel whoami --json".to_string())
    } else {
        let missing = missing_fields(p);
        let first = providers::keychain_account(p.id, p.fields[0].key);
        let cmd = util::shell_line("security", &["find-generic-password", "-s", util::KEYCHAIN_SERVICE, "-a", &first]);
        if missing.is_empty() { ("key-stored", "Key stored", None, missing, cmd) } else { ("no-key", "No key", None, missing, cmd) }
    };
    let ready = state == "key-stored" || state == "signed-in";
    let suggested = if p.fields.is_empty() {
        if ready {
            json!({ "label": "See projects", "kind": "nav", "to": "/vercel", "tone": "plain" })
        } else if state == "unknown" {
            json!({ "label": "Check again", "kind": "change", "cmd": "dns.providers", "args": { "refresh": true }, "tone": "plain" })
        } else {
            json!({ "label": "Sign in", "kind": "launch", "cmd": "accounts.signIn", "args": { "id": "vercel" }, "tone": "primary" })
        }
    } else if ready {
        json!({ "label": "Replace key", "kind": "nav", "to": format!("/dns?key={}", p.id), "tone": "plain" })
    } else {
        json!({ "label": "Add API key", "kind": "nav", "to": format!("/dns?key={}", p.id), "tone": if not_needed(p.id) { "plain" } else { "primary" } })
    };
    json!({
        "id": p.id,
        "name": p.name,
        "usesKey": !p.fields.is_empty(),
        "fields": fields,
        "state": state,
        "stateLabel": state_label,
        "ready": ready,
        "who": who,
        "missing": missing,
        "canEdit": p.can_edit,
        "whyNot": if p.why_not.is_empty() { None } else { Some(p.why_not) },
        "types": p.types,
        "docs": p.docs,
        "checkedWith": checked_with,
        "keptIn": if p.fields.is_empty() { "The vercel CLI's own sign-in".to_string() } else { format!("macOS Keychain, service {}", util::KEYCHAIN_SERVICE) },
        "suggested": suggested,
    })
}

/// `dns.providers {refresh?}`: every provider MacBolt knows, whether its key is stored, and how many domains the
/// last read placed there. Not cached itself: the Keychain is quick, and the one slow part (`vercel whoami`) is kept
/// by `vercel::whoami`. `refresh` asks the CLI again.
fn providers_list(args: &Value) -> Result<Value> {
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let mut rows: Vec<Value> = PROVIDERS.par_iter().map(|p| provider_row(p, refresh)).collect();
    // How many domains the last read placed at each provider.
    let cached = last_read(60 * 60 * 24 * 30);
    for row in rows.iter_mut() {
        let id = row["id"].as_str().unwrap_or("").to_string();
        let n = cached.as_ref().and_then(|c| c.get("domains")).and_then(|d| d.as_array()).map(|list| {
            list.iter().filter(|d| at_provider(d, &id)).count()
        });
        row["domains"] = json!(n);
    }
    Ok(json!({ "providers": rows, "checkedAt": now_iso() }))
}

/// Checks the provider and field values the page sent. Returns the fields in the provider's own order.
fn checked_key(args: &Value) -> Result<(&'static ProviderDef, Vec<(String, String)>)> {
    let id: String = arg(args, "provider")?;
    let p = providers::provider(&id).filter(|p| !p.fields.is_empty()).ok_or_else(|| anyhow!("{id} is not a provider that takes an API key"))?;
    let sent: BTreeMap<String, String> = arg(args, "fields")?;
    if let Some(extra) = sent.keys().find(|k| !p.fields.iter().any(|f| f.key == k.as_str())) {
        return Err(anyhow!("{} does not have a key field called {extra}", p.name));
    }
    let mut out = Vec::new();
    for f in p.fields {
        let value = sent.get(f.key).map(|v| v.trim().to_string()).unwrap_or_default();
        if value.is_empty() {
            return Err(anyhow!("{} needs its {}", p.name, f.label));
        }
        if value.len() > 512 || !value.chars().all(|c| ('\u{21}'..='\u{7e}').contains(&c)) {
            return Err(anyhow!("The {} has spaces or characters a key cannot have", f.label));
        }
        if f.key == "clientip" && value.parse::<std::net::IpAddr>().is_err() {
            return Err(anyhow!("The allowed IP address is not an IP address"));
        }
        out.push((f.key.to_string(), value));
    }
    Ok((p, out))
}

fn set_key(args: &Value) -> Result<Value> {
    let (p, fields) = checked_key(args)?;
    let command = fields
        .iter()
        .map(|(key, _)| {
            format!(
                "security add-generic-password -U -s {} -a {} -w ••••••",
                util::KEYCHAIN_SERVICE,
                providers::keychain_account(p.id, key)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    // Overwriting a key that works cannot be undone, so that asks first.
    let replaces = fields.iter().any(|(key, _)| util::secret_exists(&providers::keychain_account(p.id, key)));
    let preview = util::Preview {
        effect: format!(
            "Stores the {} key in the macOS Keychain{}. The key is not shown or written anywhere else.",
            p.name,
            if replaces { ", replacing the one stored now" } else { "" }
        ),
        command,
        cwd: None,
        destructive: replaces,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    for (key, value) in &fields {
        util::secret_set(&providers::keychain_account(p.id, key), value).map_err(|_| anyhow!("The Keychain did not accept the {} key", p.name))?;
    }
    cache_clear("dns");
    cache_clear("dns-index");
    cache_clear("accounts");
    Ok(util::done(&format!("{} key stored in the Keychain", p.name), None))
}

fn remove_key(args: &Value) -> Result<Value> {
    let id: String = arg(args, "provider")?;
    let p = providers::provider(&id).filter(|p| !p.fields.is_empty()).ok_or_else(|| anyhow!("{id} is not a provider that takes an API key"))?;
    let command = p
        .fields
        .iter()
        .map(|f| util::shell_line("security", &["delete-generic-password", "-s", util::KEYCHAIN_SERVICE, "-a", &providers::keychain_account(p.id, f.key)]))
        .collect::<Vec<_>>()
        .join("\n");
    let preview = util::Preview {
        effect: format!("Deletes the stored {} key from the macOS Keychain. MacBolt can no longer read or change {} domains until a key is added again.", p.name, p.name),
        command,
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    for f in p.fields {
        util::secret_delete(&providers::keychain_account(p.id, f.key))?;
    }
    cache_clear("dns");
    cache_clear("dns-index");
    cache_clear("accounts");
    Ok(util::done(&format!("{} key removed from the Keychain", p.name), None))
}

/// Sends a read request and returns the body, or the provider's own error message.
fn fetch(provider: &str, req: &providers::Request) -> Result<String> {
    let res = http::send(req)?;
    if let Some(problem) = providers::error_of(provider, res.status, &res.body) {
        return Err(anyhow!("{problem}"));
    }
    Ok(res.body)
}

fn fetch_domains(p: &ProviderDef, creds: &Creds) -> Result<Vec<Domain>> {
    let mut all = Vec::new();
    for page in 1..=10 {
        let body = fetch(p.id, &providers::domains_request(p.id, creds, page)?)?;
        let rows = providers::parse_domains(p.id, &body)?;
        let got = rows.len();
        all.extend(rows);
        let more = match p.id {
            "cloudflare" => page < providers::total_pages(&body),
            "porkbun" => got >= 1000,
            "namecheap" => got >= 100,
            _ => false,
        };
        if !more {
            break;
        }
    }
    Ok(all)
}

fn fetch_records(p: &ProviderDef, creds: Option<&Creds>, domain: &str, zone_id: Option<&str>) -> Result<Vec<Record>> {
    if p.id == "vercel" {
        return match vercel::api(&format!("/v4/domains/{domain}/records?limit=100")) {
            Ok(v) => providers::parse_records("vercel", domain, &v.to_string()),
            Err(Off::State(s)) => Err(anyhow!("{}", s["reason"].as_str().unwrap_or("Vercel is not available."))),
            Err(Off::Broke(e)) => Err(e),
        };
    }
    let creds = creds.ok_or_else(|| anyhow!("No {} API key is stored", p.name))?;
    let mut all = Vec::new();
    for page in 1..=20 {
        let body = fetch(p.id, &providers::records_request(p.id, creds, domain, zone_id, page)?)?;
        all.extend(providers::parse_records(p.id, domain, &body)?);
        if p.id != "cloudflare" || page >= providers::total_pages(&body) {
            break;
        }
    }
    Ok(all)
}

/// Name servers the public DNS reports, for domains whose provider did not say.
fn public_nameservers(domain: &str) -> Vec<String> {
    util::run("/usr/bin/dig", &["+short", "+time=2", "+tries=1", "NS", domain], None, 6)
        .map(|o| o.stdout.lines().map(|l| l.trim().trim_end_matches('.').to_lowercase()).filter(|l| !l.is_empty() && !l.starts_with(';')).collect())
        .unwrap_or_default()
}

/// Whole days until `iso`, rounded down, so a moment already past is -1 or less, never 0. A bare date (a
/// registrar that only gives the day, like Namecheap) counts calendar days from today on this Mac.
fn days_until(iso: &str, now: chrono::DateTime<chrono::Utc>) -> Option<i64> {
    days_until_in(iso, now, &chrono::Local)
}

fn days_until_in<Tz: chrono::TimeZone>(iso: &str, now: chrono::DateTime<chrono::Utc>, tz: &Tz) -> Option<i64> {
    if let Ok(day) = chrono::NaiveDate::parse_from_str(iso, "%Y-%m-%d") {
        return Some((day - now.with_timezone(tz).date_naive()).num_days());
    }
    let when = chrono::DateTime::parse_from_rfc3339(iso).ok()?;
    Some((when.with_timezone(&chrono::Utc) - now).num_seconds().div_euclid(86_400))
}

/// The `dig` call that asks the public DNS for a domain's name servers.
fn ns_dig_line(domain: &str) -> String {
    util::shell_line("dig", &["+short", "+time=2", "+tries=1", "NS", domain])
}

/// One row per domain name, from everything the providers reported about it. `dug` names the domains whose
/// name servers came from the public DNS rather than a provider, so the row can say where they came from.
pub(crate) fn merge(found: &[Domain], ready: &[&str], vercel_projects: &[Value], dug: &[String], now: chrono::DateTime<chrono::Utc>) -> Vec<Value> {
    let mut by_name: BTreeMap<String, Vec<&Domain>> = BTreeMap::new();
    for d in found {
        by_name.entry(d.domain.clone()).or_default().push(d);
    }
    by_name
        .into_iter()
        .map(|(name, entries)| {
            let registrar = entries.iter().find(|d| d.registered_here);
            let ns_entry = entries.iter().find(|d| !d.nameservers.is_empty());
            let nameservers: Vec<String> = ns_entry.map(|d| d.nameservers.clone()).unwrap_or_default();
            let nameservers_with = if nameservers.is_empty() {
                None
            } else if dug.contains(&name) {
                Some(ns_dig_line(&name))
            } else {
                ns_entry.and_then(|d| providers::provider(&d.provider)).map(domains_read_with)
            };
            let host = providers::dns_host(&nameservers);
            let host_id = host.as_ref().map(|h| h.0.clone()).filter(|h| !h.is_empty());
            let host_def = host_id.as_deref().and_then(providers::provider);
            let expires = registrar.and_then(|d| d.expires.clone());
            let days_left = expires.as_deref().and_then(|e| days_until(e, now));
            let auto_renew = registrar.and_then(|d| d.auto_renew);
            let can_read = host_def.map(|p| ready.contains(&p.id)).unwrap_or(false);
            let has_alias = |p: &Value, exact: bool| {
                p["aliases"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).any(|x| x == name || (!exact && x.ends_with(&format!(".{name}"))))).unwrap_or(false)
            };
            // The project serving the domain itself comes first, then those on a subdomain.
            let mut used_by: Vec<&Value> = vercel_projects.iter().filter(|p| has_alias(p, false)).collect();
            used_by.sort_by_key(|p| !has_alias(p, true));
            let local = used_by.iter().find(|p| p["project"].is_string());
            let mut sources: Vec<&str> = entries.iter().map(|d| d.provider.as_str()).collect();
            sources.dedup();
            let renew_soon = days_left.map(|d| d < 30).unwrap_or(false);
            let to = format!("/dns/{name}");
            let suggested = if renew_soon && auto_renew != Some(true) {
                json!({ "label": "See renewal", "kind": "nav", "to": to, "tone": "primary" })
            } else {
                // A missing key is one job for all of a provider's domains, so the screen asks for it once, above the table.
                json!({ "label": "See records", "kind": "nav", "to": to, "tone": "plain" })
            };
            let state = if renew_soon {
                match days_left {
                    Some(d) if d < 0 => "Expired".to_string(),
                    _ => "Renews soon".to_string(),
                }
            } else if expires.is_none() {
                "Renewal unknown".to_string()
            } else {
                "OK".to_string()
            };
            json!({
                "domain": name,
                "registrarId": registrar.map(|d| d.provider.clone()),
                "registrar": registrar.and_then(|d| providers::provider(&d.provider)).map(|p| p.name),
                "dnsHostId": host_id,
                "dnsHost": host.as_ref().map(|h| h.1.clone()),
                "nameservers": nameservers,
                "nameserversWith": nameservers_with,
                "expires": expires,
                "daysLeft": days_left,
                "autoRenew": auto_renew,
                "renewSoon": renew_soon,
                "status": registrar.or(entries.first()).and_then(|d| d.status.clone()),
                "state": state,
                "sources": sources,
                "zoneId": entries.iter().find_map(|d| d.zone_id.clone()),
                "canReadRecords": can_read,
                "canEdit": can_read && host_def.map(|p| p.can_edit).unwrap_or(false),
                "vercelProjects": used_by.iter().map(|p| json!({ "id": p["id"], "name": p["name"] })).collect::<Vec<_>>(),
                "vercelProject": used_by.first().map(|p| p["name"].clone()),
                "vercelProjectId": used_by.first().map(|p| p["id"].clone()),
                "project": local.map(|p| p["project"].clone()),
                "projectName": local.map(|p| p["projectName"].clone()),
                "linkSource": local.map(|p| p["linkSource"].clone()),
                "suggested": suggested,
            })
        })
        .collect()
}

fn domains(args: &Value) -> Result<Value> {
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    if !refresh {
        if let Some(cached) = cache_read("dns", CACHE_SECS) {
            return Ok(cached);
        }
    }
    // Read every provider that is ready, at the same time.
    let read_providers = || -> Vec<(&ProviderDef, std::result::Result<Vec<Domain>, String>, bool)> { PROVIDERS
        .par_iter()
        .map(|p| {
            if p.id == "vercel" {
                return match vercel::api("/v5/domains?limit=100") {
                    Ok(v) => (p, providers::parse_domains("vercel", &v.to_string()).map_err(|e| e.to_string()), true),
                    Err(Off::State(s)) => (p, Err(s["reason"].as_str().unwrap_or("Vercel is not available.").to_string()), false),
                    Err(Off::Broke(e)) => (p, Err(e.to_string()), true),
                };
            }
            match creds_for(p) {
                Some(creds) => (p, fetch_domains(p, &creds).map_err(|e| e.to_string()), true),
                None => (p, Err(format!("No {} API key is stored", p.name)), false),
            }
        })
        .collect() };
    let (reads, listed) = rayon::join(read_providers, || vercel::dispatch("vercel.projects", &json!({})).unwrap_or_else(|| Ok(Value::Null)));
    let mut found: Vec<Domain> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();
    // Not reading the projects is not the same as a domain having none: say so, and do not keep the answer.
    let (vercel_rows, projects_read) = match listed {
        Ok(v) => (v.get("projects").and_then(|p| p.as_array()).cloned().unwrap_or_default(), v["available"] == json!(true)),
        Err(e) => {
            errors.push(json!({ "provider": "vercel-projects", "name": "The list of Vercel projects", "message": e.to_string() }));
            (vec![], false)
        }
    };
    let mut not_read: Vec<Value> = Vec::new();
    let mut ready: Vec<&str> = Vec::new();
    for (p, result, was_ready) in reads {
        match result {
            Ok(rows) => {
                ready.push(p.id);
                found.extend(rows);
            }
            Err(message) if was_ready => errors.push(json!({ "provider": p.id, "name": p.name, "message": message })),
            Err(message) => not_read.push(json!({ "provider": p.id, "name": p.name, "reason": message, "usesKey": !p.fields.is_empty() })),
        }
    }
    // A name a provider sent is only used (in a lookup, an address, a link) when it is a plain domain name.
    found.retain(|d| providers::valid_domain(&d.domain));
    // Registrars that do not report name servers: ask the public DNS, for at most 40 domains.
    let mut names: Vec<String> = found.iter().map(|d| d.domain.clone()).collect();
    names.sort();
    names.dedup();
    let lacking: Vec<String> = names.into_iter().filter(|n| !found.iter().any(|d| &d.domain == n && !d.nameservers.is_empty())).take(40).collect();
    let looked_up: Vec<(String, Vec<String>)> = lacking.par_iter().map(|n| (n.clone(), public_nameservers(n))).collect();
    let mut dug: Vec<String> = Vec::new();
    for (name, ns) in looked_up {
        if let Some(d) = found.iter_mut().find(|d| d.domain == name) {
            if !ns.is_empty() {
                dug.push(name.clone());
            }
            d.nameservers = ns;
        }
    }
    let mut rows = merge(&found, &ready, &vercel_rows, &dug, chrono::Utc::now());
    for row in rows.iter_mut() {
        row["projectsRead"] = json!(projects_read);
    }
    let data = json!({
        "domains": rows,
        "read": ready,
        "notRead": not_read,
        "errors": errors,
        "readAt": now_iso(),
    });
    keep(&data, errors.is_empty() && projects_read);
    Ok(data)
}

/// The rows that were read are always kept for the counts and per-provider lists, marked when incomplete.
/// The whole answer is only kept as the screen's own five-minute answer when nothing failed.
fn keep(data: &Value, complete: bool) {
    let mut index = data.clone();
    index["complete"] = json!(complete);
    cache_write("dns-index", &index);
    if complete {
        cache_write("dns", data);
    }
}

/// The row for a domain from the list MacBolt produced. Anything else is refused.
fn known_domain(domain: &str) -> Result<Value> {
    if !providers::valid_domain(domain) {
        return Err(anyhow!("{domain} is not a domain name"));
    }
    let find = |list: &Value| list.get("domains").and_then(|d| d.as_array()).and_then(|l| l.iter().find(|r| r["domain"].as_str() == Some(domain))).cloned();
    let kept = last_read(60 * 60);
    if let Some(row) = kept.as_ref().and_then(find) {
        return Ok(row);
    }
    // Not in a whole read: refused. Not in one where a provider failed: read again, as it may be that provider's.
    if kept.as_ref().map(|k| k["complete"] != json!(false)).unwrap_or(false) {
        return Err(anyhow!("{domain} is not one of the domains your providers listed"));
    }
    find(&domains(&json!({ "refresh": true }))?).ok_or_else(|| anyhow!("{domain} is not one of the domains your providers listed"))
}

const DIG_TYPES: &[&str] = &["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA"];

fn dig_args(domain: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["+noall".into(), "+answer".into(), "+time=2".into(), "+tries=1".into()];
    for t in DIG_TYPES.iter().filter(|t| **t != "CNAME") {
        args.extend([domain.to_string(), t.to_string()]);
    }
    for t in ["A", "AAAA", "CNAME"] {
        args.extend([format!("www.{domain}"), t.to_string()]);
    }
    args
}

fn public_records(domain: &str) -> (Vec<Record>, String) {
    let args = dig_args(domain);
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let shown = util::shell_line("dig", &refs);
    let found = util::run("/usr/bin/dig", &refs, None, 15).map(|o| providers::parse_dig(&o.stdout, domain)).unwrap_or_default();
    (found, shown)
}

fn records(args: &Value) -> Result<Value> {
    let domain: String = arg::<String>(args, "domain")?.to_lowercase();
    let row = known_domain(&domain)?;
    let host = row["dnsHostId"].as_str().and_then(providers::provider);
    let zone = row["zoneId"].as_str().map(|s| s.to_string());
    let ((public, public_with), provider_read) = rayon::join(
        || public_records(&domain),
        || -> Option<std::result::Result<Vec<Record>, String>> {
            let p = host?;
            if p.fields.is_empty() {
                return Some(fetch_records(p, None, &domain, None).map_err(|e| e.to_string()));
            }
            let creds = creds_for(p)?;
            Some(fetch_records(p, Some(&creds), &domain, zone.as_deref()).map_err(|e| e.to_string()))
        },
    );
    let provider_json = host.map(|p| json!({ "id": p.id, "name": p.name, "canEdit": p.can_edit, "whyNot": if p.why_not.is_empty() { None } else { Some(p.why_not) }, "types": p.types, "usesKey": !p.fields.is_empty() }));
    // Where each part of the record came from, shown as the FieldTable's source column. Never a key: the
    // request lines are built with placeholders and every credential is hidden by `Request::display`.
    let registrar_with = row["registrarId"].as_str().and_then(providers::provider).map(|p| domains_read_with(p));
    let records_with = host.map(|p| records_read_with(p, &domain, zone.as_deref()));
    let (available, list, reason, fix, add_key) = match (host, provider_read) {
        (Some(_), Some(Ok(list))) => (true, list, None, None, None),
        (Some(p), Some(Err(message))) => (false, vec![], Some(format!("{} did not return the records: {message}", p.name)), Some(format!("Check the {} key, then reload.", p.name)), Some(p.id)),
        (Some(p), None) => (
            false,
            vec![],
            Some(format!("DNS for {domain} is hosted at {}, and no {} API key is stored.", p.name, p.name)),
            Some(format!("Add a {} API key to read and change these records.", p.name)),
            Some(p.id),
        ),
        (None, _) => (
            false,
            vec![],
            Some(match row["dnsHost"].as_str() {
                Some(h) => format!("DNS for {domain} is hosted at {h}, which MacBolt cannot read."),
                None => format!("MacBolt could not find where DNS for {domain} is hosted."),
            }),
            None,
            None,
        ),
    };
    let mut records: Vec<Value> = list.into_iter().map(|r| serde_json::to_value(r).unwrap_or(Value::Null)).collect();
    let mut public: Vec<Value> = public.into_iter().map(|r| serde_json::to_value(r).unwrap_or(Value::Null)).collect();
    for r in records.iter_mut().chain(public.iter_mut()) {
        if let Some(obj) = r.as_object_mut() {
            obj.insert("domain".into(), json!(domain));
        }
    }
    Ok(json!({
        "domain": row,
        "provider": provider_json,
        "available": available,
        "reason": reason,
        "fix": fix,
        "addKey": add_key,
        "records": records,
        "recordsWith": records_with,
        "public": public,
        "publicWith": public_with,
        "registrarWith": registrar_with,
        "projectsWith": "vercel api '/v9/projects?limit=100'",
        "readAt": now_iso(),
    }))
}

/// Placeholder key parts, so a request can be written out for display without reading the Keychain.
fn placeholder_creds(p: &ProviderDef) -> Creds {
    p.fields.iter().map(|f| (f.key.to_string(), "x".to_string())).collect()
}

/// The request that listed a provider's domains, with every credential hidden.
fn domains_read_with(p: &ProviderDef) -> String {
    if p.id == "vercel" {
        return "vercel api '/v5/domains?limit=100'".to_string();
    }
    providers::domains_request(p.id, &placeholder_creds(p), 1).map(|r| r.display()).unwrap_or_else(|_| format!("{} API", p.name))
}

/// The request that lists a domain's records at its DNS host, with every credential hidden.
fn records_read_with(p: &ProviderDef, domain: &str, zone: Option<&str>) -> String {
    if p.id == "vercel" {
        return format!("vercel api '/v4/domains/{domain}/records?limit=100'");
    }
    providers::records_request(p.id, &placeholder_creds(p), domain, zone, 1).map(|r| r.display()).unwrap_or_else(|_| format!("{} API", p.name))
}

/// Shows the plan, waits for the yes, then sends it. `creds` is only asked for once confirmed.
fn run_plan(args: &Value, p: &ProviderDef, plan: &Plan, creds: &dyn Fn() -> Option<Creds>) -> Result<Value> {
    let preview = util::Preview { effect: plan.effect.clone(), command: plan.display(p.id), cwd: None, destructive: true };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    match &plan.send {
        Send::Cli { args: cli } => {
            let refs: Vec<&str> = cli.iter().map(|s| s.as_str()).collect();
            let out = util::run("vercel", &refs, None, 60)?;
            Ok(util::done(if out.ok { "Saved at Vercel" } else { "Vercel did not make the change" }, Some(&out)))
        }
        Send::Http { .. } => {
            let creds = creds().ok_or_else(|| anyhow!("No {} API key is stored", p.name))?;
            let res = http::send(&plan.request(p.id, &creds)?)?;
            if let Some(problem) = providers::error_of(p.id, res.status, &res.body) {
                return Ok(json!({ "done": true, "ok": false, "message": format!("{} refused the change: {problem}", p.name), "stdout": Value::Null, "stderr": Value::Null }));
            }
            let warnings = providers::warnings_of(&res.body);
            let mut done = util::done(&format!("Saved at {}", p.name), None);
            if !warnings.is_empty() {
                done["message"] = json!(format!("Saved at {}, with a warning: {}", p.name, warnings.join(" ")));
                done["warnings"] = json!(warnings);
            }
            Ok(done)
        }
    }
}

/// The provider that hosts a domain's DNS, its key, and the records there right now.
fn editable_zone(domain: &str) -> Result<(&'static ProviderDef, Option<Creds>, Option<String>, Vec<Record>)> {
    let row = known_domain(domain)?;
    let p = row["dnsHostId"].as_str().and_then(providers::provider).ok_or_else(|| anyhow!("MacBolt cannot change DNS for {domain}: it is not hosted at a provider it knows."))?;
    if !p.can_edit {
        return Err(anyhow!("{}", p.why_not));
    }
    let creds = if p.fields.is_empty() { None } else { Some(creds_for(p).ok_or_else(|| anyhow!("No {} API key is stored. Add one on the Domains and DNS screen.", p.name))?) };
    let zone = row["zoneId"].as_str().map(|s| s.to_string());
    let existing = fetch_records(p, creds.as_ref(), domain, zone.as_deref())?;
    Ok((p, creds, zone, existing))
}

fn save_record(args: &Value) -> Result<Value> {
    let domain: String = arg::<String>(args, "domain")?.to_lowercase();
    let input: RecordInput = serde_json::from_value(args.clone()).map_err(|_| anyhow!("A record needs a type, a name and a value"))?;
    let (p, creds, zone, existing) = editable_zone(&domain)?;
    let plan = providers::plan_save(p.id, &domain, zone.as_deref(), &existing, &input)?;
    run_plan(args, p, &plan, &|| creds.clone())
}

fn delete_record(args: &Value) -> Result<Value> {
    let domain: String = arg::<String>(args, "domain")?.to_lowercase();
    let id: String = arg(args, "id")?;
    let (p, creds, zone, existing) = editable_zone(&domain)?;
    let plan = providers::plan_delete(p.id, &domain, zone.as_deref(), &existing, &id)?;
    run_plan(args, p, &plan, &|| creds.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dom(name: &str, provider: &str, registered: bool, expires: Option<&str>, auto: Option<bool>, ns: &[&str]) -> Domain {
        Domain {
            domain: name.into(), provider: provider.into(), registered_here: registered, status: Some("ACTIVE".into()),
            expires: expires.map(|s| s.to_string()), auto_renew: auto, nameservers: ns.iter().map(|s| s.to_string()).collect(), created: None, zone_id: None,
        }
    }

    fn now() -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339("2026-12-24T12:00:00Z").unwrap().with_timezone(&chrono::Utc)
    }

    #[test]
    fn merges_one_row_per_domain_across_providers() {
        let found = vec![
            dom("example.dev", "vercel", false, None, None, &["maceio.ns.porkbun.com", "salvador.ns.porkbun.com"]),
            dom("example.dev", "porkbun", true, Some("2027-01-14T10:00:00Z"), Some(false), &[]),
            dom("other.com", "godaddy", true, Some("2027-08-03T12:00:00Z"), Some(true), &["ns01.domaincontrol.com"]),
        ];
        let projects = vec![json!({ "id": "prj_1", "name": "site", "aliases": ["example.dev", "www.example.dev"], "project": "/p/site", "projectName": "site" })];
        let rows = merge(&found, &["vercel", "porkbun", "godaddy"], &projects, &[], now());
        assert_eq!(rows.len(), 2);
        let a = &rows[0];
        assert_eq!(a["domain"], "example.dev");
        assert_eq!((a["registrar"].as_str(), a["dnsHost"].as_str()), (Some("Porkbun"), Some("Porkbun")));
        assert_eq!((a["daysLeft"].as_i64(), a["renewSoon"].as_bool(), a["state"].as_str()), (Some(20), Some(true), Some("Renews soon")));
        assert_eq!(a["suggested"]["label"], "See renewal");
        assert_eq!((a["project"].as_str(), a["vercelProject"].as_str()), (Some("/p/site"), Some("site")));
        assert_eq!(a["sources"], json!(["vercel", "porkbun"]));
        assert_eq!(a["canEdit"], true);
        assert_eq!(a["nameserversWith"], "vercel api '/v5/domains?limit=100'", "the request that listed them, not a label");
        assert!(a["linkSource"].is_null(), "the project row had no link file");
        let b = &rows[1];
        assert_eq!((b["renewSoon"].as_bool(), b["state"].as_str(), b["suggested"]["label"].as_str()), (Some(false), Some("OK"), Some("See records")));
    }

    #[test]
    fn a_domain_expired_hours_ago_reads_expired() {
        let found = vec![dom("gone.dev", "porkbun", true, Some("2026-12-24T00:00:00Z"), Some(false), &["ns1.porkbun.com"])];
        let rows = merge(&found, &["porkbun"], &[], &[], now());
        assert_eq!((rows[0]["daysLeft"].as_i64(), rows[0]["state"].as_str()), (Some(-1), Some("Expired")));
        assert_eq!(days_until("2026-12-25T11:00:00Z", now()), Some(0), "23 hours left is less than a day");
        // A bare date (Namecheap) counts calendar days from the operator's day, wherever that is.
        let la = chrono::FixedOffset::west_opt(8 * 3600).unwrap();
        let late = chrono::DateTime::parse_from_rfc3339("2026-12-25T06:00:00Z").unwrap().with_timezone(&chrono::Utc);
        assert_eq!(days_until_in("2026-12-25", late, &la), Some(1), "at 22:00 on the 24th in Los Angeles the 25th is tomorrow");
        assert_eq!(days_until_in("2026-12-24", late, &la), Some(0));
        assert_eq!(days_until_in("2026-12-23", late, &la), Some(-1));
    }

    #[test]
    fn a_read_with_a_failed_provider_still_feeds_the_counts() {
        let _g = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        let data = json!({ "domains": [{ "domain": "a.dev", "registrarId": "porkbun", "dnsHostId": "porkbun", "sources": ["porkbun"] }], "errors": [{ "provider": "godaddy" }] });
        keep(&data, false);
        assert!(cache_read("dns", CACHE_SECS).is_none(), "an incomplete answer is not the screen's kept answer");
        let index = last_read(60).unwrap();
        assert_eq!(index["complete"], false);
        assert_eq!(index["domains"][0]["domain"], "a.dev");
        assert!(!not_needed("porkbun"));
        assert!(not_needed("cloudflare"));
        keep(&data, true);
        assert!(cache_read("dns", CACHE_SECS).is_some());
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn with_no_key_the_row_claims_nothing() {
        let found = vec![dom("example.dev", "vercel", false, None, None, &["maceio.ns.porkbun.com"])];
        let rows = merge(&found, &["vercel"], &[], &["example.dev".to_string()], now());
        let a = &rows[0];
        assert!(a["registrar"].is_null() && a["expires"].is_null() && a["autoRenew"].is_null());
        assert_eq!(a["state"], "Renewal unknown");
        assert_eq!(a["canReadRecords"], false);
        assert_eq!(a["nameserversWith"], "dig +short +time=2 +tries=1 NS example.dev");
        assert_eq!(a["suggested"], json!({ "label": "See records", "kind": "nav", "to": "/dns/example.dev", "tone": "plain" }));
    }

    #[test]
    fn set_key_previews_without_the_secret_and_stores_nothing_in_a_dry_run() {
        let _g = crate::util::test_lock();
        let args = json!({ "provider": "porkbun", "fields": { "apikey": "pk1_TOPSECRET", "secretapikey": "sk1_TOPSECRET" } });
        let v = set_key(&args).unwrap();
        let text = v.to_string();
        assert!(!text.contains("TOPSECRET"));
        assert_eq!(v["preview"]["destructive"], util::secret_exists("dns.porkbun.apikey") || util::secret_exists("dns.porkbun.secretapikey"), "replacing a key asks first");
        assert!(v["preview"]["command"].as_str().unwrap().contains("-a dns.porkbun.secretapikey -w ••••••"));
        assert!(v.get("done").is_none());
        // Left set on purpose: clearing it could let another test's confirmed change run for real.
        std::env::set_var("BOLT_DRY_RUN", "1");
        let mut confirmed = args.clone();
        confirmed["confirm"] = json!(true);
        let v = set_key(&confirmed).unwrap();
        assert_eq!(v["dryRun"], true);
        assert!(!v.to_string().contains("TOPSECRET"));
    }

    #[test]
    fn key_fields_are_checked_against_the_provider() {
        let bad = |v: Value| set_key(&v).unwrap_err().to_string();
        assert!(bad(json!({ "provider": "vercel", "fields": {} })).contains("not a provider"));
        assert!(bad(json!({ "provider": "../x", "fields": {} })).contains("not a provider"));
        assert!(bad(json!({ "provider": "porkbun", "fields": { "apikey": "a" } })).contains("Secret API key"));
        assert!(bad(json!({ "provider": "godaddy", "fields": { "token": "a", "extra": "b" } })).contains("extra"));
        let msg = bad(json!({ "provider": "godaddy", "fields": { "token": "abc def\nSECRETVALUE" } }));
        assert!(msg.contains("characters") && !msg.contains("SECRETVALUE"));
        assert!(bad(json!({ "provider": "namecheap", "fields": { "apiuser": "ada", "apikey": "k", "clientip": "not-ip" } })).contains("IP address"));
    }

    #[test]
    fn remove_key_is_destructive_and_waits() {
        let v = remove_key(&json!({ "provider": "cloudflare" })).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert_eq!(v["preview"]["command"], "security delete-generic-password -s dev.macbolt.operator -a dns.cloudflare.token");
        assert!(remove_key(&json!({ "provider": "vercel" })).is_err());
    }

    #[test]
    fn a_record_change_previews_the_request_and_never_sends_unconfirmed() {
        let _g = crate::util::test_lock();
        let p = providers::provider("porkbun").unwrap();
        let existing = vec![Record { id: "7".into(), kind: "A".into(), name: "www".into(), fqdn: "www.example.com".into(), value: "1.2.3.4".into(), ttl: Some(600), priority: None, notes: None, editable: true }];
        let plan = providers::plan_delete("porkbun", "example.com", None, &existing, "7").unwrap();
        let asked = std::cell::Cell::new(false);
        let creds = || {
            asked.set(true);
            None
        };
        let v = run_plan(&json!({}), p, &plan, &creds).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("POST https://api.porkbun.com/api/json/v3/dns/delete/example.com/7\nX-API-Key: ••••••"));
        std::env::set_var("BOLT_DRY_RUN", "1");
        let v = run_plan(&json!({ "confirm": true }), p, &plan, &creds).unwrap();
        assert_eq!(v["dryRun"], true);
        assert!(!asked.get(), "the key must not be read before the change is confirmed");
    }

    #[test]
    fn sources_are_written_without_any_key() {
        for p in PROVIDERS {
            let text = format!("{}\n{}", domains_read_with(p), records_read_with(p, "example.com", Some("0123456789abcdef0123456789abcdef")));
            assert!(!text.contains("=x") && !text.contains(" x") && !text.contains("Bearer x"), "{}: {text}", p.id);
        }
        assert_eq!(domains_read_with(providers::provider("vercel").unwrap()), "vercel api '/v5/domains?limit=100'");
        assert!(domains_read_with(providers::provider("porkbun").unwrap()).starts_with("GET https://api.porkbun.com/api/json/v3/domain/listAll"));
        let namecheap = records_read_with(providers::provider("namecheap").unwrap(), "example.com", None);
        assert!(namecheap.contains("ApiKey=••••••") && namecheap.contains("ClientIp=••••••"), "{namecheap}");
    }

    #[test]
    fn domains_from_the_page_are_checked() {
        assert!(records(&json!({ "domain": "example.com/../x" })).is_err());
        assert!(save_record(&json!({ "domain": "a b", "type": "A", "name": "@", "value": "1.2.3.4" })).is_err());
        assert!(delete_record(&json!({ "domain": "-bad-.com", "id": "1" })).is_err());
        assert_eq!(dig_args("example.com")[4..6], ["example.com".to_string(), "A".to_string()]);
    }
}
