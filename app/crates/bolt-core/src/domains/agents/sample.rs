//! Event lines a Claude Code session would send, for the tests of this domain.

pub const SESSION: &str = "aaaaaaaa-0000-4000-8000-000000000001";
pub const OTHER: &str = "bbbbbbbb-0000-4000-8000-000000000002";

pub fn line(at: &str, body: &str) -> String {
    format!("{{\"receivedAt\":\"{at}\",\"event\":{body}}}\n")
}
pub fn common(session: &str) -> String {
    format!("\"session_id\":\"{session}\",\"transcript_path\":\"/Users/me/.claude/projects/-Users-me-projects-shop/{session}.jsonl\",\"cwd\":\"/Users/me/projects/shop\",\"permission_mode\":\"default\",\"model\":\"claude-opus-5-6\"")
}
pub fn start(at: &str, session: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"SessionStart\",\"source\":\"startup\",\"session_title\":\"Checkout form\"}}", common(session)))
}
pub fn prompt(at: &str, session: &str, text: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"UserPromptSubmit\",\"prompt\":\"{text}\"}}", common(session)))
}
pub fn pre_bash(at: &str, session: &str, command: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"PreToolUse\",\"tool_name\":\"Bash\",\"tool_input\":{{\"command\":\"{command}\"}},\"tool_use_id\":\"toolu_1\"}}", common(session)))
}
pub fn post_bash(at: &str, session: &str, command: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"PostToolUse\",\"tool_name\":\"Bash\",\"tool_input\":{{\"command\":\"{command}\"}},\"tool_response\":{{\"stdout\":\"SECRET_OUTPUT sk-test-abcdefghijklmnopqrstuvwxyz\"}},\"tool_use_id\":\"toolu_1\",\"duration_ms\":812}}", common(session)))
}
pub fn failed(at: &str, session: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"PostToolUseFailure\",\"tool_name\":\"Bash\",\"tool_input\":{{\"command\":\"pnpm test\"}},\"error\":\"exit 1\",\"duration_ms\":4000}}", common(session)))
}
pub fn notification(at: &str, session: &str, kind: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"Notification\",\"notification_type\":\"{kind}\",\"message\":\"Claude needs your permission to use Bash\",\"title\":\"Claude Code\"}}", common(session)))
}
pub fn subagent(at: &str, session: &str, event: &str, agent: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"{event}\",\"agent_id\":\"{agent}\",\"agent_type\":\"Explore\"}}", common(session)))
}
pub fn agent_tool(at: &str, session: &str, agent: &str, path: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"PreToolUse\",\"agent_id\":\"{agent}\",\"agent_type\":\"Explore\",\"tool_name\":\"Read\",\"tool_input\":{{\"file_path\":\"{path}\"}}}}", common(session)))
}
/// Any event carrying an agent_id, as a teammate's or a task's would.
pub fn agent_event(at: &str, session: &str, agent: &str, event: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"{event}\",\"agent_id\":\"{agent}\",\"agent_type\":\"teammate\"}}", common(session)))
}
pub fn agent_permission(at: &str, session: &str, agent: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"PermissionRequest\",\"agent_id\":\"{agent}\",\"agent_type\":\"Explore\",\"tool_name\":\"Bash\",\"tool_input\":{{\"command\":\"rm x\"}}}}", common(session)))
}
pub fn stop(at: &str, session: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"Stop\",\"stop_hook_active\":false,\"last_assistant_message\":\"Done.\"}}", common(session)))
}
pub fn end(at: &str, session: &str) -> String {
    line(at, &format!("{{{},\"hook_event_name\":\"SessionEnd\",\"reason\":\"prompt_input_exit\"}}", common(session)))
}
