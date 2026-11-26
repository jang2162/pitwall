// M7-26 측정(18-m7-plan.md — 「가벼움」, D56)을 한 명령으로 돌리고 결과를 보고서 폴더로 옮긴다. 방법은 CONTRIBUTING.md 「성능
// 기준선」 의 「M7 측정」.
//
//   node scripts/perf-m7.mjs [--only <종류>,…] [--short] [--dry-run] [--no-build] [--max-load <1분 load>]
//                            [--remote <user@host[:port]>] [--identity <개인 키>] [--relay-bin <원격에 올릴 Relay>]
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
//   ③ `remote-typing` · ④ `stream` 은 앱이 원격 체크아웃을 여는 앱 안 시나리오가 아직 없어 **재지 않는다**(「남음」 으로 적는다).
//      ④ 의 픽스처는 `stream-fixture` 가 원격에 만든다(10만 커밋 저장소 — `mise run perf-git-repos` 의 graph 를 git bundle 로 올려
//      clone, 10만 파일 폴더 — 원격 셸로).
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
/** 메인 판정 M7-P13 의 출발값(`pw_release::relay::MAX_BINARY_BYTES` 는 56 MiB). */
export const P13 = {
  idleRssMiB: 30,
  projectRssMiB: 80,
  firstStatusMs: 300,
  binaryMiB: 56,
  stateMiB: 10,
};
/** 원격 픽스처 자리(원격 `$HOME` 아래). */
export const REMOTE_FIXTURE = "pw-perf-m7";
export const FIXTURE_FILES = 100_000;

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
    else throw new Error(`unknown argument ${a}`);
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
export function measurements({ short, only, remote }) {
  const app = ["--app", APP];
  const runs = (n) => ["--runs", String(short ? 1 : n)];
  const all = [
    {
      kind: "empty",
      where: "local",
      tool: "pw-perf",
      args: [
        ...app,
        "--label",
        "default bundle, empty project",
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
    {
      kind: "remote-typing",
      where: "pending",
      needs:
        "an in-app scenario that connects a remote host and types into a tab of its checkout (the local `typing` scenario of perf-scenario.ts on a remote checkout)",
    },
    {
      kind: "stream",
      where: "pending",
      needs:
        "an in-app scenario that opens the remote 100k-commit graph and the 100k-file fuzzy search over the link (the fixture is ready after stream-fixture)",
    },
  ];
  if (!only) return all.filter((s) => s.where !== "pending" && (s.where !== "fixture" || remote));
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

/** ④ 픽스처를 원격에 만드는 셸 명령 둘(저장소는 bundle 을 stdin 으로 받는다). */
export function fixtureCommands(files = FIXTURE_FILES) {
  const base = `"$HOME/${REMOTE_FIXTURE}"`;
  return {
    repo: `set -e; mkdir -p ${base}; rm -rf ${base}/graph ${base}/graph.bundle; cat > ${base}/graph.bundle; git clone -q ${base}/graph.bundle ${base}/graph; git -C ${base}/graph commit-graph write --reachable; rm ${base}/graph.bundle; git -C ${base}/graph rev-list --count HEAD`,
    files: `set -e; d=${base}/files; rm -rf "$d"; mkdir -p "$d"; cd "$d"; i=0; while [ $i -lt ${files / 1000} ]; do mkdir "dir$i"; j=0; while [ $j -lt 1000 ]; do : > "dir$i/file_$j.txt"; j=$((j+1)); done; i=$((i+1)); done; find . -type f | wc -l`,
  };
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

async function main(argv) {
  const o = parseArgs(argv);
  const steps = measurements(o);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = o.short ? "-short" : "";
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
          `perf-m7: ${step.kind} on ${targetLabel}: git bundle of target/perf-git/graph → ~/${REMOTE_FIXTURE}/graph, ${FIXTURE_FILES} files → ~/${REMOTE_FIXTURE}/files`,
        );
      } else console.log(`perf-m7: ${step.kind}: not measured — needs ${step.needs}`);
    }
    return 0;
  }
  const local = steps.filter((s) => s.where === "local");
  const relay = steps.filter((s) => s.where === "relay" || s.where === "fixture");
  if (local.length && process.platform !== "darwin")
    throw new Error(`the local steps are macOS only; this is ${process.platform}`);
  if (steps.some((s) => s.where === "relay") && !o.relayBin)
    throw new Error("--relay-bin <relay binary for the target> is required");
  if (o.relayBin && !existsSync(o.relayBin)) throw new Error(`no relay binary at ${o.relayBin}`);
  const maxLoad = o.maxLoad ?? cores();
  const conditions = {
    started: now.toISOString(),
    commit: must("git", ["rev-parse", "HEAD"]).trim(),
    dirty: must("git", ["status", "--porcelain"]).trim() !== "",
    os:
      process.platform === "darwin"
        ? `${must("sw_vers", ["-productVersion"]).trim()} (${must("sw_vers", ["-buildVersion"]).trim()})`
        : process.platform,
    cores: cores(),
    maxLoad,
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
  try {
    // Relay 단계의 시험은 nextest 가 그 자리에서 짓는다(대상 URL 이 cfg 를 켠다 — apps/relay/build.rs).
    if (o.build && local.length) buildBundle();
    save();
    let target;
    if (relay.length) {
      if (o.remote) target = remoteTarget(o.remote, o.identity);
      else {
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
      if (step.where === "pending") {
        console.error(`perf-m7: ${step.kind}: not measured — needs ${step.needs}`);
        conditions.steps.push({ kind: step.kind, notMeasured: step.needs });
        worst = Math.max(worst, 3);
        save();
        continue;
      }
      const record = { kind: step.kind, startedAt: new Date().toISOString(), loadAtStart: load() };
      conditions.steps.push(record);
      if (step.where === "local") {
        Object.assign(record, await waitForStart(step.kind, maxLoad));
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
        const bundle = join(root, "target", "perf-m7-graph.bundle");
        if (!existsSync(join(root, "target/perf-git/graph")))
          throw new Error("target/perf-git/graph is missing — run `mise run perf-git-repos` first");
        must("git", ["-C", "target/perf-git/graph", "bundle", "create", bundle, "--all"]);
        const cmd = fixtureCommands();
        const commits = must("ssh", [...sshArgs(target), cmd.repo], {
          stdio: [openSync(bundle), "pipe", "pipe"],
        }).trim();
        const files = must("ssh", [...sshArgs(target), cmd.files]).trim();
        rmSync(bundle, { force: true });
        mkdirSync(join(root, out), { recursive: true });
        const result = {
          schema: "pitwall-perf-m7/1",
          kind: step.kind,
          target: target.label,
          commits: Number(commits),
          files: Number(files),
          path: `~/${REMOTE_FIXTURE}`,
        };
        writeFileSync(join(root, out, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
        writeFileSync(
          join(root, out, "summary.md"),
          `## M7 fixture: ${step.kind}\n\n- target: ${target.label}\n- ~/${REMOTE_FIXTURE}/graph: ${commits} commits (commit-graph written)\n- ~/${REMOTE_FIXTURE}/files: ${files} files\n`,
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
