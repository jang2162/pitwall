// 키맵이 네이티브(Tauri)와 주고받는 것: 메뉴 accelerator 동기화, 메뉴에서 고른 액션, 설정 창 열기, Shell 명령 설치, 창 닫기와
// 그 확인.
// 시험 · 브라우저에서는 Tauri 가 없으므로 이 인터페이스로 갈아 끼운다.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { type BeforeAsk, tauriTabsNative } from "../tabs/native";
import { currentWindow, isOwnWindow } from "../window/app-windows";
import type { WindowKind } from "../window-kind";

/** src-tauri/src/menu.rs 의 `MENU_ACTION_EVENT`. 메뉴 항목을 고르면 포커스된 창에 액션 id 를 보낸다. */
export const MENU_ACTION_EVENT = "keymap://run-action";

export interface KeymapNative {
  /** 액션 id → accelerator(없으면 `null`). 메뉴에 없는 액션은 네이티브가 무시한다. */
  syncMenu(accelerators: Record<string, string | null>): Promise<void>;
  /** 네이티브 메뉴에서 고른 액션. 해제 함수를 돌려준다. */
  onMenuAction(listener: (action: string) => void): () => void;
  openSettings(): Promise<void>;
  /**
   * 다음 · 이전 프로젝트 탭(`tabs.next` · `tabs.previous`)의 단축키. 메뉴 항목과 같은 길(src-tauri/src/menu.rs `menu_step_tab`)이라, 탭이
   * 바뀌기 전에 이 페이지로 온 둘째 눌림도 한 칸을 더 간다. 없으면 레지스트리의 액션이 돈다.
   */
  stepTab?(forward: boolean): Promise<void>;
  /** 이 탭(설정 · 단일 파일 창이면 그 창)을 닫는다(`window.close`). 닫기 단추와 같은 확인을 지난다. */
  closeWindow(): Promise<void>;
  /**
   * 이 탭 · 창이 닫히려 할 때(닫기 버튼 · `closeWindow` · 앱 종료 · 업데이트 뒤 다시 시작) `shouldClose` 를 묻고 `false` 면 닫지 않는다
   * (미저장 확인, M1-13). 받은 `beforeAsk` 는 사람에게 묻기 바로 앞에 부른다 — 물을 것이 없으면 부르지 않는다. 닫지 않으면 네이티브에
   * 알린다 — 업데이트 뒤 다시 시작하던 중이면 거둔다(src-tauri/src/update.rs).
   * 해제 함수를 돌려준다. 없으면(시험) 묻지 않는다.
   */
  guardClose?(shouldClose: (beforeAsk?: BeforeAsk) => Promise<boolean>): () => void;
  /**
   * 그 프로젝트의 탭을 열거나, 이미 열려 있으면 그 탭을 보인다(프로젝트 스위처 ⌘⇧P). 새 탭 화면과 같은 명령
   * `open_project_window`(src/welcome/native.ts 머리 주석)다. 없으면(시험) 프로젝트 탭이 없다.
   */
  openProjectWindow?(projectId: string): Promise<void>;
  /**
   * 새 탭 화면을 열어 시작 화면의 액션을 맡긴다(프로젝트 목록 팝업). `folder` 는 네이티브 대화상자로 폴더를 먼저 고르고, 취소하면 아무
   * 일도 없다(src-tauri/src/launch.rs `start_project`).
   */
  startProject?(kind: "new" | "folder"): Promise<void>;
  /**
   * 묶음 창의 [다시 열기](src/layout/bundle-change.tsx — 19-v1-plan V1-06). 창 상태를 그 id 의 자리에 적고, 같은 창 id 면
   * `"reload"`(웹뷰가 페이지를 다시 읽는다), 아니면 그 창을 열고 이 창을 없앤다(`"moved"`). 미저장 확인은 부르기 전에 한다.
   */
  reopenProjectWindow?(projectId: string, state: unknown): Promise<"reload" | "moved">;
  /** 이 프로젝트 탭의 이름(묶음 이름이 바뀌면 따라간다, src/layout/project-toolbar.tsx `TitleName`). OS 창 제목은 Rust 가 보이는 탭의 것만 쓴다. 없으면(시험) 바꾸지 않는다. */
  setWindowTitle?(title: string): Promise<void>;
  /** 「Shell 명령 설치」(F2-1). macOS 에만 있다. 결과는 네이티브 대화상자가 알린다(src-tauri/src/shell_command.rs). */
  installShellCommand?(): Promise<void>;
}

/** 웹뷰 하나가 창 하나인 창(설정 · 단일 파일)의 것. 탭은 {@link tabKeymapNative}. */
export const tauriKeymapNative: KeymapNative = {
  syncMenu: (accelerators) => invoke("keymap_sync_menu", { accelerators }),
  onMenuAction(listener) {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // 이 창을 대상으로 보낸 것만 받는다 — 전역 listen 은 다른 창으로 간 것도 받는다.
    getCurrentWebviewWindow()
      .listen<string>(MENU_ACTION_EVENT, (e) => listener(e.payload))
      .then((off) => (disposed ? off() : (unlisten = off)))
      .catch((e: unknown) => console.warn("[keymap] menu listen failed", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
  openSettings: () => invoke("open_settings_window"),
  openProjectWindow: (projectId) => invoke("open_project_window", { projectId }),
  startProject: (kind) => invoke("start_project", { kind }),
  reopenProjectWindow: (projectId, state) => invoke("reopen_project_window", { projectId, state }),
  closeWindow: () => getCurrentWebviewWindow().close(),
  guardClose(shouldClose) {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // 듣는 동안 Tauri 는 이 창의 닫기를 웹뷰에 맡긴다. 막지 않으면 핸들러가 끝난 뒤 창을 없앤다(destroy).
    getCurrentWebviewWindow()
      .onCloseRequested(async (event) => {
        if (await shouldClose()) return;
        event.preventDefault();
        invoke("window_close_cancelled").catch((e: unknown) =>
          console.warn("[window] could not report a cancelled close", e),
        );
      })
      .then((off) => (disposed ? off() : (unlisten = off)))
      .catch((e: unknown) => console.warn("[window] close guard failed", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
  ...(/Mac/.test(navigator.userAgent) && {
    installShellCommand: () => invoke<void>("install_shell_command"),
  }),
};

/**
 * 탭 웹뷰(프로젝트 · 새 탭 화면)의 것. 탭에서는 `getCurrentWebviewWindow()` 의 창 명령이 창을 찾지 못하고(label 이 창이 아니라 웹뷰의
 * 것이다) `onCloseRequested` 는 오지 않는다 — 창 일은 탭 명령으로 한다(20-project-tabs.md 「바꿀 자리」).
 */
export const tabKeymapNative: KeymapNative = {
  ...tauriKeymapNative,
  stepTab: (forward) => invoke("menu_step_tab", { forward }),
  setWindowTitle: (title) => tauriTabsNative.setTitle(title),
  closeWindow: () => tauriTabsNative.close([tauriTabsNative.self()]),
  guardClose: (shouldClose) =>
    // 숨은 탭의 다이얼로그는 아무도 보지 못한다 — 묻기 앞에 이 탭을 보인다. 사람이 이 탭의 새 창에 있으면 다이얼로그는 거기 뜬다.
    tauriTabsNative.guardClose(() =>
      shouldClose(async () => {
        const current = currentWindow();
        if (isOwnWindow(current) && current.document.hasFocus()) return;
        await tauriTabsNative.show(tauriTabsNative.self());
      }),
    ),
};

export function keymapNativeFor(kind: WindowKind): KeymapNative {
  return kind === "project" || kind === "welcome" ? tabKeymapNative : tauriKeymapNative;
}
