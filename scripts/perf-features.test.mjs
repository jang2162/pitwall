import assert from "node:assert/strict";
import { test } from "node:test";

import { allFeaturesIn, featureProblems, miseTask, textProblems } from "./perf-features.mjs";

/** 지금 꼴의 메타데이터(필요한 칸만). `edit` 로 한 곳을 바꾼다. */
function metadata(edit = () => {}) {
  const m = {
    packages: [
      {
        name: "pitwall-desktop",
        features: {
          default: [],
          "perf-fake-db": ["pw-db-driver/test-support"],
          "perf-remote": ["dep:pw-release", "pw-release/perf-dev-dist"],
          "pw-release": ["dep:pw-release"],
        },
        dependencies: [{ name: "pw-release", features: [] }],
      },
      { name: "pw-release", features: { "perf-dev-dist": [] }, dependencies: [] },
      {
        name: "pitwall-relay",
        features: {},
        dependencies: [{ name: "pw-release", features: [] }],
      },
    ],
  };
  edit(m);
  return m;
}

const pkg = (m, name) => m.packages.find((p) => p.name === name);

test("the workspace as it is has no problem", () => {
  assert.deepEqual(featureProblems(metadata()), []);
});

test("a default that turns the perf feature on fails, also through another feature", () => {
  const direct = featureProblems(
    metadata((m) => (pkg(m, "pitwall-desktop").features.default = ["perf-remote"])),
  );
  assert.ok(direct.includes("pitwall-desktop: the default features turn on perf-remote"), direct);
  const through = featureProblems(
    metadata((m) => {
      const f = pkg(m, "pitwall-desktop").features;
      f.default = ["extra"];
      f.extra = ["perf-remote"];
    }),
  );
  assert.ok(
    through.some((p) => /default features turn on perf-remote/.test(p)),
    through,
  );
  assert.ok(through.some((p) => /feature extra turns on pitwall-desktop\/perf-remote/.test(p)));
  assert.match(
    featureProblems(
      metadata((m) => (pkg(m, "pw-release").features.default = ["perf-dev-dist"])),
    )[0],
    /pw-release: the default features turn on perf-dev-dist/,
  );
});

test("only the desktop perf-remote feature may turn on the dev dist", () => {
  const other = featureProblems(
    metadata((m) =>
      pkg(m, "pitwall-desktop").features["perf-fake-db"].push("pw-release?/perf-dev-dist"),
    ),
  );
  assert.deepEqual(other, [
    "pitwall-desktop: feature perf-fake-db turns on pw-release/perf-dev-dist",
  ]);
  const relay = featureProblems(
    metadata((m) => (pkg(m, "pitwall-relay").features.x = ["pw-release/perf-dev-dist"])),
  );
  assert.deepEqual(relay, ["pitwall-relay: feature x turns on pw-release/perf-dev-dist"]);
});

test("a dependency declaration that turns the feature on fails", () => {
  const p = featureProblems(
    metadata((m) => (pkg(m, "pitwall-relay").dependencies[0].features = ["perf-dev-dist"])),
  );
  assert.deepEqual(p, ["pitwall-relay: its dependency on pw-release turns on perf-dev-dist"]);
});

test("a missing feature is a problem (the guard would watch nothing)", () => {
  const p = featureProblems(
    metadata((m) => delete pkg(m, "pitwall-desktop").features["perf-remote"]),
  );
  assert.ok(p.includes("pitwall-desktop has no feature perf-remote"), p);
});

test("release build files must not name the perf features", () => {
  const files = {
    ".github/workflows/release.yml": "cargo build --features perf-remote",
    "mise.toml": "run = 'node scripts/perf-features.mjs'",
    "apps/desktop/src-tauri/tauri.release.conf.json": '{"build":{"features":["perf-dev-dist"]}}',
  };
  assert.deepEqual(
    textProblems((f) => files[f]),
    [
      ".github/workflows/release.yml names perf-remote",
      "apps/desktop/src-tauri/tauri.release.conf.json names perf-dev-dist",
    ],
  );
});

test("the perf feature names are caught in every mixed spelling of --features and -F", () => {
  for (const line of [
    'cargo build --features "wasm,perf-remote"',
    "cargo build --features=wasm perf-remote",
    "cargo build --features wasm,pitwall-desktop/perf-remote",
    "cargo build -F perf-dev-dist",
    "cargo build -Fpw-release/perf-dev-dist",
    "tauri build -- -F wasm,perf-remote",
  ])
    assert.equal(
      textProblems((f) => (f === "scripts/relay-build.mjs" ? line : undefined)).length,
      1,
      line,
    );
});

test("--all-features in a release build file is a problem; in mise.toml only inside a release task", () => {
  for (const line of [
    'tauri build "${args[@]}" -- --all-features',
    "run: cargo build --release --all-features",
    '["cargo", "rustc", "--all-features", "--profile", "relay"]',
    "cargo build --all-features=",
  ])
    assert.ok(allFeaturesIn(line), line);
  for (const line of [
    "# the tests use --all-features",
    "  // --all-features here",
    "--all-features-x",
    "x--all-features",
  ])
    assert.ok(!allFeaturesIn(line), line);
  assert.deepEqual(
    textProblems((f) =>
      f === ".github/workflows/release.yml"
        ? 'run: pnpm tauri build "${args[@]}" -- --all-features'
        : undefined,
    ),
    [".github/workflows/release.yml builds with --all-features"],
  );
  const mise = [
    "[tasks.test-rust]",
    'run = ["cargo nextest run --workspace --all-features --no-tests=fail"]',
    "",
    "[tasks.lint]",
    'run = ["cargo clippy --workspace --all-targets --all-features -- -D warnings"]',
    "",
    "[tasks.test-release]",
    'run = "cargo nextest run --release -p pw-release --all-features"',
    "",
    "[tasks.perf]",
    "# perf builds the default bundle (never --all-features)",
    'run = ["pnpm --filter @pitwall/desktop tauri build --bundles app"]',
  ].join("\n");
  assert.equal(miseTask(mise, "lint").split("\n").length, 3);
  assert.deepEqual(
    textProblems((f) => (f === "mise.toml" ? mise : undefined)),
    ["mise.toml task test-release builds with --all-features"],
  );
});
