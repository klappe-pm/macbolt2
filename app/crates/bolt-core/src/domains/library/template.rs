//! Command templates: blanks such as `<branch>` that the person fills in before a command runs.
//! Ported from the SwiftUI app (`Sources/Core.swift`: placeholders, placeholderProblem, fill).

use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;

const BLANK: &str = "<([A-Za-z][A-Za-z0-9 _-]*)>";

static BLANK_RE: Lazy<Regex> = Lazy::new(|| Regex::new(BLANK).unwrap());
static COMMENT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(^|[\s;&|(){}])#").unwrap());
static DOLLAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(&format!(r"\${BLANK}")).unwrap());
static SUBSCRIPT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(&format!(r"[A-Za-z0-9_]\[[^\]\s]*{BLANK}")).unwrap());

/// Names inside angle brackets, e.g. `<branch>` and `<message>`, in order of first use.
pub fn placeholders(command: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for cap in BLANK_RE.captures_iter(command) {
        let name = cap[1].to_string();
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// Why a template's blanks cannot be filled safely, or `None` when they can. Inside a command
/// substitution, backticks, `$'...'` quoting, arithmetic, a `${...}` expansion, a subscript, a
/// here-document or a comment, quoting a value does not keep it literal, so a template with blanks
/// may not use them.
pub fn placeholder_problem(template: &str) -> Option<String> {
    if placeholders(template).is_empty() {
        return None;
    }
    let refusal = |what: &str| {
        format!("This command has blanks and also uses {what}, so MacBolt cannot fill them safely. Edit the command, or copy it and run it yourself.")
    };
    for marker in ["$(", "`", "$'", "$[", "((", "${", "<<"] {
        if template.contains(marker) {
            return Some(refusal(marker));
        }
    }
    if COMMENT_RE.is_match(template) {
        return Some(refusal("#"));
    }
    if DOLLAR_RE.is_match(template) {
        return Some(refusal("$ directly before a blank"));
    }
    if SUBSCRIPT_RE.is_match(template) {
        return Some(refusal("a blank inside [ ]"));
    }
    None
}

fn single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Fills each blank with what was typed, quoted for the spot it sits in, so a value is always one
/// literal word to the shell: never a second command, a variable or a glob. Inside double quotes the
/// value is escaped, inside single quotes it closes and reopens them, anywhere else it is wrapped in
/// single quotes. A blank with no value is left as it is.
pub fn fill(command: &str, values: &HashMap<String, String>) -> String {
    #[derive(PartialEq)]
    enum Quote {
        None,
        Single,
        Double,
    }
    let matches: HashMap<usize, (usize, String)> =
        BLANK_RE.captures_iter(command).map(|c| (c.get(0).unwrap().start(), (c.get(0).unwrap().end(), c[1].to_string()))).collect();
    let mut state = Quote::None;
    let mut out = String::with_capacity(command.len() + 16);
    let mut i = 0;
    while i < command.len() {
        if let Some((end, name)) = matches.get(&i) {
            if let Some(value) = values.get(name).filter(|v| !v.is_empty()) {
                match state {
                    Quote::Double => {
                        let mut v = value.clone();
                        for ch in ["\\", "\"", "$", "`"] {
                            v = v.replace(ch, &format!("\\{ch}"));
                        }
                        out.push_str(&v);
                    }
                    Quote::Single => out.push_str(&value.replace('\'', "'\\''")),
                    Quote::None => out.push_str(&single_quote(value)),
                }
                i = *end;
                continue;
            }
        }
        let c = command[i..].chars().next().unwrap();
        let mut step = c.len_utf8();
        let escapes = c == '\\' && state != Quote::Single;
        if escapes {
            // A backslash keeps the next character literal: copy both and look at neither.
            if let Some(next) = command[i + step..].chars().next() {
                step += next.len_utf8();
            }
        } else {
            match state {
                Quote::None if c == '\'' => state = Quote::Single,
                Quote::None if c == '"' => state = Quote::Double,
                Quote::Single if c == '\'' => state = Quote::None,
                Quote::Double if c == '"' => state = Quote::None,
                _ => {}
            }
        }
        out.push_str(&command[i..i + step]);
        i += step;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vals(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn finds_blanks_once_each_in_order() {
        assert_eq!(placeholders("git switch -c <branch> && git push -u origin <branch> -m <message>"), vec!["branch", "message"]);
        assert!(placeholders("wc -l < file.txt").is_empty());
        assert!(placeholders("git status").is_empty());
    }

    #[test]
    fn a_bare_blank_becomes_one_quoted_word() {
        let out = fill("lsof -nP -iTCP:<port> -sTCP:LISTEN", &vals(&[("port", "3000; rm -rf ~")]));
        assert_eq!(out, "lsof -nP -iTCP:'3000; rm -rf ~' -sTCP:LISTEN");
    }

    #[test]
    fn a_blank_inside_quotes_is_escaped_for_those_quotes() {
        assert_eq!(fill("git commit -m \"<message>\"", &vals(&[("message", "say \"hi\" $HOME `x`")])), "git commit -m \"say \\\"hi\\\" \\$HOME \\`x\\`\"");
        assert_eq!(fill("echo '<text>'", &vals(&[("text", "it's")])), "echo 'it'\\''s'");
    }

    #[test]
    fn a_blank_without_a_value_stays() {
        assert_eq!(fill("git switch <branch>", &HashMap::new()), "git switch <branch>");
    }

    #[test]
    fn an_escaped_quote_does_not_open_a_string() {
        assert_eq!(fill("echo \\\" <a>", &vals(&[("a", "x y")])), "echo \\\" 'x y'");
    }

    #[test]
    fn refuses_blanks_where_quoting_cannot_protect() {
        assert!(placeholder_problem("echo $(git log <n>)").is_some());
        assert!(placeholder_problem("echo `date` <n>").is_some());
        assert!(placeholder_problem("echo ${x} <n>").is_some());
        assert!(placeholder_problem("git log <n> # last ones").is_some());
        assert!(placeholder_problem("echo $<n>").is_some());
        assert!(placeholder_problem("echo $list[<n>]").is_some());
        assert!(placeholder_problem("cat <<EOF <n>").is_some());
        assert!(placeholder_problem("git switch -c <branch>").is_none());
        // No blanks: nothing to fill, so nothing to refuse.
        assert!(placeholder_problem("echo $(date)").is_none());
    }
}
