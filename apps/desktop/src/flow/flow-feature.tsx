// 프로젝트 창의 흐름: 창의 허브를 두고, 탭을 여는 액션 `flow.open { flowId, name?, tabId? }` 을 등록하고, 도는 흐름의 물음을 띄운다.

import type { Action } from "@pitwall/keymap";
import type { DockviewApi } from "dockview-react";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";

import { type DbDocumentSpec, dbDocumentKey, newDbTabId } from "../db/documents/spec";
import { openTab, tabParams } from "../editor/editor-tabs";
import type { EditorWorkspace } from "../editor/editor-workspace";
import { useRegisterActions } from "../keymap/keymap-provider";
import { useNotify } from "../notifications/notifications";
import { activeWorktree, useActiveWorktree } from "../open-with/active-worktree";
import { useHost } from "../rpc/host";
import { FlowAsks } from "./flow-asks";
import { FlowHub, flowHubStore, type FlowRun, isLive } from "./flow-hub";
import { closeFlow, flowFilesChanged, newFlowText } from "./open-flows";
import { useFlowStrings } from "./strings";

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
  if (existing) return existing.api.setActive();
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

/** 끝난 실행을 한 번 알린다. 이 창이 붙기 전에 끝난 것은 알리지 않는다. */
function useEnded(hub: FlowHub | undefined) {
  const notify = useNotify();
  const F = useFlowStrings();
  useEffect(() => {
    if (!hub) return;
    const live = new Set<string>();
    return hub.store.subscribe(({ runs }) => {
      for (const r of runs as readonly FlowRun[]) {
        if (isLive(r.status)) live.add(r.runId);
        else if (live.delete(r.runId) && r.status.state !== "stopped") {
          const { state } = r.status;
          // 되었는지 모르는 끝을 「끝났습니다」 로 알리지 않는다.
          notify(
            state === "unknown"
              ? { level: "warning", title: F.run.unknown(r.name) }
              : state === "failed"
                ? { level: "error", title: F.run.failed(r.name) }
                : { level: "info", title: F.run.ended(r.name) },
          );
        }
      }
    });
  }, [hub, notify, F]);
}

export function FlowFeature({
  projectId,
  workspace,
  api,
}: {
  projectId: string;
  workspace: EditorWorkspace;
  api: DockviewApi | undefined;
}) {
  const F = useFlowStrings();
  const { client } = useHost();
  const worktree = useActiveWorktree();
  useEffect(() => {
    if (!client) return;
    const hub = new FlowHub(client, projectId, worktree);
    flowHubStore.setState({ hub });
    const stop = hub.start();
    const unwatch = hub.onFiles(flowFilesChanged);
    return () => {
      unwatch();
      stop();
      if (flowHubStore.getState().hub === hub) flowHubStore.setState({ hub: undefined });
    };
  }, [client, projectId, worktree]);
  const hub = useStore(flowHubStore, (s) => s.hub);
  useEnded(hub);

  useEffect(() => {
    if (!api) return;
    const gone = api.onDidRemovePanel((panel) => {
      const { db } = tabParams(panel);
      if (db?.kind === "flow") closeFlow(db.tabId);
    });
    return () => gone.dispose();
  }, [api]);

  const actions = useMemo<Action[]>(
    () => [
      {
        id: "flow.open",
        label: F.flows,
        args: true,
        run: (args) => {
          const { flowId, name, fresh } = (args ?? {}) as Record<string, unknown>;
          if (typeof flowId !== "string") return;
          openFlow(workspace, {
            flowId,
            name: typeof name === "string" ? name : flowId,
            fresh: fresh === true,
          });
        },
      },
    ],
    [F, workspace],
  );
  useRegisterActions(actions);
  return hub ? <FlowAsks hub={hub} /> : null;
}
