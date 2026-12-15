// M7-26 측정(18-m7-plan.md — 「가벼움」, D56)을 한 명령으로 돌리고 결과를 보고서 폴더로 옮긴다. 방법은 CONTRIBUTING.md 「성능
// 기준선」 의 「M7 측정」.
//
//   node scripts/perf-m7.mjs [--only <종류>,…] [--short] [--dry-run] [--no-build] [--max-load <1분 load>]
//                            [--remote <user@host[:port]>] [--identity <개인 키>] [--relay-bin <원격에 올릴 Relay>]
//                            [--app <지어 둔 번들> --tag <이름>] [--any-displays]
//   `--any-displays` 는 로컬 · 앱 단계 앞에서 화면 구성을 기다리지 않는다(perf-m6.mjs `displayGate` — 같은 날 A/B 용).
//   `--app` 은 다른 커밋에서 지어 둔 번들(옛 기준선)을 지금 하네스로 잰다(짓지 않는다). `--tag` 는 보고서 이름 꼬리(`…-<종류>-<tag>-…`)와
//   조건 파일의 `tag`(번들이 어느 커밋의 것인지 — 조건의 `commit` 은 하네스의 커밋이다).
//   (`mise run perf-m7 -- …`)
//
// 차례:
//   ① 로컬 Desktop(macOS — perf-m6 와 같은 번들 · 드라이버, 단계마다 화면 잠금 · 화면 구성 · 1분 load 가 맞을 때까지 기다린다):
//      `empty`(pw-perf — M6 끝과 같은 측정) · `idle-procs`(M6 와 같다) · `idle-remote`(전역 설정에 원격 호스트 하나를 적고 띄워 자손 ·
//      `run-ports` · 앱의 인터넷 소켓이 없는지 — 붙지 않은 원격 호스트가 링크 · ssh 를 만들지 않는다).
//   ② Relay(`relay-footprint` — 유휴 RSS · 데몬 기동 → 첫 응답 · 원격 디스크)와 ⑤(`relay-reattach` — 끊김 뒤 실행 출력이 이어지기까지)는
//      apps/relay/tests/live.rs 의 측정 시험을 SSH 대상에서 돈다. 대상은 `--remote`(맥미니 등 — `~/.ssh/known_hosts` 에 호스트 키가
//      있어야 한다, 키는 `--identity`) 또는 없으면 relay-live 컨테이너(scripts/relay-live.mjs 와 같은 이미지 · 키 만들기). `--relay-bin`
//      은 그 대상의 OS · 아키텍처 바이너리(컨테이너는 도커 호스트 아키텍처의 Linux musl). 이 단계는 화면을 기다리지 않고 load 를 적는다.
//   ③ `remote-typing` · ④ `remote-git-graph` · `remote-fuzzy`(`--remote` 때만)는 앱 안 시나리오(apps/desktop/src/perf-scenario-remote.ts
//      — 같은 창에서 로컬 체크아웃을 재고 원격 체크아웃으로 바꿔 같은 방법으로 잰다)를 `pw-perf-m7` 이 돈다. 앱은 **측정 번들**이다:
//      제품 번들과 같은 release 빌드에 cargo feature `REMOTE_FEATURE` 만 켠 것(`REMOTE_APP` — 제품 번들 자리에는 남기지 않는다). 그
//      feature 로 지은 앱만 `PITWALL_RELAY_DEV_DIST`(`target/relay-dist` — `mise run relay-build`)의 개발 Relay 를 원격에 올리고 측정
//      모드에서 기기 키를 메모리에만 둔다(사람의 키체인에 쓰지 않는다). 픽스처는 `stream-fixture` 가 원격 `~/<REMOTE_FIXTURE>/` 에
//      만든다(10만 커밋 저장소 — `mise run perf-git-repos` 의 graph, 10만 파일 저장소 — `filesFixture` 가 `FILES_REPO` 에 만든 것, 둘 다
//      git bundle 로 올려 clone).
//   원격(`--remote`)에는 `~/<REMOTE_FIXTURE>/` 한 폴더에만 측정 파일을 둔다 — 시작 때 그 폴더가 이미 있으면 측정 전에 멈춘다(지우지
//   않는다). 앱 안 단계는 앱의 설치기가 Relay 를 원격 기본 자리
//   (`REMOTE_PITWALL_DIRS`)에 올리므로, 시작할 때 그 자리들이 **하나라도 있으면 측정 전에 멈춘다**(`SHARED_DIRS` 만 예외 —
//   시작 때의 최상위 항목을 적어 두고 끝에 새 항목만 지운다. 사람의 Pitwall 을 건드리지
//   않게). 끝나면(성공 · 실패 모두) 원격의 Relay 데몬을 pid 로 끄고, 시작 때 없던 그 자리와 `~/<REMOTE_FIXTURE>/`(크기를 적고)만
//   지운 뒤(공유 폴더의 지금 스냅숏을 얻지 못하면 `snapshotFailed` 로 적고 그 폴더는 지우지 않는다) 남은 것이 없는지 조건 파일(`remoteCleanup`)에 적는다(`--keep-remote` 면 지우지 않는다).
//   끝나면(실패해도) 끝난 단계마다 `result.json` · `summary.md` 를 `docs/superpowers/reports/<날짜>-m7-perf-<종류>[-short]-<시각>.…`
//   로 복사하고 조건(커밋 · OS · 단계별 load · 대상)을 `…-m7-perf-conditions[-short]-<시각>.json` 에 남긴다.
//
// 종료 코드: 0 — 고른 단계를 모두 쟀다. 3 — 결과는 썼지만 유효한 회가 모자라거나 「재지 않음」 단계를 골랐다. 1 — 실패.

import { spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { APP, DRIVER, waitForStart } from "./perf-m6.mjs";
import { containerName, dockerAvailable, startContainer, URL_ENV } from "./relay-live.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const BUNDLE = "target/release/bundle/macos/Pitwall.app";
/** `idle-remote` 가 설정에 적는 주소(`--remote` 가 없을 때). `.invalid` 는 풀리지 않는 이름이다(RFC 2606). */
export const PLACEHOLDER_HOST = "perf-remote.invalid";
/**
 * 메인 판정 M7-P13 의 출발값(`pw_release::relay::MAX_BINARY_BYTES` 는 56 MiB). 유휴 RSS(프로젝트 없음)는 처음 30 MiB 에서 V1 의
 * MCP 툴 스키마로 맥미니가 30.6 MiB 가 되어 사람 판정으로 32 MiB 로 올렸다(18-m7-plan.md M7-P13, 2026-12-15).
 */
export const P13 = {
  idleRssMiB: 32,
  projectRssMiB: 80,
  firstStatusMs: 300,
  binaryMiB: 56,
  stateMiB: 10,
};
/** 원격 픽스처 자리(원격 `$HOME` 아래). */
export const REMOTE_FIXTURE = "pitwall-perf-m7";
export const FIXTURE_FILES = 100_000;
/** 측정 번들의 cargo feature(apps/desktop/src-tauri/Cargo.toml 「features」 와 같은 이름 — scripts/perf-features.mjs 가 지킨다). */
export const REMOTE_FEATURE = "perf-remote";
/** 측정 번들 자리(제품 번들 `BUNDLE` 과 가른다). */
export const REMOTE_APP = "target/release/perf-m7-remote/Pitwall.app";
export const M7_DRIVER = "target/release/pw-perf-m7";
/** 개발 Relay 폴더(`mise run relay-build` — `pw_release::relay::DEV_DIST_DIR`). */
export const RELAY_DIST = "target/relay-dist";
/** 10만 파일 저장소(로컬 — `filesFixture`). */
export const FILES_REPO = "target/perf-m7-files";
/** 앱의 설치기가 쓰는 원격 기본 자리(원격 `$HOME` 아래 — Relay 의 `AppPaths`, XDG 꼴). */
export const REMOTE_PITWALL_DIRS = [
  ".local/share/pitwall",
  ".config/pitwall",
  ".local/state/pitwall",
  ".cache/pitwall",
];

export function parseArgs(argv) {
  const o = {
    short: false,
    dry: false,
    build: true,
    only: undefined,
    maxLoad: undefined,
    remote: undefined,
    identity: join(homedir(), ".ssh", "id_ed25519"),
    relayBin: undefined,
    keepRemote: false,
    app: undefined,
    tag: undefined,
    anyDisplays: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--short") o.short = true;
    else if (a === "--dry-run") o.dry = true;
    else if (a === "--no-build") o.build = false;
    else if (a === "--only") o.only = value().split(",").filter(Boolean);
    else if (a === "--max-load") {
      o.maxLoad = Number(value());
      if (!(o.maxLoad > 0)) throw new Error("--max-load needs a positive number");
    } else if (a === "--remote") o.remote = parseRemote(value());
    else if (a === "--identity") o.identity = resolve(value());
    else if (a === "--relay-bin") o.relayBin = resolve(value());
    else if (a === "--keep-remote") o.keepRemote = true;
    else if (a === "--any-displays") o.anyDisplays = true;
    else if (a === "--app") {
      // 이미 지어 둔 다른 번들(옛 커밋의 기준선 등)을 같은 하네스로 잰다 — 짓지 않는다.
      o.app = value();
      o.build = false;
    } else if (a === "--tag") {
      o.tag = value();
      if (!/^[a-z0-9][a-z0-9-]*$/.test(o.tag)) throw new Error("--tag wants [a-z0-9-]");
    } else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

/** `user@host[:port]` → { user, host, port }. */
export function parseRemote(text) {
  const m = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d+))?$/.exec(text);
  if (!m) throw new Error(`--remote wants user@host[:port], got ${text}`);
  return { user: m[1], host: m[2], port: Number(m[3] ?? 22) };
}

/** 측정 단계. `where`: local(이 기기의 앱) · relay(SSH 대상) · fixture(원격 준비) · pending(아직 재지 않음). */
export function measurements({ short, only, remote, app: bundle = APP, tag }) {
  const app = ["--app", bundle];
  const runs = (n) => ["--runs", String(short ? 1 : n)];
  const all = [
    {
      kind: "empty",
      where: "local",
      tool: "pw-perf",
      args: [
        ...app,
        "--label",
        tag ? `${tag} bundle, empty project` : "default bundle, empty project",
        ...(short ? ["--runs", "1", "--warmup", "0"] : []),
      ],
    },
    {
      kind: "idle-procs",
      where: "local",
      tool: "driver",
      args: [...app, "idle-procs", ...runs(3)],
    },
    {
      kind: "idle-remote",
      where: "local",
      tool: "driver",
      args: [...app, "idle-procs", "--remote-host", remote?.host ?? PLACEHOLDER_HOST, ...runs(3)],
    },
    { kind: "relay-footprint", where: "relay", test: "measure_relay_footprint_over_ssh", runs: 1 },
    {
      kind: "relay-reattach",
      where: "relay",
      test: "measure_relay_reattach_over_ssh",
      runs: short ? 1 : 3,
    },
    { kind: "stream-fixture", where: "fixture" },
    { kind: "remote-typing", where: "app", repo: "graph", runs: short ? 1 : 3 },
    { kind: "remote-git-graph", where: "app", repo: "graph", runs: short ? 1 : 3 },
    { kind: "remote-fuzzy", where: "app", repo: "files", runs: short ? 1 : 3 },
  ];
  if (!only) return all.filter((s) => (s.where !== "fixture" && s.where !== "app") || remote);
  for (const kind of only)
    if (!all.some((m) => m.kind === kind))
      throw new Error(`--only: unknown step ${kind} (${all.map((m) => m.kind).join(", ")})`);
  return all.filter((m) => only.includes(m.kind));
}

/** 로컬 단계를 띄우는 명령. */
export function stepSpawn(step, out) {
  if (step.tool === "pw-perf")
    return {
      command: "cargo",
      args: ["run", "-q", "--release", "-p", "pw-perf", "--", ...step.args, "--out", out],
    };
  return { command: join(root, DRIVER), args: [...step.args, "--out", out] };
}

/** 앱 안 원격 단계(`pw-perf-m7`)의 명령. `home` 은 원격 `$HOME`, `remote` 는 parseRemote 의 것. */
export function appSpawn(step, { remote, home, identity }, out) {
  const local = step.repo === "graph" ? "target/perf-git/graph" : FILES_REPO;
  return {
    command: join(root, M7_DRIVER),
    args: [
      "--app",
      REMOTE_APP,
      step.kind,
      "--project",
      local,
      "--remote",
      `${remote.user}@${remote.host}:${remote.port}`,
      "--remote-path",
      `${home}/${REMOTE_FIXTURE}/${step.repo}`,
      "--relay-dist",
      RELAY_DIST,
      "--ssh-arg",
      "-i",
      "--ssh-arg",
      identity,
      "--ssh-arg",
      "-o",
      "--ssh-arg",
      "IdentitiesOnly=yes",
      "--runs",
      String(step.runs),
      "--out",
      out,
    ],
  };
}

/** Relay 단계: nextest 인자와 환경(`target` 은 { url, dir, container? }). 준비 확인(`live_relay_ready`)을 먼저 돈다(-j 1, 이름순). */
export function relaySpawn(step, target, relayBin) {
  const expr = `test(=live_relay_ready) | test(=${step.test})`;
  return {
    command: "cargo",
    args: [
      "nextest",
      "run",
      "-p",
      "pitwall-relay",
      "--test",
      "live",
      "--run-ignored",
      "all",
      "-E",
      expr,
      "-j",
      "1",
      "--no-capture",
      "--no-tests=fail",
    ],
    env: {
      [URL_ENV]: target.url,
      PW_TEST_RELAY_SSH_DIR: target.dir,
      PW_TEST_RELAY_BIN: relayBin,
      PW_TEST_RELAY_CONTAINER: target.container ?? "",
      // 원격의 시험 자리(`~/<이것>/t-<이름>`)를 픽스처와 같은 한 폴더에 모은다 — 사람이 쓰는 기기(맥미니)의 홈을 흩뜨리지 않게.
      PW_TEST_RELAY_REMOTE_DIR: REMOTE_FIXTURE,
      PW_PERF_RUNS: String(step.runs),
    },
  };
}

/** 측정 시험의 `PW_PERF_M7 <json>` 줄들. */
export function parseMeasured(stdout) {
  return stdout
    .split("\n")
    .filter((l) => l.startsWith("PW_PERF_M7 "))
    .map((l) => JSON.parse(l.slice("PW_PERF_M7 ".length)));
}

const mib = (kib) => kib / 1024;

/** ② 의 판정(M7-P13 출발값과 견준다). */
export function relayVerdict(m) {
  const rows = [
    ["idle RSS, no project", mib(m.idle_rss_kib), "MiB", P13.idleRssMiB],
    ["RSS, one project (no LSP)", mib(m.project_rss_kib), "MiB", P13.projectRssMiB],
    ["daemon start → first status", m.first_status_ms, "ms", P13.firstStatusMs],
    ["binary, one version", m.binary_bytes / 1024 / 1024, "MiB", P13.binaryMiB],
    ["state without logs", mib(m.state_kib_without_logs), "MiB", P13.stateMiB],
  ];
  return rows.map(([what, value, unit, limit]) => ({
    what,
    value: Math.round(value * 10) / 10,
    unit,
    limit,
    within: value < limit,
  }));
}

/** ⑤ 의 요약(목표가 없다 — 기록만): 회마다의 「되살림 → 출력」 중앙값과 범위. */
export function reattachSummary(m) {
  const values = (m.runs ?? []).map((r) => r.output_resumed_ms).sort((a, b) => a - b);
  if (!values.length) return { runs: 0 };
  return {
    runs: values.length,
    median_ms: values[Math.floor((values.length - 1) / 2)],
    min_ms: values[0],
    max_ms: values.at(-1),
    same_link: (m.runs ?? []).every((r) => r.same_link),
  };
}

export function relayMarkdown(kind, m, conditions) {
  const head = `## M7 measurement: ${kind}\n\n- target: ${conditions.target} (${m.remote?.uname ?? "?"}), remote load ${m.remote?.load ?? "?"}\n- local 1-minute load at start ${conditions.localLoad}\n- relay binary: \`${conditions.relayBin}\`\n\n`;
  if (kind === "relay-footprint") {
    const rows = relayVerdict(m)
      .map(
        (r) =>
          `| ${r.what} | ${r.value} ${r.unit} | < ${r.limit} ${r.unit} | ${r.within ? "within" : "**over**"} |`,
      )
      .join("\n");
    return `${head}| item | value | M7-P13 | |\n|---|---|---|---|\n${rows}\n\nTwo versions on disk: ${(m.two_versions_bytes / 1024 / 1024).toFixed(1)} MiB (2 × one binary); logs ${m.logs_kib} KiB (not counted).\n`;
  }
  const s = reattachSummary(m);
  const rows = (m.runs ?? [])
    .map(
      (r) =>
        `| ${r.index} | ${r.cut} | ${r.output_resumed_ms.toFixed(0)} | ${r.connected_ms_upper.toFixed(0)} | ${r.same_link} |`,
    )
    .join("\n");
  return `${head}- restore → next run output: median ${s.median_ms?.toFixed(0)} ms (${s.min_ms?.toFixed(0)} – ${s.max_ms?.toFixed(0)}), ${s.runs} runs, same link every time ${s.same_link}\n\n| run | cut | restore → output ms | restore → Connected ms (upper) | same link |\n|---|---|---|---|---|\n${rows}\n`;
}

/** ④ 픽스처: 원격 `~/<REMOTE_FIXTURE>/<name>` 에 stdin 의 git bundle 을 clone 하는 셸 명령(끝에 커밋 수 · 파일 수를 낸다). */
export function fixtureCommand(name) {
  const base = `"$HOME/${REMOTE_FIXTURE}"`;
  return `set -e; mkdir -p ${base}; rm -rf ${base}/${name} ${base}/${name}.bundle; cat > ${base}/${name}.bundle; git clone -q ${base}/${name}.bundle ${base}/${name}; git -C ${base}/${name} commit-graph write --reachable; rm ${base}/${name}.bundle; echo "$(git -C ${base}/${name} rev-list --count HEAD) $(git -C ${base}/${name} ls-files | wc -l | tr -d ' ')"`;
}

/** 10만 파일 저장소의 경로들(`dir<i>/file_<jjj>.txt` — perf-scenario-remote.ts 의 `FUZZY_QUERIES` 가 이 꼴을 찾는다). */
export function fixtureFiles(files = FIXTURE_FILES) {
  const out = [];
  for (let i = 0; i < files / 1000; i++)
    for (let j = 0; j < 1000; j++) out.push(`dir${i}/file_${String(j).padStart(3, "0")}.txt`);
  return out;
}

/**
 * 시작 때 있어도 되는 기본 자리(사람의 Pitwall 캐시 — 메인 판정 2026-11-26). 그 폴더 자체와 시작 때 있던 최상위 항목은 건드리지 않고,
 * 끝에 **시작 때 목록에 없던 최상위 항목만** 지운다(이름 비교 — 심링크는 링크만). 시작 때 있던 항목이 측정 중에 바뀌었으면 지우지
 * 않고 「바뀜」 으로 적는다(`ls -lAR` 의 지문).
 */
export const SHARED_DIRS = [".cache/pitwall"];

/** 그 자리의 최상위 항목(한 줄에 하나, 앞에 `entry:`)과 시작 때 항목들의 지문(`fingerprint:`)을 내는 셸 명령. */
export function snapshotCommand(dir) {
  if (!SHARED_DIRS.includes(dir)) throw new Error(`not a shared directory: ${dir}`);
  return `cd "$HOME/${dir}" && ls -A | sed 's/^/entry:/' && echo "fingerprint:$(ls -lAR . | (shasum -a 256 2>/dev/null || sha256sum) | cut -c1-64)"`;
}

/** `snapshotCommand` 출력 읽기. */
export function parseSnapshot(text) {
  const lines = text.split("\n");
  return {
    entries: lines.filter((l) => l.startsWith("entry:")).map((l) => l.slice("entry:".length)),
    fingerprint: (lines.find((l) => l.startsWith("fingerprint:")) ?? "").slice(
      "fingerprint:".length,
    ),
  };
}

/** 셸 작은따옴표 글. */
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * 시작 때 없던 최상위 항목만 지우는 셸 명령(`rm -rf` 는 심링크를 따라가지 않고 링크만 지운다). 그 뒤 시작 때 있던 항목들만의 지문을
 * 낸다 — 시작 지문과 같은 꼴로 견주려고 새 항목을 지운 뒤에 잰다.
 */
export function removeNewEntries(dir, start, now) {
  if (!SHARED_DIRS.includes(dir)) throw new Error(`not a shared directory: ${dir}`);
  const added = now.filter(
    (e) => !start.includes(e) && e !== "" && !e.includes("/") && e !== "." && e !== "..",
  );
  const rm = added.map((e) => `rm -rf "$HOME/${dir}"/${quote(e)}`);
  return { added, command: [...rm, snapshotCommand(dir)].join("; ") };
}

/**
 * 끝 정리에서 공유 폴더 하나(`SHARED_DIRS`)를 다룬다. `ssh(command)` 는 원격에서 돌려 `{ status, stdout }` 를 낸다. 지금 스냅숏을
 * 얻지 못하면(ssh 상태가 0 이 아님) 「새 항목 없음」 이 아니라 `snapshotFailed` 로 적고 아무것도 지우지 않는다(18-m7-plan C8).
 */
export function sharedCleanup(dir, start, ssh, keep) {
  const snap = ssh(snapshotCommand(dir));
  if (snap.status !== 0)
    return { startEntries: start.entries, snapshotFailed: true, added: null, removed: [] };
  const now = parseSnapshot(snap.stdout ?? "");
  const { added, command } = removeNewEntries(dir, start.entries, now.entries);
  const after = keep ? now : parseSnapshot(ssh(command).stdout ?? "");
  return {
    startEntries: start.entries,
    added,
    removed: keep ? [] : added,
    leftEntries: after.entries,
    // 새 항목을 지운 뒤의 지문이 시작과 다르면 시작 때 있던 것이 측정 중에 바뀌었다(지우지 않는다).
    changed: !keep && after.fingerprint !== start.fingerprint,
  };
}

/** 원격 기본 자리와 측정 자리(`~/<REMOTE_FIXTURE>`) 중 있는 것을 한 줄에 하나 내는 셸 명령. */
export function remoteDirsProbe() {
  return [...REMOTE_PITWALL_DIRS, REMOTE_FIXTURE]
    .map((d) => `if [ -e "$HOME/${d}" ]; then echo '${d}'; fi`)
    .join("; ");
}

/**
 * 시작 때 있으면 측정 전에 멈추게 하는 자리(`remoteDirsProbe` 의 결과에서). 측정 자리 `~/<REMOTE_FIXTURE>` 는 원격 단계가 모두
 * 쓰므로 늘 멈춘다 — 그 이름의 폴더가 사람의 것일 수 있다(18-m7-plan C8, 지우지 않는다). 기본 자리(공유 폴더 밖)는 앱의 설치기가
 * 쓰는 앱 안 단계가 있을 때만 멈춘다.
 */
export function startBlocking(existing, { apps }) {
  return existing.filter((d) => d === REMOTE_FIXTURE || (apps && !SHARED_DIRS.includes(d)));
}

/** 원격에서 지금 도는 Relay 프로세스의 pid 들(공백으로). 대괄호는 이 명령을 돈 셸 자신이 걸리지 않게 한다. */
export function relayPidsProbe() {
  return "pgrep -f 'pitwall-rela[y]' | tr '\\n' ' '; true";
}

/** `relayPidsProbe` 출력 → pid 들. */
export const parsePids = (text) => (text ?? "").split(/\s+/).filter(Boolean).map(Number);

/**
 * 끝 정리의 셸 명령: **이 측정이 띄운** Relay 데몬(측정 자리 `~/<REMOTE_FIXTURE>/t-*` · 앱 설치 자리의 바이너리)을 pid 로 끄고,
 * `created`(시작 때 없던 기본 자리 · `~/<REMOTE_FIXTURE>` — 그 크기는 먼저 낸다)만 지운 뒤 남은 것을 낸다. `keep` 이면 끄기만 한다.
 *
 * `spare` — 사람의 것을 건드리지 않는다(리뷰 F2): `pids` 는 시작 때 이미 돌던 Relay(그 pid 는 끄지 않고 `spared` 로 적는다),
 * `installExisted` 는 시작 때 `~/.local/share/pitwall` 가 있었는가(있었으면 그 설치 자리의 데몬은 아예 고르지 않는다 — 측정 중에
 * 사람이 띄운 것일 수 있다).
 */
export function remoteCleanup(created, keep = false, spare = { pids: [], installExisted: false }) {
  for (const d of created)
    if (!REMOTE_PITWALL_DIRS.includes(d) && d !== REMOTE_FIXTURE)
      throw new Error(`not a measurement directory: ${d}`);
  for (const p of spare.pids)
    if (!Number.isInteger(p) || p <= 0) throw new Error(`not a pid: ${p}`);
  const where = spare.installExisted
    ? `${REMOTE_FIXTURE}/t-[^/]*`
    : `(${REMOTE_FIXTURE}/t-[^/]*|\\.local/share/pitwall/relay)`;
  const pattern = `$HOME/${where}/pitwall-relay`;
  const lines = [
    // 원격 로그인 셸이 zsh(macOS 기본)여도 낱말이 쪼개지게 변수 대신 명령 치환(`$(…)`)을 펼친다 — zsh 는 따옴표 없는 `$var` 를 쪼개지 않는다.
    `spare=" ${spare.pids.join(" ")} "; pids=""; spared=""; for p in $(pgrep -f "${pattern}"); do case "$spare" in *" $p "*) spared="$spared $p" ;; *) pids="$pids $p" ;; esac; done; echo "killed:$pids"; echo "spared:$spared"; if [ -n "$pids" ]; then kill $(echo $pids) 2>/dev/null || true; sleep 1; kill -9 $(echo $pids) 2>/dev/null || true; fi`,
    `echo "fixture_kib: $(du -sk "$HOME/${REMOTE_FIXTURE}" 2>/dev/null | cut -f1)"`,
  ];
  if (!keep) {
    for (const d of created) lines.push(`rm -rf "$HOME/${d}"`);
  }
  lines.push(
    `echo "left: $(for d in ${created.join(" ")}; do [ -e "$HOME/$d" ] && printf '%s ' "$d"; done)"`,
    `echo "relay_processes: $(${relayPidsProbe().replace("; true", "")})"`,
  );
  return lines.join("; ");
}

/** `remoteCleanup` 출력 읽기. */
export function parseCleanup(text) {
  const field = (name) =>
    (text.split("\n").find((l) => l.startsWith(`${name}:`)) ?? "").slice(name.length + 1).trim();
  return {
    killed: field("killed").split(/\s+/).filter(Boolean).map(Number),
    spared: field("spared").split(/\s+/).filter(Boolean).map(Number),
    fixtureKiB: Number(field("fixture_kib")) || 0,
    left: field("left").split(/\s+/).filter(Boolean),
    relayProcesses: field("relay_processes").split(/\s+/).filter(Boolean).map(Number),
  };
}

/** 원격 Relay 의 `relay.toml`(`roots` 는 측정 폴더 하나) 을 쓰는 셸 명령. */
export function relayTomlCommand(home) {
  return `mkdir -p "$HOME/.config/pitwall/relay" && printf '%s\\n' 'schema = 1' 'roots = ["${home}/${REMOTE_FIXTURE}"]' > "$HOME/.config/pitwall/relay/relay.toml"`;
}

/** 끝난 단계마다 보고서 폴더로 옮길 [원본, 대상] 쌍. */
export function reportCopies({ date, stamp, suffix, kinds }) {
  const reports = "docs/superpowers/reports";
  const pairs = [
    [
      `target/perf/m7-conditions${suffix}-${date}-${stamp}.json`,
      `${reports}/${date}-m7-perf-conditions${suffix}-${stamp}.json`,
    ],
  ];
  for (const kind of kinds)
    for (const [from, ext] of [
      ["result.json", "json"],
      ["summary.md", "summary.md"],
    ])
      pairs.push([
        `target/perf/m7-${kind}${suffix}-${date}-${stamp}/${from}`,
        `${reports}/${date}-m7-perf-${kind}${suffix}-${stamp}.${ext}`,
      ]);
  return pairs;
}

/** `--remote` 의 ssh 자리: 키(심볼릭 링크 `client`)와 `known_hosts`(사람의 known_hosts 에서 그 호스트 줄만). */
export function knownHostsQuery({ host, port }) {
  return port === 22 ? host : `[${host}]:${port}`;
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, ...opts });
}

function must(cmd, args, opts = {}) {
  const r = run(cmd, args, opts);
  if (r.status !== 0)
    throw new Error(
      `${cmd} ${args.join(" ")} exited ${r.status ?? r.signal}: ${(r.stderr ?? "").trim().slice(-800)}`,
    );
  return r.stdout ?? "";
}

const load = () => must("sysctl", ["-n", "vm.loadavg"]).trim();
const cores = () => Number(must("sysctl", ["-n", "hw.ncpu"]).trim());

function remoteTarget(remote, identity) {
  const dir = join(root, "target", "perf-m7-ssh");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(identity)) throw new Error(`no ssh key at ${identity} (give --identity)`);
  symlinkSync(identity, join(dir, "client"));
  const known = run("ssh-keygen", ["-F", knownHostsQuery(remote)]).stdout ?? "";
  const lines = known.split("\n").filter((l) => l && !l.startsWith("#"));
  if (!lines.length)
    throw new Error(
      `${knownHostsQuery(remote)} is not in ~/.ssh/known_hosts — ssh to it once and check its host key first`,
    );
  writeFileSync(join(dir, "known_hosts"), `${lines.join("\n")}\n`);
  return {
    url: `ssh://${remote.user}@${remote.host}:${remote.port}`,
    dir,
    label: `${remote.user}@${remote.host}:${remote.port}`,
  };
}

function sshArgs(target) {
  const port = target.url.split(":").at(-1);
  const userHost = target.url.slice("ssh://".length, target.url.lastIndexOf(":"));
  return [
    "-F",
    "/dev/null",
    "-T",
    "-p",
    port,
    "-i",
    join(target.dir, "client"),
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    `UserKnownHostsFile=${join(target.dir, "known_hosts")}`,
    "-o",
    "StrictHostKeyChecking=yes",
    // 대상이 잠들었거나 이름이 풀리지 않으면 바로 실패한다(없으면 첫 명령이 끝없이 기다렸다 — 2026-11-30).
    "-o",
    "ConnectTimeout=15",
    userHost,
  ];
}

function buildBundle() {
  {
    const args = ["--filter", "@pitwall/desktop", "tauri", "build", "--bundles", "app"];
    console.log(`perf-m7: pnpm ${args.join(" ")}`);
    const r = spawnSync("pnpm", args, { cwd: root, stdio: "inherit" });
    if (r.status !== 0)
      throw new Error(`building the bundle failed (exit ${r.status ?? r.signal})`);
    const dest = join(root, APP);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dirname(dest), { recursive: true });
    must("ditto", [join(root, BUNDLE), dest]);
    console.log("perf-m7: building pw-perf and pw-perf-m6 (release)");
    must("cargo", ["build", "--release", "-p", "pw-perf", "--bins"]);
  }
}

/**
 * 측정 번들(`REMOTE_FEATURE`)을 짓고 `REMOTE_APP` 으로 옮긴다. tauri 는 제품 번들과 같은 자리(`BUNDLE`)에 내므로 옮긴 뒤 그 자리를
 * 지운다 — 측정 번들이 제품 번들 자리에 남아 섞이지 않게. `pw-perf` 의 바이너리(`pw-perf-m7`)도 짓는다.
 */
function buildRemoteBundle() {
  const args = [
    "--filter",
    "@pitwall/desktop",
    "tauri",
    "build",
    "--bundles",
    "app",
    "--features",
    REMOTE_FEATURE,
  ];
  console.log(`perf-m7: pnpm ${args.join(" ")}`);
  const r = spawnSync("pnpm", args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0)
    throw new Error(`building the measurement bundle failed (exit ${r.status ?? r.signal})`);
  const dest = join(root, REMOTE_APP);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  must("ditto", [join(root, BUNDLE), dest]);
  rmSync(join(root, BUNDLE), { recursive: true, force: true });
  must("cargo", ["build", "--release", "-p", "pw-perf", "--bins"]);
}

/** `FILES_REPO` 에 10만 파일 저장소(커밋 하나)를 만든다. 이미 있으면 그대로(파일 수와 커밋을 본다). */
function filesFixture() {
  const dir = join(root, FILES_REPO);
  const ok = run("git", ["-C", dir, "rev-parse", "-q", "--verify", "HEAD"]);
  if (ok.status === 0) {
    const n = Number(must("sh", ["-c", `git -C '${dir}' ls-files | wc -l`]).trim());
    if (n === FIXTURE_FILES) return;
  }
  rmSync(dir, { recursive: true, force: true });
  const files = fixtureFiles();
  for (const f of files) {
    const path = join(dir, f);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  must("git", ["init", "-q", "-b", "main", dir]);
  must("git", ["-C", dir, "add", "-A"]);
  must("git", [
    "-C",
    dir,
    "-c",
    "user.name=perf",
    "-c",
    "user.email=perf@invalid",
    "commit",
    "-qm",
    "100k files",
  ]);
}

async function main(argv) {
  const o = parseArgs(argv);
  const steps = measurements(o);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = `${o.short ? "-short" : ""}${o.tag ? `-${o.tag}` : ""}`;
  const outOf = (kind) => `target/perf/m7-${kind}${suffix}-${date}-${stamp}`;
  const targetLabel = o.remote
    ? `${o.remote.user}@${o.remote.host}:${o.remote.port}`
    : "relay-live container";
  if (o.dry) {
    for (const step of steps) {
      if (step.where === "local") {
        const s = stepSpawn(step, outOf(step.kind));
        console.log(`perf-m7: ${step.kind}: ${s.command} ${s.args.join(" ")}`);
      } else if (step.where === "relay") {
        const s = relaySpawn(
          step,
          {
            url: o.remote ? `ssh://${targetLabel}` : "ssh://pitwall@127.0.0.1:<port>",
            dir: "target/…-ssh",
            container: o.remote ? undefined : "<container>",
          },
          o.relayBin ?? "<--relay-bin>",
        );
        console.log(
          `perf-m7: ${step.kind} on ${targetLabel}: ${s.command} ${s.args.join(" ")} (PW_PERF_RUNS=${s.env.PW_PERF_RUNS})`,
        );
      } else if (step.where === "fixture") {
        console.log(
          `perf-m7: ${step.kind} on ${targetLabel}: git bundles of target/perf-git/graph → ~/${REMOTE_FIXTURE}/graph and ${FILES_REPO} (${FIXTURE_FILES} files) → ~/${REMOTE_FIXTURE}/files`,
        );
      } else {
        const s = appSpawn(
          step,
          { remote: o.remote, home: "<remote $HOME>", identity: o.identity },
          outOf(step.kind),
        );
        console.log(
          `perf-m7: ${step.kind} (bundle with --features ${REMOTE_FEATURE}): ${s.command} ${s.args.join(" ")}`,
        );
      }
    }
    return 0;
  }
  const local = steps.filter((s) => s.where === "local");
  const apps = steps.filter((s) => s.where === "app");
  const relay = steps.filter((s) => s.where !== "local");
  if (apps.length && !o.remote)
    throw new Error(
      "the in-app remote steps need --remote (target/relay-dist has no Linux relay for the container)",
    );
  if (apps.length && !existsSync(join(root, RELAY_DIST, "relay-manifest.json")))
    throw new Error(
      `${RELAY_DIST}/relay-manifest.json is missing — run \`mise run relay-build\` first`,
    );
  if ((local.length || apps.length) && process.platform !== "darwin")
    throw new Error(`the local steps are macOS only; this is ${process.platform}`);
  if (steps.some((s) => s.where === "relay") && !o.relayBin)
    throw new Error("--relay-bin <relay binary for the target> is required");
  if (o.relayBin && !existsSync(o.relayBin)) throw new Error(`no relay binary at ${o.relayBin}`);
  const maxLoad = o.maxLoad ?? cores();
  const conditions = {
    started: now.toISOString(),
    commit: must("git", ["rev-parse", "HEAD"]).trim(),
    dirty: must("git", ["status", "--porcelain"]).trim() !== "",
    ...(o.app ? { app: o.app, tag: o.tag ?? null } : {}),
    os:
      process.platform === "darwin"
        ? `${must("sw_vers", ["-productVersion"]).trim()} (${must("sw_vers", ["-buildVersion"]).trim()})`
        : process.platform,
    cores: cores(),
    maxLoad,
    ...(o.anyDisplays ? { anyDisplays: true } : {}),
    target: targetLabel,
    relayBin: o.relayBin ?? null,
    steps: [],
  };
  const conditionsFile = join(root, reportCopies({ date, stamp, suffix, kinds: [] })[0][0]);
  const save = () => {
    mkdirSync(dirname(conditionsFile), { recursive: true });
    writeFileSync(conditionsFile, `${JSON.stringify(conditions, null, 2)}\n`);
  };
  const done = [];
  let worst = 0;
  let container;
  let remote;
  let target;
  try {
    // Relay 단계의 시험은 nextest 가 그 자리에서 짓는다(대상 URL 이 cfg 를 켠다 — apps/relay/build.rs).
    if (o.build && local.length) buildBundle();
    if (o.build && apps.length) buildRemoteBundle();
    save();
    if (relay.length) {
      if (o.remote) {
        target = remoteTarget(o.remote, o.identity);
        remote = { home: must("ssh", [...sshArgs(target), 'printf %s "$HOME"']).trim() };
        // 앱 안 단계는 앱의 설치기가 원격 기본 자리를 쓴다 — 시작 때 하나라도 있으면 측정 전에 멈춘다(사람의 Pitwall 일 수 있다).
        remote.existing = must("ssh", [...sshArgs(target), remoteDirsProbe()])
          .split("\n")
          .filter(Boolean);
        conditions.remoteDirsAtStart = remote.existing;
        save();
        const blocking = startBlocking(remote.existing, { apps: apps.length > 0 });
        if (blocking.length)
          throw new Error(
            `the remote already has ${blocking.map((d) => `~/${d}`).join(", ")} — the measurement would write there${blocking.includes(REMOTE_FIXTURE) ? ` (~/${REMOTE_FIXTURE} is the measurement folder and is removed at the end)` : " (the in-app steps install a relay there)"}; stopping before measuring, nothing removed (ask first)`,
          );
        remote.shared = {};
        for (const d of remote.existing.filter((x) => SHARED_DIRS.includes(x)))
          remote.shared[d] = parseSnapshot(must("ssh", [...sshArgs(target), snapshotCommand(d)]));
        conditions.remoteSharedAtStart = remote.shared;
        save();
        remote.created = [...REMOTE_PITWALL_DIRS, REMOTE_FIXTURE].filter(
          (d) => !remote.existing.includes(d),
        );
        // 시작 때 이미 돌던 Relay(사람의 것일 수 있다)와 설치 자리가 있었는지 — 정리는 이것들을 끄지 않는다(리뷰 F2).
        remote.spare = {
          pids: parsePids(must("ssh", [...sshArgs(target), relayPidsProbe()])),
          installExisted: remote.existing.includes(".local/share/pitwall"),
        };
        conditions.remoteRelayAtStart = remote.spare;
        save();
      } else {
        if (!dockerAvailable())
          throw new Error(
            "docker is not available for the relay-live container (or give --remote)",
          );
        container = containerName(root, process.pid);
        const out = join(root, "target", "perf-m7-ssh");
        rmSync(out, { recursive: true, force: true });
        mkdirSync(out, { recursive: true });
        const server = startContainer(container, out);
        target = { url: server[URL_ENV], dir: out, container, label: "relay-live container" };
        console.log(`perf-m7: started ${container} (${target.url})`);
      }
    }
    for (const step of steps) {
      const out = outOf(step.kind);
      const record = { kind: step.kind, startedAt: new Date().toISOString(), loadAtStart: load() };
      conditions.steps.push(record);
      if (step.where === "local") {
        Object.assign(
          record,
          await waitForStart(step.kind, maxLoad, { anyDisplays: o.anyDisplays }),
        );
        const spawn = stepSpawn(step, out);
        record.args = spawn.args;
        save();
        console.log(`perf-m7: ${step.kind}: ${spawn.command} ${spawn.args.join(" ")}`);
        const r = spawnSync(spawn.command, spawn.args, { cwd: root, stdio: "inherit" });
        record.exit = r.status;
        if (r.status !== 0 && r.status !== 3)
          throw new Error(
            `${step.kind} failed (exit ${r.status ?? r.signal}); results stay in ${out}`,
          );
        if (r.status === 3) worst = Math.max(worst, 3);
      } else if (step.where === "app") {
        Object.assign(
          record,
          await waitForStart(step.kind, maxLoad, { anyDisplays: o.anyDisplays }),
        );
        if (!remote.relayToml) {
          must("ssh", [...sshArgs(target), relayTomlCommand(remote.home)]);
          remote.relayToml = true;
        }
        const spawn = appSpawn(
          step,
          { remote: o.remote, home: remote.home, identity: o.identity },
          out,
        );
        record.args = spawn.args;
        save();
        console.log(`perf-m7: ${step.kind}: ${spawn.command} ${spawn.args.join(" ")}`);
        const r = spawnSync(spawn.command, spawn.args, { cwd: root, stdio: "inherit" });
        record.exit = r.status;
        if (r.status !== 0 && r.status !== 3)
          throw new Error(
            `${step.kind} failed (exit ${r.status ?? r.signal}); results stay in ${out}`,
          );
        if (r.status === 3) worst = Math.max(worst, 3);
      } else if (step.where === "relay") {
        const spawn = relaySpawn(step, target, o.relayBin);
        console.log(
          `perf-m7: ${step.kind} on ${target.label}: ${spawn.command} ${spawn.args.join(" ")}`,
        );
        const r = run(spawn.command, spawn.args, { env: { ...process.env, ...spawn.env } });
        process.stderr.write(r.stderr ?? "");
        record.exit = r.status;
        const measured = parseMeasured(r.stdout ?? "");
        if (r.status !== 0 || measured.length !== 1)
          throw new Error(
            `${step.kind} failed (exit ${r.status ?? r.signal}, ${measured.length} results):\n${(r.stdout ?? "").slice(-2000)}`,
          );
        const m = measured[0];
        mkdirSync(join(root, out), { recursive: true });
        const summary =
          step.kind === "relay-footprint"
            ? { verdict: relayVerdict(m) }
            : { reattach: reattachSummary(m) };
        writeFileSync(
          join(root, out, "result.json"),
          `${JSON.stringify({ schema: "pitwall-perf-m7/1", ...m, summary, target: target.label }, null, 2)}\n`,
        );
        writeFileSync(
          join(root, out, "summary.md"),
          relayMarkdown(step.kind, m, {
            target: target.label,
            localLoad: record.loadAtStart,
            relayBin: o.relayBin,
          }),
        );
        console.log(
          relayMarkdown(step.kind, m, {
            target: target.label,
            localLoad: record.loadAtStart,
            relayBin: o.relayBin,
          }),
        );
      } else {
        if (!existsSync(join(root, "target/perf-git/graph")))
          throw new Error("target/perf-git/graph is missing — run `mise run perf-git-repos` first");
        filesFixture();
        const made = {};
        for (const [name, from] of [
          ["graph", "target/perf-git/graph"],
          ["files", FILES_REPO],
        ]) {
          const bundle = join(root, "target", `perf-m7-${name}.bundle`);
          must("git", ["-C", from, "bundle", "create", bundle, "--all"]);
          const [commits, files] = must("ssh", [...sshArgs(target), fixtureCommand(name)], {
            stdio: [openSync(bundle), "pipe", "pipe"],
          })
            .trim()
            .split(/\s+/)
            .map(Number);
          rmSync(bundle, { force: true });
          made[name] = { commits, files };
        }
        mkdirSync(join(root, out), { recursive: true });
        const result = {
          schema: "pitwall-perf-m7/1",
          kind: step.kind,
          target: target.label,
          ...made,
          path: `~/${REMOTE_FIXTURE}`,
        };
        writeFileSync(join(root, out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
        writeFileSync(
          join(root, out, "summary.md"),
          `## M7 fixture: ${step.kind}\n\n- target: ${target.label}\n- ~/${REMOTE_FIXTURE}/graph: ${made.graph.commits} commits, ${made.graph.files} files (commit-graph written)\n- ~/${REMOTE_FIXTURE}/files: ${made.files.commits} commit, ${made.files.files} files\n`,
        );
      }
      record.endedAt = new Date().toISOString();
      record.loadAtEnd = load();
      save();
      for (const from of ["result.json", "summary.md"])
        if (!existsSync(join(root, out, from)))
          throw new Error(`${step.kind}: ${join(out, from)} was not written`);
      done.push(step.kind);
    }
  } catch (e) {
    console.error(`perf-m7: ${e.message}`);
    conditions.error = e.message;
    worst = 1;
  } finally {
    if (remote?.created && target) {
      // 데몬을 먼저 끈다(쓰는 중에 지우지 않게) — remoteCleanup 도 다시 끈다(이미 없으면 아무것도 하지 않는다).
      const first = parseCleanup(
        run("ssh", [...sshArgs(target), remoteCleanup([], true, remote.spare)]).stdout ?? "",
      );
      const shared = {};
      for (const [d, start] of Object.entries(remote.shared ?? {}))
        shared[d] = sharedCleanup(
          d,
          start,
          (command) => run("ssh", [...sshArgs(target), command]),
          o.keepRemote,
        );
      const r = run("ssh", [
        ...sshArgs(target),
        remoteCleanup(remote.created, o.keepRemote, remote.spare),
      ]);
      conditions.remoteCleanup = {
        exit: r.status,
        kept: o.keepRemote,
        removable: remote.created,
        ...parseCleanup(r.stdout ?? ""),
        // 먼저 끈 데몬(정리 전에) — 아래 `killed` 는 그 뒤에 남아 있던 것이다.
        killedFirst: first.killed,
        // 시작 때 이미 돌던 것이라 끄지 않은 Relay(사람의 것일 수 있다 — 보고서에 적는다).
        spared: [...new Set([...first.spared, ...parseCleanup(r.stdout ?? "").spared])],
        installExistedAtStart: remote.spare.installExisted,
        shared,
      };
      console.log(`perf-m7: remote cleanup ${JSON.stringify(conditions.remoteCleanup)}`);
    }
    if (container) {
      spawnSync("docker", ["stop", container], { encoding: "utf8" });
      console.log(`perf-m7: stopped ${container}`);
    }
    conditions.ended = new Date().toISOString();
    save();
    const reports = join(root, "docs/superpowers/reports");
    mkdirSync(reports, { recursive: true });
    for (const [src, dst] of reportCopies({ date, stamp, suffix, kinds: done })) {
      copyFileSync(join(root, src), join(root, dst), constants.COPYFILE_EXCL);
      console.log(`perf-m7: ${src} → ${dst}`);
    }
  }
  return worst;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e) => {
      console.error(`perf-m7: ${e.message}`);
      process.exitCode = 1;
    },
  );
}
