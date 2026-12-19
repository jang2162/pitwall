// Rust 판이 `mise.toml` 과 `rust-toolchain.toml` 에서 같은지 본다. rustup 이 컴포넌트 · 타깃을 읽어야 해 파일 둘을 함께 둔다 —
// 한쪽만 올리면 사람과 CI 의 rustfmt · clippy 판이 갈린다.
// 실행: node --test scripts/rust-version.test.mjs   (`mise run test` 에 든다)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");

function version(file, pattern) {
  const match = pattern.exec(readFileSync(join(root, file), "utf8"));
  assert.ok(match, `${file}: no Rust version`);
  return match[1];
}

test("mise.toml and rust-toolchain.toml pin the same Rust", () => {
  assert.equal(
    version("mise.toml", /^rust = "([^"]+)"$/m),
    version("rust-toolchain.toml", /^channel = "([^"]+)"$/m),
  );
});
