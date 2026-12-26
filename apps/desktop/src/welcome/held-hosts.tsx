// 사람이 [연결] 로 연 원격 호스트를 이 새 탭 창이 붙잡는다(docs/design/10-ui.md 2.9 「체크아웃 고르기 · 머신 표지 (M7)」). 붙잡는 것은
// `remote.connect` 스트림이고, 쓰는 창이 없어지면 Host 가 링크를 닫는다. 원격 호스트 화면이 아니라 창에 두는 까닭: 다른 머신의 요청에 답하러 왼쪽
// 메뉴의 현황으로 옮기는 순간 링크가 닫히면 그 요청이 거부로 끝난다.
//
// 놓는 때: [연결 해제] 를 눌렀을 때, 스트림을 열지 못했을 때, 이 탭이 닫히거나 프로젝트로 바뀔 때. 새 탭을 열었다고 스스로 연결하지 않는다.

import type { RemoteStatus } from "@pitwall/rpc-client";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useHost } from "../rpc/host";

const LOG = "[remote]";

export interface HeldHosts {
  /** 붙잡은 호스트의 이름. */
  readonly names: readonly string[];
  /** 붙잡은 호스트의 지금 상태. 아직 오지 않았으면 없다. */
  readonly status: Readonly<Record<string, RemoteStatus>>;
  hold(name: string): void;
  release(name: string): void;
  onStatus(name: string, status: RemoteStatus): void;
}

export function useHeldHosts(): HeldHosts {
  const [names, setNames] = useState<readonly string[]>([]);
  const [status, setStatus] = useState<Readonly<Record<string, RemoteStatus>>>({});
  const hold = useCallback(
    (name: string) => setNames((now) => (now.includes(name) ? now : [...now, name])),
    [],
  );
  const release = useCallback((name: string) => {
    setNames((now) => now.filter((n) => n !== name));
    setStatus((now) => Object.fromEntries(Object.entries(now).filter(([n]) => n !== name)));
  }, []);
  const onStatus = useCallback(
    (name: string, next: RemoteStatus) => setStatus((now) => ({ ...now, [name]: next })),
    [],
  );
  return useMemo(
    () => ({ names, status, hold, release, onStatus }),
    [names, status, hold, release, onStatus],
  );
}

/** 붙잡은 호스트마다 스트림을 열어 둔다. 창이 사는 동안 그려 둔다. */
export function HeldHostUses({ held }: { held: HeldHosts }) {
  return held.names.map((name) => (
    <HostUse key={name} name={name} onStatus={held.onStatus} onFailed={held.release} />
  ));
}

/** StrictMode 의 붙였다 떼기는 열기 · 닫기의 짝이다. */
function HostUse({
  name,
  onStatus,
  onFailed,
}: {
  name: string;
  onStatus(name: string, status: RemoteStatus): void;
  onFailed(name: string): void;
}) {
  const { client } = useHost();
  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const status of client.stream(
          "remote.connect",
          { name },
          { signal: abort.signal },
        )) {
          if (abort.signal.aborted) return;
          onStatus(name, status);
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        console.warn(LOG, "the connection stream ended", name, error);
        onFailed(name);
      }
    })();
    return () => abort.abort();
  }, [client, name, onStatus, onFailed]);
  return null;
}
