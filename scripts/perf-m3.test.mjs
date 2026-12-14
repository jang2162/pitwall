// scripts/perf-m3.mjs 의 판정 · 픽스처 · 단계 — 도커 · 앱 없이 돈다.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FAKE_FEATURE,
  FAKE_MARK,
  PG_ROWS,
  PG_STREAM_BURST,
  PG_STREAM_PAUSE_MS,
  bundleProblem,
  contains,
  defaultFeatureProblem,
  measurements,
  maxLoadArg,
  parseLoad,
  pgSeed,
  redisSeed,
  reportCopies,
} from "./perf-m3.mjs";

test("the load average is read from sysctl", () => {
  assert.deepEqual(parseLoad("{ 2.75 3.69 2.33 }\n"), [2.75, 3.69, 2.33]);
  assert.throws(() => parseLoad("nope"), /cannot read the load average/);
});

test("--max-load is a positive number or absent (perf-m2 · perf-m3 · perf-m4)", () => {
  assert.equal(maxLoadArg(["--short"]), undefined);
  assert.equal(maxLoadArg(["--short", "--max-load", "4.5"]), 4.5);
  for (const bad of [
    ["--max-load"],
    ["--max-load", "0"],
    ["--max-load", "-1"],
    ["--max-load", "x"],
  ])
    assert.throws(() => maxLoadArg(bad), /--max-load needs a positive number/, bad.join(" "));
});

test("the default bundle must not carry the fake driver and the fake one must", () => {
  const plain = Buffer.from("\0pitwall\0postgres\0");
  const fake = Buffer.concat([plain, Buffer.from(FAKE_MARK)]);
  assert.equal(contains(fake, FAKE_MARK), true);
  assert.equal(contains(plain, FAKE_MARK), false);
  assert.equal(bundleProblem(plain, fake), undefined);
  assert.match(bundleProblem(fake, fake), /must not ship/);
  assert.match(
    bundleProblem(plain, plain),
    new RegExp(`${FAKE_FEATURE} bundle has no fake driver`),
  );
});

test("each measurement runs on the bundle it is about", () => {
  const steps = measurements({ pg: "127.0.0.1:1", redis: "127.0.0.1:2", short: false });
  const by = Object.fromEntries(steps.map((s) => [s.kind, s.args]));
  assert.deepEqual(Object.keys(by), ["empty-default", "empty-fake", "db-idle", "db-fake", "db-pg"]);
  const app = (args) => args[args.indexOf("--app") + 1];
  assert.match(app(by["empty-default"]), /perf-m3\/default\//);
  assert.match(app(by["empty-fake"]), /perf-m3\/fake\//);
  // 출시와 같은 번들로: 유휴(DB 연결) · 실 PG 그리드. 가짜 번들로: 가짜 postgres + Redis.
  assert.match(app(by["db-idle"]), /default/);
  assert.match(app(by["db-pg"]), /default/);
  assert.match(app(by["db-fake"]), /fake/);
  assert.ok(by["db-fake"].includes("--fake-db"));
  assert.ok(!by["db-pg"].includes("--fake-db"));
  assert.deepEqual(
    by["db-idle"].slice(by["db-idle"].indexOf("--pg"), by["db-idle"].indexOf("--pg") + 2),
    ["--pg", "127.0.0.1:1/perf"],
  );
  const short = measurements({ pg: "a:1", redis: "b:2", short: true });
  for (const s of short) assert.deepEqual(s.args.slice(-4), ["--runs", "1", "--warmup", "0"]);
  const only = measurements({
    pg: "a:1",
    redis: "b:2",
    short: false,
    only: ["db-pg", "empty-fake"],
  });
  assert.deepEqual(
    only.map((s) => s.kind),
    ["empty-fake", "db-pg"],
  );
  assert.throws(
    () => measurements({ pg: "a:1", redis: "b:2", short: false, only: ["db"] }),
    /unknown step db/,
  );
});

test("the Redis seed is RESP MSET of k:<i> = <i>", () => {
  const seed = redisSeed(3, 2);
  assert.equal(
    seed,
    "*5\r\n$4\r\nMSET\r\n$3\r\nk:0\r\n$1\r\n0\r\n$3\r\nk:1\r\n$1\r\n1\r\n" +
      "*3\r\n$4\r\nMSET\r\n$3\r\nk:2\r\n$1\r\n2\r\n",
  );
});

test("the PG seed makes rows shaped like the fake driver's", () => {
  const sql = pgSeed(10);
  assert.match(sql, /generate_series\(0, 9\)/);
  assert.match(sql, /'r' \|\| i \|\| 'c1' AS c1/);
  assert.match(sql, /'r' \|\| i \|\| 'c9' AS c9/);
  assert.doesNotMatch(sql, /c10/);
  assert.match(sql, /CREATE VIEW perf_stream/);
});

test("the PG stream view pauses between bursts so a local stream lasts seconds", () => {
  const view = pgSeed(10)
    .split(";\n")
    .find((s) => s.startsWith("CREATE VIEW perf_stream"));
  assert.ok(view, "no perf_stream view");
  // Same columns and values (pg_sleep()::text is ''), same order; c1 still reads `r<i>c1`.
  assert.equal(
    view,
    `CREATE VIEW perf_stream AS SELECT id, c1 || CASE WHEN id > 0 AND id % ${PG_STREAM_BURST} = 0 ` +
      `THEN pg_sleep(${PG_STREAM_PAUSE_MS / 1000})::text ELSE '' END AS c1, ` +
      "c2, c3, c4, c5, c6, c7, c8, c9 FROM perf_rows ORDER BY id",
  );
  // Without pauses a local PG sent 100k rows in 0.35 s (17 scrolled frames — no verdict).
  const pauses = Math.ceil(PG_ROWS / PG_STREAM_BURST) - 1;
  assert.ok(pauses * PG_STREAM_PAUSE_MS >= 2_000, `${pauses} × ${PG_STREAM_PAUSE_MS} ms`);
  assert.match(pgSeed(10, 4, 20), /id % 4 = 0 THEN pg_sleep\(0\.02\)/);
});

test("nothing tracked is written while measuring; reports are copied at the end", () => {
  const pairs = reportCopies({
    date: "2026-11-01",
    stamp: "120000",
    suffix: "",
    kinds: ["db-fake", "db-pg"],
  });
  assert.equal(pairs.length, 1 + 2 * 2);
  for (const [src, dst] of pairs) {
    assert.ok(src.startsWith("target/perf/"), src);
    assert.ok(dst.startsWith("docs/superpowers/reports/2026-11-01-m3-perf-"), dst);
  }
  assert.deepEqual(pairs[0], [
    "target/perf/m3-conditions-2026-11-01-120000.json",
    "docs/superpowers/reports/2026-11-01-m3-perf-conditions-120000.json",
  ]);
  assert.ok(pairs.some(([src]) => src === "target/perf/m3-db-pg-2026-11-01-120000/summary.md"));
  const short = reportCopies({ date: "d", stamp: "s", suffix: "-short", kinds: ["db-pg"] });
  assert.equal(short[2][1], "docs/superpowers/reports/d-m3-perf-db-pg-short-s.summary.md");
});

test("the desktop crate's default features must not reach the fake driver", () => {
  const meta = (features) => ({ packages: [{ name: "pitwall-desktop", features }] });
  const fake = { [FAKE_FEATURE]: ["pw-db-driver/test-support", "dep:pw-db-types"] };
  assert.equal(defaultFeatureProblem(meta(fake)), null);
  assert.equal(defaultFeatureProblem(meta({ ...fake, default: ["other"], other: [] })), null);
  assert.match(defaultFeatureProblem(meta({ ...fake, default: [FAKE_FEATURE] })), /perf-fake-db/);
  assert.match(
    defaultFeatureProblem(meta({ ...fake, default: ["bench"], bench: [FAKE_FEATURE] })),
    /perf-fake-db/,
  );
  assert.match(defaultFeatureProblem({ packages: [] }), /not in cargo metadata/);
});
