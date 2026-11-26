import assert from "node:assert/strict";
import { test } from "node:test";

import { featureProblems, textProblems } from "./perf-features.mjs";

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
