// 커밋 툴 윈도우의 쓰기(docs/design/13-m2-plan.md M2-16 — 실행은 M2-07 · M2-08 의 RPC): 무엇을 묻고 어떤 인자로 부를지만 정한다. 모두
// 쓰기 실행기로 git CLI 가 하고, 부르는 연결은 프로젝트 창의 연결이다(Host 는 git 쓰기를 그 프로젝트 창의 연결 —
// `ConnectionScope::Project` — 로만 받는다).
//
// - 확인은 위험 작업 다이얼로그(M2-20, git/dialogs/git-dialogs.tsx)다 — 작업 트리 변경 버리기 · stash 버리기는 결정 M2-D6 ① 의 확인
//   대상이라 위험 표시를 두고 처음 포커스가 취소다. 이름 묻기(stash 메시지)는 M1 의 부품(file-tree/file-dialogs.tsx) 그대로다.
// - 되돌리기(⌘⌥Z): 스테이징된 것은 스테이징을 풀고(`git.unstage`) 작업 트리를 index 로 돌린다(`git.discard`) — 둘을 거치면 HEAD 다.
//   스테이징된 이름 바뀜은 옛 경로까지 두 호출에 다 넘긴다(옛 파일이 작업 트리에서 지워진 채 남지 않게). untracked · 새로 더한 파일은
//   지우지 않는다(`git.discard` 가 돌려준 목록을 알린다). 확인에는 잃는 변경과 디스크에 남는 새 파일을 따로 보인다(commit-model.ts
//   `rollbackPlan`).
// - 묶음 되돌리기의 확인에는 그 묶음의 줄을 그대로 보인다 — `+` 줄이 파일에서 지워지고 `-` 줄이 돌아온다.
// - git 이 거절한 것(`2004`)은 쓰기 Task 의 실패 알림이 원문을 보였다 — 여기서 또 알리지 않는다. 커밋의 거절(훅 실패)만은 툴 윈도우에
//   그 출력을 남긴다(완료 기준 — 메시지 칸이 그대로 남는다).
// - 경로는 모두 작업 트리 꼭대기 기준 상대 경로(`/`)다(`git.status` 의 경로 그대로).

import {
  type GitCommitResult,
  type GitStashList,
  type GitStashApplyResult,
  RpcCallError,
  type RpcClient,
  type StashEntry,
} from "@pitwall/rpc-client";

import { LOCAL_MACHINE } from "../../checkout/checkout";
import type { NameQuestion } from "../../file-tree/file-ops";
import type { NotificationInput } from "../../notifications/notifications";
import type { GitConfirm } from "../dialogs/git-dialogs";
import {
  type CommitItem,
  groupEntries,
  listLines,
  rechoose,
  type RollbackChoice,
  rollbackChoice,
  type RollbackPlan,
  rollbackPlan,
  unstagePaths,
} from "./commit-model";
import type { StageSelection } from "./hunk-staging";
import type { GitCommitStrings } from "./strings";

/** `crates/pw-git/src/write/mod.rs` 의 git 실패(원문은 Task 알림이 보였다). */
export const GIT_FAILED = 2004;
/** JSON-RPC 의 conflict(그사이 바뀜). */
export const CONFLICT = -32004;
/** 확인 목록에 보이는 줄 수. */
const LISTED = 30;
/** 되돌리기를 묻는 횟수(그사이 상태가 계속 바뀌면 이만큼 다시 묻고 그만둔다). 한 번 더 읽어 맞춰 보는 차례까지 셈한다. */
const ROUNDS = 4;
/** 서브모듈을 가리려고 `fs.stat` 할 경로의 상한. */
const STATS = 500;

/** 다시 읽은 상태로 만든 되돌리기 계획과 고른 파일 수. */
interface Fresh {
  plan: RollbackPlan;
  count: number;
}

/** 휴지통으로 보낼 수 있는 파일. 상태의 경로가 `/` 로 끝나는 것은 안에 있는 다른 저장소다(목록의 `path` 는 `/` 를 뗀 것이다). */
export const trashable = (items: readonly CommitItem[]): string[] => [
  ...new Set(
    items.filter((i) => i.group === "untracked" && !i.entry.path.endsWith("/")).map((i) => i.path),
  ),
];

/** 휴지통으로 보낼 수 없는 까닭. 휴지통은 이 컴퓨터의 것이다. */
export function trashProblem(
  items: readonly CommitItem[],
  machine: string,
  T: GitCommitStrings["trash"],
): string | undefined {
  if (machine !== LOCAL_MACHINE) return T.otherMachine;
  return trashable(items).length === 0 ? T.repository : undefined;
}

/** 창이 셈한 잃을 목록의 지문 자리(`null` 이 아니면 확인 단추가 켜진다 — git-dialogs.tsx `GitConfirm.lost`). */
const LISTED_HERE = "listed-before-the-call";

export function errorText(e: unknown): string {
  if (e instanceof RpcCallError) {
    const stderr = (e.data as { stderr?: unknown } | undefined)?.stderr;
    return typeof stderr === "string" && stderr.trim() !== "" ? stderr.trim() : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export interface CommitOpsDeps {
  client(): RpcClient | undefined;
  projectId: string;
  /** 지금 활성 워크트리(`ActiveWorktree.top`). 누른 때의 값을 읽는다. */
  worktree(): string | undefined;
  confirm(question: GitConfirm): Promise<boolean>;
  askName(question: NameQuestion): Promise<string | undefined>;
  notify(input: NotificationInput): void;
  strings(): GitCommitStrings;
}

/** 커밋의 결과: 됐다 · git 이 거절했다(출력) · 그 밖의 실패. */
export type CommitOutcome =
  | { kind: "done"; result: GitCommitResult }
  | { kind: "rejected"; output: string }
  | { kind: "failed"; message: string };

export type CommitOps = ReturnType<typeof createCommitOps>;

export function createCommitOps(deps: CommitOpsDeps) {
  const T = () => deps.strings();
  const host = () => {
    const c = deps.client();
    if (!c) throw new Error("Host is not connected");
    return c;
  };
  /** 그 워크트리(`undefined` = 메인 체크아웃)의 범위. */
  const at = (worktree: string | undefined) => ({
    projectId: deps.projectId,
    worktree: worktree ?? null,
  });
  /** 누른 때의 활성 워크트리의 범위. 탭이 정한 워크트리가 있는 쓰기(미리보기 diff)는 `at` 을 쓴다 — 메인 체크아웃의 탭이 연결
   * 워크트리로 쓰지 않게. */
  const scope = () => at(deps.worktree());
  /** 실패를 알린다(git 의 거절은 Task 알림이 이미 보였다). */
  const failed = (e: unknown) => {
    if (e instanceof RpcCallError && e.code === GIT_FAILED) return;
    deps.notify({ level: "error", title: T().result.failed(errorText(e)) });
  };
  const run = async (call: () => Promise<unknown>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (e) {
      failed(e);
      return false;
    }
  };

  /**
   * 고른 경로를 지금 상태로 다시 읽어 되돌리기 계획을 만든다(commit-model.ts `rollbackPlan`). 서브모듈은 `git.status` 가 따로 알리지
   * 않으므로 바뀐 추적 경로가 작업 트리에서 폴더인지(`fs.stat`)로 가린다 — 많으면([`STATS`] 넘게) 보지 않는다(잃는 쪽으로 보인다).
   * 읽지 못하면 `undefined`(알렸다).
   */
  const freshPlan = async (choice: RollbackChoice, paths: string[]): Promise<Fresh | undefined> => {
    try {
      const status = await host().call("git.status", { ...scope(), paths });
      const groups = groupEntries(status.entries);
      const chosen = rechoose(groups, choice);
      const candidates = [
        ...new Set(
          chosen
            .filter((i) => i.entry.staged === "modified" || i.entry.unstaged === "modified")
            .map((i) => i.path),
        ),
      ];
      const submodules = new Set<string>();
      if (status.workTree && candidates.length <= STATS)
        await Promise.all(
          candidates.map(async (path) => {
            try {
              const stat = await host().call("fs.stat", {
                ...scope(),
                path: `${status.workTree}/${path}`,
              });
              if (stat.kind === "dir") submodules.add(path);
            } catch {
              // 읽지 못하면 서브모듈이 아닌 것으로 본다(잃는 쪽으로 보인다).
            }
          }),
        );
      return {
        plan: rollbackPlan(
          chosen,
          groups.untracked.map((i) => i.path),
          submodules,
        ),
        count: new Set(chosen.map((i) => i.path)).size,
      };
    } catch (e) {
      failed(e);
      return undefined;
    }
  };
  /** 확인한 계획대로 스테이징을 풀고 버린다. */
  const execute = (plan: RollbackPlan) =>
    run(async () => {
      if (plan.unstage.length > 0)
        await host().call("git.unstage", { ...scope(), paths: plan.unstage });
      const result = await host().call("git.discard", {
        ...scope(),
        paths: plan.discard,
        confirmed: true,
      });
      if (result.untracked.length > 0)
        deps.notify({
          level: "info",
          title: T().rollback.untracked(listLines(result.untracked, LISTED, T().rollback.more)),
        });
    });

  return {
    /** 파일 체크: 스테이징됨 그룹이면 스테이징을 풀고, 아니면 스테이징한다. */
    async toggle(items: readonly CommitItem[]): Promise<boolean> {
      const staged = items.filter((i) => i.group === "staged");
      const rest = items.filter((i) => i.group === "changes" || i.group === "untracked");
      return run(async () => {
        if (staged.length > 0)
          await host().call("git.unstage", { ...scope(), paths: unstagePaths(staged) });
        if (rest.length > 0)
          await host().call("git.stage", {
            ...scope(),
            paths: [...new Set(rest.map((i) => i.path))],
          });
      });
    },

    /** 변경 되돌리기(⌘⌥Z, 머리 주석). 묻고 나서 한다. 한 것이 있으면 참. */
    async rollback(items: readonly CommitItem[]): Promise<boolean> {
      const chosen = items.filter((i) => i.group === "staged" || i.group === "changes");
      if (chosen.length === 0) {
        deps.notify({ level: "warning", title: T().rollback.none });
        return false;
      }
      const choice = rollbackChoice(chosen);
      // 이름 바뀜의 옛 경로도 읽는다 — 거기에 추적 안 된 파일이 있으면 덮인다.
      const paths = [
        ...new Set(
          chosen.flatMap((i) => [i.path, ...(i.entry.origPath ? [i.entry.origPath] : [])]),
        ),
      ];
      const ask = async ({ plan, count }: Fresh, changed: boolean) => {
        const R = T().rollback;
        const section = (head: string, lines: string[]) =>
          lines.length > 0 ? `\n\n${head}\n${listLines(lines, LISTED, R.more)}` : "";
        const without = new Set(plan.keptWithoutStaged);
        const kept = plan.kept.map((p) => (without.has(p) ? R.keptWithoutStaged(p) : p));
        return deps.confirm({
          title: R.title,
          body: `${changed ? `${R.changed}\n\n` : ""}${R.body(count)}${section(R.kept(kept.length), kept)}${section(R.untouched(plan.untouched.length), plan.untouched)}`,
          // 목록은 부르기 직전에 다시 읽은 상태로 셈한 것이다 — Host 의 지문은 없다. 그래서 확인한 뒤에 한 번 더 읽어 같을 때만 한다.
          lost: { changes: plan.lost, fingerprint: LISTED_HERE },
          confirm: R.confirm,
          danger: plan.lost.changes.length + plan.lost.overwritten.length > 0,
        });
      };
      // 읽고 → 묻고 → 다시 읽어 보인 것과 같으면 한다. 다르면(목록을 보는 동안 터미널에서 커밋 · 편집) 새 목록으로 다시 묻는다.
      // 다시 읽은 뒤 부르기까지의 짧은 틈은 남는다(Host 는 버리기에 지문을 받지 않는다).
      let shown: string | undefined;
      for (let round = 0; round < ROUNDS; round++) {
        const fresh = await freshPlan(choice, paths);
        if (!fresh) return false;
        const key = JSON.stringify(fresh.plan);
        if (key === shown) return execute(fresh.plan);
        if (fresh.plan.discard.length === 0) {
          deps.notify({ level: "warning", title: T().rollback.none });
          return false;
        }
        if (!(await ask(fresh, shown !== undefined))) return false;
        shown = key;
      }
      deps.notify({ level: "warning", title: T().rollback.unstable });
      return false;
    },

    /** 추적하지 않는 파일을 휴지통으로. 묻고 나서 고른 것만 한다. 그사이 추적하게 된 것과 휴지통에 넣지 못한 것은 Host 가 남긴다. */
    async trash(items: readonly CommitItem[]): Promise<boolean> {
      const paths = trashable(items);
      if (paths.length === 0) return false;
      const R = T().trash;
      const more = T().rollback.more;
      const ok = await deps.confirm({
        title: R.title(paths.length),
        body: R.body,
        detail: listLines(paths, LISTED, more),
        confirm: R.confirm,
        danger: true,
        dangerLabel: R.danger,
      });
      if (!ok) return false;
      return run(async () => {
        const { kept, failed } = await host().call("git.trashUntracked", {
          ...scope(),
          paths,
          confirmed: true,
        });
        if (kept.length > 0)
          deps.notify({
            level: "warning",
            title: R.kept(kept.length),
            body: listLines(kept, LISTED, more),
          });
        if (failed.length > 0)
          deps.notify({
            level: "error",
            title: R.failed(failed.length),
            body: listLines(
              failed.map((f) => `${f.path}: ${f.message}`),
              LISTED,
              more,
            ),
          });
      });
    },

    /** diff 미리보기의 체크(hunk-staging.ts). `worktree` 는 그 탭의 워크트리. conflict 면 거짓(다시 읽을 차례). */
    async stageLines(
      mode: "stage" | "unstage",
      path: string,
      oldPath: string | undefined,
      selection: StageSelection,
      worktree: string | undefined,
    ): Promise<"done" | "changed" | "failed"> {
      try {
        await host().call(mode === "stage" ? "git.stageLines" : "git.unstageLines", {
          ...at(worktree),
          path,
          oldPath: mode === "unstage" ? (oldPath ?? null) : null,
          hunks: [{ hunk: selection.hunk, lines: [...selection.lines] }],
          ignoreWhitespace: false,
        });
        return "done";
      } catch (e) {
        if (e instanceof RpcCallError && e.code === CONFLICT) {
          deps.notify({ level: "warning", title: T().hunk.changed });
          return "changed";
        }
        failed(e);
        return "failed";
      }
    },

    /** diff 미리보기의 묶음 되돌리기. 묻고 나서 한다. */
    async discardLines(
      path: string,
      selection: StageSelection,
      worktree: string | undefined,
    ): Promise<"done" | "changed" | "failed" | "cancelled"> {
      const lines = selection.lines.map((i) => {
        const line = selection.hunk.lines[i]!;
        return `${line.kind === "added" ? "+" : "-"}${line.text}`;
      });
      const ok = await deps.confirm({
        title: T().hunk.revertTitle,
        body: `${T().hunk.revertBody}\n\n${path}`,
        detail: listLines(lines, LISTED, T().rollback.more),
        confirm: T().rollback.confirm,
        danger: true,
      });
      if (!ok) return "cancelled";
      try {
        await host().call("git.discardLines", {
          ...at(worktree),
          path,
          hunks: [{ hunk: selection.hunk, lines: [...selection.lines] }],
          ignoreWhitespace: false,
          confirmed: true,
        });
        return "done";
      } catch (e) {
        if (e instanceof RpcCallError && e.code === CONFLICT) {
          deps.notify({ level: "warning", title: T().hunk.changed });
          return "changed";
        }
        failed(e);
        return "failed";
      }
    },

    /** 커밋한다. 거절(훅 실패 등)이면 그 출력을 돌려준다 — 알리지 않는다(Task 알림이 보였다). */
    async commit(message: string, amend: boolean, signoff: boolean): Promise<CommitOutcome> {
      try {
        const result = await host().call("git.commit", { ...scope(), message, amend, signoff });
        return { kind: "done", result };
      } catch (e) {
        if (e instanceof RpcCallError && e.code === GIT_FAILED) {
          const stderr = (e.data as { stderr?: unknown } | undefined)?.stderr;
          return { kind: "rejected", output: typeof stderr === "string" ? stderr : e.message };
        }
        return { kind: "failed", message: errorText(e) };
      }
    },

    /** HEAD 커밋의 메시지(amend 가 미리 채운다). 없으면(커밋이 없는 저장소) `undefined`. */
    async headMessage(): Promise<string | undefined> {
      try {
        return (await host().call("git.show", { ...scope(), rev: "HEAD" })).message;
      } catch {
        return undefined;
      }
    },

    /** `commit.template` 의 내용(없으면 `undefined`)과 주석 글자(`core.commentChar`). */
    async template(): Promise<{ template: string | undefined; commentChar: string }> {
      try {
        const r = await host().call("git.commit.template", scope());
        return { template: r.template ?? undefined, commentChar: r.commentChar };
      } catch (e) {
        console.warn("[git] git.commit.template failed", errorText(e));
        return { template: undefined, commentChar: "#" };
      }
    },

    async stashList(): Promise<GitStashList | undefined> {
      try {
        return await host().call("git.stash.list", scope());
      } catch {
        return undefined;
      }
    },

    /** stash 를 만든다(메시지를 묻는다). 만들었으면 참. */
    async stashPush(includeUntracked: boolean): Promise<boolean> {
      const message = await deps.askName({
        title: T().stash.name,
        hint: T().stash.hint,
        initial: "",
        validate: () => undefined,
      });
      if (message === undefined) return false;
      try {
        const result = await host().call("git.stash.push", {
          ...scope(),
          message: message.trim() === "" ? null : message,
          includeUntracked,
        });
        if (!result.stash) deps.notify({ level: "info", title: T().stash.nothing });
        return result.stash !== null;
      } catch (e) {
        failed(e);
        return false;
      }
    },

    /** stash 를 적용한다(`pop` 이면 지운다). */
    async stashApply(stash: StashEntry, pop: boolean): Promise<boolean> {
      try {
        const result: GitStashApplyResult = await host().call(
          pop ? "git.stash.pop" : "git.stash.apply",
          { ...scope(), index: stash.index, commit: stash.commit, reinstateIndex: false },
        );
        if (result.conflicted) deps.notify({ level: "warning", title: T().stash.conflicted });
        return true;
      } catch (e) {
        if (e instanceof RpcCallError && e.code === CONFLICT)
          deps.notify({ level: "warning", title: T().stash.changed });
        else failed(e);
        return false;
      }
    },

    /** stash 를 버린다(묻는다). */
    async stashDrop(stash: StashEntry): Promise<boolean> {
      const ok = await deps.confirm({
        title: T().stash.dropTitle,
        body: T().stash.dropBody(`stash@{${stash.index}} ${stash.message}`),
        confirm: T().stash.drop,
        danger: true,
      });
      if (!ok) return false;
      try {
        await host().call("git.stash.drop", {
          ...scope(),
          index: stash.index,
          commit: stash.commit,
          confirmed: true,
        });
        return true;
      } catch (e) {
        if (e instanceof RpcCallError && e.code === CONFLICT)
          deps.notify({ level: "warning", title: T().stash.changed });
        else failed(e);
        return false;
      }
    },

    /** 작업 트리 상태를 처음부터 다시 읽는다(⟳). */
    async status() {
      return host().call("git.status", { ...scope(), paths: null });
    },
  };
}
