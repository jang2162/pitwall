// 이 워크트리가 띄운 시험 컨테이너를 끈다. 워크트리를 지우기 전에 `orca.yaml` 의 `scripts.archive` 가 부른다.
//
//   node scripts/stop-containers.mjs
//
// 시험 스크립트(db-live · relay-live · perf-m3 · perf-m7)는 끝날 때 자기 컨테이너를 스스로 끈다. 이것은 강제로 죽어 남은 것을 위한
// 것이다 — 이름에 든 것은 워크트리 경로의 해시라, 워크트리를 지운 뒤에는 어느 것인지 알 수 없다. 다른 워크트리의 컨테이너는 이름이
// 달라 건드리지 않는다. 도커가 없거나 떠 있지 않으면 할 것이 없는 것으로 본다 — 실패하면 워크트리를 지우는 일이 멈춘다.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** 컨테이너 이름 가운데 `rootPath` 워크트리의 것만. */
export function ownContainers(names, rootPath) {
  const worktree = createHash("sha256").update(rootPath).digest("hex").slice(0, 8);
  const own = new RegExp(`^pitwall-(tls|relay-live|perf)-${worktree}-`);
  return names.filter((name) => own.test(name));
}

function main() {
  const listed = spawnSync("docker", ["ps", "-a", "--format", "{{.Names}}"], { encoding: "utf8" });
  if (listed.error || listed.status !== 0) {
    console.log("stop-containers: docker is not available — nothing to stop");
    return 0;
  }
  const names = ownContainers(listed.stdout.split("\n"), root);
  if (names.length === 0) {
    console.log("stop-containers: no containers of this worktree");
    return 0;
  }
  console.log(`stop-containers: removing ${names.join(", ")}`);
  return spawnSync("docker", ["rm", "-f", ...names], { stdio: "inherit" }).status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
