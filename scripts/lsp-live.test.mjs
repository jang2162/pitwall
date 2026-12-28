// scripts/lsp-live.mjs 의 판정(하한 · 0개 · 돈 수와 고른 수) · 설정 읽기 · 받기 확인을 실 서버 없이 본다.
// 실행: node --test scripts/lsp-live.test.mjs   (`mise run test` 에 든다)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  TARGETS,
  capabilityTest,
  capabilityTests,
  exitCode,
  filterExpr,
  filterName,
  InstallFailed,
  failure,
  installArgs,
  installedProgram,
  judge,
  parseToml,
  primeRegistry,
  readConfig,
  runCount,
  selectedTests,
} from "./lsp-live.mjs";

const configText = readFileSync(resolve(import.meta.dirname, "lsp-live.toml"), "utf8");

test("the config has a floor, capabilities and an installer package for every server and nothing else", () => {
  const config = readConfig(configText);
  assert.deepEqual(Object.keys(config.floors).sort(), Object.keys(TARGETS).sort());
  assert.deepEqual(Object.keys(config.capabilities).sort(), Object.keys(TARGETS).sort());
  assert.deepEqual(Object.keys(config.install).sort(), Object.keys(TARGETS).sort());
  for (const name of Object.keys(TARGETS)) {
    assert.ok(config.capabilities[name].length > 0, `${name}: expected capabilities`);
    // 실행 파일 이름이 시험 쪽(crates/pw-lsp/src/live.rs 의 executable)과 같다 — 설치 결과의 그 이름을 쓴다.
    assert.equal(config.install[name].bin, TARGETS[name].exe, name);
  }
  // 하한(15-m4-plan.md M4-18): ruff 는 3, 나머지는 10 이상.
  for (const [name, floor] of Object.entries(config.floors))
    assert.ok(floor >= (name === "ruff" ? 3 : 10), `${name}: floor ${floor}`);
  assert.throws(
    () => readConfig("[floors]\nrust_analyzer = 1\n"),
    /has no \[capabilities\] rust_analyzer/,
  );
  assert.throws(
    () => readConfig(configText.replace(/^typescript_language_server = \d+$/m, "")),
    /has no \[floors\] typescript_language_server/,
  );
  assert.throws(
    () => readConfig(configText.replace(/^\[floors\]$/m, "[floors]\nmystery = 1")),
    /unknown server mystery/,
  );
  assert.throws(
    () => readConfig(configText.replace(/^package = "jdtls"$/m, "")),
    /has no \[install.jdtls\] package and bin/,
  );
});

test("the TOML subset reads tables, numbers, strings, arrays and comments", () => {
  const parsed = parseToml(
    '# top\n[a]\nn = 3 # three\ns = "x # not a comment"\nlist = ["p", "q"]\nempty = []\n[a.b]\nk-1 = "v"\n',
  );
  assert.deepEqual(parsed, {
    a: { n: 3, s: "x # not a comment", list: ["p", "q"], empty: [], b: { "k-1": "v" } },
  });
  assert.deepEqual(parseToml('[a]\nlist = [\n  "p", # first\n  "q",\n]\nn = 1\n'), {
    a: { list: ["p", "q"], n: 1 },
  });
  assert.throws(() => parseToml('[a]\nlist = [\n  "p",\n'), /not closed/);
  assert.throws(() => parseToml("[a]\nn = 1\nn = 2"), /twice/);
  assert.throws(() => parseToml("[a]\nn = true"), /unsupported value/);
  assert.throws(() => parseToml("[a]\nlist = [1]"), /must be strings/);
  assert.throws(() => parseToml("just words"), /expected/);
});

const listed = {
  "rust-suites": {
    "pw-lsp::live_lsp": {
      testcases: {
        live_lsp_rust_analyzer_initialize_and_shutdown: {
          ignored: false,
          "filter-match": { status: "matches" },
        },
      },
    },
    "pw-lsp": {
      testcases: {
        "live::tests::names_follow_the_filter_and_env_rules": {
          ignored: false,
          "filter-match": { status: "mismatch", reason: "expression" },
        },
      },
    },
  },
};

test("the filter only matches names that start with live_lsp_<server>_", () => {
  const expr = filterExpr("live_lsp_rust_analyzer");
  assert.equal(expr, "test(/(^|::)live_lsp_rust_analyzer_/)");
  const pattern = new RegExp(expr.slice("test(/".length, -"/)".length));
  assert.ok(pattern.test("live_lsp_rust_analyzer_initialize_and_shutdown"));
  assert.ok(pattern.test("navigation::tests::live_lsp_rust_analyzer_definition"));
  assert.ok(!pattern.test("tests::the_live_lsp_rust_analyzer_name"));
  assert.ok(!pattern.test("live_lsp_rust_analyzerx_y"));
  assert.deepEqual(selectedTests(listed), [
    "pw-lsp::live_lsp live_lsp_rust_analyzer_initialize_and_shutdown",
  ]);
});

test("a run below the floor, with no tests, failed or miscounted fails", () => {
  const selected = ["pw-lsp::live_lsp live_lsp_rust_analyzer_initialize_and_shutdown"];
  const base = { server: "rust_analyzer", selected, run: 1, exitCode: 0 };
  assert.equal(judge({ ...base, floor: 1 }).ok, true);
  // 하한을 실행 개수 + 1 로 올리면 실패한다.
  const above = judge({ ...base, floor: 2 });
  assert.equal(above.ok, false);
  assert.match(above.message, /below the floor/);
  // 필터가 0개를 고르면 하한이 0 이어도 실패한다.
  const none = judge({ ...base, selected: [], run: 0, floor: 0, exitCode: 4 });
  assert.equal(none.ok, false);
  assert.match(none.message, /selected no tests/);
  assert.match(judge({ ...base, floor: 1, exitCode: 100 }).message, /nextest failed/);
  assert.match(judge({ ...base, floor: 1, run: null }).message, /no Summary line/);
  assert.match(judge({ ...base, floor: 0, run: 2 }).message, /ran 2 but the filter selected 1/);
});

test("the capability check must be among the selected tests", () => {
  const required = capabilityTest("rust_analyzer");
  assert.equal(required, "live_lsp_rust_analyzer_initialize_and_shutdown");
  const with_ = [`pw-lsp::live_lsp ${required}`, "pw-lsp::live_lsp live_lsp_rust_analyzer_hover"];
  const base = { server: "rust_analyzer", run: 2, floor: 2, exitCode: 0, required };
  assert.equal(judge({ ...base, selected: with_ }).ok, true);
  // 하한은 넘지만 능력 판정 시험이 없다(지워졌거나 이름이 바뀜) — 실패.
  const without = [
    "pw-lsp::live_lsp live_lsp_rust_analyzer_hover",
    "pw-lsp::live_lsp live_lsp_rust_analyzer_definition",
  ];
  const missing = judge({ ...base, selected: without });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /capability check/);
  // 이름 조각 끝이 정확히 같아야 한다.
  const lookalike = [
    `pw-lsp::live_lsp ${required}_twice`,
    "pw-lsp::live_lsp live_lsp_rust_analyzer_hover",
  ];
  assert.equal(judge({ ...base, selected: lookalike }).ok, false);
});

test("run counts, exit codes and the installer call", () => {
  assert.equal(runCount("     Summary [   0.355s] 1 test run: 1 passed, 33 skipped"), 1);
  assert.equal(exitCode([{ ok: true, skipped: true }]), 3);
  assert.equal(exitCode([{ ok: true }, { ok: false }]), 1);
  assert.equal(filterName("kotlin_lsp"), "live_lsp_kotlin_lsp");
  assert.deepEqual(installArgs("jdtls", "/s"), [
    "run",
    "-q",
    "-p",
    "pw-tools",
    "--example",
    "tools_install",
    "--",
    "jdtls",
    // OS 의 구분자로 잇는다(Windows 는 `\\`).
    join("/s", "data"),
    join("/s", "state"),
  ]);
  const out = JSON.stringify({
    name: "kotlin-lsp",
    version: "kotlin-lsp/v263.7084.0",
    checksum: "pinned",
    bins: { "intellij-server": "/s/a/intellij-server", "kotlin-lsp": "/s/a/intellij-server" },
  });
  assert.equal(installedProgram(out, "kotlin-lsp").program, "/s/a/intellij-server");
  assert.throws(() => installedProgram(out, "jdtls"), /gave no jdtls/);
  assert.throws(
    () => installedProgram(JSON.stringify({ ...JSON.parse(out), checksum: "none" }), "kotlin-lsp"),
    /without a pinned hash/,
  );
  // 고정하지 않는 번들(결정 D86)은 `vendor`(배포처 체크섬)여야 하고, 「체크섬 없음」 · 다른 상태는 받기 실패다.
  const vendor = JSON.stringify({ ...JSON.parse(out), checksum: "vendor", registryVersion: "r9" });
  assert.equal(installedProgram(vendor, "kotlin-lsp", "vendor").registry, "r9");
  assert.throws(() => installedProgram(vendor, "kotlin-lsp"), /without a pinned hash/);
  assert.throws(
    () =>
      installedProgram(
        JSON.stringify({ ...JSON.parse(out), checksum: "none" }),
        "kotlin-lsp",
        "vendor",
      ),
    /checksum none, expected vendor/,
  );
});

// 받기 실패와 시험 실패를 나눈다(결정 D86 — kotlin-lsp 는 시험 시점의 최신을 받는다).
test("a failed download is reported apart from a failed test", () => {
  const download = failure(
    "kotlin_lsp",
    new InstallFailed("tools_install kotlin-lsp failed (exit 1)"),
  );
  assert.equal(download.ok, false);
  assert.equal(download.stage, "install");
  assert.match(download.message, /download\/install failed — the tests did not run/);
  const other = failure("kotlin_lsp", new Error("cargo nextest list failed"));
  assert.equal(other.stage, undefined);
  assert.doesNotMatch(other.message, /download/);
  assert.equal(exitCode([download]), 1);
});

// crates/pw-lsp/tests 의 live 시험 함수 이름(`fn live_lsp_…`). 표지(cfg)와 무관하게 글에서 센다 — 실 서버 없이 표와 시험이 맞는지 본다.
function definedLiveTests() {
  const dir = resolve(import.meta.dirname, "..", "crates", "pw-lsp", "tests");
  const names = new Set();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".rs")))
    for (const m of readFileSync(join(dir, file), "utf8").matchAll(/\bfn\s+(live_lsp_\w+)\s*\(/g))
      names.add(m[1]);
  return names;
}

test("every capability names a live test that exists, and the floor is the number of live tests", () => {
  const config = readConfig(configText);
  const defined = definedLiveTests();
  for (const name of Object.keys(TARGETS)) {
    const { tests, gaps } = capabilityTests(config, name);
    for (const t of tests) assert.ok(defined.has(t), `${name}: ${t} is not a live test`);
    // 드러내 적은 빈 칸은 지금 셋뿐이다(M4-18 이 표를 만들 때 이미 비어 있던 칸) — 늘리려면 이 단언을 함께 고친다.
    const knownGaps = {
      rust_analyzer: ["implementationProvider", "codeActionProvider"],
      typescript_language_server: ["implementationProvider"],
    };
    assert.deepEqual(gaps, knownGaps[name] ?? [], name);
    const count = [...defined].filter((t) => t.startsWith(`${filterName(name)}_`)).length;
    assert.equal(config.floors[name], count, `${name}: floor vs live tests in crates/pw-lsp/tests`);
  }
});

test("a capability with no test name, a stray name or a missing capability test fails", () => {
  assert.throws(
    () => readConfig(configText.replace(/^renameProvider = "rename"$/m, "")),
    /no live test named for renameProvider of basedpyright/,
  );
  assert.throws(
    () =>
      readConfig(
        configText.replace(
          /^\[capability_tests\.rust_analyzer\]$/m,
          '[capability_tests.rust_analyzer]\ncallHierarchyProvider = "calls"',
        ),
      ),
    /names callHierarchyProvider, which is not in \[capabilities\] rust_analyzer/,
  );
  assert.throws(
    () => readConfig(`${configText}\n[capability_tests.mystery]\nhoverProvider = "hover"\n`),
    /unknown server mystery in \[capability_tests\]/,
  );

  const perCapability = { tests: ["live_lsp_ruff_format", "live_lsp_ruff_code_action"], gaps: [] };
  const selected = [
    "pw-lsp::live_matrix live_lsp_ruff_initialize_and_shutdown",
    "pw-lsp::live_matrix live_lsp_ruff_format",
    "pw-lsp::live_matrix live_lsp_ruff_diagnostics",
  ];
  const base = { server: "ruff", selected, run: 3, floor: 3, exitCode: 0 };
  const required = capabilityTest("ruff");
  const missing = judge({ ...base, required, perCapability });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /capability tests live_lsp_ruff_code_action are not among/);
  const all = judge({
    ...base,
    selected: [...selected, "pw-lsp::live_matrix live_lsp_ruff_code_action"],
    run: 4,
    required,
    perCapability: { ...perCapability, gaps: ["implementationProvider"] },
  });
  assert.equal(all.ok, true, all.message);
  assert.match(all.message, /no live test yet for implementationProvider/);
});

const REGISTRY = "https://github.com/mason-org/mason-registry/releases/download";
const TAG = "2026-12-01-odd-name";

/** 가짜 GitHub. 「압축」 은 풀면 그대로인 바이트다. */
function mason({ tag = TAG, bytes = "[]", sums = bytes } = {}) {
  const hash = createHash("sha256").update(sums).digest("hex");
  const asked = [];
  const answers = {
    "https://api.github.com/repos/mason-org/mason-registry/releases/latest": JSON.stringify({
      tag_name: tag,
    }),
    [`${REGISTRY}/${tag}/checksums.txt`]: `${hash}  registry.json\n${hash}  registry.json.zip\n`,
    [`${REGISTRY}/${tag}/registry.json.zip`]: bytes,
  };
  const get = async (url, { headers }) => {
    asked.push([new URL(url).host, headers.authorization]);
    return url in answers ? new Response(answers[url]) : new Response("", { status: 404 });
  };
  return { asked, hash, options: { token: "t", get, unzip: copyFileSync, now: 7 } };
}

async function inCache(body) {
  const cache = mkdtempSync(join(tmpdir(), "lsp-live-"));
  try {
    await body(cache);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

test("the latest registry is put where the installer looks, and only the API gets the token", () =>
  inCache(async (cache) => {
    const { asked, hash, options } = mason();
    assert.equal(await primeRegistry(cache, options), TAG);
    const read = (...path) => JSON.parse(readFileSync(join(cache, ...path), "utf8"));
    assert.deepEqual(read("latest.json"), { checkedAtMs: 7, version: TAG });
    assert.deepEqual(read(TAG, "meta.json"), {
      version: TAG,
      fetchedAtMs: 7,
      zipSha256: hash,
      jsonSha256: hash,
    });
    assert.deepEqual(readdirSync(join(cache, TAG)).toSorted(), ["meta.json", "registry.json"]);
    assert.deepEqual(readdirSync(cache).toSorted(), [TAG, "latest.json"]);
    assert.deepEqual(asked, [
      ["api.github.com", "Bearer t"],
      ["github.com", undefined],
      ["github.com", undefined],
    ]);
  }));

test("a registry with a wrong checksum or an odd tag never reaches the cache", () =>
  inCache(async (cache) => {
    await assert.rejects(primeRegistry(cache, mason({ sums: "{}" }).options), /checksum/);
    await assert.rejects(primeRegistry(cache, mason({ tag: "../../x" }).options), /odd tag/);
    assert.equal(existsSync(join(cache, "latest.json")), false);
    assert.deepEqual(readdirSync(cache), []);
  }));
