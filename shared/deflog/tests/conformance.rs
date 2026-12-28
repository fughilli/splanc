//! Every record of testdata/vectors.txt renders to the C library's text (gen_vectors.cc).

use std::collections::HashMap;

use splanc_deflog::printf::{render, Sink, Strings};

struct Group(HashMap<u64, Vec<u8>>);

impl Strings for Group {
    fn string(&self, off: u64) -> Option<&[u8]> {
        self.0.get(&off).map(|v| v.as_slice())
    }
}

struct V(Vec<u8>);

impl Sink for V {
    fn put(&mut self, b: &[u8]) {
        self.0.extend_from_slice(b);
    }
    fn pad(&mut self, c: u8, n: usize) {
        self.0.resize(self.0.len() + n, c);
    }
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn vectors() {
    let path = option_env!("VECTORS").unwrap_or("shared/deflog/testdata/vectors.txt");
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut g = Group(HashMap::new());
    let mut name = String::new();
    let (mut n, mut bad) = (0, 0);
    let mut groups: HashMap<String, usize> = HashMap::new();
    for line in text.lines() {
        let f: Vec<&str> = line.split(' ').collect();
        match f[0] {
            "group" => {
                g.0.clear();
                name = f[1].to_string();
            }
            "str" => {
                g.0.insert(f[1].parse().unwrap(), unhex(f[2]));
            }
            "rec" => {
                let rec = unhex(f[1]);
                let want = unhex(f.get(2).copied().unwrap_or(""));
                let mut got = V(Vec::new());
                let r = render(&rec, &g, &mut got, false);
                n += 1;
                *groups.entry(name.clone()).or_default() += 1;
                if r.is_err() || got.0 != want {
                    bad += 1;
                    if bad <= 20 {
                        eprintln!(
                            "{name}: {} {r:?}\n  want [{}]\n  got  [{}]",
                            f[1],
                            String::from_utf8_lossy(&want),
                            String::from_utf8_lossy(&got.0)
                        );
                    }
                }
            }
            _ => {}
        }
    }
    eprintln!("{n} vectors {groups:?}");
    assert!(n > 3000 && groups.len() >= 3, "{n} vectors in {groups:?}");
    assert_eq!(bad, 0, "{bad} of {n} vectors differ");
}
