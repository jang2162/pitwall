// 창 하나의 에디터: 문서 모델(documents.ts), 탭(editor-tabs.ts), 탭마다의 뷰(EditorView)와 커서. 열기 경로와 「활성 탭」 문맥이
// 여기 있다.
//
// 열기 경로(`open`): 요청 경로를 `fs.stat` 으로 정규화해(심링크를 따라간 실제 경로 — 문서 모델 · 탭의 키) 탭을 열고, 줄 · 열이
// 있으면 커서를 그 자리에 두고 그 줄을 화면 가운데로 가져온다. 뷰가 아직 없으면(문서를 읽는 중) 뷰가 생길 때 둔다(`pending`).
// 탭이 남아 있는데 뷰가 사라지면(그룹 사이로 옮김 · StrictMode 의 다시 마운트) 그 탭의 선택 · 스크롤은 문서가 맡는다
// (live-text.ts `attach`) — 다음 뷰가 같은 자리에서 시작한다.
// 창이 받은 열기 요청(`project://open`, src/project-open.ts)은 고정 탭으로, 파일 트리 클릭(M1-14)은 미리보기로 연다. 요청은 자기
// 워크트리를 싣고 오고, 정규화 · 문서 읽기 · 탭이 그 워크트리를 쓴다 — 대기열에 쌓였다가 나중에 열리는 요청도 창의 그때 활성
// 워크트리가 아니라 요청을 받은 때의 워크트리로 읽힌다.
//
// 「활성 탭」: 활성 패널이 에디터 탭이면 그것, 아니면(툴 윈도우를 보는 중) 마지막으로 쓴 에디터 탭. 외부 도구 문맥(워크트리 ·
// 파일 · 커서 줄 · 열, openWith.run)과 탭 액션(⌘W 등)이 이것을 쓴다.
//
// 문서의 수명(M1-13): 에디터 탭(패널)이 있는 동안 그 파일의 문서를 잡는다(`onDidAddPanel` · `onDidRemovePanel`). 탭의 내용
// 컴포넌트가 다시 마운트돼도(그룹 사이로 옮김 · StrictMode) 문서가 놓이지 않아 편집 · undo 기록이 남는다. 그룹 사이로 옮기는 것은
// 지우기가 아니다(dockview 8 은 `onDidMovePanel` 만 낸다).
//
// 닫기 확인: 탭을 닫는 길(⌘W · 탭 닫기 액션 · 다른 탭 닫기 · 탭의 × · 가운데 클릭)은 모두 `closeTabs` 를 지난다. 그 문서를 보는
// 마지막 탭을 닫는데 미저장 편집이 있으면 [저장] [저장 안 함] [취소] 를 묻는다. 창 닫기 · 앱 종료는 `confirmWindowClose` 다.
// 문서 모델 밖의 편집(머지 문서 탭의 결과 칸 — src/git/merge)은 그 탭이 `markUnsavedTab` 으로 알린다 — 닫기 · 창 닫기(워크트리
// 전환의 탭 닫기 포함)가 같은 확인에 함께 묻고, [저장] 은 그 탭의 저장이다. git 쓰기 전의 확인(`unsavedUnder`)에는 넣지 않는다 —
// 그 확인은 저장소 잠금을 쥔 채 묻는데 머지 탭의 저장도 git 쓰기라 잠금을 기다린다.
// 문서 밖의 「닫으면 잃는 것」(SQL 콘솔의 열린 트랜잭션 — 14-m3-plan M3-15, 테이블 데이터의 미제출 변경 — M3-17)은 그 탭이
// `guardClose` 로 등록한다. 탭 닫기 · 창 닫기 · 앱 종료 · 워크트리 전환이 미저장 확인 뒤에 그 탭의 질문을 하나씩 묻고(질문 ·
// 답에 따라 하는 일은 탭이 정한다 — 콘솔은 [커밋] [롤백] [취소]), 하나라도 취소면 아무것도 닫지 않는다.
// 미리보기 탭의 문서에 미저장 편집이 생기면 그 탭을 보통 탭으로 바꾼다 — 다음 미리보기가 편집을 조용히 닫지 않게(10-ui 「파일 트리」
// 「편집 시작 → 고정 탭」).
//
// 파일 조작(M1-21): 파일 트리가 이름을 바꾸거나 옮기면 `moved` 가 그 아래 문서를 새 경로로 옮기고(documents.ts `move`) 탭의
// 경로 · 이름을 바꾼다 — 탭 · 뷰 · 미저장 편집이 그대로 따라간다. 지우면 `deleted`: 미저장이 없는 탭은 닫고, 미저장이 있는 탭은
// 남겨 「지워짐」 배너를 띄운다(M1-13 의 배너 규칙 — [저장] 하면 다시 만든다). 지우기 전의 경고는 트리의 확인 대화상자가 한다
// (`unsavedUnder`).
//
// 위치로 가기(`navigateTo`, 15-m4-plan M4-09): 위치를 여는 기능(정의 · 사용처 · 심볼 · 문제 · 구조 · 줄로 이동 · 파일로 이동 · 검색
// 결과)은 `open` 대신 이것을 부른다 — 열기 · 커서 · 내비게이션 기록(navigation.ts)을 한 함수로 한다. 같은 파일의 활성 탭이면 파일을
// 다시 보지 않고 커서만 옮긴다. 작업 공간이 둔 커서(위치로 가기 · 열기 요청 · 복원)와 편집으로 밀린 커서는 「큰 이동」 으로 기록하지
// 않는다(`placing`). 루트 밖 문서(토큰 든 위치 · 외부 소스 탭)는 `OutsideSources`(M4-08)가 열고 읽는다.

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { FsStat } from "@pitwall/rpc-client";
import type { DockviewApi, IDockviewPanel } from "dockview-react";
import { createContext, type ReactNode, useContext } from "react";
import { createStore } from "zustand/vanilla";

import type { DocumentStore } from "./documents";
import { bindDocumentLanguages } from "./language";
import {
  createNavigation,
  type NavigateOptions,
  type NavLocation,
  type NavTarget,
} from "./navigation";
import { closeWork } from "../tabs/close-work";
import type { BeforeAsk } from "../tabs/native";
import { createLspSessions, type LspSessionsDeps } from "../lsp/lsp-sessions";
import { createSyntaxSessions, type SyntaxSource } from "./syntax-sessions";
import {
  baseName,
  editorPanels,
  isEditorPanel,
  isFileTab,
  keepTab,
  openTab,
  type RecentTabs,
  tabParams,
  trackRecentTabs,
  showTab,
} from "./editor-tabs";
import { qualifyOpen } from "../open-with/active-worktree";
import { machineOf } from "../checkout/checkout";
import { currentDocument, focusedElement } from "../window/app-windows";

/** `ancestor` 가 `path` 이거나 그 위 폴더다(Host 경로 — Windows 는 `\`). */
function covers(ancestor: string, path: string): boolean {
  if (path === ancestor) return true;
  const sep = ancestor.includes("\\") && !ancestor.includes("/") ? "\\" : "/";
  return path.startsWith(ancestor.endsWith(sep) ? ancestor : ancestor + sep);
}

/** 1부터 센 줄 · 열(열은 글자 단위). */
export interface Cursor {
  line: number;
  column: number;
}

export interface OpenRequest {
  /** 절대 경로. 정규화 전이어도 된다. */
  path: string;
  /** 요청의 워크트리 꼭대기(`ProjectOpen.worktree`). 없으면 메인 체크아웃. */
  worktree?: string;
  /**
   * 접두 없는 경로의 머신(checkout/checkout.ts). 없으면 활성 체크아웃의 머신이다(`qualifyOpen`). 머신을 기억한 목록(최근 파일)이
   * 준다.
   */
  machine?: string;
  line?: number;
  column?: number;
  preview?: boolean;
  /** 커서만 두고 포커스는 옮기지 않는다(탭 묶음을 되살릴 때 — layout/worktree-session.ts). */
  keepFocus?: boolean;
}

/** 커서를 줄 · 열에 두고 그 줄을 화면 가운데로. 범위를 넘으면 끝으로 붙인다. */
export function placeCursor(view: EditorView, { line, column }: Cursor) {
  const doc = view.state.doc;
  const at = doc.line(Math.min(Math.max(1, Math.trunc(line)), doc.lines));
  const pos = at.from + Math.min(Math.max(0, Math.trunc(column) - 1), at.length);
  view.dispatch({
    selection: EditorSelection.cursor(pos),
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
}

export function cursorOf(view: EditorView): Cursor {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return { line: line.number, column: head - line.from + 1 };
}

/** 미저장 확인의 답. */
export type UnsavedAnswer = "save" | "discard" | "cancel";

/** 문서 모델 밖의 미저장 탭(머지 문서). */
export interface UnsavedTab {
  readonly panelId: string;
  /** 미저장 확인에 실리는 경로 자리 — 대화상자는 끝 조각(파일 이름)을 보인다. 문서 경로와 겹치지 않게 `git:` 로 시작한다. */
  readonly key: string;
  /** 저장한다. 다 했으면 `true`. */
  save(): Promise<boolean>;
}

/**
 * 닫기 전에 물을 것이 있는 탭(머리 주석). 문서 모델 밖의 상태라 미저장 확인과 따로 묻는다 — 탭 닫기는 그 탭의 것만, 창 닫기 · 앱
 * 종료는 모두를 등록 순서로.
 */
export interface CloseGuard {
  readonly panelId: string;
  /** 지금 물을 것이 있다(열린 트랜잭션 · 미제출 변경). 거짓이면 묻지 않는다. */
  pending(): boolean;
  /** 묻고 답대로 한다. 닫아도 되면 `true`, 취소했거나 하지 못했으면 `false`. */
  settle(): Promise<boolean>;
}

export interface EditorWorkspaceDeps {
  documents: DocumentStore;
  stat(path: string, worktree: string | undefined): Promise<FsStat>;
  /** 열지 못한 이유(요청 경로, 오류 문장). 창이 알림으로 보인다. */
  onOpenFailed(path: string, message: string): void;
  /** 저장하지 못한 이유(경로, 오류 문장). 충돌은 여기 오지 않는다 — 탭의 배너가 보인다. */
  onSaveFailed(path: string, message: string): void;
  /** 미저장 편집이 있는 문서가 읽기 전용이 되어 저장하지 않았다(경로). 편집은 탭에 남아 있다. */
  onSaveBlocked(path: string): void;
  /**
   * 미저장 편집이 있는 문서의 머신과 링크가 끊겨 저장하지 않았다(경로, 18-m7-plan M7-13). 편집은 탭에 남는다. 없으면
   * `onSaveBlocked` 로 알린다.
   */
  onSaveOffline?(path: string): void;
  /** 닫으면 잃는 미저장 편집이 있다(경로). 창이 대화상자로 묻는다. */
  confirmUnsaved(paths: readonly string[]): Promise<UnsavedAnswer>;
  /** 「저장」 을 골랐는데 다 저장하지 못해 닫지 않았다. */
  onCloseAborted?(): void;
  /** 진단 로그(첫 그림까지 걸린 시간 등). */
  log?(message: string): void;
  /** 구문 분석 서비스의 문서 세션 RPC(syntax-sessions.ts). 없으면 강조하지 않는다. */
  syntax?: SyntaxSource;
  /** 언어 서버의 문서 RPC 와 창의 것(src/lsp/lsp-sessions.ts, M4-07). 프로젝트 창만 넘긴다 — 없으면 언어 서버에 문서를 열지 않는다. */
  lsp?: Omit<LspSessionsDeps, "documents">;
  /** 창의 활성 워크트리(프로젝트 창). 내비게이션 기록이 다른 워크트리의 자리를 건너뛴다. 없으면 가리지 않는다(파일 창). */
  activeWorktree?(): string | undefined;
  /** 루트 밖 문서(「외부 소스」 탭, M4-08). 없으면 토큰 든 위치는 열지 않는다. */
  outside?: OutsideSources;
}

/**
 * 루트 밖 문서의 자리(결정 M4-D13 — M4-08 이 채운다). 위치로 가기 · 뒤로 · 앞으로가 토큰 든 위치를 `open` 으로 열고, 지금 자리 ·
 * 큰 이동이 외부 소스 탭의 자리를 `locate` 로 읽는다 — 그래서 외부 소스로 간 뒤 `⌘[` · `⌘]` 가 오간다.
 */
export interface OutsideSources {
  /** 토큰 든 위치를 외부 소스 탭으로 연다(커서까지 둔다). 열지 못했으면 `undefined` — 알리는 것은 `travel` 이 아닐 때만. */
  open(
    location: NavTarget & { token: string },
    how: { travel: boolean },
  ): Promise<IDockviewPanel | undefined>;
  /** 탭이 외부 소스 탭이면 그 자리(토큰 포함). 아니면 `undefined`. */
  locate(panel: IDockviewPanel, cursor: Cursor | undefined): NavLocation | undefined;
}

export function createEditorWorkspace(deps: EditorWorkspaceDeps) {
  let api: DockviewApi | undefined;
  let recent: RecentTabs | undefined;
  const views = new Map<string, EditorView>();
  const pending = new Map<string, { cursor: Cursor; keepFocus: boolean }>();
  /** 탭을 열기 시작한 시각(performance.now). 첫 그림을 재는 데 쓴다. */
  const openedAt = new Map<string, number>();
  const cursorListeners = new Set<(panelId: string, cursor: Cursor) => void>();
  /** 뷰가 포커스를 가진 채 사라진 탭. 그 탭의 다음 뷰가 포커스를 받는다(그룹 사이로 옮김 · StrictMode). */
  const refocus = new Set<string>();
  /** 탭(패널 id) → 그 탭이 잡은 문서를 놓는 함수. */
  const holds = new Map<string, { path: string; release(): void }>();
  /** 미저장 확인이 떠 있다. 그동안의 닫기 요청은 버린다. */
  let confirming = false;
  /** 문서 모델 밖의 미저장 탭(키 → 탭). 탭 머리의 표시는 `unsavedTabs` 를 본다. */
  const extraUnsaved = new Map<string, UnsavedTab>();
  const unsavedTabs = createStore<{ panels: ReadonlySet<string> }>(() => ({ panels: new Set() }));
  const syncUnsavedTabs = () =>
    unsavedTabs.setState({ panels: new Set([...extraUnsaved.values()].map((t) => t.panelId)) });
  /** 닫기 전에 물을 탭(`guardClose`), 등록 순서. */
  const guards = new Set<CloseGuard>();
  /** 작업 공간이 지금 커서를 두고 있는 탭. 그 커서 보고는 큰 이동으로 기록하지 않는다. */
  const placing = new Set<string>();

  const recentOrder = () => recent?.order() ?? [];

  /** 그 창(문서)에서 마지막으로 쓴 에디터 탭. 창에 에디터 탭이 없으면 없다. */
  function tabIn(doc: Document): IDockviewPanel | undefined {
    if (!api) return undefined;
    const here = (panel: IDockviewPanel | undefined) =>
      isEditorPanel(panel) && panel.group.element.ownerDocument === doc;
    if (here(api.activePanel)) return api.activePanel;
    return recentOrder()
      .map((id) => api?.getPanel(id))
      .find(here);
  }

  /** 사람이 쓰는 창의 에디터 탭. 그 창에 없으면 다른 창에서 마지막으로 쓴 것이다. */
  function activeTab(): IDockviewPanel | undefined {
    const here = tabIn(currentDocument());
    if (here || !api) return here;
    if (isEditorPanel(api.activePanel)) return api.activePanel;
    return recentOrder()
      .map((id) => api?.getPanel(id))
      .find(isEditorPanel);
  }

  function hold(panel: IDockviewPanel) {
    // git · DB 문서 탭은 파일 문서가 아니다 — 문서 모델을 잡지 않는다(src/git/documents/spec.ts, src/db/documents/spec.ts).
    if (!isEditorPanel(panel) || !isFileTab(panel) || holds.has(panel.id)) return;
    const { path, worktree } = tabParams(panel);
    holds.set(panel.id, { path, release: deps.documents.acquire(path, worktree) });
  }

  function unhold(panelId: string) {
    const held = holds.get(panelId);
    if (!held) return;
    holds.delete(panelId);
    const doc = deps.documents.get(held.path);
    if (doc?.status === "text") doc.live.forget(panelId);
    held.release();
  }

  /** 미저장 편집을 묻고 답대로 한다. 닫아도 되면 `true`. */
  async function settleUnsaved(paths: readonly string[], beforeAsk?: BeforeAsk): Promise<boolean> {
    if (paths.length === 0) return true;
    if (confirming) return false;
    confirming = true;
    let answer: UnsavedAnswer;
    try {
      await beforeAsk?.();
      answer = await deps.confirmUnsaved(paths);
    } finally {
      confirming = false;
    }
    if (answer === "cancel") return false;
    if (answer === "discard") return true;
    const saved = await closeWork(
      Promise.all(paths.map((path) => extraUnsaved.get(path)?.save() ?? save(path))),
    );
    if (saved.every(Boolean)) return true;
    deps.onCloseAborted?.();
    return false;
  }

  /** `guards` 중 물을 것이 있는 것을 하나씩 묻는다(머리 주석). 다 닫아도 되면 `true` — 하나라도 취소면 거기서 멈춘다. */
  async function settleGuards(
    chosen: readonly CloseGuard[],
    beforeAsk?: BeforeAsk,
  ): Promise<boolean> {
    const asking = chosen.filter((guard) => guard.pending());
    if (asking.length === 0) return true;
    if (confirming) return false;
    confirming = true;
    try {
      await beforeAsk?.();
      for (const guard of asking) if (!(await guard.settle())) return false;
      return true;
    } finally {
      confirming = false;
    }
  }

  /**
   * 문서를 저장한다. 저장했거나 쓸 것이 없으면 `true`. 실패 · 읽기 전용이라 못 쓴 편집은 알리고, 충돌은 탭의 배너가 보인다. 못 쓴
   * 편집이 있으면 `false` 라 닫기 확인의 「저장」 이 창을 닫지 않는다.
   */
  async function save(path: string): Promise<boolean> {
    const outcome = await deps.documents.save(path);
    if (outcome.kind === "failed") deps.onSaveFailed(path, outcome.message);
    if (outcome.kind === "readOnly") deps.onSaveBlocked(path);
    if (outcome.kind === "offline") (deps.onSaveOffline ?? deps.onSaveBlocked)(path);
    return outcome.kind === "saved" || outcome.kind === "unchanged";
  }

  /** 작업 공간이 커서를 둔다(`placing` — 큰 이동으로 기록하지 않는다). */
  function place(panelId: string, view: EditorView, cursor: Cursor, keepFocus = false) {
    placing.add(panelId);
    try {
      placeCursor(view, cursor);
    } finally {
      placing.delete(panelId);
    }
    if (!keepFocus) view.focus();
  }

  function moveCursor(panelId: string, cursor: Cursor, keepFocus = false) {
    const view = views.get(panelId);
    if (view) place(panelId, view, cursor, keepFocus);
    else pending.set(panelId, { cursor, keepFocus });
  }

  function focus(panelId: string) {
    const view = views.get(panelId);
    if (view) view.focus();
    else refocus.add(panelId);
  }

  /** `quiet` 면 열지 못해도 알리지 않는다(뒤로 · 앞으로가 지워진 파일의 기록을 건너뛸 때). */
  async function open(
    request: OpenRequest,
    { quiet = false }: { quiet?: boolean } = {},
  ): Promise<IDockviewPanel | undefined> {
    const started = performance.now();
    // 접두 없는 경로는 활성 체크아웃 머신의 것(M7-11 리뷰 B2) — 읽기(`stat`)부터 그 머신으로 간다.
    request = { ...request, ...qualifyOpen(request.path, request.worktree, request.machine) };
    let stat: FsStat;
    try {
      stat = await deps.stat(request.path, request.worktree);
    } catch (e) {
      if (!quiet) deps.onOpenFailed(request.path, e instanceof Error ? e.message : String(e));
      return undefined;
    }
    if (!api) return undefined;
    // 폴더는 탭으로 열지 않는다. 열기 요청(CLI)은 Rust 가 이미 거르고, 파일 트리는 폴더를 펼친다.
    if (stat.kind === "dir" || stat.target === "dir") return undefined;
    // 입구에서 정한 머신을 그대로 넘긴다 — `openTab` 이 활성 머신으로 다시 붙이지 않게(M7-11 델타 리뷰 B3).
    const { panel, created } = openTab(api, {
      path: stat.path,
      worktree: request.worktree,
      machine: machineOf(stat.path, request.worktree),
      preview: request.preview,
      recent: recentOrder(),
    });
    if (created) openedAt.set(panel.id, started);
    if (request.line !== undefined)
      moveCursor(panel.id, { line: request.line, column: request.column ?? 1 }, request.keepFocus);
    return panel;
  }

  function activeContext(): { worktree?: string; file?: string; cursor?: Cursor } | undefined {
    const panel = activeTab();
    if (!panel) return undefined;
    const view = views.get(panel.id);
    const { path, worktree } = tabParams(panel);
    // git · DB 문서 탭은 파일이 아니다 — 워크트리만 넘긴다.
    if (!isFileTab(panel)) return { worktree };
    return { worktree, file: path, cursor: view ? cursorOf(view) : undefined };
  }

  /** 외부 소스 탭이면 그 자리(`OutsideSources.locate`). */
  function outsideAt(panel: IDockviewPanel | undefined): NavLocation | undefined {
    if (!panel || !deps.outside) return undefined;
    const view = views.get(panel.id);
    return deps.outside.locate(panel, view ? cursorOf(view) : undefined);
  }

  /**
   * 위치를 연다(위치로 가기 · 뒤로 · 앞으로). 열었으면 `true`. 토큰 든 위치(루트 밖 문서)는 `OutsideSources` 가 연다 — 뒤로 ·
   * 앞으로도 여기를 지나므로 M4-08 은 그 구현만 넘기면 된다.
   */
  async function openLocation(loc: NavTarget, { travel }: { travel: boolean }): Promise<boolean> {
    let panel = activeTab();
    const params = panel && isFileTab(panel) ? tabParams(panel) : undefined;
    if (loc.token !== undefined) {
      panel = await deps.outside?.open({ ...loc, token: loc.token }, { travel });
      if (!panel) return false;
    } else if (
      panel &&
      params?.path === loc.path &&
      params.worktree === loc.worktree &&
      views.has(panel.id)
    ) {
      if (loc.line !== undefined) moveCursor(panel.id, { line: loc.line, column: loc.column ?? 1 });
    } else {
      panel = await open(
        {
          path: loc.path,
          worktree: loc.worktree,
          ...(loc.machine !== undefined && { machine: loc.machine }),
          line: loc.line,
          column: loc.column,
        },
        { quiet: travel },
      );
      if (!panel) return false;
    }
    showTab(panel);
    // 고른 팝업(최근 위치 · 줄로 이동 · 검색)이 닫히며 포커스를 이전 자리로 돌려놓은 뒤에도 에디터에 둔다.
    const id = panel.id;
    requestAnimationFrame(() => focus(id));
    return true;
  }

  const navigation = createNavigation({
    documents: deps.documents,
    here() {
      const outside = outsideAt(activeTab());
      if (outside) return outside;
      const now = activeContext();
      if (!now?.file) return undefined;
      return {
        path: now.file,
        ...(now.worktree !== undefined && { worktree: now.worktree }),
        // 기록은 탭의 머신을 싣는다 — 다른 머신이 활성일 때 뒤로 가도 그 탭의 파일이다.
        machine: machineOf(now.file, now.worktree),
        line: now.cursor?.line ?? 1,
        column: now.cursor?.column ?? 1,
      };
    },
    open: openLocation,
    ...(deps.activeWorktree && { activeWorktree: deps.activeWorktree }),
  });

  const syntax = deps.syntax && createSyntaxSessions(deps.syntax, deps.documents);
  const lsp = deps.lsp && createLspSessions({ ...deps.lsp, documents: deps.documents });

  /**
   * 앱 밖에서 온 열기 요청(명령줄 · Finder)을 연다. 줄이 없어도 사람이 바로 칠 수 있게 편집기에 포커스를 둔다 — 보이던 편집기는 탭이 바뀌며
   * 포커스를 잃는다. 다른 칸에서 치고 있으면 빼앗지 않는다.
   */
  async function openRequested(request: OpenRequest): Promise<IDockviewPanel | undefined> {
    const panel = await open(request);
    const on = focusedElement();
    if (panel && request.line === undefined && (!on || on === currentDocument().body))
      focus(panel.id);
    return panel;
  }

  return {
    documents: deps.documents,
    /** 문서 모델 밖의 미저장 탭의 패널 id(탭 머리의 미저장 표시). */
    unsavedTabs,

    /** 탭의 문서 모델 밖 편집이 미저장이다(머지 문서). 돌려준 함수(또는 같은 키의 다음 호출)가 거둔다. */
    markUnsavedTab(tab: UnsavedTab): () => void {
      extraUnsaved.set(tab.key, tab);
      syncUnsavedTabs();
      return () => {
        if (extraUnsaved.get(tab.key) !== tab) return;
        extraUnsaved.delete(tab.key);
        syncUnsavedTabs();
      };
    },
    /** 탭이 닫히기 전에 물을 것을 등록한다(`CloseGuard`). 돌려준 함수가 거둔다 — 탭이 사라질 때 부른다. */
    guardClose(guard: CloseGuard): () => void {
      guards.add(guard);
      return () => {
        guards.delete(guard);
      };
    },
    log: deps.log,
    /** 창의 구문 세션. 강조 기능이 탭의 context 로 받는다. */
    syntax,
    /** 창의 LSP 세션. 탭(텍스트 뷰어)이 문서를 잡아 context 의 `lsp` 로 넘긴다. 창은 `lsp.status` 이벤트를 `statusChanged` 로 알린다. */
    lsp,

    /** 도킹 영역이 준비되면 붙는다. 해제 함수를 돌려준다. */
    attach(next: DockviewApi): () => void {
      api = next;
      recent = trackRecentTabs(next);
      const tracked = recent;
      // 문서의 판별 언어를 문서 언어 상태로 잇는다 — 문서가 사라지면 사람이 고른 언어도 잊는다.
      const unbindLanguages = bindDocumentLanguages(deps.documents);
      for (const panel of editorPanels(next)) hold(panel);
      const added = next.onDidAddPanel(hold);
      const removed = next.onDidRemovePanel((panel) => {
        navigation.forgetPanel(panel.id);
        pending.delete(panel.id);
        openedAt.delete(panel.id);
        refocus.delete(panel.id);
        unhold(panel.id);
      });
      // 미리보기 탭의 문서가 미저장이 되면 보통 탭으로.
      const kept = deps.documents.store.subscribe(({ docs }, before) => {
        for (const panel of editorPanels(next)) {
          const { path, preview } = tabParams(panel);
          const doc = docs[path];
          if (preview && doc !== before.docs[path] && doc?.status === "text" && doc.dirty)
            keepTab(panel);
        }
      });
      return () => {
        unbindLanguages();
        kept();
        added.dispose();
        removed.dispose();
        // 지우면서 돌아도 된다(Map 의 반복은 지운 항목을 건너뛴다).
        for (const id of holds.keys()) unhold(id);
        tracked.dispose();
        if (api === next) {
          api = undefined;
          recent = undefined;
        }
      };
    },

    api: () => api,
    recent: recentOrder,
    activeTab,
    tabIn,
    /** 사람이 쓰는 창의 에디터 탭만. 닫기 · 저장처럼 다른 창의 탭에 하면 안 되는 일이 쓴다. */
    tabHere: () => tabIn(currentDocument()),

    /** 탭의 뷰를 등록한다. 기다리던 커서가 있으면 둔다. */
    registerView(panelId: string, view: EditorView): () => void {
      views.set(panelId, view);
      const waiting = pending.get(panelId);
      pending.delete(panelId);
      if (waiting) place(panelId, view, waiting.cursor, waiting.keepFocus);
      if (refocus.delete(panelId) && (!waiting || waiting.keepFocus)) view.focus();
      return () => {
        if (views.get(panelId) !== view) return;
        views.delete(panelId);
        if (api?.getPanel(panelId) && view.hasFocus) refocus.add(panelId);
      };
    },

    view: (panelId: string) => views.get(panelId),

    /** 탭의 뷰에 포커스를 둔다. 뷰가 아직 없으면 생길 때 둔다(⌘\ 로 나눈 새 탭). */
    focus,

    /**
     * 탭들을 닫는다. 그 문서를 보는 마지막 탭인데 미저장 편집이 있으면 먼저 묻는다 — [취소] 면 아무것도 닫지 않는다. 닫았으면
     * `true`.
     */
    async closeTabs(panels: readonly IDockviewPanel[]): Promise<boolean> {
      const closing = new Set(panels.map((p) => p.id));
      const open = api ? editorPanels(api) : [];
      const lost = [...new Set(panels.map((p) => tabParams(p).path))].filter((path) => {
        const doc = deps.documents.get(path);
        if (doc?.status !== "text" || !doc.live.dirty) return false;
        return !open.some((p) => !closing.has(p.id) && tabParams(p).path === path);
      });
      for (const tab of extraUnsaved.values()) if (closing.has(tab.panelId)) lost.push(tab.key);
      if (!(await settleUnsaved(lost))) return false;
      if (!(await settleGuards([...guards].filter((g) => closing.has(g.panelId))))) return false;
      for (const panel of panels) if (api?.getPanel(panel.id)) panel.api.close();
      return true;
    },

    /** `path`(파일 또는 폴더)이거나 그 아래인, 미저장 편집이 있는 문서의 경로(지우기 전의 경고). */
    unsavedUnder: (path: string): string[] =>
      deps.documents.unsaved().filter((doc) => covers(path, doc)),

    /**
     * `paths` 의 미저장 편집을 묻고(저장 · 저장 안 함 · 취소) 답대로 한다. 계속해도 되면 `true` — 저장했거나 저장하지 않기로 했다.
     * 취소했거나 저장하지 못한 편집이 있으면 `false`. git 쓰기 전의 확인(git/git-prompts.tsx)도 이것이다.
     */
    settleUnsaved: (paths: readonly string[]) => settleUnsaved(paths),

    /** `from` 을 `to` 로 옮겼다(이름 바꾸기 · 이동). 그 아래 문서와 탭이 새 경로를 따라간다. */
    moved(from: string, to: string) {
      navigation.moved(
        (path) => covers(from, path),
        (path) => to + path.slice(from.length),
      );
      const moved = new Map(deps.documents.move(from, to));
      for (const [id, held] of holds) {
        const next = moved.get(held.path);
        if (next !== undefined) holds.set(id, { ...held, path: next });
      }
      if (!api) return;
      for (const panel of editorPanels(api)) {
        const params = tabParams(panel);
        if (!covers(from, params.path)) continue;
        const path = moved.get(params.path) ?? to + params.path.slice(from.length);
        panel.api.updateParameters({ ...params, path });
        panel.api.setTitle(baseName(path));
      }
    },

    /** `path` 를 지웠다. 그 아래의 탭 중 미저장이 없는 것은 닫고, 있는 것은 「지워짐」 배너로 남긴다. */
    deleted(path: string) {
      deps.documents.markDeleted(path);
      if (!api) return;
      for (const panel of editorPanels(api)) {
        const params = tabParams(panel);
        if (!covers(path, params.path)) continue;
        const doc = deps.documents.get(params.path);
        if (doc?.status === "text" && doc.live.dirty) continue;
        panel.api.close();
      }
    },

    /**
     * 창을 닫기 전(창의 닫기 단추 · ⌘W · 앱 종료). 미저장 편집이 있으면 묻고, 그다음 닫기 전에 물을 탭(`guardClose`)을 하나씩
     * 묻는다. 닫아도 되면 `true`. `beforeAsk` 는 물을 것이 있을 때만, 묻기 앞에 부른다(숨은 탭이 자기를 보인다).
     */
    async confirmWindowClose(beforeAsk?: BeforeAsk): Promise<boolean> {
      const unsaved = [...deps.documents.unsaved(), ...extraUnsaved.keys()];
      if (!(await settleUnsaved(unsaved, beforeAsk))) return false;
      return settleGuards([...guards], beforeAsk);
    },

    /** 탭의 문서를 저장한다(`⌘S`). */
    save(panel: IDockviewPanel): Promise<boolean> {
      const tab = [...extraUnsaved.values()].find((t) => t.panelId === panel.id);
      return tab ? tab.save() : save(tabParams(panel).path);
    },
    /** 문서 모델 밖의 편집이 미저장인 탭인가(`markUnsavedTab`). 파일 탭이 아니어도 저장할 수 있다. */
    hasUnsavedEdits: (panel: IDockviewPanel): boolean =>
      [...extraUnsaved.values()].some((t) => t.panelId === panel.id),

    /** 미저장 편집이 있는 문서를 모두 저장한다. */
    async saveAll(): Promise<boolean> {
      const saved = await Promise.all(deps.documents.unsaved().map((path) => save(path)));
      return saved.every(Boolean);
    },

    /**
     * 뷰의 커서가 바뀌었다(extensions/cursor-report.ts 가 부른다). `quiet` 면 사람이 옮긴 것이 아니다(편집이 민 커서 · 뷰가 생길
     * 때의 커서) — 내비게이션 기록의 큰 이동으로 보지 않는다.
     */
    reportCursor(panelId: string, cursor: Cursor, quiet = false) {
      const panel = api?.getPanel(panelId);
      const outside = outsideAt(panel);
      if (outside) {
        navigation.cursorMoved(panelId, outside, cursor, quiet || placing.has(panelId));
      } else if (panel && isFileTab(panel)) {
        const { path, worktree } = tabParams(panel);
        navigation.cursorMoved(
          panelId,
          { path, ...(worktree !== undefined && { worktree }) },
          cursor,
          quiet || placing.has(panelId),
        );
      }
      for (const listener of cursorListeners) listener(panelId, cursor);
    },

    /** 탭의 커서가 바뀔 때마다 듣는다(상태바의 커서 줄:열, M1-18). 해제 함수를 돌려준다. */
    onCursor(listener: (panelId: string, cursor: Cursor) => void): () => void {
      cursorListeners.add(listener);
      return () => cursorListeners.delete(listener);
    },

    /** 탭을 연 시각을 꺼낸다(한 번만). 텍스트 뷰어가 첫 그림을 잴 때 쓴다. */
    takeOpenedAt(panelId: string): number | undefined {
      const at = openedAt.get(panelId);
      openedAt.delete(panelId);
      return at;
    },

    open,
    openRequested,

    /**
     * 위치로 가기(머리 주석): 연다(탭 · 커서 · 포커스). `record` 면 떠나는 자리를 내비게이션 기록에 넣는다. 갔으면 `true`. 위치를
     * 여는 기능은 `open` + 기록을 따로 짜지 않고 이것만 부른다(15-m4-plan 「공유 부품의 주인」).
     */
    navigateTo: (location: NavTarget, options?: NavigateOptions): Promise<boolean> =>
      // 루트 밖 위치(토큰 든 위치)의 갈래는 `openLocation` 에 있다 — 뒤로 · 앞으로도 그리로 간다.
      navigation.navigateTo(location, options),
    /** 창의 내비게이션 기록(뒤로 · 앞으로 · 최근 위치). */
    navigation,

    /**
     * 활성 탭의 워크트리 · 파일 · 커서(외부 도구 문맥). 탭이 없으면 `undefined`. 뷰가 없는 탭(이미지 등)은 커서 없이, git · DB 문서 탭은 파일 없이. `worktree`
     * 가 `undefined` 면 그 탭은 메인 체크아웃의 것이다.
     */
    activeContext,
  };
}

export type EditorWorkspace = ReturnType<typeof createEditorWorkspace>;

const EditorWorkspaceContext = createContext<EditorWorkspace | undefined>(undefined);

export function EditorWorkspaceProvider({
  workspace,
  children,
}: {
  workspace: EditorWorkspace;
  children: ReactNode;
}) {
  return <EditorWorkspaceContext value={workspace}>{children}</EditorWorkspaceContext>;
}

export function useEditorWorkspace(): EditorWorkspace {
  const workspace = useContext(EditorWorkspaceContext);
  if (!workspace) throw new Error("EditorWorkspaceProvider 밖에서 에디터를 썼다");
  return workspace;
}
