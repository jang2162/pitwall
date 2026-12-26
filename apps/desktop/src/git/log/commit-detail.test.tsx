// @vitest-environment happy-dom
// 커밋 상세의 부르기 · 취소 · 늦은 답과 트리의 key(commit-detail.tsx). Host 대신 답을 시험이 쥔 가짜 client 를 준다 — 진짜 client 는
// 취소한 요청의 늦은 답을 스스로 버리므로(packages/rpc-client), 화면이 버리는지는 취소를 모르는 client 로만 보인다.

import { LocalizationProvider } from "@fluent/react";
import type { CombinedFile, RpcClient } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { fakeTreeLayout } from "../../file-tree/testing";
import { bundledLocalization } from "../../i18n/testing";
import { gitDocumentKey, isGitDocumentSpec } from "../documents/spec";
import {
  COMBINED_DELAY_MS,
  combinedDiffSpec,
  CommitDetail,
  type CommitDetailProps,
} from "./commit-detail";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

interface Call {
  method: string;
  params: Record<string, unknown>;
  signal?: AbortSignal;
  resolve(value: unknown): void;
}

let calls: Call[];
let root: Root;
let host: HTMLElement;
let errors: ReturnType<typeof vi.spyOn>;

const client = {
  call: (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
    new Promise((resolve) => calls.push({ method, params, signal: options?.signal, resolve })),
} as unknown as RpcClient;

const strings = new Proxy({} as Record<string, unknown>, {
  get: (_, key) =>
    ["files", "commits", "tooMany", "failed"].includes(String(key))
      ? (...args: unknown[]) => `${String(key)}(${args.join(",")})`
      : String(key),
}) as unknown as CommitDetailProps["strings"];

const source = { client, projectId: "p1" };

async function select(...selected: string[]) {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <CommitDetail
          source={source}
          selected={selected}
          strings={strings}
          formatDate={String}
          onSelectCommit={() => {}}
        />
      </LocalizationProvider>,
    ),
  );
}

const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const combinedCalls = () => calls.filter((c) => c.method === "git.combinedChanges");

const file = (path: string, more: Partial<CombinedFile> = {}): CombinedFile => ({
  status: "modified",
  path,
  oldPath: null,
  oldCommit: "a".repeat(40),
  newCommit: "b".repeat(40),
  generated: false,
  ...more,
});

const answer = (call: Call, ...files: CombinedFile[]) =>
  act(async () => call.resolve({ commits: call.params.commits, files }));

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  errors = vi.spyOn(console, "error");
  fakeTreeLayout(600);
  calls = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("asks for one commit's details at once", async () => {
  await select("c1");
  // 시계를 흘리지 않았다. StrictMode 가 효과를 두 번 돌리므로 수는 세지 않는다.
  expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["git.show", "git.diff"]));
});

it("waits for the selection to settle, then cancels the request when the selection changes", async () => {
  await select("c2", "c1");
  await wait(COMBINED_DELAY_MS - 1);
  await select("c3", "c2", "c1");
  await wait(COMBINED_DELAY_MS - 1);
  expect(combinedCalls()).toHaveLength(0);
  await wait(1);
  expect(combinedCalls().map((c) => c.params.commits)).toEqual([["c3", "c2", "c1"]]);
  const [first] = combinedCalls();
  expect(first!.signal!.aborted).toBe(false);
  // 다음 것을 묻기 전에, 바뀌자마자 끊는다.
  await select("c4", "c3", "c2", "c1");
  expect(first!.signal!.aborted).toBe(true);
  expect(combinedCalls()).toHaveLength(1);
  // 하나만 고르거나 창이 닫혀도 끊는다.
  await wait(COMBINED_DELAY_MS);
  const second = combinedCalls()[1]!;
  await select("c1");
  expect(second.signal!.aborted).toBe(true);
});

it("never lets a late answer replace the new selection", async () => {
  await select("c2", "c1");
  await wait(COMBINED_DELAY_MS);
  await select("c3", "c1");
  await wait(COMBINED_DELAY_MS);
  const [old, now] = combinedCalls();
  // 새 답보다 먼저 온 늦은 답.
  await answer(old!, file("late.txt"));
  expect(host.textContent).toContain("filesLoading");
  expect(host.textContent).not.toContain("late.txt");
  await answer(now!, file("now.txt"));
  expect(host.textContent).toContain("now.txt");
});

it("never lets an answer that comes after the new one replace it", async () => {
  await select("c2", "c1");
  await wait(COMBINED_DELAY_MS);
  await select("c3", "c1");
  await wait(COMBINED_DELAY_MS);
  const [old, now] = combinedCalls();
  await answer(now!, file("now.txt"));
  await answer(old!, file("late.txt"));
  expect(host.textContent).toContain("now.txt");
  expect(host.textContent).not.toContain("late.txt");
});

it("draws folders and files that share a name without key clashes", async () => {
  await select("c2", "c1");
  await wait(COMBINED_DELAY_MS);
  // 두 폴더 아래의 같은 하위 폴더, U+FFFD 로 바뀌어 같아진 두 이름.
  await answer(
    combinedCalls()[0]!,
    file("a/x/1.txt"),
    file("a/y/1.txt"),
    file("b/x/1.txt"),
    file("b/y/1.txt"),
    file("\ufffd.txt"),
    file("\ufffd.txt"),
  );
  expect(host.querySelectorAll("[role=treeitem]")).toHaveLength(12);
  // 가상 목록은 처음 잴 때 flushSync 경고를 낸다 — key 의 경고만 본다.
  expect(errors.mock.calls.flat().join("\n")).not.toMatch(/key/i);
});

it("gives each listed pair its own document", () => {
  const renamed = combinedDiffSpec(file("z.txt", { status: "renamed", oldPath: "a.txt" }));
  const added = combinedDiffSpec(file("z.txt", { status: "added" }));
  const root = combinedDiffSpec(file("z.txt", { status: "added", oldCommit: null }));
  expect(renamed).toMatchObject({ kind: "pair", oldPath: "a.txt", path: "z.txt" });
  expect(root.from).toEqual({ kind: "empty" });
  const all = [renamed, added, root];
  expect(new Set(all.map(gitDocumentKey)).size).toBe(3);
  expect(all.every(isGitDocumentSpec)).toBe(true);
  // 같은 양끝 · 경로를 `diff` 로 연 탭(파일 히스토리)과도 다른 문서다.
  const { oldPath: _, ...rest } = added;
  expect(gitDocumentKey({ ...rest, kind: "diff" })).not.toBe(gitDocumentKey(added));
});
