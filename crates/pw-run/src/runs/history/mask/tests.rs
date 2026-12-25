use super::*;

const TOKEN: &str = "demo-Kq7Vb2Rz8Nw5Jh3Mf6Gs4Pd91Tc";
const KEY: &str = "-----BEGIN KEY-----\ndemoBlockOneBg/+kqh\nblockTwoQEFAASC==\n-----END KEY-----";

fn secrets(values: &[&str]) -> Secrets {
    let mut out = Secrets::default();
    for value in values {
        out.add(value);
    }
    out
}

/// 자르지 않은 출력 전체를 가린 글.
fn mask(secrets: &Secrets, text: &str) -> String {
    String::from_utf8(secrets.mask_tail(text.as_bytes(), false, usize::MAX)).unwrap()
}

#[test]
fn a_value_is_masked_and_the_rest_is_kept() {
    let s = secrets(&[TOKEN]);
    assert_eq!(
        mask(&s, &format!("한글 token={TOKEN}; ok\n{TOKEN}{TOKEN}\n")),
        format!("한글 token={MASK}; ok\n{MASK}\n")
    );
    assert_eq!(mask(&s, "nothing here\n"), "nothing here\n");
    assert_eq!(mask(&Secrets::default(), TOKEN), TOKEN);
}

/// PTY 는 `\n` 을 `\r\n` 으로 바꾸고, compose 는 줄마다 이름을 붙이고, 어떤 프로그램은 줄바꿈을 글자 `\n` 으로 찍는다.
#[test]
fn a_value_of_many_lines_is_masked_in_every_layout() {
    let s = secrets(&[KEY]);
    let crlf = KEY.replace('\n', "\r\n");
    let prefixed: String = KEY.lines().map(|l| format!("web-1  | {l}\r\n")).collect();
    let indented: String = KEY.lines().map(|l| format!("    {l}\n")).collect();
    let escaped = serde_json::to_string(KEY).unwrap();
    let on_one_line = KEY.replace('\n', " ");
    for text in [&crlf, &prefixed, &indented, &escaped, &on_one_line] {
        let masked = mask(&s, &format!("a {text} b"));
        for line in KEY.lines() {
            assert!(!masked.contains(line), "{masked}");
        }
        assert!(
            masked.starts_with("a ") && masked.ends_with(" b"),
            "{masked}"
        );
    }
    // CRLF 로 저장한 `.env` 의 값도 같다.
    let s = secrets(&[&KEY.replace('\n', "\r\n")]);
    assert!(!mask(&s, KEY).contains("demoB"));
}

#[test]
fn encoded_values_are_masked() {
    let secret = "p@ss w/rd+é&1";
    let s = secrets(&[secret]);
    for text in [
        "p%40ss%20w%2Frd%2B%C3%A9%261",
        "p%40ss+w%2frd%2b%c3%a9%261",
        "p@ss%20w/rd%2B%C3%A9&1",
        "cEBzcyB3L3JkK8OpJjE",
    ] {
        let masked = mask(&s, &format!("GET /?p={text} 200"));
        assert!(masked.contains(MASK), "{masked}");
        assert!(!masked.contains(&text[2..12]), "{masked}");
    }
}

/// 강조 색이 값 가운데 끼거나, 폭에 맞춰 접히거나, 창 제목에 들었다. 짝이 없는 이스케이프는 뒤를 숨기지 않는다.
#[test]
fn terminal_output_does_not_hide_a_value() {
    let s = secrets(&[TOKEN]);
    let (a, b) = TOKEN.split_at(9);
    for text in [
        format!("x {a}\u{1b}[01;31m{b}\u{1b}[0m y"),
        format!("x \u{1b}[1m{a}\u{1b}[K\r\n   {b} y"),
        format!("x \u{1b}]0;{TOKEN}\u{7} y"),
        format!("x \u{1b}]8;;http://h/{TOKEN}\u{1b}\\link y"),
        format!("x \u{1b}]unterminated {TOKEN} y"),
        format!("x \u{1b}]unterminated\n{a}\u{1b}[31m{b} y"),
    ] {
        let masked = mask(&s, &text);
        assert!(masked.contains(MASK), "{masked:?}");
        assert!(!masked.contains(a) && !masked.contains(b), "{masked:?}");
        assert!(
            masked.starts_with("x ") && masked.ends_with(" y"),
            "{masked:?}"
        );
    }
}

/// 한계: 여섯 글자보다 짧은 값은 가리지 않고, 짧은 값은 접힌 것을 잡지 못한다. 이 시험이 바뀌면 문서의 한계도 바뀐다.
#[test]
fn what_is_not_caught() {
    let s = secrets(&["hunt3", "hunter2"]);
    assert_eq!(mask(&s, "hunt3 hunter2"), format!("hunt3 {MASK}"));
    assert_eq!(mask(&s, "hun\nter2"), "hun\nter2");
    let s = secrets(&[TOKEN]);
    let upper = TOKEN.to_uppercase();
    assert_eq!(mask(&s, &upper), upper);
    // 값의 앞 몇 글자만 찍은 것. 출력의 끝이면 가린다.
    assert_eq!(mask(&s, "demo-Kq7Vb2R...\n"), "demo-Kq7Vb2R...\n");
}

/// 출력이 값 가운데에서 끝났다(찍는 도중 끝난 프로그램).
#[test]
fn a_value_the_output_ends_in_is_masked() {
    let s = secrets(&[TOKEN]);
    for n in 6..TOKEN.len() {
        assert_eq!(
            mask(&s, &format!("ok {}\u{1b}[0m", &TOKEN[..n])),
            format!("ok {MASK}\u{1b}[0m"),
            "{n}"
        );
    }
    assert_eq!(mask(&s, "ok demo-"), "ok demo-");
}

/// 남길 크기의 경계가 값의 어느 자리에 걸려도 그 뒷부분이 남지 않는다.
#[test]
fn a_value_across_the_kept_size_leaves_nothing() {
    let s = secrets(&[TOKEN]);
    let text = format!("{}{TOKEN} tail", "x".repeat(5000));
    for keep in 1..60 {
        let from = text.len().saturating_sub(keep + s.reach());
        let kept = s.mask_tail(&text.as_bytes()[from..], from > 0, keep);
        let kept = String::from_utf8(kept).unwrap();
        assert!(kept.len() <= keep, "{keep}: {kept}");
        assert!(
            " tail".ends_with(kept.trim_start_matches(['x', '•'])),
            "{keep}: {kept}"
        );
    }
}

/// 버퍼가 앞을 이미 버렸으면 값의 뒷부분만 남아 있을 수 있다 — 그 길이만큼은 쓰지 않는다.
#[test]
fn a_value_whose_start_was_dropped_is_not_written() {
    let s = secrets(&[TOKEN]);
    for lost in 1..TOKEN.len() {
        let window = format!("{}\nnext line\n{}\nend\n", &TOKEN[lost..], "y".repeat(3000));
        let kept = s.mask_tail(window.as_bytes(), true, 1 << 20);
        let kept = String::from_utf8(kept).unwrap();
        assert!(
            !kept.contains(&TOKEN[TOKEN.len() - 1..]) && kept.ends_with("end\n"),
            "{lost}: {kept}"
        );
    }
    // 남은 것이 그 길이보다 짧으면 아무것도 쓰지 않는다.
    assert_eq!(s.mask_tail(b"d91Tc", true, 1 << 20), b"");
}

#[test]
fn bytes_that_are_not_text_pass_through() {
    let s = secrets(&["é-secret-é"]);
    let mut raw = vec![0xff, 0xc3];
    raw.extend_from_slice("é-secret-é".as_bytes());
    raw.extend_from_slice(&[0x80, 0xfe]);
    let masked = s.mask_tail(&raw, false, usize::MAX);
    let secret = "secret".as_bytes();
    assert!(!masked.windows(secret.len()).any(|w| w == secret));
    assert_eq!(masked.first(), Some(&0xff));
    assert_eq!(masked.last(), Some(&0xfe));
}

fn runtime(vars: &[(&str, &str)]) -> RuntimeEnv {
    let mut env = RuntimeEnv {
        path: "/usr/bin".into(),
        vars: BTreeMap::new(),
        tools: Default::default(),
    };
    for (name, value) in vars {
        env.vars.insert((*name).into(), (*value).into());
    }
    env
}

/// 무엇이 비밀인가: 구성이 준 것은 이름과 상관없이, 런타임 환경은 비밀 이름만, URL 은 비밀번호만.
#[test]
fn the_values_given_to_a_run_are_collected() {
    let given = BTreeMap::from([
        ("MODE".to_owned(), "plain-value".to_owned()),
        (
            "DATABASE_URL".to_owned(),
            "postgres://app:db%40pass1@h:5432/x".to_owned(),
        ),
        ("API_AUTH".to_owned(), format!("Bearer {TOKEN}")),
    ]);
    let runtime = runtime(&[
        ("GITHUB_TOKEN", "runtime-only-value"),
        ("HOME", "/Users/someone"),
        ("PROXY", "http://me:proxypass@proxy:80"),
    ]);
    let argv = [
        "app",
        "--api-key",
        "argument-key",
        "--password=argument-pass",
        "sh TOKEN='shell-token' x",
    ]
    .map(str::to_owned);
    let RunSecrets { saved, read } = RunSecrets::of_process(&given, &runtime, &argv);
    let s = saved.unwrap();
    for secret in [
        "plain-value",
        "db@pass1",
        "db%40pass1",
        TOKEN,
        "runtime-only-value",
        "proxypass",
        "argument-key",
        "argument-pass",
        "shell-token",
    ] {
        assert_eq!(
            mask(&s, &format!("[{secret}]")),
            format!("[{MASK}]"),
            "{secret}"
        );
    }
    for kept in ["/Users/someone/x", "/usr/bin", "proxy:80", "--api-key"] {
        assert_eq!(mask(&s, kept), kept);
    }
    // 에이전트가 읽을 때는 이름이 비밀 단어인 것만 — 나머지는 같다.
    assert_eq!(mask(&read, "plain-value"), "plain-value");
    for secret in ["db%40pass1", TOKEN, "runtime-only-value", "proxypass"] {
        assert_eq!(mask(&read, secret), MASK, "{secret}");
    }
    for secret in ["argument-key", "argument-pass", "shell-token"] {
        assert_eq!(mask(&read, secret), MASK, "{secret}");
    }
    let shown = format!("{s:?}");
    assert!(
        !shown.contains("token") && !shown.contains("plain"),
        "{shown}"
    );
}

/// 무작위 값 · 꼴 · 자리 · 자름: 가린 뒤 어느 벌로 봐도 값이 없다.
#[test]
fn no_layout_of_random_values_survives() {
    let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
    let mut next = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        usize::try_from(seed % n as u64).unwrap()
    };
    let alphabet: Vec<char> = "abcXYZ019-_/+=%&é한 \n\"\\".chars().collect();
    for round in 0..1500 {
        let value: String = (0..8 + next(40))
            .map(|_| alphabet[next(alphabet.len())])
            .collect();
        let s = secrets(&[&value]);
        // 공백 · 줄마다 나눈 조각이 모두 짧으면 잡지 못하는 꼴이 있다 — 여기서는 값이 이어진 꼴만 만든다.
        if value.trim().chars().count() < MIN_MASK_CHARS {
            continue;
        }
        let written = match next(5) {
            0 => value.clone(),
            1 => value.replace('\n', "\r\n"),
            2 => value.bytes().map(|b| format!("%{b:02X}")).collect(),
            3 => {
                let json = serde_json::to_string(&value).unwrap();
                json[1..json.len() - 1].to_owned()
            }
            _ => value
                .chars()
                .map(|c| format!("{c}\u{1b}[3{}m", next(8)))
                .collect(),
        };
        let before = "log line\n".repeat(next(300));
        let after = "\nmore\n".repeat(next(4));
        let text = format!("{before}{written}{after}");
        let keep = 1 + next(text.len());
        let from = text.len().saturating_sub(keep + s.reach());
        let kept = s.mask_tail(&text.as_bytes()[from..], from > 0, keep);
        assert!(kept.len() <= keep);
        assert!(
            s.redactor.find(&kept).is_empty(),
            "round {round}: {value:?} in {written:?}"
        );
        let view = View::without_controls(&kept);
        assert!(
            s.redactor.find(&view.bytes).is_empty(),
            "round {round}: {value:?} in {written:?}"
        );
        // 경계에 걸린 값의 뒷부분도 남지 않는다.
        let left = String::from_utf8_lossy(&view.bytes).into_owned();
        let plain = value.trim();
        let tail: String = plain.chars().skip(plain.chars().count() - 5).collect();
        if !written.contains('%') && !tail.contains(['\n', ' ', '"', '\\']) {
            assert!(
                !left.starts_with(&tail),
                "round {round}: {tail:?} at the start of {left:?}"
            );
        }
    }
}

/// 걷은 벌은 에이전트가 받는 글(`clean_line`)과 글자까지 같아야 한다 — 다르면 걷은 뒤에야 이어지는 값을 놓친다. `\r` 은 걷기만 한다.
#[test]
fn the_searched_text_is_what_the_agent_gets() {
    let parts = [
        "a", "é", "한", "\u{1b}", "[", "]", "31m", "\u{9b}", "\u{9d}", "\u{9c}", "\u{7}", "\\",
        "(", "B", "\u{85}", "\t", "P", "\u{0}", ";", "\u{1c}", "\u{7f}", "œ",
    ];
    let mut seed = 0x1234_5678_9abc_def1_u64;
    for _ in 0..20_000 {
        let line: String = (0..12)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                parts[usize::try_from(seed % parts.len() as u64).unwrap()]
            })
            .collect();
        let view = View::without_controls(line.as_bytes());
        assert_eq!(
            String::from_utf8_lossy(&view.bytes),
            crate::runs::tool::clean_line(line.as_bytes()),
            "{line:?}"
        );
    }
    let s = secrets(&[TOKEN]);
    let (a, b) = TOKEN.split_at(9);
    let masked = mask(&s, &format!("x {a}\u{9b}31m{b}\u{9b}0m y"));
    assert!(!masked.contains(a) && !masked.contains(b), "{masked:?}");
}

/// 큰 출력은 나눠 훑는다 — 나눈 자리에 걸린 값도 찾는다.
#[test]
fn a_value_across_the_scanned_pieces_is_found() {
    let s = secrets(&[TOKEN]);
    for at in [CHUNK - 40, CHUNK - 10, CHUNK, 2 * CHUNK - 1] {
        let text = format!("{}{TOKEN}{}", "x".repeat(at), "y".repeat(CHUNK));
        let cover = s.cover(text.as_bytes(), false, false, true);
        assert_eq!(cover.hidden, vec![at..at + TOKEN.len(); 1], "{at}");
        assert_eq!(cover.until, text.len());
    }
}
