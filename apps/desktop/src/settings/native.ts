// 설정 창이 네이티브(Tauri)에 맡기는 것: 클립보드 쓰기, Shell 명령 설치, 설정 파일을 단일 파일 창으로 열기(설정 창의
// 「파일로 열기」 — 16-m5-plan M5-15). 시험 · 브라우저에서는 이 인터페이스로 갈아 끼운다.

import type { ConfigScope } from "@pitwall/rpc-client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { tauriKeymapNative } from "../keymap/native";

export interface SettingsNative {
  /** 클립보드에 글자를 쓴다(src-tauri/src/clipboard.rs). */
  copyText(text: string): Promise<void>;
  /** 「Shell 명령 설치」(`cli.install` 과 같은 command). macOS 에만 있다. 결과는 네이티브 대화상자가 알리고, 취소 · 실패면 거부된다. */
  installShellCommand?(): Promise<void>;
  /**
   * 새 버전을 확인한다(명령 `check_for_updates`, src-tauri/src/update.rs). 메뉴의 「업데이트 확인…」 과 같은 길이라 결과도 같은
   * 네이티브 대화상자가 알린다. 확인과 이어지는 받기가 끝나야 풀린다. 시험 · 브라우저에는 없을 수 있다.
   */
  checkForUpdates?(): Promise<void>;
  /** 확인이 돌기 시작하고 끝날 때마다 부른다 — 메뉴나 시작할 때의 확인도. 해제 함수를 돌려준다. */
  onUpdateChecking?(listener: (checking: boolean) => void): () => void;
  /**
   * 설정 파일을 단일 파일 창으로 연다(명령 `open_file_window`, src-tauri/src/windows.rs). 경로는 Host 가 준 것만 넘긴다 — 화면이
   * 조립하지 않는다(「권한과 툴」 에서 고른 프로젝트의 설정 파일). 시험에서는 없을 수 있다.
   */
  openFile?(path: string): Promise<void>;
  /**
   * 설정 창 표 기반 화면의 「파일로 열기」(명령 `open_settings_file`, src-tauri/src/launch.rs — V1-21 리뷰). 경로가 아니라 자리를
   * 보내고, 열 파일은 Host 가 `config.set` 과 같은 자리 판정(저장소 안 링크는 거절)으로 정한다. 시험에서는 없을 수 있다.
   */
  openSettingsFile?(target: { scope: ConfigScope; projectId: string | null }): Promise<void>;
}

export const tauriSettingsNative: SettingsNative = {
  copyText: (text) => invoke<void>("write_clipboard", { text }),
  checkForUpdates: () => invoke<void>("check_for_updates"),
  onUpdateChecking: (listener) => {
    // Tauri 밖(브라우저 · 시험)에서는 창을 얻는 것부터 던진다. 단추가 잠기지 않을 뿐 설정은 그려져야 한다.
    const listening = (async () =>
      getCurrentWebviewWindow().listen<boolean>("update://checking", (event) =>
        listener(event.payload),
      ))();
    listening.catch((e: unknown) => console.warn("[settings] update checks not heard", e));
    return () => void listening.then((off) => off()).catch(() => {});
  },
  openFile: (path) => invoke<void>("open_file_window", { path, line: null, col: null }),
  openSettingsFile: ({ scope, projectId }) =>
    invoke<void>("open_settings_file", { scope, projectId }),
  ...(tauriKeymapNative.installShellCommand && {
    installShellCommand: tauriKeymapNative.installShellCommand,
  }),
};
