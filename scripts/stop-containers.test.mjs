// scripts/stop-containers.mjs 가 이 워크트리의 컨테이너만 고르는지 도커 없이 본다.
// 실행: node --test scripts/stop-containers.test.mjs   (`mise run test` 에 든다)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { tlsName } from "./db-live.mjs";
import { containerName } from "./relay-live.mjs";
import { ownContainers } from "./stop-containers.mjs";

test("only the containers of this worktree are stopped", () => {
  const own = [tlsName("/w/a/", 1, "pg"), tlsName("/w/a/", 2, "ssh"), containerName("/w/a/", 3)];
  const others = [tlsName("/w/b/", 1, "pg"), containerName("/w/b/", 3), "pw-pg", "postgres", ""];
  assert.deepEqual(ownContainers([...others, ...own], "/w/a/"), own);
});

test("the measurement containers are named the same way", () => {
  const source = readFileSync(join(import.meta.dirname, "perf-m3.mjs"), "utf8");
  assert.ok(source.includes("`pitwall-perf-${tag}-pg`"));
  const tag = /^pitwall-tls-([0-9a-f]{8})-/.exec(tlsName("/w/a/", 1, "pg"))[1];
  assert.deepEqual(ownContainers([`pitwall-perf-${tag}-pg`], "/w/a/"), [`pitwall-perf-${tag}-pg`]);
});
