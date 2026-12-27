// 에디터 탭의 새 창마다의 상태바와 제목(docs/design/20-project-tabs.md 「에디터 탭의 새 창」, 주인 결정 2026-12-27). 상태바는 그 창의 문서에 그리되 항목은
// 프로젝트 창의 것을 함께 쓴다 — 저마다 제 창의 파일을 보인다(editor/window-editor.ts).

import type { DockviewApi } from "dockview-react";
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";

import { baseName, editorPanels, isEditorPanel, isFileTab, tabParams } from "../editor/editor-tabs";
import { type EditorWorkspace, useEditorWorkspace } from "../editor/editor-workspace";
import { EditorWindowContext } from "../editor/window-editor";
import { TabWindowStatusBar } from "../status-bar/status-bar";
import { folders } from "../tabs/tab-model";
import { onWindows, ownWindows } from "../window/app-windows";
import { reserveBottom } from "./tab-windows";

let known: readonly Window[] = [];
/** 창이 그대로면 같은 배열이다. */
function windowsNow(): readonly Window[] {
  const now = ownWindows();
  if (now.length !== known.length || now.some((w, i) => w !== known[i])) known = now;
  return known;
}

/** `● 파일 — 부모 폴더 — 프로젝트`. 부모 폴더는 이름이 같은 파일이 또 열려 있을 때만(프로젝트 탭의 이름과 같은 규칙). */
export function tabWindowTitle(
  api: DockviewApi,
  workspace: EditorWorkspace,
  doc: Document,
  project: string | undefined,
): string | undefined {
  const panel = workspace.tabIn(doc);
  if (!panel) return undefined;
  const name = panel.title ?? "";
  const { path } = tabParams(panel);
  const paths = new Set(
    editorPanels(api)
      .filter((p) => isEditorPanel(p) && isFileTab(p) && baseName(tabParams(p).path) === name)
      .map((p) => tabParams(p).path),
  );
  const tail = isFileTab(panel) && paths.size > 1 ? folders(path).parent : undefined;
  const file = workspace.documents.store.getState().docs[path];
  const dirty =
    (file?.status === "text" && file.dirty) ||
    workspace.unsavedTabs.getState().panels.has(panel.id);
  return (dirty ? "● " : "") + [name, tail, project].filter(Boolean).join(" — ");
}

function OwnWindow({
  api,
  window: own,
  label,
  project,
}: {
  api: DockviewApi;
  window: Window;
  label: string;
  project: string | undefined;
}) {
  const workspace = useEditorWorkspace();
  const doc = own.document;
  const subscribe = useCallback(
    (changed: () => void) => {
      const offs = [
        api.onDidLayoutChange(changed),
        api.onDidActivePanelChange(changed),
        ...api.panels.map((p) => p.api.onDidTitleChange(changed)),
      ];
      return () => offs.forEach((off) => off.dispose());
    },
    [api],
  );
  const read = () => tabWindowTitle(api, workspace, doc, project);
  useStore(workspace.documents.store, read);
  useStore(workspace.unsavedTabs, read);
  const title = useSyncExternalStore(subscribe, read);
  useEffect(() => {
    if (title !== undefined) doc.title = title;
  }, [doc, title]);
  // 창이 먼저 허물어져도 React 가 제 요소를 거둘 수 있게 상자를 따로 둔다.
  const [box] = useState(() => {
    const element = document.createElement("div");
    element.dataset.tabWindowStatus = "";
    return element;
  });
  useLayoutEffect(() => {
    doc.body.append(box);
    return () => box.remove();
  }, [box, doc]);
  const measure = useCallback(
    (bar: HTMLElement | null) => {
      if (!bar) return;
      const sized = new ResizeObserver(() => reserveBottom(own, bar.offsetHeight));
      sized.observe(bar);
      return () => {
        sized.disconnect();
        reserveBottom(own, 0);
      };
    },
    [own],
  );
  return createPortal(
    <EditorWindowContext value={doc}>
      <TabWindowStatusBar ref={measure} label={label} />
    </EditorWindowContext>,
    box,
  );
}

export function TabWindowStatus({
  api,
  label,
  project,
}: {
  api: DockviewApi | undefined;
  label: string;
  /** 프로젝트(묶음) 이름. 읽기 전에는 없다. */
  project: string | undefined;
}) {
  const windows = useSyncExternalStore(onWindows, windowsNow);
  if (!api) return null;
  return windows.map((w, i) => (
    <OwnWindow key={i} api={api} window={w} label={label} project={project} />
  ));
}
