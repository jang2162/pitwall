// pw-rpc 이벤트 구독 → 쿼리 무효화(docs/design/02-tech-stack.md 「UI 상태」 행: 코어 이벤트 스트림 → 쿼리 캐시 무효화).
//
// 규칙 하나가 토픽 하나에 무효화할 쿼리 키(접두사)를 붙인다. 무효화된 쿼리 중 화면에 붙어 있는 것만 다시 불린다.
// 구독이 열리면 규칙의 키를 한 번 무효화한다 — 구독 전에 받아 둔 응답은 그 사이의 이벤트를 놓쳤을 수 있다.
// 구독 하나는 범위 하나만 받는다(crates/pw-rpc/src/events.rs 머리 주석). 프로젝트 이벤트와 Host 범위 이벤트(전역 설정
// 변경 등)를 둘 다 받는 창은 이것을 범위마다 한 번씩 부른다.
//
// 구독은 토픽 하나라도 호출자의 role 에 열려 있지 않으면 통째로 거절된다(pw_rpc 의 `events.subscribe`). 좁은 role 의 토픽(`[Owner]` 만
// — 예: `mcp.activity`)은 규칙에 `group` 을 달아 따로 구독한다 — 그 구독이 거절돼도(readonly · mobile 연결) 다른 토픽은 받는다
// (18-m7-plan M7-29, m7-02-review 권고 1).
//
// 구독이 이벤트 하나를 받지 못하면(`events.dropped` — 원격 링크의 틀 상한을 넘는 이벤트, 19-v1-plan V1-17) 그 토픽의 키를 통째로
// 무효화한다 — 놓친 이벤트가 무엇을 바꿨는지 모르므로 다시 읽는다.

import type { EventMessage, EventsDropped, RpcClient, Subscription } from "@pitwall/rpc-client";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

export interface InvalidationRule {
  topic: string;
  /** 이 토픽이 무효화하는 쿼리 키(접두사). 구독이 열릴 때도 이것을 무효화한다. */
  keys: readonly QueryKey[];
  /** 이벤트 payload 로 무효화할 키를 좁힌다. 없으면 `keys` 를 쓴다. */
  narrow?(event: EventMessage): readonly QueryKey[];
  /**
   * 구독 묶음. 같은 묶음의 토픽은 한 구독으로 연다. role 이 좁은 토픽(`[Owner]` 만)은 이름을 달아 따로 연다 — 머리 주석. 없으면 기본
   * 묶음이다.
   */
  group?: string;
}

export interface EventInvalidation {
  /** 구독이 열리면 풀린다. 구독이 실패해도 풀린다(실패는 경고로 남긴다). */
  readonly ready: Promise<void>;
  /** 구독을 닫는다. 그 뒤에 도착한 이벤트는 무효화하지 않는다. */
  dispose(): void;
}

/** `projectId` 가 `null` 이면 Host 범위를 구독한다. 규칙의 `group` 마다 구독 하나다. */
export function connectEventInvalidation(
  client: RpcClient,
  queryClient: QueryClient,
  projectId: string | null,
  rules: readonly InvalidationRule[],
): EventInvalidation {
  const groups = new Map<string, InvalidationRule[]>();
  for (const rule of rules) {
    const key = rule.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), rule]);
  }
  const parts = [...groups.values()].map((group) =>
    subscribeGroup(client, queryClient, projectId, group),
  );
  return {
    ready: Promise.all(parts.map((p) => p.ready)).then(() => {}),
    dispose() {
      for (const p of parts) p.dispose();
    },
  };
}

function subscribeGroup(
  client: RpcClient,
  queryClient: QueryClient,
  projectId: string | null,
  rules: readonly InvalidationRule[],
): EventInvalidation {
  const topics = [...new Set(rules.map((r) => r.topic))];
  let disposed = false;
  let subscription: Subscription | undefined;

  const invalidate = (keys: readonly QueryKey[]) => {
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };

  const onEvent = (event: EventMessage) => {
    if (disposed) return;
    for (const rule of rules) {
      if (rule.topic !== event.topic) continue;
      invalidate(rule.narrow?.(event) ?? rule.keys);
    }
  };
  // 이벤트 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17): 그 토픽의 키를 통째로 무효화한다(모르면 묶음 전부).
  const onDropped = ({ topic }: EventsDropped) => {
    if (disposed) return;
    for (const rule of rules) if (topic === null || rule.topic === topic) invalidate(rule.keys);
  };

  const ready =
    topics.length === 0
      ? Promise.resolve()
      : client
          .subscribe(projectId === null ? { topics } : { projectId, topics }, onEvent, onDropped)
          .then((opened) => {
            subscription = opened;
            // 구독이 열리기 전에 dispose 됐으면 연 즉시 닫는다.
            if (disposed) {
              void opened.unsubscribe().catch(() => {});
              return;
            }
            for (const rule of rules) invalidate(rule.keys);
          })
          .catch((error: unknown) => console.warn("[rpc] 이벤트 구독 실패", topics, error));

  return {
    ready,
    dispose() {
      if (disposed) return;
      disposed = true;
      void subscription?.unsubscribe().catch(() => {});
    },
  };
}
