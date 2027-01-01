// 프로젝트 창의 디버그 배선(17-m6-plan M6-18): 창의 브레이크포인트(breakpoints.ts)와 디버그 세션(debug-session.ts)을 Host 에 붙이고,
// 에디터 거터가 쓰는 호스트(editor-host.ts)를 걸고, 디버그 액션 · `debugging` 문맥을 등록하고, 브레이크포인트 편집 · 목록 팝업을
// 그린다. 툴 윈도우를 열지 않아도 붙는다 — 거터의 브레이크포인트와 멈춘 줄 · 키가 툴 윈도우와 상관없이 맞아야 한다.

import type { DockviewApi } from "dockview-react";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import type { RpcClient } from "@pitwall/rpc-client";

import type { DocumentStore } from "../editor/documents";
import { tabParams } from "../editor/editor-tabs";
import type { EditorWorkspace } from "../editor/editor-workspace";
import { provideContext } from "../keymap/context";
import { useRegisterActions } from "../keymap/keymap-provider";
import { showPanel } from "../layout/project-layout";
import { outsideSources } from "../lsp/outside-sources";
import { useNotify } from "../notifications/notifications";
import { checkoutOfKey, LOCAL_MACHINE, qualify, unqualify } from "../checkout/checkout";
import { useActiveMachine } from "../open-with/active-worktree";
import { useHost } from "../rpc/host";
import type { EditorDebug } from "./breakpoint-gutter";
import { BreakpointEditor, BreakpointList, breakpointUi, describe } from "./breakpoint-dialogs";
import { type BreakpointDoc, Breakpoints, relative } from "./breakpoints";
import { debugActions } from "./debug-actions";
import { tauriDebugAttention } from "./debug-native";
import { type DebugSessions, windowDebug } from "./debug-session";
import { debugEditorHost } from "./editor-host";
import { useDebugStrings } from "./strings";
import { oneLine } from "./value-text";

let windowBreakpoints: Breakpoints | undefined;

/** 창의 브레이크포인트(창마다 하나). */
export function windowBreakpointsOf(): Breakpoints {
  windowBreakpoints ??= new Breakpoints();
  return windowBreakpoints;
}

/** 문서 모델의 한 문서를 브레이크포인트가 보는 꼴로. */
export function documentSource(documents: DocumentStore, path: string): BreakpointDoc {
  const dirty = () => {
    const doc = documents.get(path);
    return doc?.status === "text" && doc.dirty;
  };
  return {
    onChange: (listener) => documents.onChange(path, listener),
    dirty,
    onDirty(listener) {
      let was = dirty();
      return documents.store.subscribe(() => {
        const now = dirty();
        if (now === was) return;
        was = now;
        listener();
      });
    },
  };
}

/**
 * 거터의 문서(창 안의 경로 · 워크트리 열쇠)가 디버그 연결의 머신(`machine`)의 프로젝트에서 어디인가(18-m7-plan M7-21). 다른 머신의
 * 문서면 `undefined` — 그 머신의 브레이크포인트를 이 머신의 같은 경로 문서에 두지 않는다(그 반대도). `worktree` 는 그 머신의 워크트리
 * (접두 없음)다. `rel` 은 루트를 알 때 `relative` 로 낸다.
 */
export function debugDocument(
  machine: string,
  path: string,
  worktree: string | undefined,
): { path: string; worktree: string | undefined } | undefined {
  const doc = unqualify(path);
  if (doc.machine !== machine) return undefined;
  const tree = checkoutOfKey(worktree);
  if (worktree !== undefined && tree.machine !== machine) return undefined;
  return { path: doc.path, worktree: tree.worktree };
}

/**
 * 브레이크포인트 목록에서 열린 문서가 아닌 줄을 연다 — 그 디버그 연결의 루트 + 상대 경로. 그 머신의 경로라 머신을 실어 연다: 루트를
 * 묻는 사이 활성 체크아웃이 바뀌어도 접두 없는 경로를 지금 활성 머신으로 붙이지 않는다(M7-11 델타 리뷰 B3 · M7-21 리뷰 F2). 묻지
 * 못하면(그 머신 연결이 닫힘) 열지 않는다.
 */
type DebugClientLike = Pick<RpcClient, "call">;

export async function openSavedBreakpoint(
  client: Pick<DebugClientLike, "call">,
  projectId: string,
  machine: string,
  workspace: Pick<EditorWorkspace, "open">,
  rel: string,
  line: number,
): Promise<void> {
  let root: string | undefined;
  try {
    root = (await client.call("project.get", { id: projectId })).roots[0];
  } catch (e) {
    console.warn("[debug] could not read the project root", e);
    return;
  }
  if (root !== undefined)
    await workspace.open({ path: `${root}/${rel}`, machine, line, column: 1 });
}

export function DebugFeature({
  projectId,
  api,
  workspace,
  sessions = windowDebug(),
  breakpoints = windowBreakpointsOf(),
  attention = tauriDebugAttention,
}: {
  projectId: string;
  api: DockviewApi | undefined;
  workspace: EditorWorkspace;
  sessions?: DebugSessions;
  breakpoints?: Breakpoints;
  attention?: () => void;
}) {
  const T = useDebugStrings();
  const notify = useNotify();
  const { client } = useHost();
  // 디버그 연결(활성 체크아웃)의 머신 — 어댑터 · 브레이크포인트 저장은 그 머신의 것이다(M7-21).
  const machine = useActiveMachine();
  const [shown] = useState(() => new Set<string>());

  if (client) {
    sessions.setDeps({
      client,
      projectId,
      machine,
      openFile: (target) => void workspace.open(target),
      openOutside: (frame) => {
        const outside = outsideSources();
        if (!outside) return;
        outside.remember(frame.token, {
          path: frame.path,
          server: frame.adapter,
          language: null,
          // 탭의 워크트리는 창 안의 열쇠다(그 머신이 붙은 꼴).
          ...(frame.worktree !== undefined && {
            worktree:
              frame.machine === LOCAL_MACHINE
                ? frame.worktree
                : qualify(frame.machine, frame.worktree),
          }),
          debug: true,
          read: async () => {
            const read = await client.call("debug.source", {
              runId: frame.runId,
              token: frame.token,
            });
            // 보이는 이름은 읽은 파일의 실제 경로다 — 대상이 보고한 경로 · 프레임 이름은 대상이 정한 글이다(리뷰 F1).
            if (read.path) {
              const path = oneLine(read.path).text;
              return {
                text: read.text,
                path,
                server: read.adapter,
                title: path.split("/").pop() ?? path,
                badge: T.source.outside,
                ...(read.reported && { reported: T.source.reported(oneLine(read.reported).text) }),
              };
            }
            const label = T.source.adapter(read.adapter, oneLine(read.name ?? "?").text);
            return {
              text: read.text,
              path: label,
              server: read.adapter,
              title: label,
              badge: T.source.held,
            };
          },
        });
        void outside.open(
          { path: frame.path, token: frame.token, line: frame.line, column: frame.column },
          { travel: false },
        );
      },
      attention,
      reveal: () => {
        // 세션마다 처음 한 번만 툴 윈도우를 앞에 — 스텝마다 포커스를 빼앗지 않게.
        const id = sessions.store.getState().activeRunId;
        if (id === undefined || shown.has(id)) return;
        shown.add(id);
        // 여닫는 액션(`toolWindow.debug`)이 아니다 — 이미 열려 있으면 닫고, 에디터에 치던 글의 포커스를 가져간다.
        if (api) showPanel(api, "debug");
      },
      ended: () => breakpoints.sessionEnded(),
      storage: localStorage,
    });
  }

  useEffect(
    () => (client ? breakpoints.connect(client, projectId) : undefined),
    [breakpoints, client, projectId],
  );
  useEffect(
    () => (client ? sessions.connect(client, projectId) : undefined),
    [sessions, client, projectId],
  );
  useEffect(() => provideContext("debugging", () => sessions.debugging()), [sessions]);

  // 에디터 거터의 호스트.
  const roots = useMemo(() => new Map<string, Promise<string | undefined>>(), []);
  useEffect(() => {
    if (!client) return;
    const rootOf = (worktree: string | undefined) => {
      const key = worktree ?? "";
      let root = roots.get(key);
      if (!root) {
        root = (
          worktree === undefined
            ? client.call("project.get", { id: projectId }).then((p) => p.roots[0])
            : client
                .call("project.resolve", { path: worktree })
                .then((r) => r?.worktree?.root ?? r?.root)
        ).catch((e: unknown) => {
          roots.delete(key);
          console.warn("[debug] could not resolve the project root", e);
          return undefined;
        });
        roots.set(key, root);
      }
      return root;
    };
    const host: EditorDebug = {
      breakpoints,
      current: sessions.current,
      attach(path, worktree) {
        let release: (() => void) | undefined;
        let gone = false;
        const doc = debugDocument(machine, path, worktree);
        if (!doc) return () => {};
        void rootOf(doc.worktree).then((root) => {
          const rel = root === undefined ? undefined : relative(root, doc.path);
          if (gone || rel === undefined) return;
          release = breakpoints.attach(path, rel, documentSource(workspace.documents, path));
        });
        return () => {
          gone = true;
          release?.();
        };
      },
      editBreakpoint: (path, line) => breakpointUi.setState({ editing: { path, line } }),
      describe: (bp, unverified) => describe(T.breakpoint, bp, unverified),
    };
    debugEditorHost.setState({ host });
    return () => {
      if (debugEditorHost.getState().host === host) debugEditorHost.setState({ host: undefined });
    };
  }, [client, projectId, machine, breakpoints, sessions, workspace, roots, T]);

  const actions = useMemo(
    () =>
      debugActions(T.actions, {
        sessions,
        editor: () => {
          const panel = workspace.activeTab();
          const view = panel && workspace.view(panel.id);
          if (!panel || !view) return undefined;
          const { path } = tabParams(panel);
          if (breakpoints.relative(path) === undefined) return undefined;
          const sel = view.state.selection.main;
          return {
            path,
            line: view.state.doc.lineAt(sel.head).number,
            selection: view.state.sliceDoc(sel.from, sel.to),
          };
        },
        toggleBreakpoint: (path, line) => breakpoints.toggle(path, line),
        viewBreakpoints: () => breakpointUi.setState({ listing: true }),
        failed: (message) => notify({ level: "error", title: T.controlFailed, body: message }),
      }),
    [T, sessions, workspace, breakpoints, notify],
  );
  useRegisterActions(actions);

  const ui = useStore(breakpointUi);
  return (
    <>
      {ui.editing && (
        <BreakpointEditor
          key={`${ui.editing.path}:${ui.editing.line}`}
          breakpoints={breakpoints}
          {...ui.editing}
          onClose={() => breakpointUi.setState({ editing: undefined })}
        />
      )}
      {ui.listing && (
        <BreakpointList
          breakpoints={breakpoints}
          dirty={(path) => {
            const doc = workspace.documents.get(path);
            return doc?.status === "text" && doc.dirty;
          }}
          onOpen={({ rel, path, line }) => {
            breakpointUi.setState({ listing: false });
            if (path !== undefined) {
              void workspace.open({ path, line, column: 1 });
              return;
            }
            if (client) void openSavedBreakpoint(client, projectId, machine, workspace, rel, line);
          }}
          onClose={() => breakpointUi.setState({ listing: false })}
        />
      )}
    </>
  );
}
