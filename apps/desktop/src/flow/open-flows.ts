// 열린 흐름 탭의 편집 상태. 탭이 숨으면 패널의 화면이 걷히므로 저장하지 않은 편집과 되돌리기는 탭 id 로 여기에 둔다. 탭이 닫히면 버린다
// (flow-feature.tsx). 저장하지 않은 편집이 있으면 탭 머리의 표시와 닫기 전의 확인을 에디터 작업 공간에 맡긴다(`markUnsavedTab`).

import type { EditorWorkspace } from "../editor/editor-workspace";
import { FlowDraft } from "./flow-draft";
import type { FlowHub } from "./flow-hub";

interface Open {
  draft: FlowDraft;
  hub: FlowHub;
  stop(): void;
}
const open = new Map<string, Open>();
/** 아직 파일이 없는 새 흐름의 글(탭 id 마다). */
const fresh = new Map<string, string>();

export function newFlowText(tabId: string, name: string): void {
  fresh.set(tabId, `schema = 1\nname = ${JSON.stringify(name)}\n`);
}

export function draftOf(
  tabId: string,
  flowId: string,
  panelId: string,
  hub: FlowHub,
  workspace: Pick<EditorWorkspace, "markUnsavedTab">,
): FlowDraft {
  const known = open.get(tabId);
  // Host 에 다시 붙어도 편집은 남는다. 부르는 연결만 새것이다.
  if (known) {
    if (known.hub !== hub && known.hub.projectId === hub.projectId) known.hub = hub;
    return known.draft;
  }
  const entry: Open = {
    hub,
    draft: undefined as unknown as FlowDraft,
    stop: () => {},
  };
  entry.draft = new FlowDraft({
    calls: {
      call: ((method: never, params: never) =>
        entry.hub.client.call(method, params)) as FlowHub["client"]["call"],
    },
    projectId: hub.projectId,
    worktree: hub.worktree,
    flowId,
    initial: fresh.get(tabId),
  });
  fresh.delete(tabId);
  const { draft } = entry;
  let unmark: (() => void) | undefined;
  const unsubscribe = draft.store.subscribe(() => {
    if (draft.dirty && !unmark)
      unmark = workspace.markUnsavedTab({
        panelId,
        key: `flow:${tabId}/${flowId}.toml`,
        save: () => draft.save(),
      });
    else if (!draft.dirty && unmark) {
      unmark();
      unmark = undefined;
    }
  });
  entry.stop = () => {
    unsubscribe();
    unmark?.();
  };
  open.set(tabId, entry);
  void draft.load();
  return draft;
}

export function closeFlow(tabId: string): void {
  open.get(tabId)?.stop();
  open.delete(tabId);
  fresh.delete(tabId);
}

/** 흐름 파일이 바뀌었을 수 있다. */
export function flowFilesChanged(): void {
  for (const { draft } of open.values())
    draft.diskChanged().catch((e: unknown) => console.warn("[flow] cannot reread a flow", e));
}
