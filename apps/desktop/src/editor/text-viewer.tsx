// 텍스트 뷰어: 탭 하나에 EditorView 하나. 텍스트 · undo 기록은 문서 모델의 `LiveText`(live-text.ts) 한 벌이고, 커서 · 선택 ·
// 스크롤은 뷰마다 따로다 — 그래서 두 그룹이 같은 파일을 보여도 한쪽 스크롤이 다른 쪽을 움직이지 않고, 한쪽에서 고친 것은 다른
// 쪽에 곧바로 보인다. 확장은 조립 지점(extensions/index.ts)에서 받는다.
//
// 뷰는 문서(`LiveText`)가 바뀔 때만 다시 만든다 — 편집 · 저장 · 디스크에서 다시 읽은 내용은 문서가 뷰에 트랜잭션으로 옮긴다.
// 뷰를 없앨 때 그 탭의 선택 · 스크롤을 문서에 맡기고(`attach` 의 해제), 같은 탭의 다음 뷰가 그 자리에서 시작한다(탭을 다른
// 그룹으로 옮겨 내용이 다시 마운트될 때). 기능이 보는 정보(`EditorFeatureContext` — 언어 · 외관 · 읽기 전용 등)가 바뀌면 같은 뷰를
// `reconfigureEditor` 로 다시 구성한다. context 에 값을 더할 때는 `useFeatureContext` 만 고친다.
//
// dockview 는 가려진 탭의 내용 요소를 DOM 에서 떼어 두므로 다시 보일 때 스크롤 위치가 0 으로 돌아간다. 보이는 동안의 스크롤을
// 기억해 두었다가 다시 보일 때 되돌린다.
//
// 디스크 쪽이 이 문서와 다르면(documents.ts 의 `disk`) 위에 배너를 띄운다(disk-banner.tsx). 고칠 수 없는 문서(5 MiB 초과 · UTF-8 이
// 아닌 인코딩)는 그 까닭을 위 막대에 적는다.
//
// 찾기 · 바꾸기(⌘F / ⌘R)는 CodeMirror 의 위쪽 패널 자리에 찾기 막대(find-bar.tsx)를 portal 로 그린다 — 막대가 창의 문자열 · 테마
// context 를 그대로 쓴다.

import type { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { debugEditorHost } from "../debug/editor-host";
import { httpEditorHost } from "../http/editor-host";
import { gitGutterHost } from "../git/gutter/host-store";
import { type LspDocument, lspEligible } from "../lsp/lsp-sessions";
import { machineOf } from "../checkout/checkout";
import { useMachineLink } from "../checkout/checkout-hosts";
import { useMachineName } from "../checkout/machine-mark";
import { useProjectStrings } from "../layout/strings";
import { useTheme } from "../theme/theme-switcher";
import { Button } from "../ui/button";
import { CompareView, DiskBanner } from "./disk-banner";
import type { TextDocumentState } from "./documents";
import { useDropNotice } from "./drop-notice";
import { useEditorFont } from "./editor-font";
import { type EditorTabParams, isFileParams } from "./editor-tabs";
import { type EditorWorkspace, useEditorWorkspace } from "./editor-workspace";
import { type EditorFeatureContext, editorExtensions, reconfigureEditor } from "./extensions";
import { FindBar, findPanel } from "./find-bar";
import { useDocLanguage } from "./language";
import type { LiveText } from "./live-text";
import type { ViewerProps } from "./viewers";
import { setTooltipsShown } from "./tooltip-layer";

/**
 * 이 탭이 언어 서버에 연 문서(M4-07). 탭이 보이는 동안 잡고(같은 파일의 다른 탭과 세션 하나를 함께 쓴다) 사라지면 놓는다. 파일 탭의
 * 편집 등급 텍스트 문서만(`lspEligible`). 언어를 바꾸면 놓고 다시 잡는다 — 문서를 디스크에서 다시 읽은 것은 세션이 스스로 다시 연다.
 */
function useLspDocument(
  workspace: EditorWorkspace,
  fileTab: boolean,
  params: EditorTabParams,
  text: TextDocumentState | undefined,
  language: string | null,
): LspDocument | undefined {
  const sessions = workspace.lsp;
  const eligible = sessions !== undefined && lspEligible(fileTab, text, language);
  const [held, setHeld] = useState<LspDocument>();
  const { path, worktree } = params;
  useEffect(() => {
    if (!sessions || !eligible || language === null) return;
    const handle = sessions.acquire(path, language, worktree);
    setHeld(handle.document);
    return () => {
      handle.release();
      setHeld(undefined);
    };
  }, [sessions, eligible, path, worktree, language]);
  return eligible ? held : undefined;
}

/** 탭 · 문서 · 창에서 기능이 볼 정보. 값이 같으면 같은 객체다(바뀔 때만 다시 구성한다). */
function useFeatureContext(
  workspace: EditorWorkspace,
  panelId: string,
  fileTab: boolean,
  params: EditorTabParams,
  text: TextDocumentState | undefined,
  createFindPanel: EditorFeatureContext["createFindPanel"],
): EditorFeatureContext | undefined {
  const appearance = useTheme((s) => s.appearance);
  const font = useEditorFont();
  const onDropFailed = useDropNotice();
  const language = useDocLanguage(params.path);
  const lsp = useLspDocument(workspace, fileTab, params, text, language);
  const live = text?.live;
  const judgment = text?.judgment;
  // 끊긴 머신의 문서도 편집을 막는다(18-m7-plan M7-13 ① — 저장할 곳이 없다).
  const readOnly = text && (text.readOnly || text.offline);
  const gutterHost = gitGutterHost((s) => s.host);
  const git = useMemo(
    () => (gutterHost && live ? { host: gutterHost, live } : undefined),
    [gutterHost, live],
  );
  const debugHost = debugEditorHost((s) => s.host);
  const { worktree } = params;
  const debug = useMemo(
    () => (debugHost && fileTab ? { host: debugHost, worktree } : undefined),
    [debugHost, fileTab, worktree],
  );
  const httpHost = httpEditorHost((s) => s.host);
  const http = useMemo(
    () => (httpHost && fileTab ? { host: httpHost, worktree } : undefined),
    [httpHost, fileTab, worktree],
  );
  return useMemo(
    () =>
      live && judgment && readOnly !== undefined
        ? {
            panelId,
            path: params.path,
            judgment,
            readOnly,
            language,
            appearance,
            onCursor: (cursor, quiet = false) => workspace.reportCursor(panelId, cursor, quiet),
            history: live,
            document: live,
            onDropFailed,
            syntax: workspace.syntax,
            font,
            createFindPanel,
            ...(git && { git }),
            ...(lsp && { lsp }),
            ...(debug && { debug }),
            ...(http && { http }),
          }
        : undefined,
    [
      workspace,
      panelId,
      params.path,
      live,
      judgment,
      readOnly,
      language,
      appearance,
      font,
      createFindPanel,
      onDropFailed,
      git,
      lsp,
      debug,
      http,
    ],
  );
}

/**
 * 끊긴 머신의 문서 안내(18-m7-plan M7-13 ①). 그 문서가 끊긴 동안만 그린다 — 머신 이름을 그때만 읽는다. 링크가 실패로 멈췄으면(저절로
 * 다시 붙지 않는다) 그렇다고 말하고 [다시 시도] 를 둔다 — 멈춘 것을 창에서 알 수 없었다(V1 실기 1회차 O-3 · F-3).
 */
function OfflineNotice({ path, worktree }: { path: string; worktree: string | undefined }) {
  const T = useProjectStrings().editor;
  const name = useMachineName();
  const machine = machineOf(path, worktree);
  const { status, retry } = useMachineLink(machine);
  const stopped = status?.state === "disconnected" && !status.byUser && status.error !== null;
  // 사람이 (웰컴 창에서) 끊었다 — 그 링크는 저절로 다시 붙지 않는다. 끊었다는 것과 [다시 시도] 를 보인다(후속 A 리뷰 R-2 · 08
  // 「창과 활성 체크아웃」). 이 창이 쓰고 있으니 `remote.retry` 가 받고 「끊음」 도 푼다.
  const byUser = status?.state === "disconnected" && status.byUser;
  return (
    <div
      role="status"
      data-offline-notice=""
      className="flex flex-none items-center gap-2 border-b border-ui-border bg-ui-panel px-2 py-0.5 text-ui-sm text-ui-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        {byUser ? T.offlineByUser(name(machine)) : T.offline(name(machine))}
        {stopped && ` ${T.offlineStopped}`}
      </span>
      {(stopped || byUser) && retry && (
        <Button
          className="flex-none"
          data-offline-retry=""
          onClick={() =>
            void retry().catch((e: unknown) => console.warn("[editor] remote.retry failed", e))
          }
        >
          {T.offlineRetry}
        </Button>
      )}
    </div>
  );
}

export function TextViewer({ panel, params, doc }: ViewerProps) {
  const T = useProjectStrings().editor;
  const workspace = useEditorWorkspace();
  const host = useRef<HTMLDivElement>(null);
  const text = doc.status === "text" ? doc : undefined;
  const live: LiveText | undefined = text?.live;
  const { path } = params;
  const [find, setFind] = useState<{ view: EditorView; dom: HTMLElement }>();
  const createFindPanel = useCallback(
    (view: EditorView) =>
      findPanel(view, setFind, (dom) => setFind((f) => (f?.dom === dom ? undefined : f))),
    [],
  );
  const context = useFeatureContext(
    workspace,
    panel.id,
    isFileParams(params),
    params,
    text,
    createFindPanel,
  );
  const latest = useRef(context);
  latest.current = context;
  // 지금 뷰와 그 뷰를 마지막으로 구성한 context.
  const current = useRef<{ view: EditorView; context: EditorFeatureContext }>(undefined);
  // 배너의 [비교]: 디스크가 바뀐 동안만 연다.
  const [comparing, setComparing] = useState(false);
  const diskRead = text?.disk.kind === "changed" ? text.disk.read : undefined;
  useEffect(() => {
    if (!diskRead) setComparing(false);
  }, [diskRead]);
  const compare = comparing && live && diskRead?.content.kind === "text" ? diskRead : undefined;
  // 비교하는 동안 뷰는 가려진다 — 그 툴팁도 숨긴다(툴팁 층, tooltip-layer.ts).
  const comparingRef = useRef(false);
  comparingRef.current = compare !== undefined;
  // 고칠 수 없는 까닭(결정 M1-D9 · M1-D12). UTF-8 이 아닌 텍스트는 Host 가 짐작한 인코딩으로 푼 것이다.
  const encoding = text?.judgment.binary === false ? text.judgment.encoding : null;
  const readOnlyNotice = text?.judgment.lossy
    ? T.readOnlyLossy
    : encoding && encoding !== "UTF-8"
      ? T.readOnlyEncoding(encoding)
      : text?.judgment.sizeClass === "readOnly"
        ? T.readOnlyLarge
        : undefined;

  useEffect(() => {
    const parent = host.current;
    const context = latest.current;
    if (!live || !parent || !context) return;
    const made = live.createState(panel.id, editorExtensions(context));
    const view = new EditorView({
      parent,
      state: made.state,
      dispatchTransactions: (transactions, view) => live.dispatch(transactions, view),
    });
    current.current = { view, context };
    let scroll: StateEffect<unknown> | undefined = made.scroll;
    if (scroll) view.dispatch({ effects: scroll });
    const detach = live.attach(panel.id, view, () => scroll);
    const unregister = workspace.registerView(panel.id, view);

    const started = workspace.takeOpenedAt(panel.id);
    if (started !== undefined) {
      // 첫 그림 = 뷰를 만든 커밋을 담은 프레임(두 번째 rAF, src/perf-mark.tsx 와 같은 기준).
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          workspace.log?.(
            `first paint ${path}: ${view.state.doc.lines} lines, ${(performance.now() - started).toFixed(1)} ms`,
          ),
        ),
      );
    }

    const remember = () => {
      if (panel.isVisible && view.dom.isConnected) scroll = view.scrollSnapshot();
    };
    view.scrollDOM.addEventListener("scroll", remember);
    // 툴팁은 툴팁 층에 있어 숨은 탭과 함께 떨어지지 않는다 — 탭이 숨으면 함께 숨긴다(tooltip-layer.ts).
    setTooltipsShown(view, panel.isVisible && !comparingRef.current);
    const shown = panel.onDidVisibilityChange(({ isVisible }) => {
      setTooltipsShown(view, isVisible && !comparingRef.current);
      if (isVisible && scroll) view.dispatch({ effects: scroll });
    });
    return () => {
      shown.dispose();
      view.scrollDOM.removeEventListener("scroll", remember);
      unregister();
      detach();
      if (current.current?.view === view) current.current = undefined;
      view.destroy();
    };
  }, [workspace, panel, path, live]);

  useEffect(() => {
    const view = current.current?.view;
    if (view) setTooltipsShown(view, panel.isVisible && compare === undefined);
  }, [compare, panel]);

  // 같은 뷰를 새 context 로 다시 구성한다. 뷰를 방금 만든 렌더면 이미 그 context 라 할 것이 없다.
  useEffect(() => {
    const now = current.current;
    if (!now || !context || now.context === context) return;
    now.view.dispatch(reconfigureEditor(context));
    now.context = context;
  }, [context]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor-background">
      {readOnlyNotice && (
        <div
          role="status"
          data-read-only-notice=""
          className="flex-none border-b border-ui-border bg-ui-panel px-2 py-0.5 text-ui-sm text-ui-muted-foreground"
        >
          {readOnlyNotice}
        </div>
      )}
      {text?.offline && <OfflineNotice path={path} worktree={params.worktree} />}
      {text && text.disk.kind !== "same" && (
        <DiskBanner
          path={path}
          worktree={params.worktree}
          doc={text}
          comparing={compare !== undefined}
          onCompare={() => setComparing((c) => !c)}
        />
      )}
      {compare && live && <CompareView mine={live.text} disk={compare} />}
      {find && createPortal(<FindBar view={find.view} host={find.dom} />, find.dom)}
      {/* 텍스트 선택을 막는 body 의 user-select: none(styles.css)을 에디터 안에서는 푼다. 비교하는 동안은 가린다(뷰는 남는다). */}
      <div
        ref={host}
        data-testid="text-viewer"
        className={`min-h-0 flex-1 overflow-hidden select-text ${compare ? "hidden" : ""}`}
      />
    </div>
  );
}
