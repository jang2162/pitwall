// LSP 기능 행의 `services.subscribe`(src/lsp/lsp-sessions.ts): 창의 프로젝트 범위 이벤트를 듣는다. 창의 Host 연결이 아직 없으면
// 던지지 않고 기다렸다가 연결이 생기면 붙인다 — 기능 행은 뷰 플러그인 생성자에서 부르므로 던지면 그 뷰 구성이 깨진다(재리뷰 N-4).
// 구독은 비동기로 붙으므로 붙기 전에 해제하면 붙자마자 뗀다. 연결이 바뀌면(링크가 끊겨 다시 붙음 · 창의 Host 연결이 새로 생김)
// 살아 있는 구독을 옛 연결에서 걷고 새 연결에 다시 건다 — 끊긴 연결에 붙은 채 남아 이벤트를 놓치지 않게(18-m7-plan M7-35,
// M7-31 리뷰 R5). 연결이 없어지면(`undefined`) 다음 연결을 기다린다.

import type { EventMessage, SubscribeParams, Subscription } from "@pitwall/rpc-client";

export interface SubscribeClient {
  subscribe(
    params: SubscribeParams,
    listener: (event: EventMessage) => void,
    onDropped?: () => void,
  ): Promise<Subscription>;
}

export interface ProjectSubscriptions {
  /** 창의 Host 연결이 생기거나 바뀌었다. 기다리던 구독을 붙이고, 옛 연결의 구독은 걷어 새 연결에 다시 건다. `undefined` 면 걷고
   * 다음 연결을 기다린다. */
  connect(client: SubscribeClient | undefined): void;
  /** 이 창의 프로젝트의 이벤트 `topics` 를 듣는다. 해제 함수를 돌려준다. */
  subscribe(
    topics: readonly string[],
    listener: (event: EventMessage) => void,
    /** 이벤트 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17). 없으면 rpc-client 가 경고만 남긴다. */
    onDropped?: () => void,
  ): () => void;
}

function subscribeOn(
  client: SubscribeClient,
  projectId: string,
  topics: readonly string[],
  listener: (event: EventMessage) => void,
  onDropped: (() => void) | undefined,
): () => void {
  let closed = false;
  let subscription: Subscription | undefined;
  client
    .subscribe(
      { projectId, topics: [...topics] },
      (event) => {
        if (!closed) listener(event);
      },
      onDropped &&
        (() => {
          if (!closed) onDropped();
        }),
    )
    .then((s) => {
      subscription = s;
      if (closed) void s.unsubscribe().catch(() => {});
    })
    .catch((e: unknown) => console.warn("[lsp] subscription failed", topics, e));
  return () => {
    closed = true;
    void subscription?.unsubscribe().catch(() => {});
  };
}

export function projectSubscriptions(projectId: string): ProjectSubscriptions {
  let client: SubscribeClient | undefined;
  /** 살아 있는 구독마다 — 연결이 바뀌면 옛 연결의 것을 걷고 새 연결에 다시 건다. */
  const live = new Set<(next: SubscribeClient | undefined) => void>();
  return {
    connect(next) {
      if (next === client) return;
      client = next;
      for (const move of live) move(next);
    },
    subscribe(topics, listener, onDropped) {
      let detach: (() => void) | undefined;
      const move = (c: SubscribeClient | undefined) => {
        detach?.();
        detach = c ? subscribeOn(c, projectId, topics, listener, onDropped) : undefined;
      };
      live.add(move);
      move(client);
      return () => {
        live.delete(move);
        detach?.();
        detach = undefined;
      };
    },
  };
}
