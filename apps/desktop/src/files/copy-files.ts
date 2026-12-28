// 파일을 보이는 트리와 목록의 복사(`⌘C` — 10-ui.md 「파일 목록」). 클립보드에 이름을 글로 넣고, 이 컴퓨터의 디스크에 있는 것은 파일로도 넣는다.
// 파일로 넣어도 되는지는 Rust 가 정한다(src-tauri/src/file_copy.rs).
//
// 목록은 포커스를 받는 요소에 `useCopySource` 로 제 고른 것을 단다. 액션(`files.copy`, file-copy.tsx)은 포커스가 있는 요소의 것을 쓴다. 찾기 칸은
// 그 요소의 밖이라 칸에 커서가 있으면 글의 복사가 그대로다.

import { invoke } from "@tauri-apps/api/core";
import { type RefObject, useEffect, useRef } from "react";

import { copyText } from "../git/files/copy-text";
import { focusedElement } from "../window/app-windows";

export interface CopiedFile {
  /** 파일 · 폴더의 이름. */
  readonly name: string;
  /** 이 컴퓨터의 절대 경로. 다른 머신의 것이면 없다. 디스크에 없는 경로는 Rust 가 거른다. */
  readonly path?: string | undefined;
  readonly worktree?: string | undefined;
}

export interface CopySource {
  /** 복사할 것이 있는가. 없으면 키를 가져가지 않는다. */
  any(): boolean;
  /** 고른 것. 화면의 차례다. */
  files(): readonly CopiedFile[] | Promise<readonly CopiedFile[]>;
}

const sources = new WeakMap<Element, RefObject<CopySource>>();

export function useCopySource(element: RefObject<Element | null>, source: CopySource) {
  const latest = useRef(source);
  latest.current = source;
  // 목록이 비었다가 생기면 요소가 바뀐다. 그릴 때마다 본다.
  useEffect(() => {
    if (element.current) sources.set(element.current, latest);
  });
}

/** `useCopySource` 와 같다. 요소를 포커스를 받을 때에야 아는 목록이 쓴다. */
export const setCopySource = (element: Element, source: RefObject<CopySource>) =>
  void sources.set(element, source);

/** 포커스가 있는 목록. */
export function focusedCopySource(): CopySource | undefined {
  const element = focusedElement();
  return element ? sources.get(element)?.current : undefined;
}

/** 고른 폴더에 든 것은 폴더와 함께 간다. 파일로 또 넣으면 붙인 곳에 둘이 생긴다. */
function withoutNested(files: readonly CopiedFile[]): CopiedFile[] {
  const paths = new Set(files.flatMap((f) => (f.path === undefined ? [] : [f.path])));
  return files.map((file) => {
    const path = file.path ?? "";
    for (let at = path.length - 1; at > 0; at--)
      if ((path[at] === "/" || path[at] === "\\") && paths.has(path.slice(0, at)))
        return { name: file.name };
    return file;
  });
}

/** 클립보드에 넣는다. 돌려주는 것은 따옴표로 감싼 이름 수와 보이지 않는 글자가 든 이름 수다(copy-text.ts). */
export async function copyFiles(
  files: readonly CopiedFile[],
): Promise<{ quoted: number; hidden: number }> {
  const { quoted, hidden } = copyText(files.map((f) => f.name));
  try {
    await invoke<number>("copy_files", {
      files: withoutNested(files).map((f) => ({ ...f, name: copyText([f.name]).text })),
    });
  } catch (e) {
    const message = (e as { message?: unknown } | null)?.message;
    throw e instanceof Error || typeof message !== "string" ? e : new Error(message);
  }
  return { quoted, hidden };
}
