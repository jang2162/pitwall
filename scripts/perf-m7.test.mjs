// scripts/perf-m7.mjs 의 단계 · 인자 · 판정 · 복사 이름 — 앱 · 도커 · SSH 없이 돈다.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { APP } from "./perf-m6.mjs";
import {
  FIXTURE_FILES,
  P13,
  PLACEHOLDER_HOST,
  REMOTE_APP,
  REMOTE_FEATURE,
  REMOTE_FIXTURE,
  REMOTE_PITWALL_DIRS,
  appSpawn,
  fixtureCommand,
  fixtureFiles,
  knownHostsQuery,
  measurements,
  parseArgs,
  parseMeasured,
  parseCleanup,
  parseRemote,
  reattachSummary,
  relayTomlCommand,
  remoteCleanup,
  remoteDirsProbe,
  sharedCleanup,
  startBlocking,
  parsePids,
  relayPidsProbe,
  parseSnapshot,
  removeNewEntries,
  snapshotCommand,
  relaySpawn,
  relayVerdict,
  reportCopies,
  stepSpawn,
} from "./perf-m7.mjs";

const arg = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const script = fileURLToPath(new URL("./perf-m7.mjs", import.meta.url));

test("the default run is the M6 desktop steps, the configured-remote idle step and the relay steps", () => {
  const steps = measurements({ short: false });
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["empty", "idle-procs", "idle-remote", "relay-footprint", "relay-reattach"],
  );
  const by = Object.fromEntries(steps.map((s) => [s.kind, s]));
  // ① 은 M6 끝과 같은 번들 · 같은 인자(M6 기준선과 견준다).
  assert.equal(by.empty.tool, "pw-perf");
  assert.equal(arg(by.empty.args, "--app"), APP);
  assert.equal(arg(by.empty.args, "--runs"), undefined);
  assert.equal(arg(by["idle-procs"].args, "--remote-host"), undefined);
  // 원격 호스트가 설정돼 있어도(풀리지 않는 이름) 링크 · ssh 가 없어야 한다.
  assert.equal(arg(by["idle-remote"].args, "--remote-host"), PLACEHOLDER_HOST);
  assert.ok(by["idle-remote"].args.includes("idle-procs"));
  assert.equal(by["relay-reattach"].runs, 3);
  // 대상이 있으면 그 주소를 적고 픽스처 단계와 앱 안 원격 단계(③ · ④)가 든다.
  const remote = measurements({
    short: true,
    remote: parseRemote("me@mini.local"),
  });
  assert.deepEqual(
    remote.map((s) => s.kind),
    [
      "empty",
      "idle-procs",
      "idle-remote",
      "relay-footprint",
      "relay-reattach",
      "stream-fixture",
      "remote-typing",
      "remote-git-graph",
      "remote-fuzzy",
    ],
  );
  assert.equal(arg(remote[2].args, "--remote-host"), "mini.local");
  assert.equal(arg(remote[1].args, "--runs"), "1");
  assert.equal(remote[4].runs, 1);
  assert.deepEqual(
    remote.filter((s) => s.where === "app").map((s) => [s.repo, s.runs]),
    [
      ["graph", 1],
      ["graph", 1],
      ["files", 1],
    ],
  );
  assert.equal(measurements({ only: ["remote-fuzzy"] })[0].runs, 3);
  assert.throws(() => measurements({ only: ["nope"] }), /unknown step nope/);
});

test("arguments: --remote takes user@host[:port], the rest are checked", () => {
  assert.deepEqual(parseRemote("me@mini.local"), {
    user: "me",
    host: "mini.local",
    port: 22,
  });
  assert.deepEqual(parseRemote("me@10.0.0.2:2222"), {
    user: "me",
    host: "10.0.0.2",
    port: 2222,
  });
  assert.throws(() => parseRemote("mini.local"), /user@host/);
  assert.throws(() => parseRemote("me@host;rm"), /user@host/);
  const o = parseArgs([
    "--remote",
    "me@mini:2200",
    "--relay-bin",
    "bin",
    "--short",
    "--max-load",
    "4.5",
  ]);
  assert.equal(o.remote.port, 2200);
  // 로컬 경로는 path.resolve 로 만든다 — Windows 시험 기기에선 구분자가 `\` 다(CI 12판).
  assert.equal(o.relayBin, resolve("bin"));
  assert.equal(o.maxLoad, 4.5);
  const old = parseArgs(["--app", "target/perf-old/m5/Pitwall.app", "--tag", "m5-end"]);
  assert.equal(old.build, false);
  assert.equal(old.tag, "m5-end");
  const [empty, idle] = measurements({ only: ["empty", "idle-procs"], app: old.app, tag: old.tag });
  assert.deepEqual(empty.args.slice(0, 4), [
    "--app",
    "target/perf-old/m5/Pitwall.app",
    "--label",
    "m5-end bundle, empty project",
  ]);
  assert.deepEqual(idle.args.slice(0, 2), ["--app", "target/perf-old/m5/Pitwall.app"]);
  assert.throws(() => parseArgs(["--tag", "M5 end"]), /--tag/);
  assert.throws(() => parseArgs(["--max-load", "0"]), /positive/);
  assert.throws(() => parseArgs(["--what"]), /unknown argument/);
  assert.equal(knownHostsQuery({ host: "mini", port: 22 }), "mini");
  assert.equal(knownHostsQuery({ host: "mini", port: 2200 }), "[mini]:2200");
});

test("relay steps run the measurement test after the readiness check against the target", () => {
  const [step] = measurements({ only: ["relay-reattach"] });
  const s = relaySpawn(step, { url: "ssh://p@127.0.0.1:5", dir: "d", container: "c" }, "/r");
  assert.equal(s.command, "cargo");
  assert.equal(
    arg(s.args, "-E"),
    "test(=live_relay_ready) | test(=measure_relay_reattach_over_ssh)",
  );
  assert.equal(arg(s.args, "--run-ignored"), "all");
  assert.equal(arg(s.args, "-j"), "1");
  assert.ok(s.args.includes("--no-capture"));
  assert.deepEqual(s.env, {
    PW_TEST_RELAY_SSH_URL: "ssh://p@127.0.0.1:5",
    PW_TEST_RELAY_SSH_DIR: "d",
    PW_TEST_RELAY_BIN: "/r",
    PW_TEST_RELAY_CONTAINER: "c",
    PW_TEST_RELAY_REMOTE_DIR: "pitwall-perf-m7",
    PW_PERF_RUNS: "3",
  });
  // SSH 대상(맥미니)은 컨테이너가 없다 — 시험은 ssh 를 죽여 끊는다.
  assert.equal(relaySpawn(step, { url: "u", dir: "d" }, "/r").env.PW_TEST_RELAY_CONTAINER, "");
  const local = stepSpawn(measurements({ only: ["idle-remote"] })[0], "target/perf/x");
  assert.equal(arg(local.args, "--out"), "target/perf/x");
});

test("the relay footprint is judged against the M7-P13 starting values", () => {
  const m = {
    idle_rss_kib: 23 * 1024,
    project_rss_kib: 81 * 1024,
    first_status_ms: 23.4,
    binary_bytes: 56 * 1024 * 1024,
    state_kib_without_logs: 300,
  };
  const v = Object.fromEntries(relayVerdict(m).map((r) => [r.what, r]));
  assert.equal(v["idle RSS, no project"].within, true);
  assert.equal(v["RSS, one project (no LSP)"].within, false);
  assert.equal(v["daemon start → first status"].value, 23.4);
  // 상한은 「미만」 이다 — 56 MiB 꼭 맞는 바이너리는 넘은 것이다(MAX_BINARY_BYTES 와 같은 값).
  assert.equal(v["binary, one version"].within, false);
  assert.equal(v["state without logs"].limit, P13.stateMiB);
  // 유휴 RSS(프로젝트 없음)의 상한은 32 MiB 미만이다(M7-P13 — 처음 30 MiB 에서 올렸다, 2026-12-15).
  const idle = (mibs) =>
    relayVerdict({ ...m, idle_rss_kib: mibs * 1024 }).find(
      (r) => r.what === "idle RSS, no project",
    );
  assert.deepEqual(
    [31.9, 32, 32.1].map((x) => idle(x).within),
    [true, false, false],
  );
  assert.equal(idle(31.9).limit, 32);
  assert.deepEqual(parseMeasured('noise\nPW_PERF_M7 {"kind":"relay-footprint","pid":7}\nmore'), [
    { kind: "relay-footprint", pid: 7 },
  ]);
  assert.deepEqual(
    reattachSummary({
      runs: [
        { output_resumed_ms: 900, same_link: true },
        { output_resumed_ms: 300, same_link: true },
        { output_resumed_ms: 500, same_link: false },
      ],
    }),
    { runs: 3, median_ms: 500, min_ms: 300, max_ms: 900, same_link: false },
  );
});

test("the remote fixture clones each repository from a bundle on stdin", () => {
  const c = fixtureCommand("graph");
  assert.equal(FIXTURE_FILES, 100_000);
  assert.match(c, /cat > "\$HOME\/pitwall-perf-m7"\/graph\.bundle/);
  assert.match(c, /commit-graph write --reachable/);
  // 실제로 돌려 본다(이 기기의 sh · git — HOME 을 임시 폴더로, 작은 저장소 하나).
  const scratch = fileURLToPath(new URL(`../target/perf-m7-test-${process.pid}/`, import.meta.url));
  const src = `${scratch}src`;
  const sh = (cmd, opts = {}) => spawnSync("sh", ["-c", cmd], { encoding: "utf8", ...opts });
  assert.equal(
    sh(
      `mkdir -p '${src}/a' && cd '${src}' && git init -q -b main && : > a/x.txt && : > y.txt && git add -A && git -c user.name=t -c user.email=t@t commit -qm one && git bundle create '${scratch}b' --all 2>/dev/null`,
    ).status,
    0,
  );
  const r = spawnSync("sh", ["-c", fixtureCommand("files")], {
    env: { ...process.env, HOME: `${scratch}home` },
    input: readFileSync(`${scratch}b`),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "1 2");
  spawnSync("rm", ["-rf", scratch]);
});

test("the 100k-file repository has the names the fuzzy scenario looks for", () => {
  const files = fixtureFiles();
  assert.equal(files.length, 100_000);
  assert.equal(new Set(files).size, 100_000);
  const source = readFileSync(
    new URL("../apps/desktop/src/perf-scenario-remote.ts", import.meta.url),
    "utf8",
  );
  const queries = [...source.matchAll(/"(dir\d+\/file_\d{3}\.txt)"/g)].map((m) => m[1]);
  assert.equal(queries.length, 10);
  for (const q of queries) assert.ok(files.includes(q), q);
});

test("the in-app steps run the measurement bundle against the remote checkout of the same repository", () => {
  const remote = parseRemote("me@mini.local");
  const [typing, , fuzzy] = measurements({
    only: ["remote-typing", "remote-git-graph", "remote-fuzzy"],
  });
  const s = appSpawn(typing, { remote, home: "/Users/me", identity: "/k" }, "target/perf/x");
  // 로컬 경로는 path.join 으로 붙인다 — Windows 시험 기기에선 구분자가 `\` 다(CI 12판, perf-m6 시험과 같게).
  assert.ok(s.command.endsWith(normalize("target/release/pw-perf-m7")), s.command);
  // 원격 쪽 경로는 OS 와 무관하게 `/` 다.
  assert.equal(arg(s.args, "--app"), REMOTE_APP);
  assert.notEqual(REMOTE_APP, APP);
  assert.equal(REMOTE_FEATURE, "perf-remote");
  assert.ok(s.args.includes("remote-typing"));
  assert.equal(arg(s.args, "--project"), "target/perf-git/graph");
  assert.equal(arg(s.args, "--remote"), "me@mini.local:22");
  assert.equal(arg(s.args, "--remote-path"), "/Users/me/pitwall-perf-m7/graph");
  assert.equal(arg(s.args, "--relay-dist"), "target/relay-dist");
  assert.equal(arg(s.args, "--out"), "target/perf/x");
  assert.equal(arg(s.args, "--runs"), "3");
  const f = appSpawn(fuzzy, { remote, home: "/Users/me", identity: "/k" }, "o");
  assert.equal(arg(f.args, "--project"), "target/perf-m7-files");
  assert.equal(arg(f.args, "--remote-path"), "/Users/me/pitwall-perf-m7/files");
});

test("the remote cleanup removes only what was not there at the start, and reports what is left", () => {
  assert.deepEqual(REMOTE_PITWALL_DIRS, [
    ".local/share/pitwall",
    ".config/pitwall",
    ".local/state/pitwall",
    ".cache/pitwall",
  ]);
  const scratch = fileURLToPath(
    new URL(`../target/perf-m7-clean-${process.pid}/`, import.meta.url),
  );
  const home = `${scratch}home`;
  const sh = (cmd) =>
    spawnSync("sh", ["-c", cmd], {
      env: { ...process.env, HOME: home },
      encoding: "utf8",
    });
  // 시작: .cache/pitwall 은 사람의 것(있었다), 나머지는 측정이 만든 것.
  sh(
    `mkdir -p "$HOME/.cache/pitwall/registry" "$HOME/.local/share/pitwall/relay" "$HOME/.config/pitwall/relay" "$HOME/pitwall-perf-m7/graph" && echo x > "$HOME/pitwall-perf-m7/graph/f"`,
  );
  assert.deepEqual(sh(remoteDirsProbe()).stdout.trim().split("\n"), [
    ".local/share/pitwall",
    ".config/pitwall",
    ".cache/pitwall",
    "pitwall-perf-m7",
  ]);
  const created = [
    ".local/share/pitwall",
    ".config/pitwall",
    ".local/state/pitwall",
    REMOTE_FIXTURE,
  ];
  const out = parseCleanup(sh(remoteCleanup(created)).stdout);
  assert.deepEqual(out.left, []);
  assert.ok(out.fixtureKiB > 0);
  assert.equal(sh(remoteDirsProbe()).stdout.trim(), ".cache/pitwall", "the human's folder stays");
  assert.equal(sh(`ls "$HOME"`).stdout.includes("pitwall-perf-m7"), false);
  // 지울 목록에 기본 자리 밖의 것은 받지 않는다.
  assert.throws(() => remoteCleanup([".ssh"]), /not a measurement directory/);
  // --keep-remote 는 지우지 않는다.
  sh(`mkdir -p "$HOME/pitwall-perf-m7"`);
  assert.deepEqual(parseCleanup(sh(remoteCleanup([REMOTE_FIXTURE], true)).stdout).left, [
    "pitwall-perf-m7",
  ]);
  // 18-m7-plan C8: 시작 때 있던 측정 자리(`created` 에 없음)는 끝 정리가 지우지 않는다.
  const kept = parseCleanup(sh(remoteCleanup([".config/pitwall"])).stdout);
  assert.deepEqual(kept.left, []);
  assert.equal(
    sh(`ls "$HOME"`).stdout.includes("pitwall-perf-m7"),
    true,
    "a folder that was there stays",
  );
  // relay.toml 의 roots 는 측정 폴더 하나다.
  sh(relayTomlCommand("/Users/me"));
  assert.equal(
    readFileSync(`${home}/.config/pitwall/relay/relay.toml`, "utf8"),
    'schema = 1\nroots = ["/Users/me/pitwall-perf-m7"]\n',
  );
  spawnSync("rm", ["-rf", scratch]);
});

test("a measurement folder already on the remote stops the run before measuring", () => {
  // 18-m7-plan C8: `~/pitwall-perf-m7` 는 원격 단계가 모두 쓴다 — 시작 때 있으면 앱 안 단계가 없어도 멈춘다(지우지 않는다).
  assert.deepEqual(startBlocking([REMOTE_FIXTURE], { apps: false }), [REMOTE_FIXTURE]);
  assert.deepEqual(startBlocking([".cache/pitwall", REMOTE_FIXTURE], { apps: true }), [
    REMOTE_FIXTURE,
  ]);
  // 기본 자리는 앱 안 단계가 있을 때만, 공유 폴더는 늘 멈추지 않는다.
  assert.deepEqual(startBlocking([".config/pitwall", ".cache/pitwall"], { apps: false }), []);
  assert.deepEqual(startBlocking([".config/pitwall", ".cache/pitwall"], { apps: true }), [
    ".config/pitwall",
  ]);
});

test("a shared folder whose snapshot fails is written as failed and nothing in it is removed", () => {
  // 18-m7-plan C8: 가짜 ssh — 끝 스냅숏이 실패(255)하면 「새 항목 없음」(added: []) 이 아니라 snapshotFailed 이고 지우는 명령을 보내지
  // 않는다.
  const start = { entries: ["registry"], fingerprint: "a".repeat(64) };
  const sent = [];
  const failed = sharedCleanup(
    ".cache/pitwall",
    start,
    (command) => {
      sent.push(command);
      return { status: 255, stdout: "" };
    },
    false,
  );
  assert.equal(failed.snapshotFailed, true);
  assert.notDeepEqual(failed.added, []);
  assert.deepEqual(failed.removed, []);
  assert.equal(sent.length, 1, "only the snapshot was sent");
  assert.ok(!sent.some((c) => c.includes("rm -rf")), sent.join("\n"));
  // 스냅숏이 되면 새 항목만 지운다(대조).
  const answers = [
    { status: 0, stdout: `entry:registry\nentry:relay\nfingerprint:${"b".repeat(64)}\n` },
    { status: 0, stdout: `entry:registry\nfingerprint:${"a".repeat(64)}\n` },
  ];
  sent.length = 0;
  const done = sharedCleanup(
    ".cache/pitwall",
    start,
    (command) => {
      sent.push(command);
      return answers.shift();
    },
    false,
  );
  assert.equal(done.snapshotFailed, undefined);
  assert.deepEqual(done.removed, ["relay"]);
  assert.equal(done.changed, false);
  assert.ok(sent[1].includes("rm -rf"), sent.join("\n"));
});

test("results are copied to dated m7 report names", () => {
  const pairs = reportCopies({
    date: "2026-11-26",
    stamp: "101010",
    suffix: "",
    kinds: ["relay-footprint"],
  });
  assert.deepEqual(
    pairs.map(([, to]) => to),
    [
      "docs/superpowers/reports/2026-11-26-m7-perf-conditions-101010.json",
      "docs/superpowers/reports/2026-11-26-m7-perf-relay-footprint-101010.json",
      "docs/superpowers/reports/2026-11-26-m7-perf-relay-footprint-101010.summary.md",
    ],
  );
  for (const [from] of pairs) assert.ok(from.startsWith("target/perf/m7-"), from);
});

test("a shared folder keeps what was there at the start; only new top-level entries go", () => {
  const scratch = fileURLToPath(
    new URL(`../target/perf-m7-shared-${process.pid}/`, import.meta.url),
  );
  const home = `${scratch}home`;
  const sh = (cmd) =>
    spawnSync("sh", ["-c", cmd], {
      env: { ...process.env, HOME: home },
      encoding: "utf8",
    });
  sh(
    `mkdir -p "$HOME/.cache/pitwall/registry/x" "${scratch}outside" && echo r > "$HOME/.cache/pitwall/registry/x/registry.json" && echo keep > "${scratch}outside/f"`,
  );
  const start = parseSnapshot(sh(snapshotCommand(".cache/pitwall")).stdout);
  assert.deepEqual(start.entries, ["registry"]);
  assert.equal(start.fingerprint.length, 64);
  // 측정이 만든 것: 폴더 하나, 이름에 따옴표 · 빈칸이 든 파일, 바깥을 가리키는 심링크(링크만 지워야 한다).
  sh(
    `mkdir -p "$HOME/.cache/pitwall/relay/dist" && : > "$HOME/.cache/pitwall/it's a file" && ln -s "${scratch}outside" "$HOME/.cache/pitwall/link"`,
  );
  const now = parseSnapshot(sh(snapshotCommand(".cache/pitwall")).stdout);
  const { added, command } = removeNewEntries(".cache/pitwall", start.entries, now.entries);
  assert.deepEqual(added.sort(), ["it's a file", "link", "relay"]);
  const after = parseSnapshot(sh(command).stdout);
  assert.deepEqual(after.entries, ["registry"]);
  assert.equal(after.fingerprint, start.fingerprint, "unchanged");
  assert.equal(readFileSync(`${scratch}outside/f`, "utf8"), "keep\n", "the link's target stays");
  // 시작 때 있던 것이 바뀌면 지문이 다르다(지우지 않고 「바뀜」).
  sh(`echo changed > "$HOME/.cache/pitwall/registry/x/registry.json"`);
  const changed = parseSnapshot(
    sh(removeNewEntries(".cache/pitwall", start.entries, ["registry"]).command).stdout,
  );
  assert.notEqual(changed.fingerprint, start.fingerprint);
  assert.deepEqual(changed.entries, ["registry"]);
  assert.throws(() => snapshotCommand(".ssh"), /not a shared directory/);
  spawnSync("rm", ["-rf", scratch]);
});

// 원격 명령은 그 사람의 로그인 셸이 읽는다 — macOS 기본은 zsh 라 따옴표 없는 `$var` 를 낱말로 쪼개지 않는다(맥미니 2026-12-02:
// 정리가 「killed」 라 적고도 데몬을 끄지 못했다). zsh 가 있는 곳에서는 두 셸 모두로 돌린다.
const hasZsh = spawnSync("zsh", ["-c", "true"]).status === 0;
for (const shell of ["sh", "zsh"])
  test(
    `the cleanup picks the relays to stop by pid: the ones running at the start are spared (${shell})`,
    { skip: shell === "zsh" && !hasZsh && "no zsh here" },
    () => {
      // 진짜 프로세스 없이 고르는 판정만 본다 — pgrep · kill · sleep 을 셸 함수로 갈아 끼운다(Windows 의 sh 에서도 돈다).
      // kill 은 하네스가 `2>/dev/null` 로 부르므로 fd 3(= stderr)에 적는다.
      // 가짜 pgrep: 설치 자리를 찾는 패턴이면 11 22 33, 측정 자리만이면 11 33 을 낸다.
      const run = (spare) => {
        const fakes = `pgrep() { case "$2" in *'.local/share/pitwall/relay'*) echo "11 22 33" ;; *) echo "11 33" ;; esac; }; kill() { echo "kill $*" >&3; }; sleep() { :; }; exec 3>&2; `;
        const r = spawnSync(shell, ["-c", fakes + remoteCleanup([], true, spare)], {
          env: { ...process.env, HOME: "/nonexistent-perf-m7-home" },
          encoding: "utf8",
        });
        assert.equal(r.status, 0, r.stderr);
        return {
          ...parseCleanup(r.stdout),
          kills: r.stderr.trim().split("\n").filter(Boolean),
        };
      };
      let out = run({ pids: [33], installExisted: false });
      assert.deepEqual(out.killed, [11, 22]);
      assert.deepEqual(out.spared, [33]);
      assert.deepEqual(out.kills, ["kill 11 22", "kill -9 11 22"]);
      // 설치 자리가 시작 때 있었다: 그 자리의 데몬(22)은 고르지 않는다.
      out = run({ pids: [33], installExisted: true });
      assert.deepEqual(out.killed, [11]);
      assert.deepEqual(out.spared, [33]);
      // 시작 때 돌던 것뿐이면 아무것도 끄지 않는다.
      out = run({ pids: [11, 33], installExisted: true });
      assert.deepEqual(out.killed, []);
      assert.deepEqual(out.kills, []);
      assert.deepEqual(parsePids(" 11 22\n33 "), [11, 22, 33]);
      assert.throws(
        () => remoteCleanup([], true, { pids: ["1; rm -rf /"], installExisted: false }),
        /not a pid/,
      );
      assert.throws(() => remoteCleanup([".ssh"], false), /not a measurement directory/);
    },
  );

test(
  "the cleanup stops only the relays this measurement started, never one that ran at the start",
  {
    // 가짜 데몬을 bash `exec -a` · pgrep · kill 로 띄우고 찾는다 — 하네스처럼 Unix 원격을 전제한다.
    // Windows 에는 pgrep 이 없고 MSYS pid 와 node 의 pid 가 다르다. 고르는 판정은 위 시험이 Windows 에서도 본다.
    skip:
      process.platform === "win32" &&
      "needs Unix processes (pgrep, exec -a), like the remote it measures",
  },
  async () => {
    const scratch = fileURLToPath(new URL(`../target/perf-m7-f2-${process.pid}/`, import.meta.url));
    const home = `${scratch}home`;
    const env = { ...process.env, HOME: home };
    const sh = (cmd) => spawnSync("sh", ["-c", cmd], { env, encoding: "utf8" });
    spawnSync("mkdir", ["-p", `${home}/.local/share/pitwall/relay`, `${home}/pitwall-perf-m7/t-a`]);
    // 가짜 데몬: argv[0] 만 Relay 자리인 sleep(pgrep -f 가 보는 것은 명령줄이다).
    const fake = (path) =>
      spawn("bash", ["-c", 'exec -a "$0" sleep 60', path], {
        env,
        stdio: "ignore",
        detached: true,
      });
    const alive = (p) => {
      try {
        process.kill(p, 0);
        return true;
      } catch {
        return false;
      }
    };
    const settle = () => new Promise((r) => setTimeout(r, 300));
    const human = fake(`${home}/.local/share/pitwall/relay/pitwall-relay-human`);
    await settle();
    const start = parsePids(sh(relayPidsProbe()).stdout);
    assert.ok(start.includes(human.pid), "the probe sees a relay that runs at the start");
    const children = [human];
    try {
      // ① 설치 자리가 시작 때 없었다: 측정이 띄운 것(설치 자리 · 측정 자리)만 끄고, 시작 때 돌던 것은 남긴다.
      const installed = fake(`${home}/.local/share/pitwall/relay/pitwall-relay-dev-0.0.0`);
      const site = fake(`${home}/pitwall-perf-m7/t-a/pitwall-relay`);
      children.push(installed, site);
      await settle();
      let out = parseCleanup(
        sh(remoteCleanup([], true, { pids: start, installExisted: false })).stdout,
      );
      assert.deepEqual(out.killed.sort(), [installed.pid, site.pid].sort());
      assert.deepEqual(out.spared, [human.pid]);
      await settle();
      assert.ok(alive(human.pid), "the relay that ran at the start is left alone");
      assert.ok(!alive(installed.pid) && !alive(site.pid));
      // ② 설치 자리가 시작 때 있었다: 그 자리의 데몬은 새것이라도 고르지 않는다(사람이 띄운 것일 수 있다) — 측정 자리만 끈다.
      const later = fake(`${home}/.local/share/pitwall/relay/pitwall-relay-dev-0.0.0`);
      const site2 = fake(`${home}/pitwall-perf-m7/t-a/pitwall-relay`);
      children.push(later, site2);
      await settle();
      out = parseCleanup(sh(remoteCleanup([], true, { pids: start, installExisted: true })).stdout);
      assert.deepEqual(out.killed, [site2.pid]);
      assert.deepEqual(out.spared, []);
      await settle();
      assert.ok(alive(later.pid) && alive(human.pid));
      assert.throws(
        () =>
          remoteCleanup([], true, {
            pids: ["1; rm -rf /"],
            installExisted: false,
          }),
        /not a pid/,
      );
    } finally {
      for (const c of children) if (alive(c.pid)) process.kill(c.pid, "SIGKILL");
      spawnSync("rm", ["-rf", scratch]);
    }
  },
);

test("--dry-run prints every step without measuring", () => {
  const r = spawnSync(
    process.execPath,
    [
      script,
      "--dry-run",
      "--remote",
      "me@mini.local",
      "--only",
      "idle-remote,relay-footprint,stream-fixture,remote-git-graph",
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^perf-m7: idle-remote: .*pw-perf-m6 .*--remote-host mini\.local/);
  assert.match(lines[1], /^perf-m7: relay-footprint on me@mini\.local:22: cargo nextest run/);
  assert.match(lines[2], /^perf-m7: stream-fixture on me@mini\.local:22: /);
  assert.match(
    lines[3],
    /^perf-m7: remote-git-graph \(bundle with --features perf-remote\): .*pw-perf-m7 /,
  );
});

test("--any-displays is off unless given", { timeout: 10_000 }, () => {
  assert.equal(parseArgs([]).anyDisplays, false);
  assert.equal(parseArgs(["--any-displays", "--only", "empty"]).anyDisplays, true);
});
