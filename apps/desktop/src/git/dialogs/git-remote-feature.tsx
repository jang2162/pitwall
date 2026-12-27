// 프로젝트 창의 원격 · 위험 작업 다이얼로그(13-m2-plan.md M2-20)를 한데 붙인다. 액션:
//
// - `git.push.open`(⌘⇧K): 푸시 다이얼로그. 인자 `{ branch?: string }` 로 보낼 브랜치를 고를 수 있다(없으면 HEAD 의 브랜치) — 커밋
//   툴 윈도우의 「커밋 후 푸시」(M2-16)가 이 id 로 부른다.
// - `git.pull.open`(⌘T): 풀 옵션 · 업데이트 다이얼로그.
// - `git.fetch`: 원격 전부를 가져온다(인증은 askpass 로 창에 묻는다). 가져오는 동안 「가져오는 중」 진행 알림(`useProgressNotify`)에
//   [취소] 를 단다 — 토스트 · 알림 툴 윈도우의 [취소] 가 같은 단추로 그 호출을 취소해(`request.cancel`) Host 가 git 을 끝낸다(실기
//   V1 1회차 F-5). 끝나면 그 진행 알림을 걷고(O-5), [취소] 로 끈 fetch 는 기록에 「가져오기를 취소했다」 로 남는다. 그동안 그 머신을 쥔다(활성
//   체크아웃을 바꿔도 「가져왔다」 가 온다 — 풀 · 푸시 다이얼로그와 같다, 19-v1-plan.md V1-01).
// - 다른 머신의 체크아웃에서 연 푸시 · 풀 다이얼로그의 제목과 셋의 진행 · 결과 알림은 그 머신 이름(Desktop 별명, `useMachineName`)을
//   앞에 단다(실기 V1 e2e1 4절, 10-ui.md 「Git」). 다이얼로그는 지금 활성 체크아웃의 연결로 부르므로 제목도 그 머신이고, 결과 알림은
//   보낸 때의 머신이다 — 보내는 동안 활성 체크아웃을 바꿔도 결과는 보낸 머신으로 알린다.
// - `git.undo.offer`(인자가 있어야만 돈다): ref 를 옮긴 쓰기의 결과 `{ move: GitRefMove, mode?: "soft" | "mixed" | "keep" }` 를
//   알림으로 알리고 [되돌리기] 를 단다(undo.ts). 다른 행(amend 의 M2-16 등)이 이 부품을 import 하지 않고 부른다. mode 를 주지 않으면
//   keep 이다.
//
// 부르는 연결은 프로젝트 창의 연결이다 — 웰컴 · 설정 창은 git 쓰기를 부르지 않는다.

import type { Action } from "@pitwall/keymap";
import { type GitRefMove, RpcCallError } from "@pitwall/rpc-client";
import { useMemo, useRef, useState } from "react";

import { useCheckoutHosts } from "../../checkout/checkout-hosts";
import { LOCAL_MACHINE, useMachineName } from "../../checkout/machine-mark";
import { useKeymap, useRegisterActions } from "../../keymap/keymap-provider";
import { useNotify, useProgressNotify } from "../../notifications/notifications";
import { activeWorktree, useActiveMachine } from "../../open-with/active-worktree";
import { useHost } from "../../rpc/host";
import { windowBranch } from "../branch-state";
import { useGitDialogs } from "./git-dialogs";
import { PullDialog } from "./pull-dialog";
import { type PushInput, PushDialog } from "./push-dialog";
import { type GitDialogStrings, useGitDialogStrings } from "./strings";
import { GIT_FAILED, type UndoDeps, type UndoMode, errorText, offerUndo } from "./undo";

const MODES: readonly string[] = ["soft", "mixed", "keep"] satisfies UndoMode[];

function isMove(value: unknown): value is GitRefMove {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  const hash = (v: unknown) => v === null || typeof v === "string";
  return typeof m.refName === "string" && hash(m.previous) && hash(m.current);
}

/** `git.undo.offer` 의 인자. 맞지 않으면 `undefined`. */
export function undoOfferArgs(args: unknown): { move: GitRefMove; mode: UndoMode } | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const { move, mode } = args as { move?: unknown; mode?: unknown };
  if (!isMove(move)) return undefined;
  if (mode !== undefined && !MODES.includes(mode as string)) return undefined;
  return { move, mode: (mode as UndoMode | undefined) ?? "keep" };
}

export function remoteActions({
  strings,
  openPush,
  openPull,
  fetch,
  offer,
}: {
  strings: GitDialogStrings["actions"];
  openPush(input: PushInput): void;
  openPull(): void;
  fetch(): void;
  offer(args: unknown): void;
}): Action[] {
  return [
    {
      id: "git.push.open",
      label: strings.push,
      keywords: ["Push", "Git Push"],
      run: (args) => {
        const branch = (args as { branch?: unknown } | undefined)?.branch;
        openPush(typeof branch === "string" ? { branch } : {});
      },
    },
    {
      id: "git.pull.open",
      label: strings.pull,
      keywords: ["Update Project", "Pull", "Git Pull"],
      run: openPull,
    },
    { id: "git.fetch", label: strings.fetch, keywords: ["Fetch", "Git Fetch"], run: fetch },
    { id: "git.undo.offer", label: "git.undo.offer", args: true, run: offer },
  ];
}

export function GitRemoteFeature({ projectId }: { projectId: string }) {
  const T = useGitDialogStrings();
  const { client } = useHost();
  const { registry } = useKeymap();
  const notify = useNotify();
  const notifyProgress = useProgressNotify();
  const dialogs = useGitDialogs();
  const hosts = useCheckoutHosts();
  const machine = useActiveMachine();
  const machineName = useMachineName();
  const [open, setOpen] = useState<{ kind: "push"; input: PushInput } | { kind: "pull" }>();

  // 동작은 누른 때의 값을 읽는다.
  const live = useRef({ client, T, dialogs, notify, notifyProgress, hosts, machine, machineName });
  live.current = { client, T, dialogs, notify, notifyProgress, hosts, machine, machineName };
  // 다이얼로그 · 알림에 달 머신 이름. 이 컴퓨터면 `undefined`(달지 않는다).
  const nameOf = (machine: string) =>
    machine === LOCAL_MACHINE ? undefined : live.current.machineName(machine);
  // 그 체크아웃의 머신을 쥔다(누른 때의 머신). 돌려준 함수로 놓는다.
  const hold = () => {
    const { hosts, machine } = live.current;
    return hosts?.retain(machine) ?? (() => {});
  };
  const undoDeps = (): UndoDeps | undefined => {
    const { client, T, dialogs, notify } = live.current;
    if (!client) return undefined;
    const worktree = activeWorktree();
    return {
      client,
      projectId,
      ...(worktree !== undefined && { worktree }),
      confirm: dialogs.confirm,
      notify,
      strings: T,
    };
  };

  const actions = useMemo(
    () =>
      remoteActions({
        strings: T.actions,
        openPush: (input) => setOpen({ kind: "push", input }),
        openPull: () => setOpen({ kind: "pull" }),
        fetch: () => {
          const { client, T, notify, notifyProgress } = live.current;
          if (!client) return;
          // 머신은 누른 때의 것을 굳히되 이름은 알릴 때 읽는다 — 창을 막 열어 이름을 아직 모를 때 눌러도 결과 알림은 그사이 읽힌
          // 이름을 단다(v1-tail 리뷰 R5).
          const at = live.current.machine;
          const on = (text: string) => T.common.onMachine(nameOf(at), text);
          const abort = new AbortController();
          const release = hold();
          const running = notifyProgress({
            title: on(T.fetch.running),
            cancel: { label: T.fetch.cancel, run: () => abort.abort() },
            cancelled: on(T.fetch.cancelled),
          });
          client
            .call(
              "git.fetch",
              { projectId, worktree: activeWorktree() ?? null },
              { signal: abort.signal },
            )
            .then(
              () => {
                windowBranch().refresh();
                notify({ level: "info", title: on(T.fetch.done) });
              },
              (e: unknown) => {
                // 끈 fetch 는 진행 행이 「가져오기를 취소했다」 로 남는다(`cancelled`).
                if (abort.signal.aborted) return;
                // git 의 거절은 쓰기 Task 의 실패 알림이 원문을 이미 보였다.
                if (e instanceof RpcCallError && e.code === GIT_FAILED) return;
                notify({
                  level: "error",
                  title: on(T.common.failed(T.actions.fetch)),
                  body: errorText(e),
                });
              },
            )
            .finally(() => {
              running.end();
              release();
            });
        },
        offer: (args) => {
          const parsed = undoOfferArgs(args);
          const deps = undoDeps();
          if (!parsed || !deps) {
            console.warn("[git] git.undo.offer needs { move, mode? }", args);
            return;
          }
          offerUndo(deps, parsed.move, { kind: "head", mode: parsed.mode });
        },
      }),
    // `undoDeps` 는 `live` 를 읽는다 — 문구가 바뀔 때만 다시 등록한다.
    [T, projectId],
  );
  useRegisterActions(actions);

  const deps = undoDeps();
  return (
    <>
      {open?.kind === "push" && deps && (
        <PushDialog
          initial={open.input}
          onClose={() => setOpen(undefined)}
          deps={{
            ...deps,
            refs: () => windowBranch().get().refs,
            ...(registry.isEnabled("git.pull.open") && {
              pull: () => void registry.run("git.pull.open"),
            }),
            // 보내는 동안 그 머신을 쥔다 — 활성 체크아웃을 바꿔도 그 연결이 닫히지 않는다(V1-01).
            hold,
            machine: nameOf(machine),
          }}
        />
      )}
      {open?.kind === "pull" && deps && (
        <PullDialog
          onClose={() => setOpen(undefined)}
          deps={{
            ...deps,
            refs: () => windowBranch().get().refs,
            // 업데이트하는 동안 그 머신을 쥔다 — 활성 체크아웃을 바꿔도 그 연결이 닫히지 않는다(실기 O-10).
            hold,
            machine: nameOf(machine),
          }}
        />
      )}
      {dialogs.element}
    </>
  );
}
