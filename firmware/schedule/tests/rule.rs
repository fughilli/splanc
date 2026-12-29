//! The ScheduleRule wire form: round trips, defaults, validation.

use ledmapper_schedule::{rule_bodies, Action, ActionKind, Rule, RuleError, Str, When, WhenKind, Writer};

fn enc(r: &Rule) -> Vec<u8> {
    let mut b = [0u8; 256];
    let n = {
        let mut w = Writer::new(&mut b);
        r.encode(&mut w);
        assert!(!w.full);
        w.written()
    };
    b[..n].to_vec()
}

fn rule(id: u8, action: Action) -> Rule {
    Rule {
        id,
        enabled: true,
        label: Str::new("Wake up").unwrap(),
        when: When::local(7 * 60, 0b0111110),
        action,
        block: 0,
    }
}

#[test]
fn every_action_round_trips() {
    let actions = [
        Action::Power {
            on: true,
            duration_ms: 30_000,
        },
        Action::Power {
            on: false,
            duration_ms: 0,
        },
        Action::Brightness {
            level: 0.25,
            ramp_ms: 60_000,
        },
        Action::Effect {
            effect_id: Str::new("daylight").unwrap(),
            crossfade_ms: 5_000,
        },
        Action::Trigger {
            name: Str::new("alarm").unwrap(),
        },
        Action::Loop {
            loop_id: 3,
            stop: false,
            power: true,
            then_effect_id: Str::EMPTY,
        },
        Action::Loop {
            loop_id: 0,
            stop: true,
            power: false,
            then_effect_id: Str::new("night").unwrap(),
        },
        Action::None,
    ];
    for (i, a) in actions.into_iter().enumerate() {
        let r = rule(i as u8 + 1, a);
        assert_eq!(Rule::decode(&enc(&r)), Ok(r), "{a:?}");
    }
    let sun = Rule {
        id: 9,
        enabled: false,
        label: Str::EMPTY,
        when: When {
            kind: WhenKind::Sunset,
            minute_of_day: 0,
            offset_min: -30,
            days_mask: 0,
        },
        action: Action::Power {
            on: true,
            duration_ms: 0,
        },
        block: 7,
    };
    assert_eq!(Rule::decode(&enc(&sun)), Ok(sun));
}

#[test]
fn loop_action_bounds() {
    // A start needs a loop; a start can't name a fade-to effect; loop ids fit a byte.
    let body = |loop_id: u64, stop: bool, then: &str| {
        let mut b = [0u8; 128];
        let mut w = Writer::new(&mut b);
        w.uint(1, 5);
        w.message(14, |w| {
            w.uint(1, loop_id);
            w.uint(2, stop as u64);
            w.bytes(4, then.as_bytes());
        });
        let n = w.written();
        b[..n].to_vec()
    };
    assert_eq!(Rule::decode(&body(0, false, "")), Err(RuleError::BadAction));
    assert_eq!(Rule::decode(&body(256, false, "")), Err(RuleError::BadAction));
    assert_eq!(Rule::decode(&body(2, false, "x")), Err(RuleError::BadAction));
    assert!(Rule::decode(&body(0, true, "x")).is_ok());
    assert!(Rule::decode(&body(255, false, "")).is_ok());
    assert_eq!(Rule::decode(&body(4, false, "")).unwrap().action.kind(), ActionKind::Loop);
    assert!(ActionKind::Loop.is_state());
}

#[test]
fn proto3_defaults_and_known_bytes() {
    // {id: 3, minute_of_day: 420, power {on: true}}: enabled (disabled absent), every day.
    let b = [0x08, 0x03, 0x28, 0xa4, 0x03, 0x52, 0x02, 0x08, 0x01];
    let r = Rule::decode(&b).unwrap();
    assert!(r.enabled);
    assert_eq!(r.when, When::local(420, 0));
    assert_eq!(
        r.action,
        Action::Power {
            on: true,
            duration_ms: 0
        }
    );
    assert_eq!(enc(&r), b);
    // Unknown fields are skipped (a newer app).
    let mut b2 = b.to_vec();
    b2.extend_from_slice(&[0xa0, 0x01, 0x05]); // field 20 varint
    assert_eq!(Rule::decode(&b2), Ok(r));
}

#[test]
fn bad_rules_are_refused() {
    let r = rule(
        1,
        Action::Power {
            on: true,
            duration_ms: 0,
        },
    );
    let mut z = r;
    z.id = 0;
    assert_eq!(Rule::decode(&enc(&z)), Err(RuleError::BadId));
    let mut t = r;
    t.when.minute_of_day = 1440;
    assert_eq!(Rule::decode(&enc(&t)), Err(RuleError::BadTime));
    let mut o = r;
    o.when = When {
        kind: WhenKind::Sunrise,
        minute_of_day: 0,
        offset_min: 721,
        days_mask: 0,
    };
    assert_eq!(Rule::decode(&enc(&o)), Err(RuleError::BadTime));
    let b = rule(
        2,
        Action::Brightness {
            level: 1.5,
            ramp_ms: 0,
        },
    );
    assert_eq!(Rule::decode(&enc(&b)), Err(RuleError::BadAction));
    let e = rule(
        3,
        Action::Effect {
            effect_id: Str::EMPTY,
            crossfade_ms: 0,
        },
    );
    assert_eq!(Rule::decode(&enc(&e)), Err(RuleError::BadAction));
    let f = rule(
        4,
        Action::Effect {
            effect_id: Str::new("x").unwrap(),
            crossfade_ms: 3_600_000,
        },
    );
    assert_eq!(Rule::decode(&enc(&f)), Err(RuleError::BadAction));
    // Truncated / wrong wire types.
    let good = enc(&r);
    assert_eq!(
        Rule::decode(&good[..good.len() - 1]),
        Err(RuleError::Malformed)
    );
    assert_eq!(Rule::decode(&[0x0d, 1, 0, 0, 0]), Err(RuleError::Malformed)); // id as fixed32
                                                                              // A label over 24 bytes.
    let mut long = vec![0x08, 0x01, 0x1a, 25];
    long.extend_from_slice(&[b'a'; 25]);
    assert_eq!(Rule::decode(&long), Err(RuleError::BadAction));
    assert!(Str::<4>::new("toolong").is_none());
}

#[test]
fn a_file_is_repeated_rules() {
    let mut file = Vec::new();
    for id in 1..=3u8 {
        let body = enc(&rule(
            id,
            Action::Trigger {
                name: Str::new("t").unwrap(),
            },
        ));
        file.push(0x0a);
        file.push(body.len() as u8);
        file.extend_from_slice(&body);
    }
    // Other fields of the enclosing message are skipped.
    file.extend_from_slice(&[0x10, 0x07]);
    let ids: Vec<u8> = rule_bodies(&file)
        .map(|b| Rule::decode(b).unwrap().id)
        .collect();
    assert_eq!(ids, [1, 2, 3]);
}

/// The fingerprint is the encoded message's FNV-1a: the same after a round trip, another one
/// for any change (the label and names too, which the engine's table does not keep).
#[test]
fn the_sum_tells_two_versions_apart() {
    let fnv = |b: &[u8]| b.iter().fold(0x811c_9dc5u32, |h, &x| (h ^ x as u32).wrapping_mul(0x0100_0193));
    let a = rule(3, Action::Power { on: true, duration_ms: 500 });
    assert_eq!(a.sum(), fnv(&enc(&a)));
    assert_eq!(Rule::decode(&enc(&a)).unwrap().sum(), a.sum());
    let mut all = vec![a.sum(), rule(3, Action::Power { on: false, duration_ms: 500 }).sum(), rule(4, a.action).sum()];
    let mut b = a;
    b.enabled = !b.enabled;
    all.push(b.sum());
    let mut b = a;
    b.label = Str::new("other").unwrap();
    all.push(b.sum());
    let n = all.len();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), n);
}
