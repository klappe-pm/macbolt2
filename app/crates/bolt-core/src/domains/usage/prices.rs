//! Prices come from the operator's own model files (`~/agent-runtime-config/models/<provider>.json`), the
//! same table the Workbench uses for its API-equivalent cost estimates. A model missing there falls back to
//! `published-prices.json`, the providers' public list prices with the day they were checked. A model in
//! neither has no price and its cost is reported as unknown.

use crate::util;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq)]
pub struct Price {
    pub model: String,
    pub name: String,
    pub provider: String,
    pub aliases: Vec<String>,
    /// US dollars per million tokens.
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    /// True when the file has no cached-input price and the plain input price stands in.
    pub cache_read_assumed: bool,
    pub free: bool,
    /// For prompts over this many tokens: dollars per million [input, output, cache read].
    pub long: Option<(u64, [f64; 3])>,
    /// True for a price that ships with MacBolt rather than one from the operator's files.
    pub published: bool,
    pub file: String,
    pub verified: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Prices {
    pub dir: PathBuf,
    pub available: bool,
    pub files: Vec<String>,
    pub rows: Vec<Price>,
    by_id: HashMap<String, usize>,
}

/// The folder holding the price files: the `modelPricesDir` setting when set, else the agent runtime config.
pub fn default_dir() -> PathBuf {
    match util::settings().get("modelPricesDir").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        Some(dir) => util::expand(dir),
        None => util::home().join("agent-runtime-config/models"),
    }
}

/// Reads one provider file. Models without both an input and an output price are left out, unless the file
/// marks them free, in which case they cost nothing.
pub fn parse_file(text: &str, file: &str) -> Vec<Price> {
    let Ok(doc) = serde_json::from_str::<Value>(text) else { return Vec::new() };
    let provider = doc.pointer("/provider/slug").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let provider_verified = doc.pointer("/provider/last_verified").and_then(|v| v.as_str()).map(String::from);
    let mut out = Vec::new();
    for m in doc.get("models").and_then(|v| v.as_array()).map(|a| a.as_slice()).unwrap_or(&[]) {
        let Some(id) = m.get("model_id").and_then(|v| v.as_str()) else { continue };
        let Some(pricing) = m.get("pricing").filter(|p| p.is_object()) else { continue };
        let free = pricing.get("free").and_then(|v| v.as_bool()).unwrap_or(false);
        let read = |key: &str| pricing.get(key).and_then(|v| v.as_f64()).filter(|n| n.is_finite() && *n >= 0.0);
        let (input, output) = match (read("input_per_mtok_usd"), read("output_per_mtok_usd")) {
            (Some(i), Some(o)) => (i, o),
            _ if free => (0.0, 0.0),
            _ => continue,
        };
        let cached = read("cached_input_per_mtok_usd");
        out.push(Price {
            model: id.to_string(),
            name: m.get("display_name").and_then(|v| v.as_str()).unwrap_or(id).to_string(),
            provider: provider.clone(),
            aliases: m.get("aliases").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            input,
            output,
            cache_read: cached.unwrap_or(input),
            cache_read_assumed: cached.is_none() && !free,
            free,
            long: pricing.get("long_prompt").and_then(|l| {
                let n = |k: &str| l.get(k).and_then(|v| v.as_f64()).filter(|n| n.is_finite() && *n >= 0.0);
                let (i, o) = (n("input_per_mtok_usd")?, n("output_per_mtok_usd")?);
                Some((l.get("over_tokens")?.as_u64()?, [i, o, n("cached_input_per_mtok_usd").unwrap_or(i)]))
            }),
            published: false,
            file: file.to_string(),
            verified: m.get("last_verified").and_then(|v| v.as_str()).map(String::from).or_else(|| provider_verified.clone()),
        });
    }
    out
}

impl Price {
    /// Where the price was read: the operator's file, or the provider's price page.
    pub fn source(&self, dir: &Path) -> String {
        if self.published { self.file.clone() } else { format!("{}/{}", util::tilde(dir), self.file) }
    }

    /// Dollars for one request of `[input, output, cache write, cache read]` tokens. The price tables carry no
    /// cache-write price, so those cost the input price. The whole prompt decides which prices apply.
    pub fn request(&self, t: [u64; 4]) -> f64 {
        let rate = match self.long {
            Some((over, rate)) if t[0] + t[2] + t[3] > over => rate,
            _ => [self.input, self.output, self.cache_read],
        };
        ((t[0] + t[2]) as f64 * rate[0] + t[1] as f64 * rate[1] + t[3] as f64 * rate[2]) / 1_000_000.0
    }
}

/// `claude-x-20251001` also answers to `claude-x`.
fn without_date(model: &str) -> Option<&str> {
    let (head, tail) = model.rsplit_once('-')?;
    (tail.len() == 8 && tail.chars().all(|c| c.is_ascii_digit())).then_some(head)
}

impl Prices {
    pub fn from_rows(dir: PathBuf, files: Vec<String>, rows: Vec<Price>) -> Self {
        let mut by_id = HashMap::new();
        for (i, row) in rows.iter().enumerate() {
            by_id.entry(row.model.clone()).or_insert(i);
            if let Some(short) = without_date(&row.model) {
                by_id.entry(short.to_string()).or_insert(i);
            }
            for a in &row.aliases {
                by_id.entry(a.clone()).or_insert(i);
            }
        }
        Prices { available: !files.is_empty(), dir, files, rows, by_id }
    }

    /// Reads every provider file in `dir` (`index.json` is generated from them and is skipped).
    pub fn load(dir: &Path) -> Self {
        let mut files = Vec::new();
        let mut rows = Vec::new();
        let mut names: Vec<PathBuf> = std::fs::read_dir(dir)
            .map(|d| d.filter_map(|e| e.ok()).map(|e| e.path()).collect())
            .unwrap_or_default();
        names.sort();
        for path in names {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if !name.ends_with(".json") || name == "index.json" || !path.is_file() {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            files.push(name.clone());
            rows.extend(parse_file(&text, &name));
        }
        Prices::from_rows(dir.to_path_buf(), files, rows)
    }

    /// The operator's files, then the published price of every model they do not list.
    pub fn load_all(dir: &Path) -> Self {
        let own = Prices::load(dir);
        let docs: Vec<Value> = serde_json::from_str(include_str!("published-prices.json")).unwrap_or_default();
        let mut rows = own.rows.clone();
        for doc in docs {
            let site = doc.pointer("/provider/source").and_then(|v| v.as_str()).unwrap_or("").to_string();
            rows.extend(parse_file(&doc.to_string(), &site).into_iter().filter(|p| own.find(&p.model).is_none()).map(|p| Price { published: true, ..p }));
        }
        let mut all = Prices::from_rows(own.dir, own.files, rows);
        all.available = true;
        all
    }

    /// The price for a model exactly as a transcript names it (or without its date suffix). No guessing by family.
    pub fn find(&self, model: &str) -> Option<&Price> {
        self.by_id
            .get(model)
            .or_else(|| without_date(model).and_then(|short| self.by_id.get(short)))
            .map(|i| &self.rows[*i])
    }

    /// Estimated dollars for one request, or `None` without a price.
    #[cfg(test)]
    pub fn cost(&self, model: &str, t: [u64; 4]) -> Option<f64> {
        self.find(model).map(|p| p.request(t))
    }

    pub fn to_json(&self) -> Value {
        json!({
            "available": self.available,
            "reason": if self.available { Value::Null } else { json!(format!("No price files were found in {}", util::tilde(&self.dir))) },
            "fix": if self.available { Value::Null } else { json!("Add a <provider>.json file with a pricing block per model, then rebuild.") },
            "source": util::tilde(&self.dir),
            // False until the operator makes the folder: the page then says so instead of offering to open it.
            "dirExists": self.dir.is_dir(),
            "files": self.files,
            "cacheWriteRule": "Cache writes are costed at the plain input price, because the price files have no cache-write price. The real charge for them may be higher.",
            "basis": "API-equivalent estimate. Sessions on a subscription plan are not billed per token.",
            "rows": self.rows.iter().map(|p| json!({
                "model": p.model,
                "name": p.name,
                "provider": p.provider,
                "input": p.input,
                "output": p.output,
                "cacheRead": p.cache_read,
                "cacheReadAssumed": p.cache_read_assumed,
                "free": p.free,
                "file": p.file,
                "published": p.published,
                "longOver": p.long.map(|l| l.0),
                "source": p.source(&self.dir),
                "verified": p.verified,
            })).collect::<Vec<_>>(),
        })
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub const SAMPLE: &str = r#"{
      "provider": {"slug": "acme", "last_verified": "2026-01-02"},
      "models": [
        {"model_id": "model-a", "display_name": "Model A", "aliases": ["a-latest"],
         "pricing": {"free": false, "input_per_mtok_usd": 4, "output_per_mtok_usd": 20, "cached_input_per_mtok_usd": 0.2}},
        {"model_id": "model-d-20250101", "aliases": [],
         "pricing": {"free": false, "input_per_mtok_usd": 1, "output_per_mtok_usd": 5}},
        {"model_id": "model-free", "pricing": {"free": true, "input_per_mtok_usd": null, "output_per_mtok_usd": null}},
        {"model_id": "model-blank", "pricing": {"free": false, "input_per_mtok_usd": null, "output_per_mtok_usd": null}},
        {"model_id": "model-none"}
      ]
    }"#;

    pub fn sample() -> Prices {
        Prices::from_rows(PathBuf::from("/prices"), vec!["acme.json".into()], parse_file(SAMPLE, "acme.json"))
    }

    #[test]
    fn published_prices_fill_the_gaps_and_never_replace_the_operators() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("anthropic.json"), r#"{"models":[{"model_id":"claude-opus-5-5","pricing":{"input_per_mtok_usd":3,"output_per_mtok_usd":9}}]}"#).unwrap();
        let p = Prices::load_all(dir.path());
        let own = p.find("claude-opus-5-5").unwrap();
        assert_eq!((own.input, own.published), (3.0, false));
        assert_eq!(p.rows.iter().filter(|r| r.model == "claude-opus-5-5").count(), 1);
        let haiku = p.find("claude-haiku-5-5").unwrap();
        assert!(haiku.published && haiku.verified.is_some() && haiku.source(dir.path()).starts_with("https://"));
        // Cached tokens count toward the size of the prompt, and the higher price covers the whole request.
        assert!((haiku.request([100_000, 0, 0, 0]) - 0.01).abs() < 1e-9);
        assert!((haiku.request([1, 0, 0, 100_000]) - (0.5 + 100_000.0 * 0.05) / 1e6).abs() < 1e-12);
        assert!(p.find("a-model-nobody-lists").is_none());
    }

    #[test]
    fn reads_only_models_with_prices() {
        let rows = parse_file(SAMPLE, "acme.json");
        assert_eq!(rows.iter().map(|r| r.model.as_str()).collect::<Vec<_>>(), vec!["model-a", "model-d-20250101", "model-free"]);
        assert_eq!(rows[0].name, "Model A");
        assert_eq!(rows[0].provider, "acme");
        assert_eq!(rows[0].verified.as_deref(), Some("2026-01-02"));
        assert!(rows[1].cache_read_assumed);
        assert_eq!(rows[1].cache_read, 1.0);
        assert!(parse_file("not json", "x.json").is_empty());
    }

    #[test]
    fn finds_by_id_alias_and_dated_name_only() {
        let p = sample();
        assert_eq!(p.find("model-a").unwrap().model, "model-a");
        assert_eq!(p.find("a-latest").unwrap().model, "model-a");
        assert_eq!(p.find("model-d").unwrap().model, "model-d-20250101");
        assert_eq!(p.find("model-a-20260101").unwrap().model, "model-a");
        assert!(p.find("model-a-2").is_none());
        assert!(p.find("model-b").is_none());
    }

    #[test]
    fn costs_each_kind_of_token() {
        let p = sample();
        // 1M input at 4, 1M output at 20, 1M cache write at the input price 4, 1M cache read at 0.2.
        let c = p.cost("model-a", [1_000_000, 1_000_000, 1_000_000, 1_000_000]).unwrap();
        assert!((c - 28.2).abs() < 1e-9);
        assert_eq!(p.cost("model-free", [5, 5, 5, 5]), Some(0.0));
        assert_eq!(p.cost("model-b", [5, 5, 5, 5]), None);
    }

    #[test]
    fn loads_a_folder_and_skips_the_generated_index() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("acme.json"), SAMPLE).unwrap();
        std::fs::write(dir.path().join("index.json"), SAMPLE).unwrap();
        std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
        let p = Prices::load(dir.path());
        assert!(p.available);
        assert_eq!(p.files, vec!["acme.json"]);
        assert_eq!(p.rows.len(), 3);
        assert!(!Prices::load(&dir.path().join("missing")).available);
    }
}
