// 프로젝트 탭의 표지: 미저장 편집(에디터 탭의 `●` 와 같은 판정) · 답을 기다리는 MCP 승인 · 다른 머신의 활성 체크아웃. 알리는 것은
// tabs/tab-marks.ts.

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useMachineName } from "../checkout/machine-mark";
import type { EditorWorkspace } from "../editor/editor-workspace";
import { approvalStore, machineApprovalStores } from "../mcp/approvals";
import { useActiveMachine } from "../open-with/active-worktree";
import type { TabsNative } from "../tabs/native";
import { useTabMarks } from "../tabs/tab-marks";

/** 이 창이 듣는 모든 허브(이 Desktop 과 다른 머신의 Relay)의 대기 수. Esc 로 닫은 요청도 아직 답을 기다린다. */
function useWaitingApprovals(): number {
  const machines = useStore(machineApprovalStores);
  const stores = useMemo(() => [approvalStore, ...Object.values(machines)], [machines]);
  const subscribe = useCallback(
    (changed: () => void) => {
      const offs = stores.map((s) => s.subscribe(changed));
      return () => offs.forEach((off) => off());
    },
    [stores],
  );
  return useSyncExternalStore(subscribe, () =>
    stores.reduce((sum, s) => sum + s.getState().requests.length, 0),
  );
}

export function ProjectTabMarks({
  workspace,
  setMarks,
}: {
  workspace: EditorWorkspace;
  setMarks?: TabsNative["setMarks"];
}) {
  const inDocuments = useStore(workspace.documents.store, ({ docs }) =>
    Object.values(docs).some((doc) => doc?.status === "text" && doc.dirty),
  );
  const inTabs = useStore(workspace.unsavedTabs, (s) => s.panels.size > 0);
  const machine = useActiveMachine();
  const nameOf = useMachineName();
  useTabMarks(setMarks, {
    unsaved: inDocuments || inTabs,
    approvals: useWaitingApprovals(),
    machine: machine === LOCAL_MACHINE ? null : nameOf(machine),
  });
  return null;
}
