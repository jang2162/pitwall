// 원격 호스트를 붙이는 ssh 의 질문(호스트 키 확인 · 암호 — `remote.prompts`)을 받는 화면(08-remote-mobile.md 「설치 & 페어링」 의 「질문을
// 받는 탭」). 새 탭 화면과 프로젝트 탭이 하나씩 둔다. 링크는 탭이 바뀌어도 다시 붙을 수 있어, 원격을 쓰지 않는 탭도 듣는다.
//
// - 모든 탭이 듣고 **보이는 탭만** 다이얼로그를 그린다. 숨은 탭에 뜬 질문은 사람이 모르고, 링크를 쥔 탭이 숨어 있을 수도 있다. 탭을 바꾸면
//   보이게 된 탭이 이어서 묻는다(치던 값은 옮기지 않는다).
// - 창이 둘이면 보이는 탭도 둘이다. 앞에 있는 창(없으면 마지막으로 앞에 있던 창)의 것만 묻는다 — 어느 창인지는 Rust 가 탭 목록에 싣는다
//   (`TabList.front`). 답하면 Host 가 모두에 닫힘을 보내 다른 창의 줄에서도 빠진다(crates/pw-git/src/write/prompt.rs).
// - 듣기는 이 창의 Host 범위 연결로 한다(`remote.*` 는 프로젝트 연결을 받지 않는다). 답의 값은 남기지 않는다.

import type { GitPromptAnswer } from "@pitwall/rpc-client";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";

import { AskpassDialog, type AskpassPrompt, useAskpassTurn } from "../git/git-prompts";
import { TabsNativeContext } from "../tabs/native";
import { useTabList } from "../tabs/tab-strip";
import { useLinkHost } from "./checkout-hosts";

const LOG = "[remote]";

function onVisibility(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** 이 탭이 보이는가. 숨은 탭의 웹뷰는 `hidden` 이다(20-project-tabs.md 「스파이크로 잰 것」). */
function useTabVisible(): boolean {
  return useSyncExternalStore(onVisibility, () => document.visibilityState !== "hidden");
}

export function RemotePrompts() {
  const { client } = useLinkHost();
  const [queue, setQueue] = useState<readonly AskpassPrompt[]>([]);
  useEffect(() => {
    if (!client) return;
    setQueue([]);
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of client.stream("remote.prompts", null, { signal: abort.signal })) {
          if (abort.signal.aborted) return;
          if (event.kind === "closed") {
            setQueue((q) => q.filter((p) => p.promptId !== event.promptId));
          } else if (event.prompt.request.kind === "askpass") {
            const { promptId, request } = event.prompt;
            const { text, hint, remoteHost } = request;
            setQueue((q) => [...q, { promptId, text, hint, remoteHost }]);
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn(LOG, "stopped listening for remote prompts", error);
      }
    })();
    return () => abort.abort();
  }, [client]);
  const visible = useTabVisible();
  // 목록을 아직 받지 못했으면 묻는다 — 아무도 묻지 않는 것보다 낫다.
  const front = useTabList(useContext(TabsNativeContext))?.front ?? true;
  const current = visible && front ? queue[0] : undefined;
  const mine = useAskpassTurn(current !== undefined);
  if (!current || !client || !mine) return null;
  const answer = (reply: GitPromptAnswer) => {
    setQueue((q) => q.filter((p) => p.promptId !== current.promptId));
    client
      .call("remote.prompt.answer", { promptId: current.promptId, answer: reply })
      .catch((error: unknown) =>
        console.warn(LOG, "could not answer the remote prompt", current.promptId, error),
      );
  };
  return <AskpassDialog key={current.promptId} asker="ssh" prompt={current} onAnswer={answer} />;
}
