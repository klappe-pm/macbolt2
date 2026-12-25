//! Reads a Codex session (`~/.codex/sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl`).

use super::model::{cap, clean_prompt, clip, Parsed, PromptAt, Tail, CODEX};
use serde_json::Value;

fn text_parts(payload: &Value) -> Vec<&str> {
    payload
        .get("content")
        .and_then(|c| c.as_array())
        .map(|parts| parts.iter().filter_map(|p| p.get("text").and_then(|t| t.as_str())).collect())
        .unwrap_or_default()
}

/// The files an `apply_patch` call names.
pub fn patch_files(patch: &str) -> Vec<(String, bool)> {
    patch
        .lines()
        .filter_map(|l| {
            let l = l.trim();
            if let Some(p) = l.strip_prefix("*** Add File: ") {
                Some((p.trim().to_string(), true))
            } else {
                l.strip_prefix("*** Update File: ").or_else(|| l.strip_prefix("*** Delete File: ")).map(|p| (p.trim().to_string(), false))
            }
        })
        .collect()
}

/// Reads one session. `fallback_id` is the id taken from the file's name.
pub fn parse(fallback_id: &str, bytes: &[u8]) -> Parsed {
    let mut p = Parsed::default();
    p.summary.id = fallback_id.to_string();
    p.summary.runtime = CODEX.to_string();
    let mut active_ms = 0f64;
    let mut tail = Tail::default();

    for (n, raw) in bytes.split(|b| *b == b'\n').enumerate() {
        p.at_line = n + 1;
        if raw.len() < 2 {
            continue;
        }
        let Ok(line) = serde_json::from_slice::<Value>(raw) else { continue };
        let kind = line.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let stamp = line.get("timestamp").and_then(|v| v.as_str());
        let time = stamp.unwrap_or("").to_string();
        let Some(payload) = line.get("payload") else { continue };
        let ptype = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let text_of = |key: &str| payload.get(key).and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "session_meta" => {
                p.see(stamp);
                if !text_of("id").is_empty() {
                    p.summary.id = text_of("id").to_string();
                }
                if text_of("cwd").starts_with('/') {
                    p.summary.cwd = text_of("cwd").to_string();
                }
                p.summary.version = text_of("cli_version").to_string();
                p.summary.entrypoint = text_of("originator").to_string();
                if let Some(b) = payload.pointer("/git/branch").and_then(|v| v.as_str()) {
                    p.summary.branch = b.to_string();
                }
                let helper = payload.get("source").map(|s| s.get("subagent").is_some()).unwrap_or(false);
                if helper {
                    p.summary.parent_id = Some(text_of("parent_thread_id").to_string());
                }
            }
            "turn_context" => {
                if p.summary.cwd.is_empty() && text_of("cwd").starts_with('/') {
                    p.summary.cwd = text_of("cwd").to_string();
                }
                let model = text_of("model");
                if !model.is_empty() && !p.summary.models.iter().any(|m| m == model) {
                    p.summary.models.push(model.to_string());
                }
                if !text_of("approval_policy").is_empty() {
                    p.summary.permission_mode = text_of("approval_policy").to_string();
                }
            }
            "token_usage_record" => {
                let hour = p.see(stamp);
                let n = |k: &str| payload.get("usage").and_then(|u| u.get(k)).and_then(|v| v.as_u64()).unwrap_or(0);
                let cached = n("cached_input_tokens");
                let fresh = n("input_tokens").saturating_sub(cached);
                p.summary.tokens_in += fresh;
                p.summary.tokens_cached += cached;
                p.summary.tokens_out += n("output_tokens");
                if let Some(b) = p.bucket(hour) {
                    b.tokens_in += fresh;
                    b.tokens_out += n("output_tokens");
                }
            }
            "event_msg" => {
                p.see(stamp);
                match ptype {
                    "task_started" => p.summary.ended_turn = false,
                    "task_complete" => {
                        p.summary.ended_turn = true;
                        active_ms += payload.get("duration_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let last = text_of("last_agent_message");
                        if !last.trim().is_empty() {
                            p.last_reply = cap(last, 6000);
                            p.last_reply_time = time.clone();
                            tail.text(last);
                        }
                        tail.tool_done();
                    }
                    "turn_aborted" => {
                        p.summary.ended_turn = true;
                        tail.tool_done();
                    }
                    _ => {}
                }
            }
            "response_item" => {
                let hour = p.see(stamp);
                match ptype {
                    "message" => match text_of("role") {
                        "user" => {
                            for part in text_parts(payload) {
                                let Some(prompt) = clean_prompt(part) else { continue };
                                tail.prompt();
                                p.say("You", &time, &prompt);
                                p.prompts.push(PromptAt { time: time.clone(), text: cap(&prompt, super::model::PROMPT_KEEP) });
                                if let Some(b) = p.bucket(hour) {
                                    b.prompts += 1;
                                }
                            }
                        }
                        "assistant" => {
                            let text = text_parts(payload).join("\n");
                            if !text.trim().is_empty() {
                                p.summary.replies += 1;
                                tail.text(&text);
                                p.say("Agent", &time, &text);
                                p.last_reply = cap(&text, 6000);
                                p.last_reply_time = time.clone();
                            }
                        }
                        _ => {}
                    },
                    "custom_tool_call_output" | "function_call_output" => tail.tool_done(),
                    "custom_tool_call" | "function_call" => {
                        let name = text_of("name");
                        let name = if name.is_empty() { "tool" } else { name };
                        tail.tool_use(name);
                        p.tool(name, &time);
                        if let Some(b) = p.bucket(hour) {
                            b.tools += 1;
                        }
                        let input = payload.get("input").or_else(|| payload.get("arguments")).and_then(|v| v.as_str()).unwrap_or("");
                        if name == "apply_patch" {
                            let files = patch_files(input);
                            p.say("Tool", &time, &format!("apply_patch: {}", files.iter().map(|f| f.0.as_str()).collect::<Vec<_>>().join(", ")));
                            for (file, added) in files {
                                let full = if file.starts_with('/') || p.summary.cwd.is_empty() { file } else { format!("{}/{file}", p.summary.cwd) };
                                p.file(&full, added, &time);
                            }
                        } else {
                            p.say("Tool", &time, &format!("{name}: {}", clip(input, 160)));
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    p.summary.active_secs = (active_ms / 1000.0).round() as i64;
    if p.summary.replies > 0 || p.summary.tool_calls > 0 {
        p.summary.last_turn = tail.last_turn().to_string();
    }
    p.finish();
    p
}

#[cfg(test)]
pub(crate) const SAMPLE: &str = r##"{"timestamp":"2026-12-21T17:50:31.408Z","type":"session_meta","payload":{"id":"01a299b9-f7e0-7623-87c1-4768f20cb8f0","timestamp":"2026-12-21T17:50:31.408Z","cwd":"/Users/me/projects/casework","originator":"codex-tui","cli_version":"0.179.0","source":"cli","git":{"branch":"notes-autosave"}}}
{"timestamp":"2026-12-21T17:50:32.000Z","type":"turn_context","payload":{"cwd":"/Users/me/projects/casework","model":"gpt-6-sol","approval_policy":"on-request"}}
{"timestamp":"2026-12-21T17:50:33.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions for /Users/me/projects/casework\nbe brief"},{"type":"input_text","text":"<environment_context><cwd>/x</cwd></environment_context>"}]}}
{"timestamp":"2026-12-21T17:50:34.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"make the notes editor autosave"}]}}
{"timestamp":"2026-12-21T17:50:35.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}
{"timestamp":"2026-12-21T17:51:00.000Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c1","input":"*** Begin Patch\n*** Update File: src/notes.ts\n@@\n-a\n+b\n*** Add File: src/autosave.ts\n+x\n*** End Patch"}}
{"timestamp":"2026-12-21T17:51:05.000Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"cmd\":\"pnpm test\"}"}}
{"timestamp":"2026-12-21T17:52:00.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Autosave is in. Should it sync or stay local?"}]}}
{"timestamp":"2026-12-21T17:52:01.000Z","type":"token_usage_record","payload":{"model":"gpt-6-sol","usage":{"input_tokens":2000,"cached_input_tokens":500,"output_tokens":120,"total_tokens":2120}}}
{"timestamp":"2026-12-21T17:52:02.000Z","type":"event_msg","payload":{"type":"task_complete","duration_ms":87000,"last_agent_message":"Autosave is in. Should it sync or stay local?"}}
"##;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_codex_session() {
        let p = parse("from-file-name", SAMPLE.as_bytes());
        let s = &p.summary;
        assert_eq!(s.id, "01a299b9-f7e0-7623-87c1-4768f20cb8f0");
        assert_eq!(s.runtime, "Codex");
        assert_eq!(s.cwd, "/Users/me/projects/casework");
        assert_eq!(s.branch, "notes-autosave");
        assert_eq!(s.turns, 1, "the instructions and environment blocks are not prompts");
        assert_eq!(s.title, "make the notes editor autosave");
        assert_eq!(s.models, vec!["gpt-6-sol"]);
        assert_eq!((s.tokens_in, s.tokens_cached, s.tokens_out), (1500, 500, 120));
        assert_eq!(s.active_secs, 87);
        assert!(s.ended_turn);
        assert_eq!(s.parent_id, None);
        assert_eq!(p.tools["apply_patch"].0, 1);
        assert_eq!(p.tools["shell"].0, 1);
        assert_eq!(p.files["/Users/me/projects/casework/src/notes.ts"].edits, 1);
        assert_eq!(p.files["/Users/me/projects/casework/src/autosave.ts"].writes, 1);
        assert!(p.last_reply.starts_with("Autosave is in."));
        assert_eq!(s.last_turn, "question", "the last reply asks something");
    }

    #[test]
    fn says_how_the_session_ends() {
        let head: String = SAMPLE.lines().take(5).map(|l| format!("{l}\n")).collect();
        let call = r#"{"timestamp":"2026-12-21T17:51:05.000Z","type":"response_item","payload":{"type":"function_call","name":"shell","call_id":"c2","arguments":"{\"cmd\":\"rm -rf dist\"}"}}"#;
        let output = r#"{"timestamp":"2026-12-21T17:51:06.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c2","output":"ok"}}"#;
        let done = r#"{"timestamp":"2026-12-21T17:52:02.000Z","type":"event_msg","payload":{"type":"task_complete","duration_ms":1000,"last_agent_message":"Removed the build output."}}"#;
        assert_eq!(parse("f", format!("{head}{call}\n").as_bytes()).summary.last_turn, "permission", "a command with no output yet waits for approval");
        assert_eq!(parse("f", format!("{head}{call}\n{output}\n{done}\n").as_bytes()).summary.last_turn, "turn-ended");
        assert_eq!(parse("f", head.as_bytes()).summary.last_turn, "", "nothing answered yet");
    }

    #[test]
    fn marks_helper_threads() {
        let line = r#"{"timestamp":"2026-12-21T17:50:31.408Z","type":"session_meta","payload":{"id":"child","cwd":"/x","parent_thread_id":"parent","source":{"subagent":{"other":"guardian"}}}}"#;
        let p = parse("f", line.as_bytes());
        assert_eq!(p.summary.parent_id.as_deref(), Some("parent"));
    }
}
