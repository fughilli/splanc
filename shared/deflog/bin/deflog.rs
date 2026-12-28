//! `deflog table ELF -o OUT`: an image's `.logstrings` string table (tools/log_strings.bzl
//! runs it as a build action). `deflog id ELF|TABLE`: its build id. The everyday CLI
//! (decode a capture, monitor a port) is tools/logstrings.py, over the same crate.

use std::process::ExitCode;

use splanc_deflog::table::Table;

fn load(path: &str) -> Result<Table, String> {
    let raw = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    Table::parse(&raw).map_err(|e| format!("{path}: {e}"))
}

fn run(args: &[String]) -> Result<(), String> {
    match args {
        [cmd, elf, rest @ ..] if cmd == "table" => {
            let t = load(elf)?;
            let out = match rest {
                [o, path] if o == "-o" => path.clone(),
                [] => elf.strip_suffix(".elf").unwrap_or(elf).to_string() + ".logstrings",
                _ => return Err("usage: deflog table ELF [-o OUT]".into()),
            };
            std::fs::write(&out, t.to_file()).map_err(|e| format!("{out}: {e}"))?;
            println!("{out}: build {}, {} bytes", t.build, t.data.len());
            Ok(())
        }
        [cmd, path] if cmd == "id" => {
            println!("{}", load(path)?.build);
            Ok(())
        }
        _ => Err("usage: deflog table ELF [-o OUT] | deflog id ELF|TABLE".into()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("deflog: {e}");
            ExitCode::FAILURE
        }
    }
}
