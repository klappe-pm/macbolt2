//! Credentials: the store keeps references (`${NAME}`, `$NAME`, `secret://...`, `keychain:<service>/<account>`),
//! never values. A literal that the configuration screens' detector (`files::looks_secret`) matches becomes
//! `secret://macbolt/<id>` before anything is written, and is flagged. A file whose text matches is kept as
//! a hash only (withheld).

use super::store::sha_hex;
use crate::domains::config::files::looks_secret;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

static ENV: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$").unwrap());

/// A credential the import met: a reference, or a literal it replaced.
#[derive(Debug, Clone)]
pub struct Found {
    pub id: String,
    /// The field's name (the object key it sits under).
    pub name: String,
    pub pointer: String,
    pub form: &'static str,
    pub reference: Option<String>,
    pub flagged: bool,
    pub reason: Option<String>,
    /// The replaced literal, only in memory, to take it out of the file's frame. Never stored.
    pub literal: Option<String>,
}

/// The form of a value that is a whole reference, if it is one.
pub fn reference_form(s: &str) -> Option<&'static str> {
    if ENV.is_match(s) {
        Some("env")
    } else if s.starts_with("secret://") && s.len() > 9 {
        Some("secret")
    } else if s.starts_with("keychain:") && s.len() > 9 {
        Some("keychain")
    } else {
        None
    }
}

/// True when a field's value looks like a credential, judged with its name as the detector needs.
pub fn literal_is_secret(name: &str, value: &str) -> bool {
    if value.trim().is_empty() || reference_form(value).is_some() {
        return false;
    }
    let quoted = serde_json::to_string(value).unwrap_or_default();
    looks_secret(&format!("{name} = {quoted}")) || looks_secret(&format!("\"{name}\": {quoted}")) || looks_secret(value)
}

/// A stable id for a credential: its file and its place in it.
pub fn cred_id(origin: &str, path: &str, pointer: &str) -> String {
    format!("c{}", &sha_hex(format!("{origin}:{path}#{pointer}").as_bytes())[..12])
}

pub fn pointer_token(s: &str) -> String {
    s.replace('~', "~0").replace('/', "~1")
}

/// Walks a parsed document, replaces every secret-looking literal with its reference (in place), and
/// returns the references and flagged literals it found.
pub fn scan_value(origin: &str, path: &str, v: &mut Value) -> Vec<Found> {
    let mut out = Vec::new();
    walk(origin, path, "", "", v, &mut out);
    out
}

fn walk(origin: &str, path: &str, pointer: &str, name: &str, v: &mut Value, out: &mut Vec<Found>) {
    match v {
        Value::Object(map) => {
            for (k, child) in map.iter_mut() {
                walk(origin, path, &format!("{pointer}/{}", pointer_token(k)), k, child, out);
            }
        }
        Value::Array(items) => {
            for (i, child) in items.iter_mut().enumerate() {
                walk(origin, path, &format!("{pointer}/{i}"), name, child, out);
            }
        }
        Value::String(s) => {
            let id = cred_id(origin, path, pointer);
            if let Some(form) = reference_form(s) {
                out.push(Found { id, name: name.into(), pointer: pointer.into(), form, reference: Some(s.clone()), flagged: false, reason: None, literal: None });
            } else if literal_is_secret(name, s) {
                let reference = format!("secret://macbolt/{id}");
                let literal = std::mem::replace(s, reference.clone());
                out.push(Found {
                    id,
                    name: name.into(),
                    pointer: pointer.into(),
                    form: "literal",
                    reference: Some(reference),
                    flagged: true,
                    reason: Some("A literal value that looks like a credential; the store keeps a reference in its place.".into()),
                    literal: Some(literal),
                });
            }
        }
        _ => {}
    }
}

/// The file's bytes with each replaced literal swapped for its reference, as the file writes strings.
/// `None` when a literal cannot be found as written (then the whole file is withheld).
pub fn redact_text(text: &str, found: &[Found]) -> Option<String> {
    let mut out = text.to_string();
    for f in found.iter().filter(|f| f.literal.is_some()) {
        let lit = f.literal.as_deref().unwrap();
        let reference = f.reference.as_deref().unwrap();
        let json_lit = serde_json::to_string(lit).ok()?;
        let candidates = [(json_lit.clone(), serde_json::to_string(reference).ok()?), (format!("'{lit}'"), format!("'{reference}'"))];
        let mut replaced = false;
        for (from, to) in candidates {
            if out.contains(&from) {
                out = out.replace(&from, &to);
                replaced = true;
                break;
            }
        }
        if !replaced || out.contains(lit) {
            return None;
        }
    }
    Some(out)
}

/// True when a whole file must be kept as a hash only.
pub fn text_withheld(bytes: &[u8]) -> bool {
    looks_secret(&String::from_utf8_lossy(bytes))
}

static QUOTED: Lazy<Regex> = Lazy::new(|| Regex::new(r#""((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'"#).unwrap());

/// True when a file still looks like it holds a credential after its string literals were replaced: a
/// value the walk cannot replace (a number, say). A quoted string that is a whole reference is not a
/// credential, but the detector reads some (`secret://<long id>`, `$NAME`) as one, so they are emptied first.
pub fn residual_secret(redacted: &str) -> bool {
    let cleared = QUOTED.replace_all(redacted, |c: &regex::Captures| {
        let inner = c.get(1).or_else(|| c.get(2)).map(|m| m.as_str()).unwrap_or("");
        if reference_form(inner).is_some() {
            "\"\"".to_string()
        } else {
            c[0].to_string()
        }
    });
    looks_secret(&cleared)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn references_are_kept_and_literals_replaced() {
        let mut v = json!({ "env": { "EXAMPLE_API_KEY": "abcdefghijklmnop1234", "OTHER": "${OTHER_NAME}", "PLAIN": "1" } });
        let found = scan_value("tree", "x.json", &mut v);
        assert_eq!(found.len(), 2);
        assert!(v["env"]["EXAMPLE_API_KEY"].as_str().unwrap().starts_with("secret://macbolt/c"));
        assert_eq!(v["env"]["OTHER"], "${OTHER_NAME}");
        let text = "{\n  \"env\": {\"EXAMPLE_API_KEY\": \"abcdefghijklmnop1234\"}\n}\n";
        let red = redact_text(text, &found).unwrap();
        assert!(!red.contains("abcdefghijklmnop1234"));
        assert!(!residual_secret(&red), "{red}");
        assert!(!residual_secret("{\"api_key\": \"$EXAMPLE_NAME\", \"token\": 'keychain:example/me'}"));
        assert!(residual_secret("{\n  \"api_key\": 8765432109876543\n}\n"));
    }
}
