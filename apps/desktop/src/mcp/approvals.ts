// 이 창에 온 MCP 승인 요청(16-m5-plan M5-14, Host 쪽은 crates/pw-mcp/src/approval.rs). 창이 떠 있는 동안 `mcp.approvals` 스트림을
// 하나 열어 두고, 승인 다이얼로그(approval-dialog.tsx)와 「에이전트 활동」 의 「승인 대기」 칸(pending-approvals.tsx)이 이 저장소
// 하나를 읽는다 — 두 벌이 되면 한쪽에서 답한 요청이 다른 쪽에 남는다(M5-13 리뷰 R4).
//
// - 프로젝트 창은 자기 프로젝트로(`{ projectId }`), 웰컴 · 설정 창은 프로젝트 없이(`{}`) 듣는다. 프로젝트 창도 프로젝트 없는
//   요청(`notThisProject`)을 받는다 — Host 가 가장 최근에 앞에 있던 창 하나에 보낸다(결정 M5-D29).
// - 다이얼로그는 한 번에 하나를 보인다: 목록에서 다시 연 요청(`front`), 없으면 닫지(Esc) 않은 것 가운데 id 가 가장 작은 것.
//   Esc 로 닫은 요청은 목록에 남고 시한까지 Host 에서 기다린다.
// - 답하면 저장소에서 곧바로 빼고 `mcp.approval.answer` 를 보낸다. 그 사이 Host 가 거뒀으면(시한 · 끊김) not found 이고 경고만
//   남긴다. Host 의 닫힘(`closed`)과 시한 끝(`expiresAt`, 이 창의 시계)은 둘 다 그 요청을 뺀다 — 시계가 Host 보다 빠르거나 늦어도
//   다이얼로그가 시한 뒤에 남아 있지 않다.
// - 대기는 Host 가 세션당 8개로 묶는다(`MAX_PENDING_PER_SESSION`). 창 하나에는 여러 세션의 요청이 함께 올 수 있어 목록은 앞
//   몇 줄만 그린다(pending-approvals.tsx 의 `LISTED`).

import type { McpApprovalAnswer, McpApprovalRequest, RpcClient } from "@pitwall/rpc-client";
import { createStore, type StoreApi } from "zustand/vanilla";

const LOG = "[mcp]";

export interface ApprovalsState {
  /** 이 창에 보이는 대기(id 순). */
  readonly requests: readonly McpApprovalRequest[];
  /** Esc 로 닫은 요청. 목록에는 남고 다이얼로그는 저절로 다시 뜨지 않는다. */
  readonly dismissed: ReadonlySet<number>;
  /** 목록에서 눌러 다시 연 요청 — 다이얼로그가 이것을 먼저 보인다. */
  readonly front: number | undefined;
  /** 다시 연 횟수(`reveal` 마다 하나). 이미 떠 있던 요청을 다시 열어도 다이얼로그가 허용 단추를 다시 잠근다. */
  readonly revealed: number;
  /**
   * 요청 id → 그 내용의 번호. 같은 id 로 다른 내용이 오면 새 번호다 — 다이얼로그가 이것으로 새로 그려져 잠금 · 쳐 둔 이름 · 누르던
   * 단추가 처음으로 돌아간다(approvals-host.tsx 의 `key`). 읽은 것과 다른 내용을 허용하지 않게.
   */
  readonly shown: ReadonlyMap<number, number>;
}

export type ApprovalStore = StoreApi<ApprovalsState>;

const EMPTY: ApprovalsState = {
  requests: [],
  dismissed: new Set(),
  front: undefined,
  revealed: 0,
  shown: new Map(),
};

let lastShown = 0;

export function createApprovalStore(): ApprovalStore {
  return createStore<ApprovalsState>(() => EMPTY);
}

/** 이 창(웹뷰 하나)의 저장소. 시험은 `resetApprovals` 로 비운다. */
export const approvalStore: ApprovalStore = createApprovalStore();

/**
 * 다른 머신 Relay 의 승인 허브에서 들은 요청의 저장소 — 머신마다 하나(18-m7-plan M7-20). 요청 id 는 허브마다 따로 세므로 이 Desktop
 * 허브의 요청(`approvalStore`)과 한 저장소에 섞지 않는다 — 섞으면 같은 id 의 두 요청이 서로를 지우고 답이 엉뚱한 허브로 간다.
 */
const machineStores = new Map<string, ApprovalStore>();

/** 그 머신의 저장소(없으면 만든다 — 그리는 동안 불러도 된다, 알림을 내지 않는다). */
export function approvalStoreFor(machine: string): ApprovalStore {
  let store = machineStores.get(machine);
  if (!store) {
    store = createApprovalStore();
    machineStores.set(machine, store);
  }
  return store;
}

/**
 * 지금 듣는 머신의 저장소(머신 → 저장소). 「승인 대기」 칸(pending-approvals.tsx)이 읽어 그 머신의 요청도 보인다. 듣는 쪽
 * (approvals-host.tsx 의 `WindowApprovals`)이 듣는 동안 [`listening`] 으로 올린다.
 */
export const machineApprovalStores = createStore<Readonly<Record<string, ApprovalStore>>>(
  () => ({}),
);

/** 그 머신의 저장소를 듣는 동안 올린다. 돌려준 함수가 내린다. */
export function listening(machine: string, store: ApprovalStore): () => void {
  machineApprovalStores.setState((s) => ({ ...s, [machine]: store }));
  // 내릴 때는 바꿔치기다 — `setState` 의 기본은 합치기라 뺀 머신이 남는다.
  return () =>
    machineApprovalStores.setState((s) => {
      if (s[machine] !== store) return s;
      const { [machine]: _gone, ...rest } = s;
      return rest;
    }, true);
}

export function resetApprovals(store: ApprovalStore = approvalStore): void {
  store.setState(EMPTY, true);
}

/**
 * 온 요청을 넣는다. 처음 보는 내용이면 참. 같은 id 로 같은 내용이 다시 온 것(듣기를 다시 열었을 때)은 아무것도 바꾸지 않는다 — 사람이
 * 읽던 것 그대로다. 내용이 다르면 새 요청으로 다룬다: 번호가 바뀌고, Esc 로 닫아 둔 것도 다시 뜬다.
 *
 * 지금 Host 는 떠 있는 요청의 내용을 바꾸지 않는다(crates/pw-mcp/src/approval.rs — id 는 하나씩 늘고 다시 보낼 때는 같은 사본이다).
 * 다만 id 는 Host 가 다시 뜨면 1 부터라 겹칠 수 있고, 다른 머신의 Host 는 이 앱과 판이 다를 수 있어 창이 스스로 지킨다.
 */
export function opened(store: ApprovalStore, request: McpApprovalRequest): boolean {
  const before = store.getState().requests.find((r) => r.id === request.id);
  if (before && JSON.stringify(before) === JSON.stringify(request)) return false;
  store.setState((s) => {
    const dismissed = new Set(s.dismissed);
    dismissed.delete(request.id);
    return {
      requests: [...s.requests.filter((r) => r.id !== request.id), request].sort(
        (a, b) => a.id - b.id,
      ),
      dismissed,
      shown: new Map(s.shown).set(request.id, ++lastShown),
    };
  });
  return true;
}

/** 그 요청이 끝났다(Host 의 닫힘 · 답함 · 시한). */
export function closed(store: ApprovalStore, id: number): void {
  store.setState((s) => {
    if (!s.requests.some((r) => r.id === id)) return s;
    const dismissed = new Set(s.dismissed);
    dismissed.delete(id);
    const shown = new Map(s.shown);
    shown.delete(id);
    return {
      shown,
      requests: s.requests.filter((r) => r.id !== id),
      dismissed,
      front: s.front === id ? undefined : s.front,
    };
  });
}

/** Esc — 다이얼로그만 닫는다. */
export function dismiss(store: ApprovalStore, id: number): void {
  store.setState((s) => ({
    dismissed: new Set(s.dismissed).add(id),
    front: s.front === id ? undefined : s.front,
  }));
}

/** 목록 · OS 알림에서 그 요청을 다시 연다(이미 떠 있던 요청이어도 다시 잠근다 — `revealed`). 없는 요청이면 아무것도 하지 않는다. */
export function reveal(store: ApprovalStore, id: number): void {
  store.setState((s) => {
    if (!s.requests.some((r) => r.id === id)) return s;
    const dismissed = new Set(s.dismissed);
    dismissed.delete(id);
    return { dismissed, front: id, revealed: s.revealed + 1 };
  });
}

/** `now`(Unix 밀리초)에 시한이 끝난 요청을 뺀다. */
export function expire(store: ApprovalStore, now: number): void {
  for (const r of store.getState().requests) if (r.expiresAt <= now) closed(store, r.id);
}

/** 다이얼로그가 보일 요청. */
export function currentRequest(state: ApprovalsState): McpApprovalRequest | undefined {
  const front = state.requests.find((r) => r.id === state.front);
  return front ?? state.requests.find((r) => !state.dismissed.has(r.id));
}

/** 답한다 — 저장소에서 곧바로 빼고 Host 에 보낸다. */
export function answerApproval(
  client: RpcClient,
  store: ApprovalStore,
  id: number,
  answer: McpApprovalAnswer,
): void {
  closed(store, id);
  client.call("mcp.approval.answer", { id, answer }).catch((error: unknown) => {
    // 그사이 Host 가 거뒀으면(시한 · 세션 끊김 · 호출 취소) not found 다.
    console.warn(LOG, "could not answer the approval request", id, error);
  });
}

/**
 * `mcp.approvals` 를 열어 두고 저장소를 채운다. `onOpen` 은 새로 온 요청마다(OS 알림). 스트림이 끊기면 경고를 남기고 저장소를
 * 비운다 — Host 는 듣는 창이 없는 것으로 보고 그 요청들을 거둔다(답할 길이 없는 다이얼로그를 남기지 않는다). 돌려준 함수가 닫는다.
 */
export function listenApprovals(
  client: RpcClient,
  projectId: string | null,
  store: ApprovalStore,
  onOpen?: (request: McpApprovalRequest) => void,
): () => void {
  const abort = new AbortController();
  void (async () => {
    try {
      const params = projectId === null ? {} : { projectId };
      for await (const event of client.stream("mcp.approvals", params, { signal: abort.signal })) {
        if (abort.signal.aborted) return;
        if (event.kind === "closed") {
          closed(store, event.id);
          continue;
        }
        if (opened(store, event.request)) onOpen?.(event.request);
      }
    } catch (error) {
      if (!abort.signal.aborted)
        console.warn(LOG, "stopped listening for approval requests", error);
    } finally {
      if (!abort.signal.aborted) resetApprovals(store);
    }
  })();
  return () => {
    abort.abort();
    resetApprovals(store);
  };
}
