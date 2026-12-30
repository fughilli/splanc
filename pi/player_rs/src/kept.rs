//! The brightness a host player comes back with (#2256): one number in its state directory,
//! written when the core says a user's level has settled (firmware/player kept_brightness.rs,
//! the lamps' rule), off the render thread.

use std::path::{Path, PathBuf};
use std::time::Duration;

const FILE: &str = "brightness";

/// The stored level (of 255); 0 = none, or not readable.
pub fn load(dir: &Path) -> u8 {
    std::fs::read_to_string(dir.join(FILE)).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
}

/// Temp + rename: a crash mid-write leaves the old one.
pub fn save(dir: &Path, v: u8) -> std::io::Result<()> {
    let (path, tmp) = (dir.join(FILE), dir.join("brightness.tmp"));
    std::fs::create_dir_all(dir)?;
    std::fs::write(&tmp, format!("{v}\n"))?;
    std::fs::rename(&tmp, &path)
}

/// Write what `take` hands out (the level due now, marked as stored), looking once a second.
pub fn spawn(dir: PathBuf, mut take: impl FnMut() -> Option<u8> + Send + 'static) -> std::io::Result<()> {
    std::thread::Builder::new().name("brightness".into()).spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        if let Some(v) = take() {
            if let Err(e) = save(&dir, v) {
                eprintln!("player_host: saving the brightness failed: {e}");
            }
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_level_survives_and_a_bad_file_is_none() {
        let dir = std::env::temp_dir().join(format!("kept-brightness-{}", std::process::id()));
        assert_eq!(load(&dir), 0, "no directory yet");
        save(&dir, 77).unwrap();
        assert_eq!(load(&dir), 77);
        for bad in ["", "x", "-3", "256"] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(load(&dir), 0, "{bad:?}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// ClientMessage.set_brightness = 31 {brightness = 1 (double), commit = 3}.
    fn set(player: &std::sync::Mutex<ledmapper_player::Player>, level: f64, commit: Option<bool>, now: i64) {
        let mut body = vec![1 << 3 | 1];
        body.extend(level.to_le_bytes());
        if let Some(c) = commit {
            body.extend([3 << 3, u8::from(c)]);
        }
        let mut f = vec![0xfa, 0x01, body.len() as u8];
        f.extend(body);
        assert!(crate::server::handle_frame(player, &f, now, now).unwrap().is_some());
    }

    #[test]
    fn a_users_level_is_due_and_one_for_now_is_not() {
        let new = || std::sync::Mutex::new(ledmapper_player::Player::new("p", 4));
        let p = new();
        set(&p, 0.4, None, 0);
        set(&p, 0.0, Some(false), 1_000); // a calibration
        let v = p.lock().unwrap().kept_brightness.due(10_000).expect("settled");
        assert_eq!((v, p.lock().unwrap().output_brightness()), (102, 0.0));
        let restarted = new();
        assert!(restarted.lock().unwrap().restore_brightness(v));
        assert!((restarted.lock().unwrap().output_brightness() - 0.4).abs() < 1e-3);
        let fresh = new();
        assert!(!fresh.lock().unwrap().restore_brightness(0));
        assert_eq!(fresh.lock().unwrap().output_brightness(), 1.0);
    }
}
