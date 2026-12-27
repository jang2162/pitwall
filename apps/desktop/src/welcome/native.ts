// 새 탭 화면이 네이티브(Tauri)와 주고받는 것을 한 곳에 모은다. 시험 · 브라우저에서는 이 인터페이스로 갈아 끼운다.
//
// 프로젝트를 고르면 이 탭의 자리를 그 프로젝트로 바꾼다 — 탭 계약의 `tabs_open_here`(src-tauri/src/tabs/contract.rs 머리 주석).
//
// 프로젝트 탭 열기와 「파일로 실행 → 프로젝트 찾기」 보류 요청은 src-tauri 가 만든다(M0-10 과의 계약):
// - 명령 `open_project_window` { projectId, worktree?, file?, line?, col? } — 그 프로젝트의 탭을 열거나 보이고(이 탭은 남는다)
//   `project.markOpened` 를 갱신한다. `worktree` 는 활성 워크트리의 꼭대기(`ActiveWorktree.top`), `file` 은 절대 경로.
// - 이벤트 `find-project-requested` + 명령 `take_pending_find_project` → { path, line?, col? } | null. 꺼내면 비워진다.
// - 명령 `path_kind` { path } → "file" | "dir" | "missing" — 끌어다 놓은 경로를 가른다.
// - 명령 `open_file_window` { path, line?, col? } — S2 「파일만 열기」. 그 파일(실제 경로)의 단일 파일 창을 열거나 앞으로
//   가져온다(M1-24). 파일이 아니면 거절한다.
//   새 탭 화면은 뜰 때와 이벤트를 받을 때 꺼내 본다 — 창이 뜨기 전에 온 요청도 놓치지 않게.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { tauriTabsNative } from "../tabs/native";

/** src-tauri/src/launch.rs `PROJECT_START_EVENT`. */
export const PROJECT_START_EVENT = "project-start-requested";

/** 프로젝트 창의 프로젝트 목록 팝업에서 고른 액션(src-tauri/src/launch.rs `ProjectStart`). */
export type ProjectStart = { kind: "new" } | { kind: "folder"; path: string };

export const FIND_PROJECT_EVENT = "find-project-requested";

export interface OpenProjectWindowArgs {
  projectId: string;
  /** 활성 워크트리의 꼭대기(`ActiveWorktree.top`). */
  worktree?: string;
  /** 탭이 열 파일(절대 경로). */
  file?: string;
  line?: number;
  col?: number;
}

/** `pitwall <path>[:line[:col]]` 이 프로젝트를 못 찾았을 때 남긴 요청(F2). */
export interface FindProjectRequest {
  path: string;
  line?: number | null;
  col?: number | null;
  /** 경로가 폴더다. 새 탭 화면이 요청을 꺼낸 뒤 채운다. */
  isFolder?: boolean;
}

/** 경로가 가리키는 것. */
export type PathKind = "file" | "dir" | "missing";

export type DragDropEvent =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "drop"; paths: string[] };

export interface WelcomeNative {
  /** 이 탭의 자리를 그 프로젝트로 바꾼다 — 바뀌면 이 페이지는 없어진다. 이미 열린 프로젝트면 그 탭으로 간다. */
  openProjectWindow(args: OpenProjectWindowArgs): Promise<void>;
  /** 이 탭을 남기고 그 프로젝트의 탭을 열어 보인다 — 이 화면에 알릴 것이 남았을 때. */
  openProjectBeside(args: OpenProjectWindowArgs): Promise<void>;
  /** 프로젝트 없이 파일 하나를 단일 파일 창으로 연다(S2 「파일만 열기」). */
  openFileWindow(request: FindProjectRequest): Promise<void>;
  takePendingFindProject(): Promise<FindProjectRequest | null>;
  /** 보류 요청이 생겼다는 알림. 해제 함수를 돌려준다. */
  onFindProjectRequested(listener: () => void): () => void;
  /** 이 탭이 맡은 시작 액션. 뜰 때와 알림을 받을 때 꺼내 넘긴다. 해제 함수를 돌려준다. */
  onProjectStart?(listener: (start: ProjectStart) => void): () => void;
  /** OS 폴더 대화상자. 취소하면 `null`. */
  pickFolder(defaultPath?: string): Promise<string | null>;
  /** 파일 관리자(Finder 등)에서 그 경로를 보여 준다. */
  reveal(path: string): Promise<void>;
  /** 창에 끌어다 놓은 파일 · 폴더. 해제 함수를 돌려준다. */
  onDragDrop(listener: (event: DragDropEvent) => void): () => void;
  /** 끌어다 놓은 경로가 파일인지 폴더인지(드롭 payload 에는 경로만 온다). */
  pathKind(path: string): Promise<PathKind>;
}

/** Tauri 의 `listen` 은 Promise 로 해제 함수를 준다. 받기 전에 해제되면 받는 즉시 푼다. */
function lazyUnlisten(start: () => Promise<() => void>, what: string): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  start()
    .then((off) => (disposed ? off() : (unlisten = off)))
    .catch((e: unknown) => console.warn(`[welcome] ${what} listen failed`, e));
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export const tauriWelcomeNative: WelcomeNative = {
  openProjectWindow: (args) => tauriTabsNative.openHere(args),
  openProjectBeside: (args) => invoke("open_project_window", { ...args }),
  openFileWindow: ({ path, line, col }) =>
    invoke("open_file_window", { path, line: line ?? null, col: col ?? null }),
  takePendingFindProject: () => invoke<FindProjectRequest | null>("take_pending_find_project"),
  onFindProjectRequested: (listener) =>
    lazyUnlisten(
      () => getCurrentWebviewWindow().listen(FIND_PROJECT_EVENT, () => listener()),
      FIND_PROJECT_EVENT,
    ),
  onProjectStart: (listener) => {
    // 꺼낸 것은 해제된 뒤에 와도 넘긴다 — Rust 는 꺼낼 때 비운다(StrictMode 는 effect 를 두 번 붙인다).
    const take = () =>
      void invoke<ProjectStart | null>("take_pending_project_start")
        .then((start) => start && listener(start))
        .catch((e: unknown) => console.warn("[welcome] project start not taken", e));
    take();
    return lazyUnlisten(
      () => getCurrentWebviewWindow().listen(PROJECT_START_EVENT, take),
      PROJECT_START_EVENT,
    );
  },
  pickFolder: async (defaultPath) => {
    const picked = await open({ directory: true, multiple: false, defaultPath });
    return typeof picked === "string" ? picked : null;
  },
  reveal: (path) => revealItemInDir(path),
  onDragDrop: (listener) =>
    lazyUnlisten(
      () =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "enter") listener({ kind: "enter" });
          else if (payload.type === "leave") listener({ kind: "leave" });
          else if (payload.type === "drop") listener({ kind: "drop", paths: payload.paths });
        }),
      "drag-drop",
    ),
  // src-tauri/src/launch.rs 의 `path_kind`. RPC 가 아니라 Tauri 명령이다 — 앱이 띄운 창의 드롭만 가르면 된다.
  pathKind: (path) => invoke<PathKind>("path_kind", { path }),
};
