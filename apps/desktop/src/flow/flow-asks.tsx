// 도는 흐름의 물음을 창 위에 띄운다(확인 단계 · 명령에 넘길 값). 그 흐름의 탭이 열려 있지 않아도 뜬다.
//
// - 한 번에 하나. 닫으면(`Esc`) 물음은 남고, 실행 보기의 [내용 보기] 나 알림으로 다시 연다.
// - 묻는 사이 흐름이 바뀌거나 끝나거나 시한이 지나면 Host 가 물음을 거둔다. 창은 까닭을 알리고 닫힌다 — 조용히 사라지면 답한 줄 안다.

import { useEffect, useRef } from "react";
import { createStore, useStore } from "zustand";

import { agentLine } from "../mcp/agent-text";
import { useNotify } from "../notifications/notifications";
import { FlowAskDialog } from "./flow-ask-dialog";
import { errorText } from "./flow-draft";
import type { FlowHub, FlowRun } from "./flow-hub";
import { useFlowStrings } from "./strings";

/** 닫아 둔 물음과 다시 연 횟수. */
const store = createStore<{ dismissed: ReadonlySet<string>; epoch: number }>()(() => ({
  dismissed: new Set(),
  epoch: 0,
}));

export const flowAsks = {
  /** 그 실행의 물음을 다시 연다. */
  open(runId: string) {
    store.setState((s) => ({
      dismissed: new Set([...s.dismissed].filter((k) => !k.startsWith(`${runId}/`))),
      epoch: s.epoch + 1,
    }));
  },
};

const keyOf = (run: FlowRun) => `${run.runId}/${run.status.ask?.askId ?? ""}`;

export function FlowAsks({ hub, armDelayMs }: { hub: FlowHub; armDelayMs?: number }) {
  const F = useFlowStrings();
  const notify = useNotify();
  const runs = useStore(hub.store, (s) => s.runs);
  const { dismissed, epoch } = useStore(store);
  const asking = runs.filter((r) => r.status.ask !== null);
  const now = asking.find((r) => !dismissed.has(keyOf(r)));
  const shown = useRef<string>(undefined);
  const answered = useRef(new Set<string>());

  useEffect(() => {
    const before = shown.current;
    shown.current = now && keyOf(now);
    if (before === undefined || before === shown.current) return;
    if (answered.current.has(before) || store.getState().dismissed.has(before)) return;
    if (!asking.some((r) => keyOf(r) === before)) notify({ level: "info", title: F.ask.gone });
  });

  if (!now?.status.ask) return null;
  const key = keyOf(now);
  return (
    <FlowAskDialog
      key={key}
      ask={now.status.ask}
      name={agentLine(now.name)}
      steps={new Map(now.status.steps.map((s) => [s.id, s.name]))}
      epoch={epoch}
      armDelayMs={armDelayMs}
      onDismiss={() => {
        store.setState((s) => ({ dismissed: new Set([...s.dismissed, key]) }));
        notify({
          level: "info",
          title: F.ask.waiting(agentLine(now.name)),
          action: { label: F.ask.open, run: () => flowAsks.open(now.runId) },
        });
      }}
      onAnswer={(allow) => {
        answered.current.add(key);
        // 답이 늦었으면(이미 끝난 물음) 답한 것이 아니다.
        hub.answer(now, allow).catch((e: unknown) => {
          answered.current.delete(key);
          notify({ level: "error", title: F.ask.gone, body: errorText(e) });
        });
      }}
    />
  );
}
