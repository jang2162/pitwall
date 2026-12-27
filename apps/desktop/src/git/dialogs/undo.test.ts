// [되돌리기] 의 낱개 규칙(dialogs/undo.ts): 지운 브랜치는 그 해시에 다시 만들고, 만든 브랜치는 지우되 병합 안 됐으면(2101) 원문과
// 함께 물은 뒤에만 강제로; 확인할 수 없는 미리보기(지문 `null`)면 확인을 눌러도 reset 하지 않는다; 그사이 HEAD 가 움직여 Host 가
// 새 목록 없이 거절하면 그 거절을 그대로 보이고 다시 부르지 않는다; `git.undo.offer` 의 인자 검사와 단추를 달 수 있는지.

import { ERROR_CODE, type GitRefMove, RpcCallError, type RpcClient } from "@pitwall/rpc-client";
import { expect, it, vi } from "vitest";

import { bundledTranslator } from "../../i18n/testing";
import type { NotificationInput } from "../../notifications/notifications";
import type { GitConfirm } from "./git-dialogs";
import { undoOfferArgs } from "./git-remote-feature";
import { gitDialogStrings } from "./strings";
import { canUndo, NOT_MERGED, offerUndo, restoreBranches, undoMove } from "./undo";

const T = gitDialogStrings(bundledTranslator("ko"));

function depsWith(answer: (method: string, params: Record<string, unknown>) => unknown, ok = true) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const confirms: GitConfirm[] = [];
  const notes: NotificationInput[] = [];
  const client = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      return answer(method, params);
    }),
  } as unknown as RpcClient;
  return {
    deps: {
      client,
      projectId: "p1",
      worktree: "/wt",
      confirm: async (q: GitConfirm) => {
        confirms.push(q);
        return ok;
      },
      notify: (n: NotificationInput) => notes.push(n),
      strings: T,
    },
    calls,
    confirms,
    notes,
  };
}

const moved: GitRefMove = {
  refName: "refs/heads/main",
  previous: "p".repeat(40),
  current: "c".repeat(40),
};

const UPSTREAM = [
  { key: "remote", value: "origin" },
  { key: "merge", value: "refs/heads/feat/x" },
];

it("restores a deleted branch at the commit it pointed at with its settings, without checking it out", async () => {
  const { deps, calls, notes } = depsWith(() => ({ missingSettings: [] }));
  const done = await undoMove(
    deps,
    { refName: "refs/heads/feat/x", previous: "f".repeat(40), current: null },
    { kind: "branchDeleted", settings: UPSTREAM },
  );
  expect(done).toBe(true);
  expect(calls).toEqual([
    {
      method: "git.branch.create",
      params: {
        projectId: "p1",
        worktree: "/wt",
        name: "feat/x",
        start: "f".repeat(40),
        checkout: false,
        settings: UPSTREAM,
      },
    },
  ]);
  expect(notes).toEqual([{ level: "info", title: T.undo.restored("feat/x") }]);
});

it("says which settings a restored branch lacks, and does not call it a failure", async () => {
  const { deps, notes } = depsWith(() => ({ missingSettings: ["remote", "merge", "rebase"] }));
  const done = await undoMove(
    deps,
    { refName: "refs/heads/feat/x", previous: "f".repeat(40), current: null },
    { kind: "branchDeleted", settings: UPSTREAM },
  );
  expect(done).toBe(true);
  expect(notes).toEqual([
    { level: "info", title: T.undo.restored("feat/x") },
    {
      level: "warning",
      title: T.undo.settingsMissing,
      body: "feat/x: upstream, branch.feat/x.rebase",
    },
  ]);
});

const X = "c".repeat(40);
const created: GitRefMove = { refName: "refs/heads/x", previous: null, current: X };
const refsAt = (commit: string | null) => ({
  workTree: "/r",
  branches:
    commit === null
      ? []
      : [{ name: "x", refName: "refs/heads/x", commit, head: false, upstream: null }],
});
const notMerged = (commit: string) =>
  new RpcCallError({
    code: NOT_MERGED,
    message: "not merged",
    data: { stderr: "error: the branch 'x' is not fully merged", commit } as never,
  });

it("removes a created branch, forcing only after showing git's refusal and the tip it is at now", async () => {
  const { deps, calls, confirms } = depsWith((method, p) => {
    if (method === "git.refs") return refsAt(X);
    if (!p.force) throw notMerged(X);
    return {};
  });
  expect(await undoMove(deps, created, { kind: "branchCreated" })).toBe(true);
  expect(confirms[0]!.danger).toBe(true);
  expect(confirms[0]!.detail).toContain("not fully merged");
  expect(confirms[0]!.body).toBe(T.branch.forceBody("x", "cccccccc"));
  expect(calls.filter((c) => c.method === "git.branch.delete").map((c) => c.params.force)).toEqual([
    false,
    true,
  ]);
});

it("refuses to remove a created branch that moved since, and says where it is now", async () => {
  const moved = "d".repeat(40);
  const { deps, calls, confirms, notes } = depsWith((method) =>
    method === "git.refs" ? refsAt(moved) : {},
  );
  expect(await undoMove(deps, created, { kind: "branchCreated" })).toBe(false);
  expect(calls.map((c) => c.method)).toEqual(["git.refs"]);
  expect(confirms).toEqual([]);
  expect(notes).toEqual([
    { level: "error", title: T.undo.failed, body: T.undo.movedSince("x", "dddddddd") },
  ]);
});

it("refuses when the branch moved between the check and the delete (2101 names another tip)", async () => {
  const moved = "e".repeat(40);
  const { deps, calls, confirms, notes } = depsWith((method) => {
    if (method === "git.refs") return refsAt(X);
    throw notMerged(moved);
  });
  expect(await undoMove(deps, created, { kind: "branchCreated" })).toBe(false);
  expect(confirms).toEqual([]);
  expect(calls.filter((c) => c.method === "git.branch.delete").map((c) => c.params.force)).toEqual([
    false,
  ]);
  expect(notes[0]!.body).toBe(T.undo.movedSince("x", "eeeeeeee"));
});

it("does not reset when the undo preview cannot be fingerprinted, whatever the dialog answers", async () => {
  const { deps, calls, confirms } = depsWith(() => ({
    workTree: "/r",
    head: moved.current,
    target: moved.previous,
    lost: { changes: [], overwritten: ["dir/"] },
    fingerprint: null,
  }));
  expect(await undoMove(deps, moved, { kind: "head", mode: "keep" })).toBe(false);
  expect(confirms[0]!.lost!.fingerprint).toBeNull();
  expect(calls.map((c) => c.method)).toEqual(["git.resetPreview"]);
});

it("shows the Host's refusal as it is when HEAD moved since, and does not try again", async () => {
  const { deps, calls, notes } = depsWith((method) => {
    if (method === "git.resetPreview")
      return {
        workTree: "/r",
        head: "x".repeat(40),
        target: moved.previous,
        lost: { changes: [], overwritten: [] },
        fingerprint: "f",
      };
    throw new RpcCallError({
      code: ERROR_CODE.CONFLICT,
      message: "HEAD is no longer at cccccccc",
      data: { head: "x".repeat(40), refName: "refs/heads/main" } as never,
    });
  });
  expect(await undoMove(deps, moved, { kind: "head", mode: "keep" })).toBe(false);
  expect(calls.map((c) => c.method)).toEqual(["git.resetPreview", "git.reset"]);
  expect(notes).toEqual([
    { level: "error", title: T.undo.failed, body: "HEAD is no longer at cccccccc (-32004)" },
  ]);
});

it("checks git.undo.offer's arguments and puts the button only where an undo is possible", () => {
  expect(undoOfferArgs({ move: moved })).toEqual({ move: moved, mode: "keep" });
  expect(undoOfferArgs({ move: moved, mode: "soft" })).toEqual({ move: moved, mode: "soft" });
  for (const bad of [undefined, {}, { move: { refName: 1 } }, { move: moved, mode: "hard" }])
    expect(undoOfferArgs(bad), JSON.stringify(bad)).toBeUndefined();

  expect(canUndo({ ...moved, previous: null }, { kind: "head", mode: "keep" })).toBe(false);
  const { deps, notes } = depsWith(() => ({}));
  offerUndo(deps, moved, { kind: "head", mode: "soft" });
  offerUndo(deps, { ...moved, previous: null }, { kind: "head", mode: "keep" });
  expect(notes[0]!.title).toBe(T.undo.moved("main", "pppppppp", "cccccccc"));
  expect(notes[0]!.action?.label).toBe(T.undo.button);
  expect(notes[1]!.action).toBeUndefined();
});

it("restores several branches each at its own commit with its own settings, and tells what is missing", async () => {
  const { deps, calls, notes } = depsWith((_method, params) => {
    const { name } = params as { name: string };
    if (name === "b") throw new Error("b already exists");
    return { missingSettings: name === "c" ? ["merge"] : [] };
  });
  const settings = (name: string) => [{ key: "remote", value: `remote-${name}` }];
  const gone = (name: string) => ({
    move: { refName: `refs/heads/${name}`, previous: name.repeat(40), current: null },
    settings: settings(name),
  });
  await restoreBranches(deps, [gone("a"), gone("b"), gone("c")]);
  expect(calls.map((c) => [c.method, c.params])).toEqual(
    ["a", "b", "c"].map((name) => [
      "git.branch.create",
      {
        projectId: "p1",
        worktree: "/wt",
        name,
        start: name.repeat(40),
        checkout: false,
        settings: settings(name),
      },
    ]),
  );
  expect(notes.map((n) => [n.level, n.title, n.body])).toEqual([
    ["info", T.undo.restoredMany(2), undefined],
    ["warning", T.undo.settingsMissing, "c: upstream"],
    ["error", T.undo.failed, "b: b already exists"],
  ]);
});
