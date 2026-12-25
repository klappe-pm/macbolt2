//! DNS providers: what key each needs, how each answer is read, and what request a change sends.
//! Everything here is a pure function over text, so it is tested on the samples in each provider's
//! published API reference:
//!
//! - Porkbun API v3 (`https://porkbun.com/api/json/v3/spec`): header auth `X-API-Key` + `X-Secret-API-Key`.
//! - GoDaddy Domains v1 (`https://developer.godaddy.com/openapi/domains-v1.json`): `Authorization: Bearer <PAT>`.
//! - Cloudflare v4 (`https://developers.cloudflare.com/api/`): `Authorization: Bearer <token>`.
//! - Namecheap (`https://www.namecheap.com/support/api/methods/`): XML, key in the query, read only here.
//! - Vercel: through the signed-in `vercel` CLI, no key.

use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub struct FieldDef {
    pub key: &'static str,
    pub label: &'static str,
    /// False for values that are not secret (a user name, an IP address). Still kept in the Keychain.
    pub secret: bool,
}

pub struct ProviderDef {
    pub id: &'static str,
    pub name: &'static str,
    pub fields: &'static [FieldDef],
    /// MacBolt can add, change and delete records here.
    pub can_edit: bool,
    pub why_not: &'static str,
    /// Where a key is created.
    pub docs: &'static str,
    /// Name server endings that mean DNS is hosted here.
    pub ns: &'static [&'static str],
    pub types: &'static [&'static str],
}

pub const PROVIDERS: &[ProviderDef] = &[
    ProviderDef {
        id: "porkbun",
        name: "Porkbun",
        fields: &[
            FieldDef { key: "apikey", label: "API key", secret: true },
            FieldDef { key: "secretapikey", label: "Secret API key", secret: true },
        ],
        can_edit: true,
        why_not: "",
        docs: "https://porkbun.com/account/api",
        ns: &["porkbun.com"],
        types: &["A", "AAAA", "ALIAS", "CAA", "CNAME", "MX", "NS", "TXT"],
    },
    ProviderDef {
        id: "godaddy",
        name: "GoDaddy",
        fields: &[FieldDef { key: "token", label: "Personal access token", secret: true }],
        can_edit: true,
        why_not: "",
        docs: "https://developer.godaddy.com/keys",
        ns: &["domaincontrol.com"],
        types: &["A", "AAAA", "CAA", "CNAME", "MX", "NS", "TXT"],
    },
    ProviderDef {
        id: "cloudflare",
        name: "Cloudflare",
        fields: &[FieldDef { key: "token", label: "API token", secret: true }],
        can_edit: true,
        why_not: "",
        docs: "https://dash.cloudflare.com/profile/api-tokens",
        ns: &["ns.cloudflare.com"],
        types: &["A", "AAAA", "CAA", "CNAME", "MX", "NS", "TXT"],
    },
    ProviderDef {
        id: "namecheap",
        name: "Namecheap",
        fields: &[
            FieldDef { key: "apiuser", label: "API user name", secret: false },
            FieldDef { key: "apikey", label: "API key", secret: true },
            FieldDef { key: "clientip", label: "Allowed IP address", secret: false },
        ],
        can_edit: false,
        why_not: "Namecheap replaces every record on a domain with each save, so MacBolt only reads here. Change records at namecheap.com.",
        docs: "https://ap.www.namecheap.com/settings/tools/apiaccess/",
        ns: &["registrar-servers.com"],
        types: &[],
    },
    ProviderDef {
        id: "vercel",
        name: "Vercel",
        fields: &[],
        can_edit: true,
        why_not: "",
        docs: "https://vercel.com/docs/cli",
        ns: &["vercel-dns.com"],
        types: &["A", "AAAA", "ALIAS", "CAA", "CNAME", "MX", "TXT"],
    },
];

pub fn provider(id: &str) -> Option<&'static ProviderDef> {
    PROVIDERS.iter().find(|p| p.id == id)
}

/// The Keychain account one key field is stored under.
pub fn keychain_account(provider: &str, field: &str) -> String {
    format!("dns.{provider}.{field}")
}

pub type Creds = BTreeMap<String, String>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Domain {
    pub domain: String,
    /// The provider that reported it.
    pub provider: String,
    /// True when the domain is registered (bought) at this provider, not only hosted there.
    pub registered_here: bool,
    pub status: Option<String>,
    pub expires: Option<String>,
    pub auto_renew: Option<bool>,
    pub nameservers: Vec<String>,
    pub created: Option<String>,
    /// Cloudflare's id for the zone, needed to read its records.
    pub zone_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// The name inside the domain: `@` for the domain itself, `www`, `_vercel`.
    pub name: String,
    pub fqdn: String,
    pub value: String,
    pub ttl: Option<i64>,
    pub priority: Option<i64>,
    pub notes: Option<String>,
    pub editable: bool,
}

/// One HTTP call. Secrets are only ever in `headers` (or, for Namecheap, in `url`): see `display`.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

const HIDDEN: &str = "••••••";

impl Request {
    /// What the person is shown: method, address and body, with every credential hidden.
    pub fn display(&self) -> String {
        let mut lines = vec![format!("{} {}", self.method, redact_url(&self.url))];
        for (name, _) in &self.headers {
            if name.eq_ignore_ascii_case("content-type") {
                lines.push(format!("{name}: application/json"));
            } else {
                lines.push(format!("{name}: {HIDDEN}"));
            }
        }
        if let Some(body) = &self.body {
            lines.push(String::new());
            lines.push(body.clone());
        }
        lines.join("\n")
    }
}

static URL_SECRET: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(apikey|apiuser|username|clientip)=[^&]*").unwrap());

pub fn redact_url(url: &str) -> String {
    URL_SECRET.replace_all(url, |c: &regex::Captures| format!("{}={HIDDEN}", &c[1])).to_string()
}

static DOMAIN: Lazy<Regex> = Lazy::new(|| Regex::new(r"^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$").unwrap());
static NAME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(\*|[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*$").unwrap()
});
static HOST: Lazy<Regex> = Lazy::new(|| Regex::new(r"^([A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?\.)+[A-Za-z][A-Za-z0-9-]{1,62}\.?$").unwrap());

/// A domain name that is safe to put in an address: lower case letters, digits, hyphens and dots.
pub fn valid_domain(domain: &str) -> bool {
    domain.len() <= 253 && DOMAIN.is_match(domain)
}

/// The name inside the domain: `www.example.com` in `example.com` is `www`, the domain itself is `@`.
pub fn rel_name(fqdn: &str, domain: &str) -> String {
    let f = fqdn.trim_end_matches('.').to_lowercase();
    let d = domain.to_lowercase();
    if f.is_empty() || f == d || f == "@" {
        "@".to_string()
    } else if let Some(rest) = f.strip_suffix(&format!(".{d}")) {
        rest.to_string()
    } else {
        f
    }
}

pub fn fqdn_of(name: &str, domain: &str) -> String {
    if name == "@" || name.is_empty() { domain.to_string() } else { format!("{name}.{domain}") }
}

/// Which provider hosts DNS, told from the name servers: `(provider id or "", display name)`.
pub fn dns_host(nameservers: &[String]) -> Option<(String, String)> {
    let first = nameservers.first()?.trim_end_matches('.').to_lowercase();
    for p in PROVIDERS {
        if p.ns.iter().any(|suffix| nameservers.iter().any(|n| n.trim_end_matches('.').to_lowercase().ends_with(suffix))) {
            return Some((p.id.to_string(), p.name.to_string()));
        }
    }
    let labels: Vec<&str> = first.split('.').collect();
    let tail = if labels.len() >= 2 { labels[labels.len() - 2..].join(".") } else { first.clone() };
    Some((String::new(), tail))
}

// ---------------------------------------------------------------------------------------------
// Requests that read
// ---------------------------------------------------------------------------------------------

fn need<'a>(creds: &'a Creds, key: &str) -> Result<&'a str> {
    creds.get(key).map(|s| s.as_str()).filter(|s| !s.is_empty()).ok_or_else(|| anyhow!("the stored key is missing its {key} part"))
}

pub fn auth_headers(provider: &str, creds: &Creds) -> Result<Vec<(String, String)>> {
    Ok(match provider {
        "porkbun" => vec![
            ("X-API-Key".to_string(), need(creds, "apikey")?.to_string()),
            ("X-Secret-API-Key".to_string(), need(creds, "secretapikey")?.to_string()),
        ],
        "godaddy" | "cloudflare" => vec![("Authorization".to_string(), format!("Bearer {}", need(creds, "token")?))],
        "namecheap" => vec![],
        other => return Err(anyhow!("{other} does not use an API key")),
    })
}

fn get(provider: &str, creds: &Creds, url: String) -> Result<Request> {
    Ok(Request { method: "GET".into(), url, headers: auth_headers(provider, creds)?, body: None })
}

fn namecheap_url(creds: &Creds, command: &str, extra: &str) -> Result<String> {
    let user = encode(need(creds, "apiuser")?);
    Ok(format!(
        "https://api.namecheap.com/xml.response?ApiUser={user}&ApiKey={}&UserName={user}&ClientIp={}&Command={command}{extra}",
        encode(need(creds, "apikey")?),
        encode(need(creds, "clientip")?),
    ))
}

/// Namecheap wants the domain in two parts: `example` and `co.uk`.
pub fn split_sld(domain: &str) -> (String, String) {
    match domain.split_once('.') {
        Some((sld, tld)) => (sld.to_string(), tld.to_string()),
        None => (domain.to_string(), String::new()),
    }
}

/// The request that lists every domain in the account. `page` starts at 1.
pub fn domains_request(provider: &str, creds: &Creds, page: usize) -> Result<Request> {
    match provider {
        "porkbun" => get(provider, creds, format!("https://api.porkbun.com/api/json/v3/domain/listAll?start={}", (page - 1) * 1000)),
        "godaddy" => get(provider, creds, "https://api.godaddy.com/v1/domains?limit=1000&includes=nameServers".to_string()),
        "cloudflare" => get(provider, creds, format!("https://api.cloudflare.com/client/v4/zones?per_page=50&page={page}")),
        "namecheap" => get(provider, creds, namecheap_url(creds, "namecheap.domains.getList", &format!("&PageSize=100&Page={page}"))?),
        other => Err(anyhow!("{other} is not read over HTTP")),
    }
}

/// The request that lists a domain's records. Cloudflare needs the zone id from the domain list.
pub fn records_request(provider: &str, creds: &Creds, domain: &str, zone_id: Option<&str>, page: usize) -> Result<Request> {
    if !valid_domain(domain) {
        return Err(anyhow!("{domain} is not a domain name"));
    }
    match provider {
        "porkbun" => get(provider, creds, format!("https://api.porkbun.com/api/json/v3/dns/retrieve/{domain}")),
        "godaddy" => get(provider, creds, format!("https://api.godaddy.com/v1/domains/{domain}/records")),
        "cloudflare" => {
            let zone = zone_id.filter(|z| valid_zone(z)).ok_or_else(|| anyhow!("Cloudflare did not list a zone for {domain}"))?;
            get(provider, creds, format!("https://api.cloudflare.com/client/v4/zones/{zone}/dns_records?per_page=100&page={page}"))
        }
        "namecheap" => {
            let (sld, tld) = split_sld(domain);
            get(provider, creds, namecheap_url(creds, "namecheap.domains.dns.getHosts", &format!("&SLD={}&TLD={}", encode(&sld), encode(&tld)))?)
        }
        other => Err(anyhow!("{other} is not read over HTTP")),
    }
}

fn valid_zone(id: &str) -> bool {
    id.len() == 32 && id.chars().all(|c| c.is_ascii_hexdigit())
}

/// Percent-encodes one path or query part.
pub fn encode(part: &str) -> String {
    part.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------

/// What went wrong, in the provider's own words, or `None` when the answer is a success.
pub fn error_of(provider: &str, status: u16, body: &str) -> Option<String> {
    let json: Option<Value> = serde_json::from_str(body).ok();
    let text = |v: Option<&Value>| v.and_then(|x| x.as_str()).map(|s| s.to_string());
    let found = match provider {
        "porkbun" => json.as_ref().and_then(|j| {
            if j.get("status").and_then(|s| s.as_str()) == Some("SUCCESS") { None } else { text(j.get("message")).or(Some("Porkbun refused the request".into())) }
        }),
        "godaddy" => {
            if (200..300).contains(&status) { None } else { json.as_ref().and_then(|j| text(j.get("message"))).or(Some(format!("GoDaddy answered {status}"))) }
        }
        "cloudflare" => json.as_ref().and_then(|j| {
            if j.get("success").and_then(|s| s.as_bool()) == Some(true) {
                None
            } else {
                j.get("errors").and_then(|e| e.as_array()).and_then(|e| e.first()).and_then(|e| text(e.get("message"))).or(Some("Cloudflare refused the request".into()))
            }
        }),
        "namecheap" => {
            if body.contains("Status=\"OK\"") {
                None
            } else {
                static ERR: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<Error\b[^>]*>(.*?)</Error>").unwrap());
                ERR.captures(body).map(|c| unescape(c[1].trim())).or(Some(format!("Namecheap answered {status}")))
            }
        }
        _ => None,
    };
    match found {
        Some(m) => Some(m.chars().take(300).collect()),
        // An empty success (GoDaddy answers a PATCH or PUT of records with 200 and no body) is a success.
        None if json.is_none() && provider != "namecheap" && !((200..300).contains(&status) && body.trim().is_empty()) => {
            Some(format!("{} sent an answer MacBolt could not read (HTTP {status})", provider_name(provider)))
        }
        None if !(200..300).contains(&status) => Some(format!("{} answered HTTP {status}", provider_name(provider))),
        None => None,
    }
}

fn provider_name(id: &str) -> &'static str {
    provider(id).map(|p| p.name).unwrap_or("The provider")
}

/// Warnings a provider attaches to a change that still went through (Porkbun `warnings`).
pub fn warnings_of(body: &str) -> Vec<String> {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|j| j.get("warnings").and_then(|w| w.as_array()).cloned())
        .map(|w| w.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

fn int_of(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn flag_of(v: Option<&Value>) -> Option<bool> {
    match v? {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_i64().map(|i| i != 0),
        Value::String(s) => match s.to_lowercase().as_str() {
            "1" | "true" | "yes" => Some(true),
            "0" | "false" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(|s| s.trim_end_matches('.').to_lowercase())).collect()).unwrap_or_default()
}

/// `2027-01-15 10:00:00` (Porkbun, UTC) as an ISO date.
pub fn porkbun_date(s: &str) -> Option<String> {
    chrono::NaiveDateTime::parse_from_str(s.trim(), "%Y-%m-%d %H:%M:%S").ok().map(|d| format!("{}Z", d.format("%Y-%m-%dT%H:%M:%S")))
}

/// `02/15/2022` (Namecheap, month first) as a bare ISO date. Namecheap gives a calendar day, not a moment, so no
/// time or zone is invented: the page reads a bare date as that day where the operator is.
pub fn namecheap_date(s: &str) -> Option<String> {
    chrono::NaiveDate::parse_from_str(s.trim(), "%m/%d/%Y").ok().map(|d| d.format("%Y-%m-%d").to_string())
}

fn editable(provider: &str, kind: &str) -> bool {
    self::provider(provider).map(|p| p.can_edit && p.types.contains(&kind)).unwrap_or(false)
}

pub fn parse_domains(provider: &str, body: &str) -> Result<Vec<Domain>> {
    if provider == "namecheap" {
        return Ok(namecheap_domains(body));
    }
    let j: Value = serde_json::from_str(body).map_err(|_| anyhow!("{} sent an answer MacBolt could not read", provider_name(provider)))?;
    let s = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(|x| x.to_string());
    let rows: Vec<Domain> = match provider {
        "porkbun" => j.get("domains").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|d| {
                Some(Domain {
                    domain: s(d, "domain")?.to_lowercase(),
                    provider: "porkbun".into(),
                    registered_here: true,
                    status: s(d, "status"),
                    expires: s(d, "expireDate").and_then(|x| porkbun_date(&x)),
                    auto_renew: flag_of(d.get("autoRenew")),
                    nameservers: vec![],
                    created: s(d, "createDate").and_then(|x| porkbun_date(&x)),
                    zone_id: None,
                })
            })
            .collect(),
        "godaddy" => j.as_array().map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|d| {
                Some(Domain {
                    domain: s(d, "domain")?.to_lowercase(),
                    provider: "godaddy".into(),
                    registered_here: true,
                    status: s(d, "status"),
                    expires: s(d, "expires"),
                    auto_renew: flag_of(d.get("renewAuto")),
                    nameservers: strings(d.get("nameServers")),
                    created: s(d, "createdAt"),
                    zone_id: None,
                })
            })
            .collect(),
        "cloudflare" => j.get("result").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|d| {
                Some(Domain {
                    domain: s(d, "name")?.to_lowercase(),
                    provider: "cloudflare".into(),
                    registered_here: false,
                    status: s(d, "status"),
                    expires: None,
                    auto_renew: None,
                    nameservers: strings(d.get("name_servers")),
                    created: s(d, "created_on"),
                    zone_id: s(d, "id"),
                })
            })
            .collect(),
        "vercel" => j.get("domains").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|d| {
                let bought = d.get("boughtAt").map(|b| !b.is_null()).unwrap_or(false);
                let expires = super::iso_of(d.get("expiresAt"));
                let registered_here = bought || expires.is_some();
                Some(Domain {
                    domain: s(d, "name")?.to_lowercase(),
                    provider: "vercel".into(),
                    registered_here,
                    status: Some(if d.get("verified").and_then(|x| x.as_bool()).unwrap_or(false) { "Verified".into() } else { "Not verified".into() }),
                    expires,
                    auto_renew: if registered_here { flag_of(d.get("renew")) } else { None },
                    nameservers: strings(d.get("nameservers")),
                    created: super::iso_of(d.get("createdAt")),
                    zone_id: None,
                })
            })
            .collect(),
        other => return Err(anyhow!("{other} is not a DNS provider MacBolt knows")),
    };
    Ok(rows)
}

/// How many pages the answer says there are (Cloudflare `result_info.total_pages`), at least 1.
pub fn total_pages(body: &str) -> usize {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|j| j.get("result_info").and_then(|r| r.get("total_pages")).and_then(|n| n.as_u64()))
        .unwrap_or(1)
        .max(1) as usize
}

pub fn parse_records(provider: &str, domain: &str, body: &str) -> Result<Vec<Record>> {
    if provider == "namecheap" {
        return Ok(namecheap_hosts(body, domain));
    }
    let j: Value = serde_json::from_str(body).map_err(|_| anyhow!("{} sent an answer MacBolt could not read", provider_name(provider)))?;
    let s = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_str()).map(|x| x.to_string());
    let rows: Vec<Record> = match provider {
        "porkbun" => j.get("records").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|r| {
                let kind = s(r, "type")?.to_uppercase();
                let fqdn = s(r, "name").unwrap_or_default().to_lowercase();
                let id = match r.get("id")? {
                    Value::String(x) => x.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => return None,
                };
                Some(Record {
                    id,
                    name: rel_name(&fqdn, domain),
                    fqdn: if fqdn.is_empty() { domain.to_string() } else { fqdn },
                    value: s(r, "content").unwrap_or_default(),
                    ttl: int_of(r.get("ttl")),
                    priority: int_of(r.get("prio")).filter(|_| kind == "MX" || kind == "SRV"),
                    notes: s(r, "notes").filter(|n| !n.is_empty()),
                    editable: editable("porkbun", &kind),
                    kind,
                })
            })
            .collect(),
        "godaddy" => j.as_array().map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|r| {
                let kind = s(r, "type")?.to_uppercase();
                let name = s(r, "name").filter(|n| !n.is_empty()).unwrap_or_else(|| "@".into());
                let value = s(r, "data").unwrap_or_default();
                Some(Record {
                    id: godaddy_id(&kind, &name, &value),
                    fqdn: fqdn_of(&name, domain),
                    name,
                    value,
                    ttl: int_of(r.get("ttl")),
                    priority: int_of(r.get("priority")).filter(|_| kind == "MX" || kind == "SRV"),
                    notes: None,
                    editable: editable("godaddy", &kind),
                    kind,
                })
            })
            .collect(),
        "cloudflare" => j.get("result").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|r| {
                let kind = s(r, "type")?.to_uppercase();
                let fqdn = s(r, "name")?.to_lowercase();
                Some(Record {
                    id: s(r, "id")?,
                    name: rel_name(&fqdn, domain),
                    fqdn,
                    value: s(r, "content").unwrap_or_default(),
                    ttl: int_of(r.get("ttl")),
                    priority: int_of(r.get("priority")),
                    notes: s(r, "comment").filter(|n| !n.is_empty()),
                    editable: editable("cloudflare", &kind),
                    kind,
                })
            })
            .collect(),
        "vercel" => j.get("records").and_then(|d| d.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
            .iter()
            .filter_map(|r| {
                let kind = s(r, "type")?.to_uppercase();
                let name = s(r, "name").filter(|n| !n.is_empty()).unwrap_or_else(|| "@".into());
                Some(Record {
                    id: s(r, "id")?,
                    fqdn: fqdn_of(&name, domain),
                    name,
                    value: s(r, "value").unwrap_or_default(),
                    ttl: int_of(r.get("ttl")),
                    priority: int_of(r.get("mxPriority")).or_else(|| int_of(r.get("priority"))),
                    notes: s(r, "comment").filter(|n| !n.is_empty()),
                    // Records Vercel made itself cannot be changed.
                    editable: editable("vercel", &kind) && s(r, "creator").as_deref() != Some("system"),
                    kind,
                })
            })
            .collect(),
        other => return Err(anyhow!("{other} is not a DNS provider MacBolt knows")),
    };
    Ok(rows)
}

/// GoDaddy records have no id, so MacBolt names one by its type, name and value.
pub fn godaddy_id(kind: &str, name: &str, value: &str) -> String {
    format!("{kind}|{name}|{value}")
}

static ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"([A-Za-z]+)="([^"]*)""#).unwrap());

fn attrs(tag: &str) -> BTreeMap<String, String> {
    ATTR.captures_iter(tag).map(|c| (c[1].to_string(), unescape(&c[2]))).collect()
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn namecheap_domains(xml: &str) -> Vec<Domain> {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"<Domain\s[^>]*>").unwrap());
    TAG.find_iter(xml)
        .filter_map(|m| {
            let a = attrs(m.as_str());
            let expired = a.get("IsExpired").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false);
            Some(Domain {
                domain: a.get("Name")?.to_lowercase(),
                provider: "namecheap".into(),
                registered_here: true,
                status: Some(if expired { "Expired".into() } else if a.get("IsLocked").map(|v| v.eq_ignore_ascii_case("true")).unwrap_or(false) { "Locked".into() } else { "Active".into() }),
                expires: a.get("Expires").and_then(|d| namecheap_date(d)),
                auto_renew: a.get("AutoRenew").map(|v| v.eq_ignore_ascii_case("true")),
                nameservers: vec![],
                created: a.get("Created").and_then(|d| namecheap_date(d)),
                zone_id: None,
            })
        })
        .collect()
}

fn namecheap_hosts(xml: &str, domain: &str) -> Vec<Record> {
    static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<host\s[^>]*>").unwrap());
    TAG.find_iter(xml)
        .filter_map(|m| {
            let a = attrs(m.as_str());
            let kind = a.get("Type")?.to_uppercase();
            let name = a.get("Name").cloned().filter(|n| !n.is_empty()).unwrap_or_else(|| "@".into());
            Some(Record {
                id: a.get("HostId")?.clone(),
                fqdn: fqdn_of(&name, domain),
                name,
                value: a.get("Address").cloned().unwrap_or_default(),
                ttl: a.get("TTL").and_then(|t| t.parse().ok()),
                priority: a.get("MXPref").and_then(|t| t.parse().ok()).filter(|_| kind == "MX"),
                notes: None,
                editable: false,
                kind,
            })
        })
        .collect()
}

/// One line of `dig +noall +answer`: `example.com. 600 IN MX 10 mail.example.com.`
pub fn parse_dig(text: &str, domain: &str) -> Vec<Record> {
    let mut out: Vec<Record> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 5 || parts[2] != "IN" {
            continue;
        }
        let fqdn = parts[0].trim_end_matches('.').to_lowercase();
        // Answers that followed a CNAME out of the domain belong to someone else's zone.
        if fqdn != domain && !fqdn.ends_with(&format!(".{domain}")) {
            continue;
        }
        let kind = parts[3].to_uppercase();
        let mut value = parts[4..].join(" ");
        let mut priority = None;
        if kind == "MX" && parts.len() >= 6 {
            priority = parts[4].parse().ok();
            value = parts[5..].join(" ");
        }
        if matches!(kind.as_str(), "CNAME" | "MX" | "NS") {
            value = value.trim_end_matches('.').to_string();
        }
        let rec = Record {
            id: format!("{kind}|{fqdn}|{value}"),
            name: rel_name(&fqdn, domain),
            fqdn,
            value,
            ttl: parts[1].parse().ok(),
            priority,
            notes: None,
            editable: false,
            kind,
        };
        if !out.iter().any(|r| r.id == rec.id) {
            out.push(rec);
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------

/// A record as the page sends it.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecordInput {
    /// Present when changing an existing record.
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub value: String,
    pub ttl: Option<i64>,
    pub priority: Option<i64>,
}

impl RecordInput {
    /// Checks every part and returns a tidy copy: type in capitals, name inside the domain.
    pub fn checked(&self, provider: &str, domain: &str) -> Result<RecordInput> {
        let def = self::provider(provider).ok_or_else(|| anyhow!("{provider} is not a DNS provider MacBolt knows"))?;
        if !def.can_edit {
            return Err(anyhow!("{}", def.why_not));
        }
        let kind = self.kind.trim().to_uppercase();
        if !def.types.contains(&kind.as_str()) {
            return Err(anyhow!("MacBolt cannot save {kind} records at {}. It can save: {}.", def.name, def.types.join(", ")));
        }
        let mut name = self.name.trim().trim_end_matches('.').to_lowercase();
        if name.is_empty() || name == domain {
            name = "@".into();
        } else if let Some(rest) = name.strip_suffix(&format!(".{domain}")) {
            name = rest.to_string();
        }
        if name != "@" && (name.len() > 253 || !NAME.is_match(&name)) {
            return Err(anyhow!("“{}” is not a valid record name. Use @ for the domain itself, or a name like www.", self.name));
        }
        let value = self.value.trim().to_string();
        if value.is_empty() || value.len() > 2048 || value.chars().any(|c| c.is_control()) {
            return Err(anyhow!("The value is empty, too long, or has characters that cannot be sent."));
        }
        // The Vercel command line takes the value as an argument and would read this one as an option.
        if provider == "vercel" && value.starts_with('-') {
            return Err(anyhow!("Vercel's command line cannot take a value that starts with a dash. Add this record on vercel.com."));
        }
        match kind.as_str() {
            "A" if value.parse::<std::net::Ipv4Addr>().is_err() => return Err(anyhow!("An A record needs an IPv4 address such as 76.76.21.21.")),
            "AAAA" if value.parse::<std::net::Ipv6Addr>().is_err() => return Err(anyhow!("An AAAA record needs an IPv6 address.")),
            "CNAME" | "ALIAS" | "NS" | "MX" if !HOST.is_match(&value) => return Err(anyhow!("A {kind} record needs a host name such as cname.vercel-dns.com.")),
            _ => {}
        }
        if let Some(ttl) = self.ttl {
            let auto = provider == "cloudflare" && ttl == 1;
            if !auto && !(60..=86400).contains(&ttl) {
                return Err(anyhow!("TTL must be between 60 and 86400 seconds."));
            }
        }
        let priority = if kind == "MX" {
            let p = self.priority.unwrap_or(10);
            if !(0..=65535).contains(&p) {
                return Err(anyhow!("Priority must be between 0 and 65535."));
            }
            Some(p)
        } else {
            None
        };
        Ok(RecordInput { id: self.id.clone().filter(|i| !i.is_empty()), kind, name, value, ttl: self.ttl, priority })
    }
}

/// What a change sends: an HTTP request (without credentials) or a `vercel` command.
#[derive(Debug, Clone, PartialEq)]
pub enum Send {
    Http { method: String, url: String, body: Option<Value> },
    Cli { args: Vec<String> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    /// One plain sentence for the person.
    pub effect: String,
    pub send: Send,
}

impl Plan {
    /// The exact request or command, with credentials hidden, for the confirm step.
    pub fn display(&self, provider: &str) -> String {
        match &self.send {
            Send::Cli { args } => crate::util::shell_line("vercel", &args.iter().map(|a| a.as_str()).collect::<Vec<_>>()),
            Send::Http { method, url, body } => {
                let mut headers: Vec<(String, String)> = match provider {
                    "porkbun" => vec![("X-API-Key".into(), String::new()), ("X-Secret-API-Key".into(), String::new())],
                    _ => vec![("Authorization".into(), String::new())],
                };
                if body.is_some() {
                    headers.push(("Content-Type".into(), "application/json".into()));
                }
                Request { method: method.clone(), url: url.clone(), headers, body: body.as_ref().map(|b| serde_json::to_string_pretty(b).unwrap_or_default()) }.display()
            }
        }
    }

    /// The request with credentials attached, ready to send.
    pub fn request(&self, provider: &str, creds: &Creds) -> Result<Request> {
        match &self.send {
            Send::Cli { .. } => Err(anyhow!("this change runs through the vercel CLI")),
            Send::Http { method, url, body } => {
                let mut headers = auth_headers(provider, creds)?;
                if body.is_some() {
                    headers.push(("Content-Type".into(), "application/json".into()));
                }
                Ok(Request { method: method.clone(), url: url.clone(), headers, body: body.as_ref().map(|b| b.to_string()) })
            }
        }
    }
}

fn describe(r: &RecordInput) -> String {
    format!("{} record {} → {}", r.kind, r.name, r.value)
}

fn describe_rec(r: &Record) -> String {
    format!("{} record {} → {}", r.kind, r.name, r.value)
}

/// The request that adds a record, or changes the one with `input.id`. `existing` is the domain's
/// current records as just read from the provider: an id that is not in it is refused.
pub fn plan_save(provider: &str, domain: &str, zone_id: Option<&str>, existing: &[Record], input: &RecordInput) -> Result<Plan> {
    if !valid_domain(domain) {
        return Err(anyhow!("{domain} is not a domain name"));
    }
    let r = input.checked(provider, domain)?;
    let pname = provider_name(provider);
    let old = match &r.id {
        Some(id) => Some(existing.iter().find(|e| &e.id == id).ok_or_else(|| anyhow!("That record is no longer at {pname}. Reload and try again."))?),
        None => None,
    };
    if let Some(o) = old {
        if !o.editable {
            return Err(anyhow!("MacBolt cannot change {} records at {pname}.", o.kind));
        }
    }
    let effect = match old {
        Some(o) => format!("Changes the {} on {domain} at {pname} to {}.", describe_rec(o), describe(&r)),
        None => format!("Adds the {} to {domain} at {pname}.", describe(&r)),
    };
    let send = match provider {
        "porkbun" => {
            let mut body = json!({ "name": if r.name == "@" { "" } else { r.name.as_str() }, "type": r.kind, "content": r.value });
            if let Some(ttl) = r.ttl {
                body["ttl"] = json!(ttl);
            }
            if let Some(p) = r.priority {
                body["prio"] = json!(p);
            }
            let url = match old {
                Some(o) => {
                    if !o.id.chars().all(|c| c.is_ascii_digit()) {
                        return Err(anyhow!("Porkbun record ids are numbers"));
                    }
                    format!("https://api.porkbun.com/api/json/v3/dns/edit/{domain}/{}", o.id)
                }
                None => format!("https://api.porkbun.com/api/json/v3/dns/create/{domain}"),
            };
            Send::Http { method: "POST".into(), url, body: Some(body) }
        }
        "cloudflare" => {
            let zone = zone_id.filter(|z| valid_zone(z)).ok_or_else(|| anyhow!("Cloudflare did not list a zone for {domain}"))?;
            let mut body = json!({ "type": r.kind, "name": fqdn_of(&r.name, domain), "content": r.value, "ttl": r.ttl.unwrap_or(1) });
            if let Some(p) = r.priority {
                body["priority"] = json!(p);
            }
            match old {
                Some(o) => {
                    if !valid_zone(&o.id) {
                        return Err(anyhow!("That is not a Cloudflare record id"));
                    }
                    Send::Http { method: "PATCH".into(), url: format!("https://api.cloudflare.com/client/v4/zones/{zone}/dns_records/{}", o.id), body: Some(body) }
                }
                None => Send::Http { method: "POST".into(), url: format!("https://api.cloudflare.com/client/v4/zones/{zone}/dns_records"), body: Some(body) },
            }
        }
        "godaddy" => {
            let one = |value: &str, ttl: Option<i64>, priority: Option<i64>| {
                let mut b = json!({ "data": value });
                if let Some(t) = ttl {
                    b["ttl"] = json!(t);
                }
                if let Some(p) = priority {
                    b["priority"] = json!(p);
                }
                b
            };
            match old {
                None => {
                    let mut b = one(&r.value, r.ttl, r.priority);
                    b["type"] = json!(r.kind);
                    b["name"] = json!(r.name);
                    Send::Http { method: "PATCH".into(), url: format!("https://api.godaddy.com/v1/domains/{domain}/records"), body: Some(json!([b])) }
                }
                Some(o) => {
                    if o.kind != r.kind || o.name != r.name {
                        return Err(anyhow!("At GoDaddy a record's name and type cannot be changed. Delete it and add a new one."));
                    }
                    // GoDaddy replaces every record with this type and name at once, so the others are sent back as they are.
                    let set: Vec<Value> = existing
                        .iter()
                        .filter(|e| e.kind == o.kind && e.name == o.name)
                        .map(|e| if e.id == o.id { one(&r.value, r.ttl, r.priority) } else { one(&e.value, e.ttl, e.priority) })
                        .collect();
                    let others = set.len() - 1;
                    let effect = if others > 0 { format!("{effect} GoDaddy replaces all {} {} records named {} in one request: the other {others} are sent back unchanged.", set.len(), o.kind, o.name) } else { effect };
                    return Ok(Plan {
                        effect,
                        send: Send::Http { method: "PUT".into(), url: format!("https://api.godaddy.com/v1/domains/{domain}/records/{}/{}", o.kind, encode(&o.name)), body: Some(Value::Array(set)) },
                    });
                }
            }
        }
        "vercel" => match old {
            Some(o) => {
                if !o.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    return Err(anyhow!("That is not a Vercel record id"));
                }
                let mut args = vec!["dns".to_string(), "update".into(), o.id.clone(), "--name".into(), r.name.clone(), "--type".into(), r.kind.clone(), "--value".into(), r.value.clone()];
                if let Some(t) = r.ttl {
                    args.extend(["--ttl".to_string(), t.to_string()]);
                }
                if let Some(p) = r.priority {
                    args.extend(["--mx-priority".to_string(), p.to_string()]);
                }
                Send::Cli { args }
            }
            None => {
                // `vercel dns add` takes no TTL, so one asked for would be dropped without a word.
                if r.ttl.is_some() {
                    return Err(anyhow!("Vercel sets the TTL of a new record itself. Add the record without a TTL, then change it."));
                }
                let mut args = vec!["dns".to_string(), "add".into(), domain.to_string(), r.name.clone(), r.kind.clone(), r.value.clone()];
                if let Some(p) = r.priority {
                    args.push(p.to_string());
                }
                Send::Cli { args }
            }
        },
        other => return Err(anyhow!("MacBolt cannot save records at {other}")),
    };
    Ok(Plan { effect, send })
}

/// The request that deletes the record with `id`. Refused unless `id` is in `existing`.
pub fn plan_delete(provider: &str, domain: &str, zone_id: Option<&str>, existing: &[Record], id: &str) -> Result<Plan> {
    if !valid_domain(domain) {
        return Err(anyhow!("{domain} is not a domain name"));
    }
    let def = self::provider(provider).ok_or_else(|| anyhow!("{provider} is not a DNS provider MacBolt knows"))?;
    if !def.can_edit {
        return Err(anyhow!("{}", def.why_not));
    }
    let o = existing.iter().find(|e| e.id == id).ok_or_else(|| anyhow!("That record is no longer at {}. Reload and try again.", def.name))?;
    let mut effect = format!("Deletes the {} from {domain} at {}. Anything that relies on it stops resolving.", describe_rec(o), def.name);
    let send = match provider {
        "porkbun" => {
            if !o.id.chars().all(|c| c.is_ascii_digit()) {
                return Err(anyhow!("Porkbun record ids are numbers"));
            }
            Send::Http { method: "POST".into(), url: format!("https://api.porkbun.com/api/json/v3/dns/delete/{domain}/{}", o.id), body: Some(json!({})) }
        }
        "cloudflare" => {
            let zone = zone_id.filter(|z| valid_zone(z)).ok_or_else(|| anyhow!("Cloudflare did not list a zone for {domain}"))?;
            if !valid_zone(&o.id) {
                return Err(anyhow!("That is not a Cloudflare record id"));
            }
            Send::Http { method: "DELETE".into(), url: format!("https://api.cloudflare.com/client/v4/zones/{zone}/dns_records/{}", o.id), body: None }
        }
        "godaddy" => {
            let url = format!("https://api.godaddy.com/v1/domains/{domain}/records/{}/{}", o.kind, encode(&o.name));
            let rest: Vec<Value> = existing
                .iter()
                .filter(|e| e.kind == o.kind && e.name == o.name && e.id != o.id)
                .map(|e| {
                    let mut b = json!({ "data": e.value });
                    if let Some(t) = e.ttl {
                        b["ttl"] = json!(t);
                    }
                    if let Some(p) = e.priority {
                        b["priority"] = json!(p);
                    }
                    b
                })
                .collect();
            if rest.is_empty() {
                Send::Http { method: "DELETE".into(), url, body: None }
            } else {
                effect = format!("{effect} GoDaddy replaces all {} records named {} in one request: the other {} are sent back unchanged.", o.kind, o.name, rest.len());
                Send::Http { method: "PUT".into(), url, body: Some(Value::Array(rest)) }
            }
        }
        "vercel" => {
            if !o.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err(anyhow!("That is not a Vercel record id"));
            }
            Send::Cli { args: vec!["dns".into(), "remove".into(), o.id.clone(), "--confirm-name".into(), o.id.clone()] }
        }
        other => return Err(anyhow!("MacBolt cannot delete records at {other}")),
    };
    Ok(Plan { effect, send })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn creds(pairs: &[(&str, &str)]) -> Creds {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    // Shapes from the Porkbun v3 OpenAPI spec (`/domain/listAll`, `/dns/retrieve/{domain}`).
    const PORKBUN_DOMAINS: &str = r#"{"status":"SUCCESS","count":1,"domains":[{"domain":"example.com","status":"ACTIVE","tld":"com","createDate":"2021-01-15 10:00:00","addedDate":"2026-10-16 07:06:17","expireDate":"2027-01-15 10:00:00","securityLock":1,"whoisPrivacy":1,"autoRenew":1,"apiAccess":1,"notLocal":0}]}"#;
    const PORKBUN_RECORDS: &str = r#"{"status":"SUCCESS","cloudflare":"disabled","records":[{"id":"106926652","name":"www.example.com","type":"A","content":"1.2.3.4","ttl":"600","prio":null,"notes":null},{"id":"106926659","name":"example.com","type":"MX","content":"mail.example.com","ttl":"600","prio":"10","notes":"mail"},{"id":"1","name":"example.com","type":"SOA","content":"x","ttl":"3600","prio":null,"notes":null}]}"#;

    #[test]
    fn porkbun_domains_and_records() {
        let d = parse_domains("porkbun", PORKBUN_DOMAINS).unwrap();
        assert_eq!(d[0].domain, "example.com");
        assert_eq!(d[0].expires.as_deref(), Some("2027-01-15T10:00:00Z"));
        assert_eq!(d[0].auto_renew, Some(true));
        assert!(d[0].registered_here);
        let r = parse_records("porkbun", "example.com", PORKBUN_RECORDS).unwrap();
        assert_eq!((r[0].name.as_str(), r[0].kind.as_str(), r[0].ttl, r[0].priority), ("www", "A", Some(600), None));
        assert_eq!((r[1].name.as_str(), r[1].priority, r[1].notes.as_deref()), ("@", Some(10), Some("mail")));
        assert!(r[0].editable && !r[2].editable);
        assert!(error_of("porkbun", 200, PORKBUN_RECORDS).is_none());
        assert_eq!(error_of("porkbun", 400, r#"{"status":"ERROR","message":"Invalid API key."}"#).as_deref(), Some("Invalid API key."));
    }

    #[test]
    fn porkbun_requests_put_keys_in_headers_only() {
        let c = creds(&[("apikey", "pk1_SECRET"), ("secretapikey", "sk1_SECRET")]);
        let req = records_request("porkbun", &c, "example.com", None, 1).unwrap();
        assert_eq!(req.url, "https://api.porkbun.com/api/json/v3/dns/retrieve/example.com");
        assert_eq!(req.headers[0], ("X-API-Key".to_string(), "pk1_SECRET".to_string()));
        assert!(!req.url.contains("SECRET"));
        let shown = req.display();
        assert!(!shown.contains("SECRET"));
        assert!(shown.contains("X-Secret-API-Key: ••••••"));
        assert!(records_request("porkbun", &c, "example.com/../x", None, 1).is_err());
        assert!(records_request("porkbun", &creds(&[]), "example.com", None, 1).is_err());
    }

    #[test]
    fn porkbun_save_and_delete_plans() {
        let existing = parse_records("porkbun", "example.com", PORKBUN_RECORDS).unwrap();
        let add = RecordInput { id: None, kind: "txt".into(), name: "_vercel.example.com".into(), value: "vc-domain-verify=abc".into(), ttl: Some(600), priority: None };
        let plan = plan_save("porkbun", "example.com", None, &existing, &add).unwrap();
        assert_eq!(plan.send, Send::Http { method: "POST".into(), url: "https://api.porkbun.com/api/json/v3/dns/create/example.com".into(), body: Some(json!({ "name": "_vercel", "type": "TXT", "content": "vc-domain-verify=abc", "ttl": 600 })) });
        let edit = RecordInput { id: Some("106926652".into()), kind: "A".into(), name: "@".into(), value: "76.76.21.21".into(), ttl: None, priority: None };
        let plan = plan_save("porkbun", "example.com", None, &existing, &edit).unwrap();
        match &plan.send {
            Send::Http { url, body, .. } => {
                assert_eq!(url, "https://api.porkbun.com/api/json/v3/dns/edit/example.com/106926652");
                assert_eq!(body.as_ref().unwrap()["name"], "");
            }
            _ => panic!("expected an HTTP request"),
        }
        assert!(plan.effect.contains("A record www → 1.2.3.4"));
        let shown = plan.display("porkbun");
        assert!(shown.starts_with("POST https://api.porkbun.com/api/json/v3/dns/edit/example.com/106926652\nX-API-Key: ••••••"));
        let c = creds(&[("apikey", "pk1_SECRET"), ("secretapikey", "sk1_SECRET")]);
        let req = plan.request("porkbun", &c).unwrap();
        assert!(req.headers.iter().any(|(k, v)| k == "X-Secret-API-Key" && v == "sk1_SECRET"));
        assert!(!req.body.unwrap().contains("SECRET"));
        // An id that is not in the list just read is refused, and so is a record type it cannot edit.
        assert!(plan_save("porkbun", "example.com", None, &existing, &RecordInput { id: Some("999".into()), ..edit.clone() }).is_err());
        assert!(plan_delete("porkbun", "example.com", None, &existing, "42; rm").is_err());
        let del = plan_delete("porkbun", "example.com", None, &existing, "106926659").unwrap();
        assert_eq!(del.send, Send::Http { method: "POST".into(), url: "https://api.porkbun.com/api/json/v3/dns/delete/example.com/106926659".into(), body: Some(json!({})) });
    }

    // Field names from the GoDaddy Domains v1 OpenAPI spec (DomainSummary, DNSRecord).
    const GODADDY_DOMAINS: &str = r#"[{"domainId":1,"domain":"Example.org","status":"ACTIVE","expires":"2027-08-03T12:00:00.000Z","renewAuto":false,"renewDeadline":"2027-09-17T12:00:00.000Z","nameServers":["ns01.domaincontrol.com","ns02.domaincontrol.com"],"createdAt":"2020-08-03T12:00:00.000Z","locked":true}]"#;
    const GODADDY_RECORDS: &str = r#"[{"data":"1.2.3.4","name":"@","ttl":600,"type":"A"},{"data":"5.6.7.8","name":"@","ttl":600,"type":"A"},{"data":"mail.example.org","name":"@","priority":10,"ttl":3600,"type":"MX"},{"data":"ns01.domaincontrol.com","name":"@","ttl":3600,"type":"NS"}]"#;

    #[test]
    fn godaddy_domains_records_and_sibling_safe_plans() {
        let d = parse_domains("godaddy", GODADDY_DOMAINS).unwrap();
        assert_eq!((d[0].domain.as_str(), d[0].auto_renew, d[0].nameservers.len()), ("example.org", Some(false), 2));
        assert_eq!(dns_host(&d[0].nameservers).unwrap().0, "godaddy");
        let existing = parse_records("godaddy", "example.org", GODADDY_RECORDS).unwrap();
        assert_eq!(existing[2].priority, Some(10));
        let c = creds(&[("token", "PAT_SECRET")]);
        let req = domains_request("godaddy", &c, 1).unwrap();
        assert_eq!(req.headers[0].1, "Bearer PAT_SECRET");
        assert!(!req.display().contains("PAT_SECRET"));
        // Changing one of two A records sends both, so the other one survives.
        let edit = RecordInput { id: Some(godaddy_id("A", "@", "1.2.3.4")), kind: "A".into(), name: "@".into(), value: "9.9.9.9".into(), ttl: Some(600), priority: None };
        let plan = plan_save("godaddy", "example.org", None, &existing, &edit).unwrap();
        assert_eq!(plan.send, Send::Http { method: "PUT".into(), url: "https://api.godaddy.com/v1/domains/example.org/records/A/%40".into(), body: Some(json!([{ "data": "9.9.9.9", "ttl": 600 }, { "data": "5.6.7.8", "ttl": 600 }])) });
        assert!(plan.effect.contains("the other 1 are sent back unchanged"));
        // Deleting one of two keeps the other; deleting the only one uses DELETE.
        let del = plan_delete("godaddy", "example.org", None, &existing, &godaddy_id("A", "@", "5.6.7.8")).unwrap();
        assert_eq!(del.send, Send::Http { method: "PUT".into(), url: "https://api.godaddy.com/v1/domains/example.org/records/A/%40".into(), body: Some(json!([{ "data": "1.2.3.4", "ttl": 600 }])) });
        let del = plan_delete("godaddy", "example.org", None, &existing, &godaddy_id("MX", "@", "mail.example.org")).unwrap();
        assert_eq!(del.send, Send::Http { method: "DELETE".into(), url: "https://api.godaddy.com/v1/domains/example.org/records/MX/%40".into(), body: None });
        let add = RecordInput { id: None, kind: "CNAME".into(), name: "www".into(), value: "cname.vercel-dns.com".into(), ttl: None, priority: None };
        let plan = plan_save("godaddy", "example.org", None, &existing, &add).unwrap();
        assert_eq!(plan.send, Send::Http { method: "PATCH".into(), url: "https://api.godaddy.com/v1/domains/example.org/records".into(), body: Some(json!([{ "data": "cname.vercel-dns.com", "type": "CNAME", "name": "www" }])) });
        let rename = RecordInput { name: "other".into(), ..edit };
        assert!(plan_save("godaddy", "example.org", None, &existing, &rename).is_err());
        assert_eq!(error_of("godaddy", 401, r#"{"code":"UNABLE_TO_AUTHENTICATE","message":"Unauthorized : Could not authenticate API key/secret"}"#).unwrap(), "Unauthorized : Could not authenticate API key/secret");
        assert!(error_of("godaddy", 204, "").is_none());
        assert!(error_of("godaddy", 200, "").is_none(), "GoDaddy answers a PATCH or PUT of records with 200 and no body");
        assert!(error_of("cloudflare", 200, "  ").is_none());
        assert!(error_of("godaddy", 200, "<html>").is_some(), "a body that cannot be read is still a problem");
    }

    // The List Zones and DNS record examples from developers.cloudflare.com/api.
    const CLOUDFLARE_ZONES: &str = r#"{"errors":[],"messages":[],"success":true,"result_info":{"count":1,"page":1,"per_page":20,"total_count":2000,"total_pages":100},"result":[{"id":"023e105f4ecef8ad9ca31a8372d0c353","name":"example.com","name_servers":["bob.ns.cloudflare.com","lola.ns.cloudflare.com"],"original_registrar":"GoDaddy","paused":false,"status":"active","type":"full","created_on":"2014-01-01T05:20:00.12345Z"}]}"#;
    const CLOUDFLARE_RECORDS: &str = r#"{"success":true,"errors":[],"messages":[],"result":[{"id":"372e67954025e0ba6aaa6d586b9e0b59","type":"CNAME","name":"www.example.com","content":"target.example.com","proxiable":true,"proxied":false,"ttl":1,"settings":{},"meta":{"auto_added":false,"source":"primary"},"created_on":"2014-01-01T05:20:00.12345Z","modified_on":"2014-01-01T05:20:00.12345Z"}]}"#;

    #[test]
    fn cloudflare_zones_records_and_plans() {
        let d = parse_domains("cloudflare", CLOUDFLARE_ZONES).unwrap();
        assert_eq!(d[0].zone_id.as_deref(), Some("023e105f4ecef8ad9ca31a8372d0c353"));
        assert!(!d[0].registered_here && d[0].expires.is_none());
        assert_eq!(total_pages(CLOUDFLARE_ZONES), 100);
        assert_eq!(dns_host(&d[0].nameservers).unwrap().0, "cloudflare");
        let existing = parse_records("cloudflare", "example.com", CLOUDFLARE_RECORDS).unwrap();
        assert_eq!((existing[0].name.as_str(), existing[0].ttl), ("www", Some(1)));
        let zone = d[0].zone_id.as_deref();
        let c = creds(&[("token", "CF_SECRET")]);
        let req = records_request("cloudflare", &c, "example.com", zone, 2).unwrap();
        assert_eq!(req.url, "https://api.cloudflare.com/client/v4/zones/023e105f4ecef8ad9ca31a8372d0c353/dns_records?per_page=100&page=2");
        assert!(records_request("cloudflare", &c, "example.com", Some("../../user"), 1).is_err());
        let edit = RecordInput { id: Some(existing[0].id.clone()), kind: "CNAME".into(), name: "www".into(), value: "cname.vercel-dns.com.".into(), ttl: None, priority: None };
        let plan = plan_save("cloudflare", "example.com", zone, &existing, &edit).unwrap();
        assert_eq!(plan.send, Send::Http { method: "PATCH".into(), url: "https://api.cloudflare.com/client/v4/zones/023e105f4ecef8ad9ca31a8372d0c353/dns_records/372e67954025e0ba6aaa6d586b9e0b59".into(), body: Some(json!({ "type": "CNAME", "name": "www.example.com", "content": "cname.vercel-dns.com.", "ttl": 1 })) });
        let del = plan_delete("cloudflare", "example.com", zone, &existing, &existing[0].id).unwrap();
        assert!(matches!(del.send, Send::Http { ref method, body: None, .. } if method == "DELETE"));
        assert_eq!(error_of("cloudflare", 400, r#"{"errors":[{"code":7003,"message":"No route for the URI"}],"messages":[],"result":null,"success":false}"#).unwrap(), "No route for the URI");
    }

    // The example answers on namecheap.com/support/api/methods (domains.getList, domains.dns.getHosts).
    const NAMECHEAP_DOMAINS: &str = r#"<?xml version="1.0" encoding="UTF-8"?><ApiResponse xmlns="http://api.namecheap.com/xml.response" Status="OK"><Errors /><CommandResponse Type="namecheap.domains.getList"><DomainGetListResult><Domain ID="127" Name="domain1.com" User="owner" Created="02/15/2016" Expires="02/15/2022" IsExpired="false" IsLocked="false" AutoRenew="false" WhoisGuard="ENABLED" IsPremium="true" IsOurDNS="true"/><Domain ID="381" Name="domain2.com" User="owner" Created="04/28/2016" Expires="04/28/2023" IsExpired="false" IsLocked="false" AutoRenew="true" WhoisGuard="NOTPRESENT" IsPremium="false" IsOurDNS="true"/></DomainGetListResult><Paging><TotalItems>2</TotalItems></Paging></CommandResponse></ApiResponse>"#;
    const NAMECHEAP_HOSTS: &str = r#"<ApiResponse xmlns="http://api.namecheap.com/xml.response" Status="OK"><Errors /><CommandResponse Type="namecheap.domains.dns.getHosts"><DomainDNSGetHostsResult Domain="domain.com" IsUsingOurDNS="true"><Host HostId="12" Name="@" Type="A" Address="1.2.3.4" MXPref="10" TTL="1800" /><Host HostId="14" Name="www" Type="A" Address="122.23.3.7" MXPref="10" TTL="1800" /></DomainDNSGetHostsResult></CommandResponse></ApiResponse>"#;

    #[test]
    fn namecheap_is_read_only_and_hides_its_key() {
        let d = parse_domains("namecheap", NAMECHEAP_DOMAINS).unwrap();
        assert_eq!(d.len(), 2);
        assert_eq!((d[0].expires.as_deref(), d[0].auto_renew, d[1].auto_renew), (Some("2022-02-15"), Some(false), Some(true)));
        let r = parse_records("namecheap", "domain.com", NAMECHEAP_HOSTS).unwrap();
        assert_eq!((r[1].id.as_str(), r[1].name.as_str(), r[1].ttl, r[1].priority, r[1].editable), ("14", "www", Some(1800), None, false));
        let c = creds(&[("apiuser", "ada"), ("apikey", "NC_SECRET"), ("clientip", "203.0.113.9")]);
        let req = records_request("namecheap", &c, "example.co.uk", None, 1).unwrap();
        assert!(req.url.contains("ApiKey=NC_SECRET") && req.url.contains("&SLD=example&TLD=co.uk"));
        let shown = req.display();
        assert!(!shown.contains("NC_SECRET") && !shown.contains("203.0.113.9") && shown.contains("ApiKey=••••••"));
        let any = RecordInput { id: None, kind: "A".into(), name: "@".into(), value: "1.2.3.4".into(), ttl: None, priority: None };
        assert!(plan_save("namecheap", "domain.com", None, &r, &any).unwrap_err().to_string().contains("replaces every record"));
        assert!(plan_delete("namecheap", "domain.com", None, &r, "12").is_err());
        let err = r#"<ApiResponse Status="ERROR"><Errors><Error Number="1011150">Invalid request IP: 1.2.3.4</Error></Errors></ApiResponse>"#;
        assert_eq!(error_of("namecheap", 200, err).unwrap(), "Invalid request IP: 1.2.3.4");
        assert!(error_of("namecheap", 200, NAMECHEAP_HOSTS).is_none());
    }

    #[test]
    fn vercel_domains_and_cli_plans() {
        let body = r#"{"domains":[{"boughtAt":null,"createdAt":1700000000000,"id":"d1","name":"example.dev","renew":false,"serviceType":"external","expiresAt":null,"verified":true,"nameservers":["maceio.ns.porkbun.com","salvador.ns.porkbun.com"],"intendedNameservers":["ns1.vercel-dns.com"]},{"boughtAt":1700000000000,"createdAt":1700000000000,"name":"bought.dev","renew":true,"serviceType":"zeit.world","expiresAt":1800000000000,"verified":true,"nameservers":["ns1.vercel-dns.com","ns2.vercel-dns.com"]}]}"#;
        let d = parse_domains("vercel", body).unwrap();
        assert_eq!((d[0].registered_here, d[0].auto_renew, d[0].expires.clone()), (false, None, None));
        assert_eq!(dns_host(&d[0].nameservers).unwrap(), ("porkbun".to_string(), "Porkbun".to_string()));
        assert_eq!((d[1].registered_here, d[1].auto_renew), (true, Some(true)));
        assert_eq!(dns_host(&d[1].nameservers).unwrap().0, "vercel");
        let recs = parse_records("vercel", "bought.dev", r#"{"records":[{"id":"rec_abc123","name":"","type":"MX","value":"mx.example.com","mxPriority":10,"ttl":60,"creator":"ada"},{"id":"rec_sys","name":"","type":"CAA","value":"0 issue \"letsencrypt.org\"","creator":"system"}]}"#).unwrap();
        assert_eq!((recs[0].name.as_str(), recs[0].priority, recs[0].editable, recs[1].editable), ("@", Some(10), true, false));
        let add = RecordInput { id: None, kind: "MX".into(), name: "@".into(), value: "mx1.example.com".into(), ttl: None, priority: Some(20) };
        let plan = plan_save("vercel", "bought.dev", None, &recs, &add).unwrap();
        assert_eq!(plan.display("vercel"), "vercel dns add bought.dev @ MX mx1.example.com 20");
        let del = plan_delete("vercel", "bought.dev", None, &recs, "rec_abc123").unwrap();
        assert_eq!(del.display("vercel"), "vercel dns remove rec_abc123 --confirm-name rec_abc123");
        let with_ttl = RecordInput { ttl: Some(300), ..add.clone() };
        assert!(plan_save("vercel", "bought.dev", None, &recs, &with_ttl).unwrap_err().to_string().contains("TTL"), "a TTL Vercel would drop is refused");
        assert!(plan_save("vercel", "bought.dev", None, &recs, &RecordInput { id: Some("rec_sys".into()), ..add }).is_err());
    }

    #[test]
    fn checks_what_the_page_sends() {
        let ok = RecordInput { id: None, kind: "a".into(), name: "WWW.Example.com.".into(), value: " 76.76.21.21 ".into(), ttl: Some(600), priority: Some(5) };
        let c = ok.checked("porkbun", "example.com").unwrap();
        assert_eq!((c.kind.as_str(), c.name.as_str(), c.value.as_str(), c.priority), ("A", "www", "76.76.21.21", None));
        let bad = |f: &dyn Fn(&mut RecordInput)| {
            let mut r = ok.clone();
            f(&mut r);
            r.checked("porkbun", "example.com").is_err()
        };
        assert!(bad(&|r| r.value = "not-an-ip".into()));
        assert!(bad(&|r| r.name = "bad name".into()));
        let dash = RecordInput { kind: "TXT".into(), value: "--token=x".into(), ..ok.clone() };
        assert!(dash.checked("vercel", "example.com").is_err() && dash.checked("porkbun", "example.com").is_ok());
        assert!(bad(&|r| r.name = "a/../b".into()));
        assert!(bad(&|r| r.kind = "SRV".into()));
        assert!(bad(&|r| r.ttl = Some(5)));
        assert!(bad(&|r| r.value = "1.2.3.4\nX-Evil: 1".into()));
        assert!(valid_domain("xn--bcher-kva.example") && !valid_domain("Example.com") && !valid_domain("a b.com") && !valid_domain("example.com/x"));
        assert_eq!(rel_name("example.com.", "example.com"), "@");
        assert_eq!(rel_name("_dmarc.example.com", "example.com"), "_dmarc");
    }

    #[test]
    fn reads_dig_answers() {
        let text = "macbolt.dev.\t\t30\tIN\tA\t76.76.21.21\nmacbolt.dev.\t\t600\tIN\tMX\t20 fwd2.porkbun.com.\nwww.macbolt.dev.\t600\tIN\tCNAME\tcname.vercel-dns.com.\nmacbolt.dev.\t600\tIN\tTXT\t\"v=spf1 include:_spf.porkbun.com ~all\"\ncname.vercel-dns.com.\t30\tIN\tA\t76.76.21.164\n;; comment\n";
        let r = parse_dig(text, "macbolt.dev");
        assert_eq!(r.len(), 4);
        assert_eq!((r[1].kind.as_str(), r[1].priority, r[1].value.as_str()), ("MX", Some(20), "fwd2.porkbun.com"));
        assert_eq!((r[2].name.as_str(), r[2].value.as_str()), ("www", "cname.vercel-dns.com"));
        assert_eq!(r[3].value, "\"v=spf1 include:_spf.porkbun.com ~all\"");
    }
}
