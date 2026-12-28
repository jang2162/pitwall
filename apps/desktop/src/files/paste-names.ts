// 파일이 든 클립보드를 글로 붙일 때의 이름. WebKit 은 그런 클립보드의 글을 `paste` 이벤트에 주지 않아, 그 이벤트를 직접 받는 에디터(CodeMirror)와
// 터미널(xterm)에는 아무것도 붙지 않는다. 우리가 넣은 것이면(src-tauri/src/file_copy.rs `copied_names`) 이름을 담은 `paste` 를 다시 보낸다.
// 보통의 입력 칸은 브라우저가 이름을 붙이므로 손대지 않는다.

import { invoke } from "@tauri-apps/api/core";

import { listenEverywhere } from "../window/app-windows";

const copiedNames = () => invoke<string | null>("copied_names").catch(() => null);

export function installPasteNames(): () => void {
  return listenEverywhere(
    "paste",
    (e) => {
      const target = e.target as Element | null;
      const data = e.clipboardData;
      if (!data?.types.includes("Files") || data.getData("text/plain") !== "") return;
      if (!target?.closest?.(".cm-editor, .xterm")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void copiedNames().then((names) => {
        if (!names || !target.isConnected) return;
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", names);
        target.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      });
    },
    true,
  );
}

/** 클립보드의 글. 파일이 들었으면 그 이름이다. */
export async function readClipboardText(): Promise<string> {
  const text = await navigator.clipboard.readText().catch((e: unknown) => e);
  if (typeof text === "string" && text !== "") return text;
  const names = await copiedNames();
  if (names) return names;
  if (typeof text === "string") return text;
  throw text;
}
