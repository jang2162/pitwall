// 에디터 탭의 머리(dockview 탭 `EDITOR_TAB_HEADER`): 파일 이름, 미리보기면 이탤릭, 고정이면 핀. 마우스(10-ui 「탭 · 에디터 영역」): 클릭 활성 ·
// 가운데 클릭 닫기(dockview 기본 탭) · 더블클릭 에디터 최대화 토글 · 우클릭 메뉴. 메뉴 항목은 모두 탭 액션(editor-actions.ts,
// 「외부 도구로 열기」 · 「Finder 에서 보기」 는 project-window.tsx 의 ProjectOpenWith)이다 — 그 탭을 활성으로 만든 뒤 액션을
// 실행하므로 키로 실행한 것과 같은 길을 지난다. ×(가운데 클릭 포함)도 탭 닫기 액션이라 미저장 확인을 지난다(M1-13).
// 문서에 미저장 편집이 있으면 이름 앞에 ● 를 둔다. 「텍스트로 열기」 · 「hex 로 열기」(M1-23)는 지금 그 뷰어가 아닐 때만, 「기본 뷰어로
// 열기」 는 탭이 뷰어를 덮어쓰고 있을 때만 보인다. 일반 파일이 아니어서 열지 않은 문서(FIFO · 장치)에는 셋 다 없다.
// 파일의 git 상태(M2-12, src/git/git-status.ts)가 있으면 제목을 그 색으로 칠하고 이름 앞에 글자(M · A …)를 둔다 — 색만으로 가르지
// 않는다. 툴팁은 경로 다음 줄에 상태를 적는다. 파일 탭(git 문서가 아님)의 메뉴 끝에 「히스토리 보기」(`git.showFileHistory`, M2-18 —
// 그 액션이 이 창에 있을 때만). 활성 체크아웃과 다른 머신의 탭(18-m7-plan M7-11 ③)은 이름 앞에 그 머신의 표지(글)를 단다 — 툴팁의
// 경로는 그 머신의 경로다.

import { DockviewDefaultTab, type IDockviewPanelHeaderProps } from "dockview-react";
import { Pin } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { machineOf, unqualify } from "../checkout/checkout";
import { MachineMark } from "../checkout/machine-mark";
import { dbDocumentDetail } from "../db/documents/spec";
import { useActiveMachine } from "../open-with/active-worktree";
import { gitDocumentDetail } from "../git/documents/spec";
import { windowFileTree } from "../file-tree/project-view";
import { nestedRepository } from "../git/history/git-history";
import { useGitHistoryStrings } from "../git/history/strings";
import { useGitDecoration } from "../git/git-status";
import { GitStatusMark, gitStatusTitle, gitToneClass } from "../git/git-status-mark";
import { useAppStrings } from "../i18n/app-strings";
import { useFirstShortcut, useKeymap } from "../keymap/keymap-provider";
import { isTabWindowGroup } from "../layout/dock-groups";
import { useProjectStrings } from "../layout/strings";
import { Revivable } from "../layout/revive";
import { useTabWindowsOf } from "../layout/tab-windows-context";
import { ContextMenu, MenuItem, MenuSeparator, useContextMenu } from "../ui/context-menu";
import { setTooltip } from "../ui/tooltip-dom";
import type { EditorTabParams } from "./editor-tabs";
import { useEditorWorkspace } from "./editor-workspace";
import { chooseViewer, type ViewerKind } from "./viewer-kinds";

/** dockview 기본 탭의 닫기 단추. */
const CLOSE = ".dv-default-tab-action";

/** 탭 params. `updateParameters`(미리보기 · 고정이 바뀜)를 따라 다시 그린다. */
function useTabParams(
  api: IDockviewPanelHeaderProps["api"],
  initial: EditorTabParams,
): EditorTabParams {
  const [params, setParams] = useState(initial);
  useEffect(() => {
    const changed = api.onDidParametersChange((p) => setParams(p as unknown as EditorTabParams));
    return () => changed.dispose();
  }, [api]);
  return params;
}

export function EditorTabHeader(props: IDockviewPanelHeaderProps<EditorTabParams>) {
  return (
    <Revivable id={props.api.id}>
      <Header {...props} />
    </Revivable>
  );
}

function Header(props: IDockviewPanelHeaderProps<EditorTabParams>) {
  const project = useProjectStrings();
  const T = project.editor;
  const openWith = useAppStrings().openWith;
  const { registry, platform } = useKeymap();
  const history = useGitHistoryStrings();
  const params = useTabParams(props.api, props.params);
  const { documents, unsavedTabs } = useEditorWorkspace();
  const docDirty = useStore(documents.store, (s) => {
    const doc = s.docs[params.path];
    return doc?.status === "text" && doc.dirty;
  });
  // 문서 모델 밖의 편집(머지 문서의 결과 칸).
  const tabDirty = useStore(unsavedTabs, (s) => s.panels.has(props.api.id));
  const dirty = docDirty || tabDirty;
  // 지금 그리는 뷰어. 읽는 중 · 실패 · 일반 파일이 아님이면 `null`(뷰어를 바꿀 수 없다), 크기로 열지 않은 문서는 덮어쓴 것.
  const viewer = useStore(documents.store, (s): ViewerKind | "notice" | null => {
    const doc = s.docs[params.path];
    if (doc?.status === "text" || doc?.status === "external")
      return chooseViewer(doc, params.viewer);
    if (doc?.status === "tooLarge" && doc.reason !== "special") return params.viewer ?? "notice";
    return null;
  });
  const git = useGitDecoration(params.path);
  const gitStrings = project.git.status;
  const machine = machineOf(params.path, params.worktree);
  const otherMachine = machine !== useActiveMachine() ? machine : undefined;
  const shownPath = unqualify(params.path).path;
  const { menu, open } = useContextMenu();

  // ×는 dockview 의 기본 탭이 그려 속성을 넘길 길이 없다(이름도 영어 「Close tab」 으로 박혀 있다) — 그린 뒤 DOM 에 단다.
  const header = useRef<HTMLDivElement>(null);
  const closeLabel = T.actions.closeTab;
  // macOS 의 기본 키는 「탭 또는 창 닫기」(`window.close` — 활성 탭이 있으면 그 탭)에 있다.
  const closeTabKey = useFirstShortcut("editor.closeTab");
  const relativeKey = useFirstShortcut("editor.copyRelativePath");
  const closeEitherKey = useFirstShortcut("window.close");
  const closeKey = closeTabKey ?? closeEitherKey;
  useLayoutEffect(() => {
    const close = header.current?.querySelector(CLOSE);
    close?.setAttribute("aria-label", closeLabel);
    if (close) setTooltip(close, closeLabel, { shortcut: closeKey });
  }, [closeLabel, closeKey]);
  // × 위에서는 탭의 `title`(경로)을 걷는다 — 네이티브 툴팁은 조상의 `title` 도 띄워 둘이 겹친다.
  const [overClose, setOverClose] = useState(false);

  const tabWindows = useTabWindowsOf();
  // 메뉴를 열 때마다 다시 그린다 — 그때의 창을 보인다.
  const { group } = props.api;
  const inOwnWindow = isTabWindowGroup(group);
  const alone = inOwnWindow && tabWindows?.isAlone(group) === true;

  const run = (action: string) => {
    props.api.setActive();
    registry.run(action);
  };

  return (
    <>
      <div
        data-editor-tab-header={props.api.id}
        onContextMenu={open}
        data-preview={params.preview ? "" : undefined}
        data-dirty={dirty ? "" : undefined}
        data-git={git?.tone}
        ref={header}
        title={
          overClose
            ? undefined
            : params.git
              ? `${props.api.title ?? ""}\n${gitDocumentDetail(params.git)}`
              : params.db
                ? `${props.api.title ?? ""}\n${dbDocumentDetail(params.db)}`
                : git
                  ? `${shownPath}\n${gitStatusTitle(git, gitStrings)}`
                  : shownPath
        }
        onPointerOver={(e) => setOverClose((e.target as Element).closest(CLOSE) !== null)}
        onPointerLeave={() => setOverClose(false)}
        onDoubleClick={() => run("editor.toggleMaximized")}
        className={`flex h-full items-center ${params.preview ? "italic" : ""} ${gitToneClass(git)}`}
      >
        <MachineMark machine={otherMachine} className="ml-1.5 not-italic" />
        {params.pinned && <Pin size={11} aria-label={T.pinned} className="ml-1.5 flex-none" />}
        {dirty && (
          <span role="img" aria-label={T.unsaved} title={T.unsaved} className="ml-1.5 flex-none">
            ●
          </span>
        )}
        <GitStatusMark decoration={git} strings={gitStrings} className="mr-1 ml-1.5 not-italic" />
        <DockviewDefaultTab {...props} closeActionOverride={() => run("editor.closeTab")} />
      </div>
      <ContextMenu {...menu} label={props.api.title ?? shownPath}>
        <MenuItem onSelect={() => run("editor.closeTab")}>{T.actions.closeTab}</MenuItem>
        <MenuItem onSelect={() => run("editor.closeOtherTabs")}>
          {T.actions.closeOtherTabs}
        </MenuItem>
        <MenuItem onSelect={() => run("editor.togglePin")}>
          {params.pinned ? T.menu.unpin : T.menu.pin}
        </MenuItem>
        <MenuItem onSelect={() => run("editor.splitRight")}>{T.actions.splitRight}</MenuItem>
        {tabWindows && (
          <>
            {!alone && (
              <MenuItem onSelect={() => run("editor.moveToNewWindow")}>
                {T.actions.moveToNewWindow}
              </MenuItem>
            )}
            {inOwnWindow && (
              <MenuItem onSelect={() => run("editor.moveToProjectWindow")}>
                {T.actions.moveToProjectWindow}
              </MenuItem>
            )}
          </>
        )}
        {viewer !== null && (
          <>
            <MenuSeparator />
            {viewer !== "text" && (
              <MenuItem onSelect={() => run("editor.openAsText")}>{T.actions.openAsText}</MenuItem>
            )}
            {viewer !== "hex" && (
              <MenuItem onSelect={() => run("editor.openAsHex")}>{T.actions.openAsHex}</MenuItem>
            )}
            {params.viewer !== undefined && (
              <MenuItem onSelect={() => run("editor.openAsDefault")}>
                {T.actions.openAsDefault}
              </MenuItem>
            )}
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => run("editor.copyPath")}>{T.actions.copyPath}</MenuItem>
        {registry.get("editor.copyRelativePath") && (
          <MenuItem shortcut={relativeKey} onSelect={() => run("editor.copyRelativePath")}>
            {T.actions.copyRelativePath}
          </MenuItem>
        )}
        <MenuItem onSelect={() => run("editor.reveal")}>{T.actions.reveal(platform)}</MenuItem>
        <MenuItem onSelect={() => run("openWith.popup")}>{openWith.action}</MenuItem>
        {!params.git && !params.db && registry.isAvailable("git.showFileHistory") && (
          <>
            <MenuSeparator />
            <MenuItem
              // 서브모듈 · 중첩 저장소 안의 파일(트리가 읽은 행으로 판정)은 끈다.
              disabled={nestedRepository(windowFileTree(), params.path) !== undefined}
              onSelect={() =>
                registry.run("git.showFileHistory", {
                  path: params.path,
                  ...(params.worktree !== undefined && { worktree: params.worktree }),
                })
              }
            >
              {history.menu}
            </MenuItem>
          </>
        )}
      </ContextMenu>
    </>
  );
}
