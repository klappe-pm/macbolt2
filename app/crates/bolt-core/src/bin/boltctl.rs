//! Runs one MacBolt command from the terminal and prints its JSON.
//! `boltctl projects.list` or `boltctl projects.get '{"path":"~/projects/bolt"}'`

fn main() {
    let mut argv = std::env::args().skip(1);
    let Some(cmd) = argv.next() else {
        eprintln!("usage: boltctl <domain.command> ['{{json arguments}}']");
        std::process::exit(2);
    };
    // "-" reads the arguments from standard input, which keeps them out of the process list.
    let text = argv.next().map(|a| if a == "-" { std::io::read_to_string(std::io::stdin()).unwrap_or_default() } else { a });
    let args = match text {
        Some(text) => match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("arguments are not valid JSON: {e}");
                std::process::exit(2);
            }
        },
        None => serde_json::json!({}),
    };
    let answer = bolt_core::dispatch(&cmd, args);
    // The overview may answer while a slow source is still being read; nothing may outlive this process.
    bolt_core::util::stop_running();
    match answer {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap()),
        Err(e) => {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
    }
}
