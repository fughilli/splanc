//! Firmware image signing for OTA (docs/design/ota.md "Signing").
//!
//!   ota_sign keygen [--name release|backup|next] [--pub-out F.pub] [--force]
//!       A new ECDSA P-256 key: prints the private scalar (hex: store it as the
//!       signing secret, never in the repo) and the public key (hex, SEC1
//!       uncompressed: commit it as firmware/ota/keys/<name>.pub). --name prints the
//!       exact secret (or "offline") and file for that key. --pub-out writes a
//!       ready-to-commit .pub (header comment + hex) and refuses to replace a
//!       real key unless --force; the private half is only ever printed.
//!   ota_sign pubkey [--key-env VAR | --key-file F]
//!       The public key for a private key.
//!   ota_sign sign --version 1.9.0|1009000 --in app.bin --out app.manifest
//!                 [--key-env VAR | --key-file F] [--flags N] [--board N]
//!       The 108-byte signed manifest (the swarm loader's layout) for an image.
//!       --board sets flags bits 24..31 (0 a C6 app, the default; 16 the ESP32-P4
//!       player, whose image carries the C6 front end's too).
//!       --loader: a loader for the app to write (#1989): FLAG_LOADER | FLAG_CHAIN, and the
//!       sha256 field holds the head of the image's block chain (ldr_write.rs).
//!       --published (with --loader only): FLAG_PUBLISHED, a published loader that has run in
//!       the field (the release bundle's loader_return_package and nothing else).
//!   ota_sign stream --in loader.bin --out loader.stream
//!       What the client sends for a --loader manifest: each 4 KiB block followed by the
//!       next record's hash (the last by 32 zero bytes).
//!   ota_sign verify --pubkey HEX|--pubkey-file F --manifest M --in app.bin
//!       Exit 0 when the manifest is signed by that key and matches the image.
//!   ota_sign floor --version 1.20.0
//!       The oldest version that release takes over the air; fails if it has no such floor.
//!   ota_sign corrupt --in M --out M2
//!       Flip a signature bit (tests: a manifest that must be refused).
//!   ota_sign epoch --epoch N --revoke 0[,2] --key-id SIGNER --out rec.bin [key]
//!       A signed key-epoch record (docs/design/ota.md "Key rotation"): raise the
//!       epoch to N and revoke the listed key ids, signed by key SIGNER.
//!   ota_sign verify-epoch --ring 0=release.pub,1=backup.pub --in rec.bin
//!   ota_sign offer --package P --ring 0=a.pub,1=b.pub --chip esp32p4 --room N --floor N
//!                  [--chunk N] [--allow-downgrade]   (a package through the receiver's checks)
//!
//! sign takes --key-id (0 release, the default; 1 backup; 2 next) and
//! --security-version (0..255, default 0), carried in the manifest's flags; verify
//! accepts --ring ID=FILE,... to check the manifest against the key its id names.
//!
//! The default key source is the OTA_SIGNING_KEY environment variable (64 hex
//! characters). Signatures are RFC 6979 deterministic, so re-signing the same
//! image with the same key yields the same manifest.

use std::fs;
use std::process::ExitCode;

use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use splanc_ota::keyring::{self, EpochRecord};
use splanc_ota::ldr_write;
use splanc_ota::manifest::{self, Manifest};
use splanc_ota::sha256::sha256;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Hex, ignoring whitespace and `#` comment lines (the keys/*.pub|key format).
fn unhex(s: &str) -> Result<Vec<u8>, String> {
    let s: String = s
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .flat_map(|l| l.chars())
        .filter(|c| !c.is_whitespace())
        .collect();
    if s.len() % 2 != 0 {
        return Err("odd-length hex".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| format!("bad hex: {e}")))
        .collect()
}

struct Args(Vec<String>);

impl Args {
    fn opt(&self, name: &str) -> Option<String> {
        self.0.iter().position(|a| a == name).and_then(|i| self.0.get(i + 1).cloned())
    }

    fn req(&self, name: &str) -> Result<String, String> {
        self.opt(name).ok_or_else(|| format!("missing {name}"))
    }
}

fn signing_key(a: &Args) -> Result<SigningKey, String> {
    let text = if let Some(f) = a.opt("--key-file") {
        fs::read_to_string(&f).map_err(|e| format!("{f}: {e}"))?
    } else {
        let var = a.opt("--key-env").unwrap_or_else(|| "OTA_SIGNING_KEY".into());
        std::env::var(&var).map_err(|_| format!("${var} is not set (the OTA signing key, 64 hex chars)"))?
    };
    let b = unhex(text.trim())?;
    if b.len() != 32 {
        return Err(format!("signing key must be 32 bytes, got {}", b.len()));
    }
    SigningKey::from_slice(&b).map_err(|e| format!("bad signing key: {e}"))
}

fn public_hex(k: &SigningKey) -> String {
    hex(VerifyingKey::from(k).to_encoded_point(false).as_bytes())
}

fn parse_version(s: &str) -> Result<u32, String> {
    if let Ok(n) = s.parse::<u32>() {
        return Ok(n);
    }
    manifest::parse_version(s).ok_or_else(|| format!("bad version {s:?} (want X.Y.Z or a number)"))
}

fn sign(a: &Args) -> Result<(), String> {
    let key = signing_key(a)?;
    let version = parse_version(&a.req("--version")?)?;
    let input = a.req("--in")?;
    let image = fs::read(&input).map_err(|e| format!("{input}: {e}"))?;
    let key_id: u8 = a.opt("--key-id").map(|f| f.parse().map_err(|_| "bad --key-id")).transpose()?.unwrap_or(0);
    let secv: u8 =
        a.opt("--security-version").map(|f| f.parse().map_err(|_| "bad --security-version")).transpose()?.unwrap_or(0);
    let board: u8 = a.opt("--board").map(|f| f.parse().map_err(|_| "bad --board")).transpose()?.unwrap_or(0);
    let flags: u32 = match a.opt("--flags") {
        Some(f) => f.parse().map_err(|_| "bad --flags")?,
        None => keyring::flags(key_id, secv) | ((board as u32) << manifest::BOARD_SHIFT),
    };
    let loader = a.0.iter().any(|x| x == "--loader");
    let published = a.0.iter().any(|x| x == "--published");
    if published && !loader {
        return Err("--published is for a --loader manifest only".into());
    }
    let flags = if published { flags | ldr_write::FLAG_PUBLISHED } else { flags };
    let (flags, digest) = if loader {
        let size = image.len() as u32;
        let head = ldr_write::head_of(size, |i| loader_block(&image, i));
        (flags | manifest::FLAG_LOADER | ldr_write::FLAG_CHAIN, head)
    } else {
        (flags, sha256(&image))
    };
    let mut m = Manifest::unsigned(version, image.len() as u32, digest, flags);
    let sig: Signature = key.sign(&m.signed_bytes());
    m.signature.copy_from_slice(&sig.to_bytes());
    let out = a.req("--out")?;
    fs::write(&out, m.encode()).map_err(|e| format!("{out}: {e}"))?;
    println!(
        "{{\"version\":{},\"size\":{},\"sha256\":\"{}\",\"flags\":{},\"pubkey\":\"{}\"}}",
        m.version,
        m.size,
        hex(&m.sha256),
        m.flags,
        public_hex(&key)
    );
    Ok(())
}

fn stream(a: &Args) -> Result<(), String> {
    let input = a.req("--in")?;
    let image = fs::read(&input).map_err(|e| format!("{input}: {e}"))?;
    let out = a.req("--out")?;
    let size = image.len() as u32;
    let n = ldr_write::blocks(size);
    // h(i+1) for every block: the chain, computed back to front.
    let mut next = vec![ldr_write::END; n as usize + 1];
    for i in (0..n).rev() {
        next[i as usize] = ldr_write::record_hash(loader_block(&image, i), &next[i as usize + 1]);
    }
    let mut s = Vec::with_capacity(image.len() + 32 * n as usize);
    for i in 0..n {
        s.extend_from_slice(loader_block(&image, i));
        s.extend_from_slice(&next[i as usize + 1]);
    }
    fs::write(&out, s).map_err(|e| format!("{out}: {e}"))?;
    println!("{{\"blocks\":{n},\"head\":\"{}\"}}", hex(&next[0]));
    Ok(())
}

fn loader_block(image: &[u8], i: u32) -> &[u8] {
    let s = i as usize * ldr_write::BLOCK;
    &image[s..(s + ldr_write::BLOCK).min(image.len())]
}

/// --ring 0=a.pub,1=b.pub -> the key for `id` (UNSET entries are absent).
fn ring_key(a: &Args, id: u8) -> Result<VerifyingKey, String> {
    let ring = a.req("--ring")?;
    for spec in ring.split(',') {
        let (kid, path) = spec.split_once('=').ok_or("--ring wants ID=FILE,...")?;
        if kid.parse::<u8>().map_err(|_| "bad ring id")? == id {
            let text = fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
            if text.lines().any(|l| l.trim() == "UNSET") {
                return Err(format!("key id {id} is UNSET in the ring"));
            }
            return VerifyingKey::from_sec1_bytes(&unhex(&text)?).map_err(|e| format!("bad pubkey: {e}"));
        }
    }
    Err(format!("key id {id} is not in the ring"))
}

fn verify(a: &Args) -> Result<(), String> {
    let mf = a.req("--manifest")?;
    let m = Manifest::decode(&fs::read(&mf).map_err(|e| format!("{mf}: {e}"))?).ok_or("not a 108-byte manifest")?;
    let vk = if a.opt("--ring").is_some() {
        ring_key(a, keyring::key_id(&m))?
    } else {
        let pk_hex = match a.opt("--pubkey-file") {
            Some(f) => fs::read_to_string(&f).map_err(|e| format!("{f}: {e}"))?,
            None => a.req("--pubkey")?,
        };
        VerifyingKey::from_sec1_bytes(&unhex(pk_hex.trim())?).map_err(|e| format!("bad pubkey: {e}"))?
    };
    let input = a.req("--in")?;
    let image = fs::read(&input).map_err(|e| format!("{input}: {e}"))?;
    let sig = Signature::from_slice(&m.signature).map_err(|e| format!("bad signature encoding: {e}"))?;
    vk.verify(&m.signed_bytes(), &sig).map_err(|_| "signature does not verify".to_string())?;
    let loader = m.flags & manifest::FLAG_LOADER != 0;
    let digest = if loader {
        ldr_write::head_of(image.len() as u32, |i| loader_block(&image, i))
    } else {
        sha256(&image)
    };
    if m.size as usize != image.len() || m.sha256 != digest {
        return Err("image does not match the manifest".into());
    }
    println!(
        "ok version={} size={} flags={} loader={} published={}",
        m.version,
        m.size,
        m.flags,
        loader,
        m.flags & ldr_write::FLAG_PUBLISHED != 0
    );
    Ok(())
}

/// A named key of the OTA keyring (docs/design/ota.md "Key names"): which secret
/// (or offline store) holds its private half, and the header its .pub file carries.
/// The C6 and Splanc MAX share this ring; ids 3 and 4 are reserved (no key yet).
struct KeyRole {
    name: &'static str,
    id: u8,
    /// Where the private half goes (completes "private (...)").
    private_home: &'static str,
    /// The .pub header comment lines (without "# "); `{date}` = today (UTC).
    header: &'static [&'static str],
}

const ROLES: &[KeyRole] = &[
    KeyRole {
        name: "release",
        id: 0,
        private_home: "store as the OTA_SIGNING_KEY repository secret, never in the repo",
        header: &[
            "Release OTA signing key (key id 0, \"release\"): the public half of the",
            "OTA_SIGNING_KEY repository secret. SEC1 uncompressed P-256, hex.",
            "See docs/design/ota.md \"Signing\" and \"Key rotation\". Generated {date}.",
        ],
    },
    KeyRole {
        name: "backup",
        id: 1,
        private_home: "OFFLINE: keep it in cold storage, never in the repo or CI",
        header: &[
            "Backup OTA signing key (key id 1, \"backup\"): OFFLINE, kept in cold storage by",
            "the owner; only this public half is in the repo. Signs key-epoch records that",
            "revoke a compromised release key (docs/design/ota.md \"Key rotation\").",
            "SEC1 uncompressed P-256, hex. Provisioned {date}.",
        ],
    },
    KeyRole {
        name: "next",
        id: 2,
        private_home: "keep it offline until the rotation makes it the OTA_SIGNING_KEY secret; never in the repo",
        header: &[
            "Planned successor key (key id 2, \"next\"): commit its public half one loader",
            "release BEFORE switching CI signing to it (docs/design/ota.md \"Key rotation\").",
            "SEC1 uncompressed P-256, hex. Generated {date}.",
        ],
    },
];

fn role(name: &str) -> Result<&'static KeyRole, String> {
    ROLES.iter().find(|r| r.name == name).ok_or_else(|| {
        let names: Vec<&str> = ROLES.iter().map(|r| r.name).collect();
        format!("unknown key name {name:?} (want one of {})", names.join("|"))
    })
}

/// Today's date (UTC) as YYYY-MM-DD, from the system clock (civil-from-days).
fn today() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The .pub file text for `role` (or a generic header) and the public hex.
fn pub_file(role: Option<&KeyRole>, public: &str) -> String {
    let date = today();
    let mut out = String::new();
    match role {
        Some(r) => {
            for l in r.header {
                out.push_str("# ");
                out.push_str(&l.replace("{date}", &date));
                out.push('\n');
            }
        }
        None => out.push_str(&format!("# OTA signing key. SEC1 uncompressed P-256, hex. Generated {date}.\n")),
    }
    out.push_str(public);
    out.push('\n');
    out
}

fn keygen(a: &Args) -> Result<(), String> {
    let pub_out = a.opt("--pub-out");
    let force = a.0.iter().any(|x| x == "--force");
    let mut chosen = a.opt("--name").map(|n| role(&n)).transpose()?;
    if let Some(path) = &pub_out {
        let p = std::path::Path::new(path);
        if p.extension().and_then(|e| e.to_str()) != Some("pub") {
            return Err(format!("--pub-out {path}: must be a .pub file (only the public half is ever written)"));
        }
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        match chosen {
            Some(r) if r.name != stem && !force => {
                return Err(format!(
                    "--name {} but --pub-out is {stem}.pub (want {}.pub; --force to write it anyway)",
                    r.name, r.name
                ))
            }
            None => chosen = ROLES.iter().find(|r| r.name == stem),
            _ => {}
        }
        if let Ok(old) = fs::read_to_string(p) {
            let placeholder = old.lines().any(|l| l.trim() == "UNSET");
            if !placeholder && !force {
                return Err(format!(
                    "{path} already holds a key; replacing it changes what devices trust (--force to overwrite)"
                ));
            }
        }
    }
    let k = SigningKey::random(&mut rand_core::OsRng);
    let public = public_hex(&k);
    if let Some(path) = &pub_out {
        fs::write(path, pub_file(chosen, &public)).map_err(|e| format!("{path}: {e}"))?;
    }
    match chosen {
        Some(r) => {
            println!("key: {} (id {})", r.name, r.id);
            println!("private ({}): {}", r.private_home, hex(&k.to_bytes()));
            println!("public  (commit as firmware/ota/keys/{}.pub): {public}", r.name);
        }
        None => {
            println!("private (store as the signing secret, never in the repo): {}", hex(&k.to_bytes()));
            println!("public  (commit as firmware/ota/keys/<name>.pub): {public}");
        }
    }
    if let Some(path) = &pub_out {
        println!("wrote {path} (public half only)");
    }
    Ok(())
}

/// `offer`: a package through the receiver's own checks, in the P4's order (ota_p4.cpp
/// on_begin / on_chunk / on_finish): manifest, ring key, signature, the session's offer
/// checks (board, version floor, room), every chunk's plan, all bytes in. The same C ABI
/// functions the firmware calls; only the P-256 verifier is the host's (p256), the lamp's
/// is mbedtls (both pass ota_kat.h). Prints {"result": "ok" | refusal, "stage": ...}.
fn offer(a: &Args) -> Result<(), String> {
    use splanc_ota::capi::*;
    let pkg_path = a.req("--package")?;
    let pkg = fs::read(&pkg_path).map_err(|e| format!("{pkg_path}: {e}"))?;
    if pkg.len() <= manifest::ENCODED_LEN {
        return Err("not a package".into());
    }
    let (mf, payload) = pkg.split_at(manifest::ENCODED_LEN);
    let chip: u16 = match a.req("--chip")?.as_str() {
        "esp32p4" => splanc_ota::image::CHIP_ESP32P4,
        "esp32c6" => splanc_ota::image::CHIP_ESP32C6,
        other => return Err(format!("unknown chip {other}")),
    };
    let room: u32 = a.req("--room")?.parse().map_err(|_| "bad --room")?;
    let floor: u32 = a.req("--floor")?.parse().map_err(|_| "bad --floor")?;
    let downgrade = a.0.iter().any(|x| x == "--allow-downgrade");
    let say = |result: &str, stage: &str| {
        println!("{{\"result\":\"{result}\",\"stage\":\"{stage}\"}}");
        Ok(())
    };
    let code = |p: *const std::os::raw::c_char| unsafe { std::ffi::CStr::from_ptr(p) }.to_string_lossy().into_owned();
    // The ring: --ring ID=FILE,... (the keys this image trusts).
    let mut mask = 0u32;
    for spec in a.req("--ring")?.split(',') {
        let (kid, _) = spec.split_once('=').ok_or("--ring wants ID=FILE,...")?;
        let id: u8 = kid.parse().map_err(|_| "bad ring id")?;
        if ring_key(a, id).is_ok() {
            mask |= 1 << id;
        }
    }
    let mut mc: OtaManifestC = unsafe { std::mem::zeroed() };
    if !unsafe { ota_manifest_parse(mf.as_ptr(), mf.len(), &mut mc) } {
        return say("bad_manifest", "manifest");
    }
    let st = OtaKeyStateC { epoch: 0, revoked: 0, security_floor: 0 };
    let mut id = 0u8;
    let e = unsafe { ota_key_select(mf.as_ptr(), mf.len(), mask, &st, &mut id) };
    if !e.is_null() {
        return say(&code(e), "key");
    }
    let sig_ok = match (ring_key(a, id), Signature::from_slice(&mc.signature)) {
        (Ok(vk), Ok(sig)) => vk.verify(&mc.signed_bytes, &sig).is_ok(),
        _ => false,
    };
    let e = unsafe {
        ota_session_begin(mf.as_ptr(), mf.len(), sig_ok, room, chip, floor, downgrade, std::ptr::null(), 0)
    };
    if !e.is_null() {
        return say(&code(e), "begin");
    }
    let step = match a.opt("--chunk") {
        Some(c) => c.parse::<usize>().map_err(|_| "bad --chunk")?,
        None => splanc_ota::session::max_chunk_for_chip(chip) as usize,
    };
    let mut off = unsafe { ota_session_offset() } as usize;
    while off < payload.len() {
        let end = (off + step).min(payload.len());
        let mut p = OtaPlanC { erase_off: 0, erase_len: 0, write_at: 0, len: 0 };
        let e = unsafe { ota_session_plan(off as u32, payload[off..end].as_ptr(), end - off, chip, &mut p) };
        if !e.is_null() {
            return say(&code(e), &format!("chunk at {off}"));
        }
        unsafe { ota_session_commit(&p) };
        off += p.len as usize;
    }
    let e = ota_session_finish_ready();
    if !e.is_null() {
        return say(&code(e), "finish");
    }
    let mut want = [0u8; 32];
    unsafe { ota_session_sha256(want.as_mut_ptr()) };
    if want != sha256(payload) {
        return say("bad_hash", "verify");
    }
    say("ok", "verify")
}

fn run() -> Result<(), String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let Some(cmd) = argv.first().cloned() else {
        return Err("usage: ota_sign keygen|pubkey|sign|verify|corrupt ...".into());
    };
    let a = Args(argv[1..].to_vec());
    match cmd.as_str() {
        "keygen" => keygen(&a),
        "pubkey" => {
            println!("{}", public_hex(&signing_key(&a)?));
            Ok(())
        }
        "sign" => sign(&a),
        "stream" => stream(&a),
        "verify" => verify(&a),
        "offer" => offer(&a),
        "check-pub" => {
            // A keys/*.pub file: a valid on-curve P-256 point, printed in the file format
            // (lowercase hex SEC1 uncompressed) — what `pubkey` prints for its private key.
            let f = a.req("--in")?;
            let text = fs::read_to_string(&f).map_err(|e| format!("{f}: {e}"))?;
            let vk = VerifyingKey::from_sec1_bytes(&unhex(&text)?).map_err(|e| format!("{f}: not a P-256 public key: {e}"))?;
            println!("{}", hex(vk.to_encoded_point(false).as_bytes()));
            Ok(())
        }
        "floor" => {
            // The oldest version a release takes over the air. None at all is an error: the
            // version is older than the floor, or a development build's.
            let v = a.req("--version")?;
            match manifest::version_floor(&v, true) {
                0 => Err(format!("{v} would take any older firmware (the floor is {})", manifest::VERSION_FLOOR)),
                f => {
                    println!("{f}");
                    Ok(())
                }
            }
        }
        "epoch" => {
            let key = signing_key(&a)?;
            let signer: u8 = a.req("--key-id")?.parse().map_err(|_| "bad --key-id")?;
            let epoch: u32 = a.req("--epoch")?.parse().map_err(|_| "bad --epoch")?;
            let mut revoked = 0u32;
            if let Some(list) = a.opt("--revoke") {
                for id in list.split(',').filter(|x| !x.is_empty()) {
                    let id: u8 = id.parse().map_err(|_| "bad --revoke id")?;
                    if id >= keyring::MAX_KEYS {
                        return Err(format!("key id {id} out of range"));
                    }
                    revoked |= 1 << id;
                }
            }
            if revoked & (1 << signer) != 0 {
                return Err("a key can't sign its own revocation".into());
            }
            let mut r = EpochRecord { epoch, revoked, signer, signature: [0; 64] };
            let sig: Signature = key.sign(&r.signed_bytes());
            r.signature.copy_from_slice(&sig.to_bytes());
            let out = a.req("--out")?;
            fs::write(&out, r.encode()).map_err(|e| format!("{out}: {e}"))?;
            println!("{{\"epoch\":{epoch},\"revoked\":{revoked},\"signer\":{signer}}}");
            Ok(())
        }
        "verify-epoch" => {
            let i = a.req("--in")?;
            let r = EpochRecord::decode(&fs::read(&i).map_err(|e| format!("{i}: {e}"))?).ok_or("not an epoch record")?;
            let vk = ring_key(&a, r.signer)?;
            let sig = Signature::from_slice(&r.signature).map_err(|e| format!("bad signature: {e}"))?;
            vk.verify(&r.signed_bytes(), &sig).map_err(|_| "epoch signature does not verify".to_string())?;
            println!("ok epoch={} revoked={:#x} signer={}", r.epoch, r.revoked, r.signer);
            Ok(())
        }
        "corrupt" => {
            let i = a.req("--in")?;
            let mut b = fs::read(&i).map_err(|e| format!("{i}: {e}"))?;
            if b.len() != manifest::ENCODED_LEN {
                return Err("not a manifest".into());
            }
            b[manifest::SIGNED_LEN + 7] ^= 0x01;
            let o = a.req("--out")?;
            fs::write(&o, b).map_err(|e| format!("{o}: {e}"))
        }
        other => Err(format!("unknown command {other}")),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("ota_sign: {e}");
            ExitCode::FAILURE
        }
    }
}
