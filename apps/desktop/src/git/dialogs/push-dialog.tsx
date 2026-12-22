// 푸시 다이얼로그(⌘⇧K, 액션 `git.push.open` — 13-m2-plan.md M2-20 · M2-09 판정 문장, 결정 M2-D6).
//
// - 보내기 전에 `git.push.plan` 을 보인다: 보낼 곳(브랜치 → 원격 : 원격 ref)과 그것을 정한 것, 터미널의 `git push` 와의 차이
//   (`terminal` — 보통 `null`), git 이 거절할 상황이면 그 까닭과 후보(고르면 그 후보를 `remoteRef` 로 다시 계획한다). 보낼 커밋은
//   `git.push.commits`(원격에 있다고 아는 마지막 커밋 `lease.commit` 부터).
// - 보낼 때는 계획에 쓴 입력 그대로에 계획의 브랜치(`branch` — 그사이 체크아웃해도 계획한 브랜치가 간다)와 그 계획의 `remote` ·
//   `remoteRef` 를 `expectedTarget` 으로 싣는다 — 계획 뒤에 설정이 바뀌어
//   대상이 달라졌으면 Host 가 `-32004` 로 아무것도 보내지 않고, 다이얼로그는 계획을 다시 보인다(`2102` 도 같다). 대상을 입력
//   `remoteRef` 로 고정해 보내지 않는다 — 그러면 그 검사가 늘 맞아 바뀐 설정을 못 본다.
// - force 는 force-with-lease 하나뿐이다: 「강제 푸시」 를 고르면 보내기 전에 위험 다이얼로그로 묻고, `forceWithLease` 에 계획의
//   `lease.commit`(창이 마지막으로 본 원격 해시)을 싣는다. 원격 추적 ref 가 없으면(원격에 아직 없는 브랜치) 덮을 것이 없어 칸을 끈다.
// - git 이 거절하면(`2004`, 앞선 원격 등) 그 원문을 다이얼로그에 그대로 보이고 [풀…] 을 단다(`git.pull.open`). 원문을 해석하지
//   않는다 — 어느 거절이든 [풀…] 을 보인다.
// - 보낸 뒤에는 결과의 실제 대상(브랜치 → 원격 : 원격 ref)과 보낸 refspec, 터미널과의 차이를 알림으로 보인다.
// - 보내는 동안은 그 머신을 쥔다(`hold` — 활성 체크아웃을 바꿔도 그 연결이 닫혀 결과를 잃지 않게, 풀 다이얼로그와 같다). [취소]
//   (Esc · 바깥 누르기)는 그 호출을 취소한다(`request.cancel`). Host 는 팩을 보내기 시작하기 전이면 git 을 끝내고(`CANCELLED` — 닫는다),
//   그 뒤면 끝까지 보내 그 결과에 다시 읽은 원격 ref(`afterCancel`)를 싣는다 — 그래서 취소한 뒤에도 답을 기다린다(`awaitAnswer`,
//   「취소하는 중…」). 연결이 끊기면 보냈는지 모른다고 보인다(19-v1-plan.md V1-01). 팩을 보내기 시작해 Host 가 그 쓰기 Task 를 「취소할
//   수 없음」 으로 알리면(`task.progress` 의 `cancellable: false` — 보내는 동안 그 연결로 듣는다) [취소] 는 「취소할 수 없음 — 끝을
//   기다린다」 로 꺼진다(실기 V1 1회차 O-4).

import * as Dialog from "@radix-ui/react-dialog";
import {
  ERROR_CODE,
  type GitPushAfterCancel,
  type GitPushCommits,
  type GitPushPlanResult,
  type GitPushTerminal,
  type GitRefs,
  RpcCallError,
  type RpcClient,
} from "@pitwall/rpc-client";
import { useEffect, useRef, useState } from "react";

import { useKeymapPopup } from "../../keymap/keymap-provider";
import type { NotificationInput } from "../../notifications/notifications";
import { Button } from "../../ui/button";
import { type GitConfirm, SHEET } from "./git-dialogs";
import { type GitDialogStrings, useGitDialogStrings } from "./strings";
import { GIT_FAILED, errorText, shortHash } from "./undo";

/** `crates/pw-git/src/remote/mod.rs` 의 `code::PUSH_REFUSED`. */
export const PUSH_REFUSED = 2102;
/** `code::PUSH_OUTCOME_UNKNOWN` — 끄는 사이에 팩을 보내기 시작해 보냈는지 모른다(`data.reason: "outcomeUnknown"`). */
export const PUSH_OUTCOME_UNKNOWN = 2103;
/** push 쓰기 Task 의 제목(`crates/pw-git/src/remote/mod.rs` 의 `WriteRequest::title`). */
export const PUSH_TASK_TITLE = "task-title-git-push";

/**
 * 보내는 동안 그 연결의 push Task 가 「취소할 수 없음」 이 되면 `onUncancellable` 을 부른다. 보내기 시작한 뒤 처음 본 push Task 하나만
 * 따른다(같은 프로젝트의 다른 push 와 섞지 않는다). 구독이 실패하면 경고만 남긴다 — 단추가 「취소하는 중…」 에 머물 뿐이다. 돌려준
 * 함수가 구독을 걷는다.
 */
export function watchPushTask(
  client: RpcClient,
  projectId: string,
  onUncancellable: () => void,
): () => void {
  let task: number | undefined;
  let stopped = false;
  const opened = client.subscribe({ projectId, topics: ["task.progress"] }, (event) => {
    if (stopped) return;
    const payload = event.payload as { taskId?: unknown; title?: unknown; cancellable?: unknown };
    if (payload.title !== PUSH_TASK_TITLE || typeof payload.taskId !== "number") return;
    task ??= payload.taskId;
    if (payload.taskId === task && payload.cancellable === false) onUncancellable();
  });
  opened.catch((error: unknown) => console.warn("[git] could not follow the push task", error));
  return () => {
    stopped = true;
    opened.then((s) => s.unsubscribe()).catch(() => {});
  };
}

/** 보낼 커밋을 보이는 수. */
export const COMMITS_SHOWN = 100;

/** 계획 · 보내기에 함께 넘기는 입력. 후보를 고르면 `remoteRef` 가 생긴다. */
export interface PushInput {
  branch?: string;
  remoteRef?: string;
}

export interface PushDeps {
  client: RpcClient;
  projectId: string;
  worktree?: string;
  /** 지금 ref(창의 `windowBranch()`) — upstream 이 있는지 본다. */
  refs(): GitRefs | undefined;
  confirm(question: GitConfirm): Promise<boolean>;
  notify(input: NotificationInput): void;
  /** [풀…]. 없으면 단추가 없다. */
  pull?: () => void;
  /** 보내는 동안 그 체크아웃의 머신을 쥔다. 돌려준 함수로 놓는다. */
  hold?(): () => void;
  /** 다른 머신의 체크아웃이면 그 이름 — 제목 · 결과 알림 앞에 단다. 이 컴퓨터면 없다. */
  machine?: string | undefined;
}

/** 취소가 늦었을 때(팩을 보내기 시작한 뒤) 끝난 뒤 다시 읽은 원격. */
export function afterCancelLine(
  T: GitDialogStrings["push"],
  after: GitPushAfterCancel,
  remoteRef: string,
): string {
  if (after.unread !== null) return T.remoteUnread(after.unread);
  if (after.remoteCommit === null) return T.remoteGone(remoteRef);
  return T.remoteNow(remoteRef, shortHash(after.remoteCommit));
}

/** 끈 직후 읽은 원격(2103) — 그 뒤 원격이 바꿀 수 있다고 함께 적는다. */
function rightAfterLine(
  T: GitDialogStrings["push"],
  after: GitPushAfterCancel,
  remoteRef: string,
): string {
  if (after.unread !== null) return T.remoteUnread(after.unread);
  if (after.remoteCommit === null) return T.rightAfterGone(remoteRef);
  return T.rightAfter(remoteRef, shortHash(after.remoteCommit));
}

/** `data.afterCancel` — 지점 뒤에 취소된 push 의 실패(`2004`), 또는 보냈는지 모름(`2103`). */
function failedAfterCancel(e: RpcCallError): GitPushAfterCancel | undefined {
  const data = e.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const after = (data as Record<string, unknown>).afterCancel;
  return typeof after === "object" && after !== null ? (after as GitPushAfterCancel) : undefined;
}

/** 터미널과의 차이를 줄로. */
export function terminalLines(T: GitDialogStrings["push"], terminal: GitPushTerminal): string[] {
  const lines = [T.terminalDefault(terminal.pushDefault)];
  if (terminal.configured.length > 0)
    lines.push(T.terminalConfigured(terminal.configured.join(", ")));
  if (terminal.refusal) lines.push(T.terminalRefuses(terminal.refusal.message));
  else if (terminal.sends.length === 0) lines.push(T.terminalNothing);
  else lines.push(T.terminalSends(terminal.sends.join(", ") + (terminal.truncated ? ", …" : "")));
  return lines;
}

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; plan: GitPushPlanResult; commits?: GitPushCommits };

export function PushDialog({
  deps,
  initial,
  onClose,
}: {
  deps: PushDeps;
  initial: PushInput;
  onClose(): void;
}) {
  const T = useGitDialogStrings();
  const P = T.push;
  useKeymapPopup(true);
  const [input, setInput] = useState<PushInput>(initial);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [notice, setNotice] = useState<string>();
  // 보냈는지 모름(2103): 끈 직후 읽은 원격 · 다시 읽은 결과.
  const [unknown, setUnknown] = useState<{
    remoteRef: string;
    remote: string;
    after: GitPushAfterCancel | undefined;
    reread?: string;
  }>();
  const [rejected, setRejected] = useState<string>();
  const [setUpstream, setSetUpstream] = useState(false);
  const [force, setForce] = useState(false);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // 팩을 보내기 시작했다 — 취소해도 끝까지 간다(O-4).
  const [uncancellable, setUncancellable] = useState(false);
  const sendingCall = useRef<AbortController>(undefined);
  const [seq, setSeq] = useState(0);
  const latest = useRef(deps);
  latest.current = deps;
  const base = { projectId: deps.projectId, worktree: deps.worktree ?? null };

  useEffect(() => {
    let stale = false;
    const { client, projectId, worktree } = latest.current;
    const base = { projectId, worktree: worktree ?? null };
    setLoad({ kind: "loading" });
    void (async () => {
      try {
        const plan = await client.call("git.push.plan", { ...base, ...input });
        if (stale) return;
        const upstream = latest.current
          .refs()
          ?.branches.find((b) => b.name === plan.branch)?.upstream;
        setSetUpstream(upstream == null);
        setLoad({ kind: "ready", plan });
        if (plan.remoteRef === null) return;
        const commits = await client.call("git.push.commits", {
          ...base,
          branch: plan.branch,
          remote: plan.remote,
          base: plan.lease?.commit ?? null,
          limit: COMMITS_SHOWN,
        });
        if (!stale) setLoad({ kind: "ready", plan, commits });
      } catch (e) {
        if (!stale) setLoad({ kind: "failed", message: errorText(e) });
      }
    })();
    return () => {
      stale = true;
    };
    // 입력이 바뀌거나 다시 계획할 때(`seq`)만 다시 읽는다 — 연결 · 프로젝트는 누른 때의 값(`latest`)이다.
  }, [input, seq]);

  const plan = load.kind === "ready" ? load.plan : undefined;
  const lease = plan?.lease?.commit ?? null;
  const replan = (message?: string) => {
    setNotice(message);
    setForce(false);
    setSeq((s) => s + 1);
  };

  // 보내는 중이면 그 호출을 취소하고 답을 기다린다 — 아니면 닫는다.
  const cancel = () => {
    const call = sendingCall.current;
    if (!call) return onClose();
    call.abort();
    setCancelling(true);
  };

  const send = async () => {
    if (!plan || plan.remoteRef === null) return;
    const remoteRef = plan.remoteRef;
    if (force) {
      if (lease === null) return;
      const ok = await deps.confirm({
        title: P.forceTitle,
        body: P.forceBody(remoteRef, shortHash(lease)),
        confirm: P.forceConfirm,
        danger: true,
      });
      if (!ok) return;
    }
    setSending(true);
    setNotice(undefined);
    setRejected(undefined);
    setUnknown(undefined);
    const abort = new AbortController();
    sendingCall.current = abort;
    const release = deps.hold?.();
    setUncancellable(false);
    const unwatch = watchPushTask(deps.client, deps.projectId, () => setUncancellable(true));
    try {
      const result = await deps.client.call(
        "git.push",
        {
          ...base,
          ...input,
          // 계획한 브랜치를 고정한다 — 없으면 Host 가 보낼 때의 HEAD 로 다시 세어, 그사이 체크아웃한 다른 브랜치가 계획의 대상 ·
          // lease 로 나갈 수 있다(대상이 같으면 expectedTarget 이 막지 못한다).
          branch: plan.branch,
          setUpstream,
          forceWithLease: force ? lease : null,
          expectedTarget: { remote: plan.remote, remoteRef },
        },
        { signal: abort.signal, awaitAnswer: true },
      );
      onClose();
      const after = result.afterCancel;
      deps.notify({
        level: result.terminal || after ? "warning" : "info",
        title: T.common.onMachine(
          deps.machine,
          P.done(result.branch, result.remote, result.remoteRef),
        ),
        body: [
          ...(after ? [P.tooLate, afterCancelLine(P, after, result.remoteRef)] : []),
          P.doneRefspec(result.refspec),
          ...(result.terminal ? [P.terminal, ...terminalLines(P, result.terminal)] : []),
        ].join("\n"),
      });
    } catch (e) {
      setSending(false);
      setCancelling(false);
      setUncancellable(false);
      // 팩을 보내기 전의 취소 — Host 가 git 을 끝냈다.
      if (abort.signal.aborted && e instanceof RpcCallError && e.code === ERROR_CODE.CANCELLED)
        return onClose();
      // git 을 끈 사이에 팩을 보내기 시작했다 — 보냈는지 모른다. 「취소됨」 이라 하지 않고 다이얼로그에 남아 다시 읽게 한다.
      if (e instanceof RpcCallError && e.code === PUSH_OUTCOME_UNKNOWN)
        return setUnknown({ remoteRef, remote: plan.remote, after: failedAfterCancel(e) });
      // 연결이 끊겼다 — 보냈는지 모른다.
      if (!(e instanceof RpcCallError)) return setNotice(P.unknown);
      if (e instanceof RpcCallError && e.code === ERROR_CODE.CONFLICT) return replan(P.changed);
      if (e instanceof RpcCallError && e.code === PUSH_REFUSED) return replan(P.changed);
      if (e instanceof RpcCallError && e.code === GIT_FAILED) {
        const after = failedAfterCancel(e);
        return setRejected(
          [errorText(e), ...(after ? [P.tooLate, afterCancelLine(P, after, remoteRef)] : [])].join(
            "\n",
          ),
        );
      }
      setNotice(T.common.failed(P.title) + ": " + errorText(e));
    } finally {
      unwatch();
      release?.();
      if (sendingCall.current === abort) sendingCall.current = undefined;
    }
  };

  // [원격 다시 읽기]: 그 원격을 가져와(`git.fetch`) 같은 계획을 다시 세어 원격 추적 ref 가 가리키는 커밋을 보인다.
  const reread = async () => {
    if (!unknown) return;
    const { remoteRef, remote } = unknown;
    try {
      await deps.client.call("git.fetch", { ...base, remote, prune: false });
      const fresh = await deps.client.call("git.push.plan", { ...base, ...input });
      const commit = fresh.lease?.commit ?? null;
      setUnknown({
        ...unknown,
        reread:
          commit === null ? P.remoteGone(remoteRef) : P.remoteNow(remoteRef, shortHash(commit)),
      });
    } catch (e) {
      setUnknown({ ...unknown, reread: P.remoteUnread(errorText(e)) });
    }
  };

  const commits = load.kind === "ready" ? load.commits : undefined;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && cancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/20" />
        <Dialog.Content
          data-testid="git-push-dialog"
          className={SHEET}
          onOpenAutoFocus={(e) => {
            // 처음 포커스는 [취소] 다(강제 push 를 켜도 끄도). [푸시] 는 계획이 오기 전까지 꺼져 있어 거기에 둘 수 없다 — 전에는
            // [푸시] 의 `autoFocus` 가 듣지 않아 Radix 가 첫 단추인 [취소] 를 골랐고, 그 동작을 직접 둔다(19-v1-plan V1-43 판정).
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)
              ?.querySelector<HTMLButtonElement>("[data-answer=cancel]")
              ?.focus();
          }}
        >
          <Dialog.Title className="text-ui-lg font-semibold">
            {T.common.onMachine(deps.machine, P.title)}
          </Dialog.Title>
          <Dialog.Description className="sr-only">{P.title}</Dialog.Description>
          {unknown && (
            <div role="alert" data-testid="git-push-unknown" className="flex flex-col gap-1">
              <p className="text-ui-warning">{P.outcomeUnknown}</p>
              {unknown.after && (
                <p className="text-ui-sm">{rightAfterLine(P, unknown.after, unknown.remoteRef)}</p>
              )}
              {unknown.reread && (
                <p data-testid="git-push-reread" className="text-ui-sm">
                  {unknown.reread}
                </p>
              )}
              <Button size="md" className="self-start" onClick={() => void reread()}>
                {P.reread}
              </Button>
            </div>
          )}
          {notice && (
            <p role="alert" data-testid="git-push-notice" className="text-ui-warning">
              {notice}
            </p>
          )}
          {load.kind === "loading" && <p className="text-ui-muted-foreground">{P.loading}</p>}
          {load.kind === "failed" && (
            <p role="alert" className="break-all text-ui-danger">
              {load.message}
            </p>
          )}
          {plan && plan.refusal && (
            <div data-testid="git-push-refusal" className="flex flex-col gap-1">
              <p className="text-ui-danger">{P.refused(plan.refusal.reason)}</p>
              <p className="text-ui-sm text-ui-muted-foreground">{plan.refusal.message}</p>
              {plan.refusal.candidates.length > 0 && (
                <>
                  <p>{P.candidates}</p>
                  {plan.refusal.candidates.map((c) => (
                    <Button
                      size="md"
                      className="truncate text-left font-mono text-ui-sm"
                      key={c}
                      title={c}
                      data-candidate={c}
                      onClick={() => {
                        setNotice(undefined);
                        setInput({ ...input, remoteRef: c });
                      }}
                    >
                      {c}
                    </Button>
                  ))}
                </>
              )}
            </div>
          )}
          {plan && plan.remoteRef !== null && (
            <div className="flex flex-col gap-1">
              <p data-testid="git-push-target" className="font-mono text-ui-sm">
                {P.target(plan.branch, plan.remote, plan.remoteRef)}
              </p>
              {plan.target && (
                <p className="text-ui-sm text-ui-muted-foreground">{P.source(plan.target)}</p>
              )}
              {plan.terminal && (
                <div
                  data-testid="git-push-terminal"
                  className="rounded-sm border border-ui-border px-2 py-1 text-ui-sm"
                >
                  <p className="text-ui-warning">{P.terminal}</p>
                  {terminalLines(P, plan.terminal).map((line) => (
                    <p key={line} className="font-mono break-all">
                      {line}
                    </p>
                  ))}
                </div>
              )}
              {commits && (
                <div className="flex min-h-0 flex-col gap-1">
                  <p>
                    {commits.commits.length === 0 ? P.noCommits : P.commits(commits.commits.length)}
                  </p>
                  {commits.commits.length > 0 && (
                    <ul
                      data-testid="git-push-commits"
                      className="max-h-48 min-h-0 overflow-auto rounded-sm border border-ui-border px-2 py-1 text-ui-sm"
                    >
                      {commits.commits.map((c) => (
                        <li key={c.hash} className="flex gap-2">
                          <code className="text-ui-muted-foreground">{shortHash(c.hash)}</code>
                          <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                          <span className="text-ui-muted-foreground">{c.author}</span>
                        </li>
                      ))}
                      {commits.truncated && (
                        <li className="text-ui-muted-foreground">{P.commitsMore}</li>
                      )}
                    </ul>
                  )}
                </div>
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={setUpstream}
                  onChange={(e) => setSetUpstream(e.target.checked)}
                />
                {P.setUpstream}
              </label>
              <label
                className="flex items-center gap-2"
                title={lease === null ? P.forceUnavailable : undefined}
              >
                <input
                  type="checkbox"
                  checked={force}
                  disabled={lease === null}
                  onChange={(e) => setForce(e.target.checked)}
                />
                <span className={force ? "text-ui-danger" : ""}>{P.force}</span>
              </label>
            </div>
          )}
          {rejected && (
            <div data-testid="git-push-rejected" className="flex flex-col gap-1">
              <p className="text-ui-danger">{P.rejected}</p>
              <pre className="max-h-40 overflow-auto rounded-sm border border-ui-border px-2 py-1 text-ui-sm whitespace-pre-wrap">
                {rejected}
              </pre>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {rejected && deps.pull && (
              <Button
                size="md"
                onClick={() => {
                  onClose();
                  deps.pull?.();
                }}
              >
                {P.pull}
              </Button>
            )}
            {/* 강제 push 는 되돌릴 수 없어 danger 다. 체크 상자를 켜고 끌 때 단추가 옮겨 다니지 않게 자리는 그대로 둔다. */}
            <Button
              variant={force ? "danger" : "secondary"}
              size="md"
              data-answer="send"
              disabled={!plan || plan.remoteRef === null || sending}
              onClick={() => void send()}
            >
              {sending ? P.sending : force ? P.forceConfirm : P.send}
            </Button>
            {/* 처음 포커스(Enter)인 [취소] 가 neutral 로 오른쪽 끝 — 다른 위험 확인과 같다(ui/button.tsx). */}
            <Button
              variant="neutral"
              size="md"
              data-answer="cancel"
              disabled={cancelling || uncancellable}
              onClick={cancel}
            >
              {uncancellable ? P.uncancellable : cancelling ? P.cancelling : T.common.cancel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
