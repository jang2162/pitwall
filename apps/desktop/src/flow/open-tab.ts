// 흐름 탭을 여는 길 하나. 목록 · 알림 · 부르는 단계의 [흐름 열기] 가 쓴다.

import { type DbDocumentSpec, dbDocumentKey, newDbTabId } from "../db/documents/spec";
import { openTab, tabParams } from "../editor/editor-tabs";
import type { EditorWorkspace } from "../editor/editor-workspace";
import { activeWorktree } from "../open-with/active-worktree";
import { raiseWindowOf } from "../window/app-windows";
import { newFlowText } from "./open-flows";

/** 흐름 탭을 연다 — 같은 흐름의 탭이 있으면 그 탭을 앞으로. `fresh` 면 아직 파일이 없는 새 흐름이다. */
export function openFlow(
  workspace: Pick<EditorWorkspace, "api" | "recent" | "focus">,
  { flowId, name, fresh = false }: { flowId: string; name: string; fresh?: boolean },
): void {
  const api = workspace.api();
  if (!api) return;
  const worktree = activeWorktree();
  const existing = api.panels.find((p) => {
    const { db, worktree: w } = tabParams(p);
    return db?.kind === "flow" && db.flowId === flowId && w === worktree;
  });
  if (existing) {
    existing.api.setActive();
    // 다른 창에 열려 있으면 그 창이 앞으로 온다.
    raiseWindowOf(existing.group.element.ownerDocument);
    return;
  }
  const db: DbDocumentSpec = { kind: "flow", tabId: newDbTabId(), flowId };
  if (fresh) newFlowText(db.tabId, name);
  const { panel } = openTab(api, {
    path: dbDocumentKey(db),
    worktree,
    db,
    title: name,
    recent: workspace.recent(),
  });
  workspace.focus(panel.id);
}
