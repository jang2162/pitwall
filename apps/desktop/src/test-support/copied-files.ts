// 파일의 복사(src/files/copy-files.ts)가 Rust 에 넘긴 것을 받는다. 시험에는 Tauri 가 없어 실제 클립보드에 닿지 않는다.

import type { CopiedFile } from "../files/copy-files";

type Invoke = (command: string, args: unknown) => Promise<unknown>;

/** `copied` 는 복사마다 넘긴 파일들. `answers` 는 다른 명령의 답이다. */
export function captureCopies(answers: Record<string, unknown> = {}) {
  const copied: CopiedFile[][] = [];
  const invoke: Invoke = async (command, args) => {
    if (command === "copy_files") {
      copied.push((args as { files: CopiedFile[] }).files);
      return 0;
    }
    if (command in answers) return answers[command];
    throw new Error(`unexpected ${command}`);
  };
  const page = globalThis as { __TAURI_INTERNALS__?: { invoke: Invoke } };
  page.__TAURI_INTERNALS__ = { invoke };
  return { copied, restore: () => delete page.__TAURI_INTERNALS__ };
}
