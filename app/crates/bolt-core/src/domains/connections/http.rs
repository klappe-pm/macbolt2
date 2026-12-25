//! Sends one HTTPS request with `curl`, keeping credentials out of process arguments and off the disk:
//! the address, headers and body go in through standard input (`curl -K -`).

use super::providers::Request;
use crate::util;
use anyhow::{anyhow, Result};

pub struct Response {
    pub status: u16,
    pub body: String,
}

/// Only these hosts are ever called.
const ALLOWED: &[&str] = &[
    "https://api.porkbun.com/",
    "https://api.godaddy.com/",
    "https://api.cloudflare.com/",
    "https://api.namecheap.com/",
];

fn quote(value: &str) -> Result<String> {
    if value.chars().any(|c| c.is_control()) {
        return Err(anyhow!("a request value has a line break or control character in it"));
    }
    Ok(format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\"")))
}

fn quote_body(body: &str) -> Result<String> {
    let escaped = body.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "\\r").replace('\t', "\\t");
    if escaped.chars().any(|c| c.is_control()) {
        return Err(anyhow!("the request body has a control character in it"));
    }
    Ok(format!("\"{escaped}\""))
}

/// The curl config for a request, one option on each line.
pub fn config_text(req: &Request) -> Result<String> {
    if !ALLOWED.iter().any(|prefix| req.url.starts_with(prefix)) {
        return Err(anyhow!("MacBolt does not send requests to that address"));
    }
    if !["GET", "POST", "PUT", "PATCH", "DELETE"].contains(&req.method.as_str()) {
        return Err(anyhow!("{} is not a request method MacBolt uses", req.method));
    }
    let mut lines = vec![format!("url = {}", quote(&req.url)?), format!("request = {}", quote(&req.method)?)];
    for (name, value) in &req.headers {
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(anyhow!("a request header has an unexpected name"));
        }
        lines.push(format!("header = {}", quote(&format!("{name}: {value}"))?));
    }
    if let Some(body) = &req.body {
        // `data-raw`, because `data` would read a body that starts with @ as a file name. A body may have
        // line breaks, which curl's quoted values write as escapes.
        lines.push(format!("data-raw = {}", quote_body(body)?));
    }
    Ok(lines.join("\n") + "\n")
}

/// Sends the request and returns the status and body. Waits at most 15 seconds.
pub fn send(req: &Request) -> Result<Response> {
    let config = config_text(req)?;
    let out = util::run_with_input("/usr/bin/curl", &["-q", "-sS", "--globoff", "--proto", "=https", "--max-time", "12", "-K", "-", "-w", "\n%{http_code}"], None, 15, Some(&config))?;
    if !out.ok {
        let why = out.stderr.lines().last().unwrap_or("no answer").trim().to_string();
        return Err(anyhow!("The provider could not be reached: {}", why.chars().take(200).collect::<String>()));
    }
    Ok(split_status(&out.stdout))
}

/// curl was asked to print the status code on its own last line.
pub fn split_status(stdout: &str) -> Response {
    match stdout.rsplit_once('\n') {
        Some((body, code)) => Response { status: code.trim().parse().unwrap_or(0), body: body.to_string() },
        None => Response { status: stdout.trim().parse().unwrap_or(0), body: String::new() },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(url: &str) -> Request {
        Request { method: "POST".into(), url: url.into(), headers: vec![("X-API-Key".into(), "pk1_\"quoted\"".into())], body: Some("{}".into()) }
    }

    #[test]
    fn writes_a_config_file_with_quoted_values() {
        let text = config_text(&req("https://api.porkbun.com/api/json/v3/dns/create/example.com")).unwrap();
        assert_eq!(
            text,
            "url = \"https://api.porkbun.com/api/json/v3/dns/create/example.com\"\nrequest = \"POST\"\nheader = \"X-API-Key: pk1_\\\"quoted\\\"\"\ndata-raw = \"{}\"\n"
        );
    }

    #[test]
    fn refuses_other_hosts_and_line_breaks() {
        assert!(config_text(&req("https://example.com/")).is_err());
        assert!(config_text(&req("http://api.porkbun.com/")).is_err());
        assert!(config_text(&req("https://api.porkbun.com.evil.test/")).is_err());
        let mut r = req("https://api.godaddy.com/v1/domains");
        r.headers[0].1 = "a\nurl = \"https://evil.test\"".into();
        assert!(config_text(&r).is_err());
    }

    /// The Mac's own curl reads the config and sends it to a socket on this Mac.
    #[test]
    fn curl_sends_the_body_exactly_as_it_was_given() {
        use std::io::{Read, Write};
        let body = "@/etc/passwd \"q\" \\ back\\n {a,b}\nline\ttwo";
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let got = std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let mut all = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = s.read(&mut buf).unwrap();
                all.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&all).to_string();
                if n == 0 || text.split_once("\r\n\r\n").is_some_and(|(_, b)| b.len() >= body.len()) {
                    s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                    return text;
                }
            }
        });
        let config = format!("url = \"http://127.0.0.1:{port}/\"\ndata-raw = {}\n", quote_body(body).unwrap());
        assert!(util::run_with_input("/usr/bin/curl", &["-q", "-sS", "--noproxy", "*", "--max-time", "5", "-K", "-"], None, 8, Some(&config)).unwrap().ok);
        assert_eq!(got.join().unwrap().split_once("\r\n\r\n").unwrap().1, body);
        assert!(quote_body("a\u{0}b").is_err());
    }

    #[test]
    fn splits_the_status_line_off() {
        let r = split_status("{\"status\":\"SUCCESS\"}\n200");
        assert_eq!((r.status, r.body.as_str()), (200, "{\"status\":\"SUCCESS\"}"));
        assert_eq!(split_status("204").status, 204);
    }

    /// Reaches Porkbun's public `ping` without any key. Run by hand: `cargo test -p bolt-core connections -- --ignored`.
    #[test]
    #[ignore]
    fn live_ping_without_credentials() {
        let r = send(&Request { method: "GET".into(), url: "https://api.porkbun.com/api/json/v3/ping".into(), headers: vec![], body: None }).unwrap();
        assert_eq!(r.status, 200);
        assert!(r.body.contains("SUCCESS"));
    }
}
