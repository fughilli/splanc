//! What an AP's beacon or probe response says about security, how to join it, and the
//! security elements this station sends. Input comes from the air: every read is bounded.

use ledmapper_netstack::rx::IeReader;

const EID_RSN: u8 = 48;
const EID_RSNX: u8 = 244;

/// The AKMs and ciphers an RSN element offers, reduced to what this stack knows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rsn {
    /// Group key and at least one pairwise key are CCMP-128.
    pub ccmp: bool,
    pub psk: bool,
    pub sae: bool,
    /// 802.1X (Enterprise), any flavour.
    pub enterprise: bool,
    /// Enhanced Open.
    pub owe: bool,
    /// Management frame protection: offered, and demanded.
    pub mfpc: bool,
    pub mfpr: bool,
    /// The group management cipher is BIP-CMAC-128 (the default).
    pub bip: bool,
}

/// Parse an RSN element's body. Optional fields may be missing from the end; `None` if a field
/// is cut short.
pub fn parse_rsn(b: &[u8]) -> Option<Rsn> {
    let mut r = Rsn { bip: true, ..Rsn::default() };
    let mut at = 0;
    let mut take = |n: usize| {
        let s = b.get(at..at + n)?;
        at += n;
        Some(s)
    };
    if take(2)? != [1, 0] {
        return None;
    }
    let ieee = |s: &[u8]| if s[..3] == [0x00, 0x0f, 0xac] { s[3] } else { 0xff };
    let count = |s: &[u8]| u16::from_le_bytes([s[0], s[1]]) as usize;
    let group = ieee(take(4)?);
    for s in {
        let n = count(take(2)?);
        take(n * 4)?
    }.chunks(4) {
        r.ccmp |= ieee(s) == 4 && group == 4;
    }
    for s in {
        let n = count(take(2)?);
        take(n * 4)?
    }.chunks(4) {
        match ieee(s) {
            2 => r.psk = true,
            8 => r.sae = true,
            18 => r.owe = true,
            1 | 3 | 5 | 11 | 12 | 13 => r.enterprise = true,
            _ => {}
        }
    }
    let Some(caps) = take(2) else { return Some(r) };
    r.mfpr = caps[0] & 0x40 != 0;
    r.mfpc = caps[0] & 0x80 != 0;
    let Some(n) = take(2) else { return Some(r) };
    take(count(n) * 16)?;
    if let Some(c) = take(4) {
        r.bip = ieee(c) == 6;
    }
    Some(r)
}

/// Why a network can't be joined at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Unsupported {
    Enterprise = 1,
    EnhancedOpen = 2,
    /// No password, or one of the retired kinds (WEP, WPA with TKIP).
    OpenOrOld = 3,
    /// Something newer than this stack.
    Other = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// WPA2 with the password, as every network was joined before WPA3.
    Psk,
    Sae {
        hash_to_element: bool,
        /// The network takes WPA2 too: where a failed WPA3 join goes next.
        psk_too: bool,
        /// Demand management frame protection (a WPA3-only network).
        mfpr: bool,
        /// The AP protects management frames, so this join will.
        mfp: bool,
    },
    Unsupported(Unsupported),
}

/// How to join, from the elements of the AP's beacon or probe response.
pub fn plan(ies: &[u8]) -> Plan {
    let mut rsn = None;
    let mut h2e = false;
    for ie in IeReader::new(ies) {
        match ie.id {
            EID_RSN if rsn.is_none() => rsn = Some(parse_rsn(ie.body)),
            EID_RSNX => h2e = ie.body.first().is_some_and(|b| b & 0x20 != 0),
            _ => {}
        }
    }
    let r = match rsn {
        Some(Some(r)) => r,
        // An element this parser can't read is no verdict: try what has always been tried.
        Some(None) => return Plan::Psk,
        None => return Plan::Unsupported(Unsupported::OpenOrOld),
    };
    if r.sae && r.ccmp && r.bip {
        return Plan::Sae { hash_to_element: h2e, psk_too: r.psk, mfpr: !r.psk && r.mfpc, mfp: r.mfpc };
    }
    if r.psk {
        return Plan::Psk;
    }
    Plan::Unsupported(if r.enterprise {
        Unsupported::Enterprise
    } else if r.owe {
        Unsupported::EnhancedOpen
    } else {
        Unsupported::Other
    })
}

/// The longest [`sta_elements`].
pub const STA_ELEMENTS_MAX: usize = 31;

/// This station's RSN element for an SAE join, and its RSNX element if hash-to-element was
/// used. The Association Request and message 2 must carry the same bytes. Returns the length.
pub fn sta_elements(mfpr: bool, hash_to_element: bool, out: &mut [u8; STA_ELEMENTS_MAX]) -> usize {
    *out = [
        EID_RSN, 26, 1, 0, // version
        0x00, 0x0f, 0xac, 4, // group key: CCMP
        1, 0, 0x00, 0x0f, 0xac, 4, // pairwise key: CCMP
        1, 0, 0x00, 0x0f, 0xac, 8, // SAE
        if mfpr { 0xc0 } else { 0x80 }, 0, // management frame protection
        0, 0, // no PMKIDs
        0x00, 0x0f, 0xac, 6, // group management: BIP-CMAC-128
        EID_RSNX, 1, 0x20, // hash-to-element
    ];
    if hash_to_element { 31 } else { 28 }
}

/// The RSN element (header included) in `ies`.
pub fn find_rsn(ies: &[u8]) -> Option<&[u8]> {
    let mut at = 0;
    while let Some(&[id, len]) = ies.get(at..at + 2) {
        let e = ies.get(at..at + 2 + len as usize)?;
        if id == EID_RSN {
            return Some(e);
        }
        at += e.len();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rsn(akms: &[u8], caps: Option<u8>) -> Vec<u8> {
        let mut b = vec![1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 4, akms.len() as u8, 0];
        for a in akms {
            b.extend([0, 0x0f, 0xac, *a]);
        }
        if let Some(c) = caps {
            b.extend([c, 0]);
        }
        [vec![48, b.len() as u8], b].concat()
    }

    #[test]
    fn plans() {
        let sae = |hash_to_element, psk_too, mfpr, mfp| Plan::Sae { hash_to_element, psk_too, mfpr, mfp };
        let h2e = [244, 1, 0x20];
        assert_eq!(plan(&rsn(&[2], Some(0))), Plan::Psk);
        assert_eq!(plan(&rsn(&[2], None)), Plan::Psk);
        assert_eq!(plan(&rsn(&[2, 6], Some(0x80))), Plan::Psk);
        assert_eq!(plan(&rsn(&[2, 8], Some(0x80))), sae(false, true, false, true));
        assert_eq!(plan(&rsn(&[8], Some(0xc0))), sae(false, false, true, true));
        assert_eq!(plan(&[rsn(&[8, 24], Some(0xc0)), h2e.to_vec()].concat()), sae(true, false, true, true));
        // SAE without protection, against the rules: join all the same.
        assert_eq!(plan(&rsn(&[8], Some(0))), sae(false, false, false, false));
        let no = |u| Plan::Unsupported(u);
        assert_eq!(plan(&rsn(&[1], Some(0))), no(Unsupported::Enterprise));
        assert_eq!(plan(&rsn(&[18], Some(0xc0))), no(Unsupported::EnhancedOpen));
        assert_eq!(plan(&rsn(&[24], Some(0xc0))), no(Unsupported::Other));
        assert_eq!(plan(&[]), no(Unsupported::OpenOrOld));
        // A cut element decides nothing.
        assert_eq!(plan(&[48, 6, 1, 0, 0, 0x0f, 0xac, 4]), Plan::Psk);
    }

    #[test]
    fn group_ciphers_we_lack() {
        let mut e = rsn(&[2, 8], Some(0x80));
        e.extend([0, 0, 0, 0x0f, 0xac, 12]); // BIP-GMAC-256
        e[1] += 6;
        assert_eq!(plan(&e), Plan::Psk);
        let n = e.len();
        e[n - 1] = 6;
        assert!(matches!(plan(&e), Plan::Sae { .. }));
        e[7] = 2; // TKIP group key: as before, the PSK join is tried
        assert_eq!(plan(&e), Plan::Psk);
    }

    #[test]
    fn our_own_elements_parse() {
        let mut o = [0; STA_ELEMENTS_MAX];
        assert_eq!(sta_elements(true, true, &mut o), 31);
        assert_eq!(find_rsn(&o), Some(&o[..28]));
        assert_eq!(plan(&o), Plan::Sae { hash_to_element: true, psk_too: false, mfpr: true, mfp: true });
        assert_eq!(sta_elements(false, false, &mut o), 28);
        assert_eq!(o[20], 0x80);
    }

    #[test]
    fn garbage() {
        let mut x = 1u64;
        for _ in 0..300_000 {
            let mut e = [rsn(&[2, 8], Some(0xc0)), vec![244, 1, 0x20]].concat();
            for _ in 0..4 {
                x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let i = (x >> 33) as usize % e.len();
                e[i] = (x >> 50) as u8;
            }
            e.truncate((x >> 20) as usize % (e.len() + 1));
            plan(&e);
            find_rsn(&e);
        }
    }
}
