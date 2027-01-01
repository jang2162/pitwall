// @vitest-environment happy-dom
// 충돌 해결(13-m2-plan M2-19 완료 기준)을 프로젝트 창(App kind="project")과 가짜 Host 로 본다. 가짜 Host 의 `git.conflicts` ·
// `git.conflict.get` · rebase 의 `git.operation` 답은 진짜 pw-git 의 출력이다(fixtures/merge.json — crates/pw-git
// `conflict::tests::view_fixture` 가 만들고, 그 JSON 이 지금 pw-git 의 출력과 같은지, 그리고 창이 저장할 결과(`expected`)를 같은
// 저장소에 풀고 계속하면 머지 커밋이 그 바이트로 생기는지 본다). 이 시험은 창이 그 `expected` 를 보내는지와 [계속] · [중단] 이 맞는
// RPC 를 부르는지 본다 — 둘을 이어 「창에서 커밋까지」다.

import { captureCopies } from "../../test-support/copied-files";
import { EditorView } from "@codemirror/view";
import { ActionRegistry } from "@pitwall/keymap";
import type {
  ConfigView,
  GitConflictDetail,
  GitConflicts,
  GitOperationResult,
  GitRefs,
  HostInfo,
  KeymapFile,
  OperationInfo,
  Project,
  ProjectTrust,
  Resolution,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../../extensions/theme-default/themes/default.json";
import { App } from "../../App";
import { resetWindowFileTree } from "../../file-tree/project-view";
import { fakeTreeLayout } from "../../file-tree/testing";
import type { KeymapNative } from "../../keymap/native";
import { activeWorktreeStore } from "../../open-with/active-worktree";
import { documentThemeApplier } from "../../theme/adapters";
import { createThemeStore, type ThemeStore } from "../../theme/theme-store";
import { ThemeStoreProvider } from "../../theme/theme-switcher";
import { parseTheme } from "../../theme/tokens";
import { menuClosed } from "../../test-support/menu";
import { expectOnTooltipLayer, showTestTooltip } from "../../test-support/editor-tooltips";
import { resetWindowBranch } from "../branch-state";
import { resetWindowGitStatus } from "../git-status";
import fixture from "./fixtures/merge.json";
import { mergeField } from "./merge-model";
import { resetMergeSessions } from "./merge-sessions";
import { act, endTest, it } from "../../test-support/ended-test";
import { tooltipOf } from "../../test-support/tooltip";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const FIXTURE = fixture as unknown as {
  conflicts: GitConflicts;
  detail: GitConflictDetail;
  image: GitConflictDetail;
  typed: string;
  expected: string;
  rebase: {
    operation: OperationInfo;
    conflicts: GitConflicts;
    detail: GitConflictDetail;
    abort: GitOperationResult;
  };
};

const MERGING: OperationInfo = {
  kind: "merge",
  heads: ["9d6fea61c3f1ac7d1499e2aea828eae257d0853e"],
  branch: null,
  onto: null,
  step: null,
  remaining: null,
  actions: ["continue", "abort"],
};

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  operation: null as OperationInfo | null,
  conflicts: undefined as unknown as GitConflicts,
  /** 경로 → get 의 답. */
  details: new Map<string, GitConflictDetail>(),
  /** 다음 `git.conflict.resolve` 를 이 오류로 거절한다. */
  refuseResolve: undefined as { code: number; message: string } | undefined,
  continueResult: undefined as unknown,
  abortResult: undefined as unknown,
  emit: (_topic: string, _payload: unknown) => {},
  /** Host 범위 이벤트(`config.changed` — 언어를 바꾼 뒤). */
  emitHostEvent: (_topic: string) => {},
  locale: "ko",
}));

vi.mock("../../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../../keymap/default-keymap");
  const { i18nState } = await import("../../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      let next = 1;
      const subs = new Map<number, { projectId?: string; topics: string[] }>();
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      const project: Project = {
        id: "p1",
        name: "demo",
        host: "local",
        roots: ["/repo"],
        favorite: false,
        tags: [],
        configMode: "repository",
        slug: "demo",
        createdAt: 1,
        openedAt: null,
      };
      const refs: GitRefs = {
        workTree: "/repo",
        head: { kind: "branch", name: "main", commit: "35022f5702b3202fbbf07fd1528e6076317ab109" },
        branches: [],
        remoteBranches: [],
        tags: [],
        unsupported: null,
        broken: [],
      };
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const fail = (code: number, message: string) =>
          send({ id: m.id, error: { code, message, data: null } });
        const params = (m.params ?? {}) as Record<string, unknown>;
        host.calls.push({ method: m.method, params });
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState(host.locale));
          case "config.get":
            return reply({
              snapshot: { files: [], notices: [] },
              error: null,
            } satisfies ConfigView);
          case "keymap.get":
            return reply({
              id: "pitwall-default",
              extension: "dev.pitwall.keymap-default",
              kind: "base",
              content: DEFAULT_KEYMAP_TOML,
            } satisfies KeymapFile);
          case "host.info":
            return reply({
              hostId: "local",
              kind: "local",
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "task.list":
            return reply([]);
          case "project.get":
            return reply(project);
          case "project.resolve":
            return reply({
              project,
              root: "/repo",
              path: "/repo",
              worktree: null,
            } satisfies Resolution);
          case "project.trust":
            return reply({
              projectId: "p1",
              ownerId: "p1",
              state: "trusted",
            } satisfies ProjectTrust);
          case "project.storage":
            return reply({ kind: "ok", path: "/data/state.db" });
          case "project.claimTrustPrompt":
            return reply(false);
          case "fs.list":
            return reply({ path: params.path, entries: [] });
          case "git.watch": {
            const streamId = next++;
            send({ id: m.id, result: { streamId } });
            return send({
              method: "stream.chunk",
              params: { streamId, data: { workTree: "/repo" } },
            });
          }
          case "stream.cancel":
            return;
          case "git.status":
            return reply({
              workTree: "/repo",
              entries: host.conflicts.files.map((f) => ({
                path: f.path,
                origPath: null,
                staged: null,
                unstaged: null,
                conflict: f.kind,
              })),
              unsupported: null,
            });
          case "git.refs":
            return reply(refs);
          case "git.operation":
            return reply({ operation: host.operation });
          case "git.repo":
            return reply({ repo: { workTree: "/repo" } });
          case "git.conflicts":
            return reply(host.conflicts);
          case "git.conflict.get": {
            const d = host.details.get(params.path as string);
            return d ? reply(d) : fail(-32005, "not in conflict");
          }
          case "git.conflict.resolve": {
            if (host.refuseResolve) {
              const e = host.refuseResolve;
              host.refuseResolve = undefined;
              return fail(e.code, e.message);
            }
            const path = params.path as string;
            host.conflicts = {
              ...host.conflicts,
              files: host.conflicts.files.filter((f) => f.path !== path),
            };
            host.details.delete(path);
            return reply(host.conflicts);
          }
          case "git.operation.continue":
            return reply(host.continueResult);
          case "git.operation.abort":
            return reply(host.abortResult);
          case "lang.detect": {
            const { files } = m.params as { files: { path: string }[] };
            return reply({
              files: files.map(() => ({
                language: null,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            });
          }
          case "events.subscribe": {
            const id = next++;
            subs.set(id, m.params as { projectId?: string; topics: string[] });
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
          default:
            return m.id === undefined
              ? undefined
              : send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      host.emitHostEvent = (topic) => {
        for (const [subscriptionId, s] of subs) {
          if (s.projectId !== undefined || !s.topics.includes(topic)) continue;
          send({
            method: "events.event",
            params: { subscriptionId, projectId: null, topic, payload: {} },
          });
        }
      };
      host.emit = (topic, payload) => {
        for (const [subscriptionId, s] of subs) {
          if (s.projectId !== "p1" || !s.topics.includes(topic)) continue;
          send({
            method: "events.event",
            params: { subscriptionId, projectId: "p1", topic, payload },
          });
        }
      };
      return { transport: client, close: async () => {} };
    },
  };
});

/** 창의 닫기 요청을 받으면 묻는 함수(`guardClose`). */
let closeGuard: (() => Promise<boolean>) | undefined;

const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
  guardClose: (shouldClose: () => Promise<boolean>) => {
    closeGuard = shouldClose;
    return () => {
      if (closeGuard === shouldClose) closeGuard = undefined;
    };
  },
};

let root: Root | undefined;
let theme: ThemeStore | undefined;
let registries = new Set<ActionRegistry>();
const windowRegistry = () => [...registries].at(-1);

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  fakeTreeLayout(600);
  window.history.replaceState(null, "", "/?window=project&project=p1");
  host.calls = [];
  host.operation = MERGING;
  host.conflicts = structuredClone(FIXTURE.conflicts);
  host.details = new Map([
    ["notes.txt", structuredClone(FIXTURE.detail)],
    ["image.bin", structuredClone(FIXTURE.image)],
  ]);
  host.refuseResolve = undefined;
  host.continueResult = { operation: null, stopped: false, moved: null };
  host.abortResult = FIXTURE.rebase.abort;
  host.locale = "ko";
  resetMergeSessions();
  activeWorktreeStore.setState({ top: undefined });
  resetWindowFileTree();
  resetWindowGitStatus();
  resetWindowBranch();
  localStorage.clear();
  const register = ActionRegistry.prototype.register;
  const seen = new Set<ActionRegistry>();
  registries = seen;
  vi.spyOn(ActionRegistry.prototype, "register").mockImplementation(function (
    this: ActionRegistry,
    action,
  ) {
    seen.add(this);
    return register.call(this, action);
  });
  // happy-dom 은 선택을 바꾸는 그 자리에서 `selectionchange` 를 동기로 보낸다(src/editor/editor-ops.test.tsx 와 같은 까닭).
  const dispatch = document.dispatchEvent.bind(document);
  vi.spyOn(document, "dispatchEvent").mockImplementation((e) =>
    e.type === "selectionchange" ? true : dispatch(e),
  );
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  theme?.dispose();
  theme = undefined;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
});

const settle = (ms = 20) => act(async () => new Promise((r) => setTimeout(r, ms)));

async function mount() {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "800px";
  document.body.append(element);
  theme = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: documentThemeApplier(document.documentElement),
  });
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <ThemeStoreProvider store={theme!}>
        <App kind="project" native={native} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
  await vi.waitFor(() => expect(windowRegistry()?.get("git.openMerge")).toBeDefined());
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await settle();
}

const banner = () => document.querySelector<HTMLElement>("[data-testid=git-operation-banner]");
const bannerButton = (what: string) =>
  banner()?.querySelector<HTMLElement>(`[data-git-operation="${what}"]`) ?? null;
const conflictRow = (path: string) =>
  document.querySelector<HTMLElement>(`[data-git-conflict="${path}"]`);
const pane = (p: "ours" | "result" | "theirs") =>
  EditorView.findFromDOM(
    document.querySelector<HTMLElement>(`[data-git-merge-pane="${p}"] .cm-editor`)!,
  )!;
const regionButton = (p: "ours" | "theirs", index: number, action: "apply" | "ignore") =>
  document.querySelector<HTMLElement>(
    `[data-git-merge-pane="${p}"] [data-merge-region="${index}"][data-merge-action="${action}"]`,
  );
const unresolvedText = () =>
  document.querySelector("[data-testid=git-merge-unresolved]")?.textContent;
const calls = (method: string) =>
  host.calls.filter((c) => c.method === method).map((c) => c.params);
const confirmDialog = () =>
  document
    .querySelector("[data-testid=file-confirm-dialog]")
    ?.closest<HTMLElement>("[role$=dialog]") ?? null;
/** [중단] 의 확인 — 위험 작업 다이얼로그(M2-20). */
const abortDialog = () => document.querySelector<HTMLElement>("[data-testid=git-confirm-dialog]");
const toasts = () => document.body.textContent ?? "";

async function openMerge(path = "notes.txt") {
  await act(async () => {
    windowRegistry()!.run("git.openMerge", { path });
  });
  await vi.waitFor(() =>
    expect(
      document.querySelector(
        `[data-git-merge="${path}"] [data-git-merge-pane="result"] .cm-editor`,
      ),
    ).not.toBeNull(),
  );
  await settle();
}

/** 결과 칸의 i 번째 구간 위치. */
const rangeOf = (i: number) => pane("result").state.field(mergeField).ranges[i]!;

it("resolves the merge fixture in the window: pick a side, ≫ one conflict, type the other, save, continue", async () => {
  await mount();
  await vi.waitFor(() => expect(banner()?.dataset.operation).toBe("merge"));
  expect(banner()!.textContent).toContain("머지 진행 중");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=git-operation-conflicts]")?.textContent).toBe(
      "충돌 파일 2개",
    ),
  );
  // 머지에는 건너뛰기가 없다.
  expect(bannerButton("skip")).toBeNull();

  // 충돌 목록: 바이너리는 [병합…] 이 꺼져 있다.
  await click(bannerButton("resolve")!);
  await vi.waitFor(() => expect(conflictRow("image.bin")).not.toBeNull());
  const mergeImage =
    conflictRow("image.bin")!.querySelector<HTMLButtonElement>("[data-git-merge-open]")!;
  expect(mergeImage.disabled).toBe(true);
  expect(mergeImage.title).toContain("바이너리");
  expect(
    conflictRow("notes.txt")!.querySelector<HTMLButtonElement>("[data-git-merge-open]")!.disabled,
  ).toBe(false);

  // [내 버전]: 먼저 get 해서 그 version 을 싣는다.
  await click(conflictRow("image.bin")!.querySelector("[data-git-pick=ours]")!);
  await vi.waitFor(() => expect(conflictRow("image.bin")).toBeNull());
  const getIndex = host.calls.findIndex(
    (c) => c.method === "git.conflict.get" && c.params.path === "image.bin",
  );
  const resolveIndex = host.calls.findIndex((c) => c.method === "git.conflict.resolve");
  expect(getIndex).toBeGreaterThanOrEqual(0);
  expect(resolveIndex).toBeGreaterThan(getIndex);
  expect(calls("git.conflict.resolve")[0]).toMatchObject({
    projectId: "p1",
    path: "image.bin",
    side: { pick: "ours", expectedVersion: "fixture-version" },
  });

  // [병합…] → 머지 문서.
  await click(conflictRow("notes.txt")!.querySelector("[data-git-merge-open]")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge='notes.txt']")).not.toBeNull(),
  );
  await vi.waitFor(() => expect(pane("result")).toBeDefined());
  await settle();
  expect(pane("result").state.doc.toString()).toBe(FIXTURE.detail.merged);
  expect(pane("ours").state.doc.toString()).toBe(
    FIXTURE.detail.ours!.content!.kind === "text" ? FIXTURE.detail.ours!.content!.text : "",
  );
  expect(unresolvedText()).toBe("남은 충돌 2개");

  // 단추는 기호뿐이라 이름을 공용 툴팁으로 보인다. 네이티브 `title` 은 없다.
  for (const [button, name] of [
    [regionButton("ours", 0, "apply")!, "결과에 넣기(≫)"],
    [regionButton("theirs", 0, "apply")!, "결과에 넣기(≪)"],
    [regionButton("ours", 0, "ignore")!, "무시(✕)"],
  ] as const) {
    expect([tooltipOf(button), button.getAttribute("aria-label")]).toEqual([name, name]);
    expect(button.hasAttribute("title")).toBe(false);
  }

  // 첫 충돌은 ≫.
  await click(regionButton("ours", 0, "apply")!);
  expect(pane("result").state.doc.toString()).toContain("alpha\none ours\ntwo\n");
  expect(unresolvedText()).toBe("남은 충돌 1개");
  // 고른 쪽의 단추는 거둔다 — 그쪽(≪)은 아직 있다.
  expect(regionButton("ours", 0, "apply")).toBeNull();
  expect(regionButton("theirs", 0, "apply")).not.toBeNull();

  // 둘째 충돌(구간 2)은 직접 친다.
  await act(async () => {
    const at = rangeOf(2).from;
    pane("result").dispatch({
      changes: { from: at, insert: FIXTURE.typed },
      userEvent: "input.type",
    });
  });
  await settle();
  expect(unresolvedText()).toBe("모든 충돌을 선택했습니다");

  // 저장 = 그 결과를 get 의 version 으로.
  await click(document.querySelector("[data-git-merge-save]")!);
  await vi.waitFor(() => expect(calls("git.conflict.resolve")).toHaveLength(2));
  expect(calls("git.conflict.resolve")[1]).toEqual({
    projectId: "p1",
    worktree: null,
    path: "notes.txt",
    content: { text: FIXTURE.expected, bom: false, expectedVersion: "fixture-version" },
  });
  // 풀었으면 탭을 닫는다.
  await vi.waitFor(() => expect(document.querySelector("[data-git-merge='notes.txt']")).toBeNull());

  // [계속] → git.operation.continue, 끝나면 알림.
  await click(bannerButton("continue")!);
  await vi.waitFor(() => expect(calls("git.operation.continue")).toHaveLength(1));
  await vi.waitFor(() => expect(toasts()).toContain("머지 완료"));
  expect(calls("git.operation.abort")).toHaveLength(0);
});

it("aborts a rebase from the banner only after the confirmation", async () => {
  host.operation = FIXTURE.rebase.operation;
  host.conflicts = { ...host.conflicts, files: [] };
  await mount();
  await vi.waitFor(() => expect(banner()?.dataset.operation).toBe("rebase"));
  expect(banner()!.textContent).toContain("리베이스 진행 중 · main → 4489558 · 1/1 단계");
  expect(bannerButton("skip")).not.toBeNull();

  // 취소하면 부르지 않는다.
  await click(bannerButton("abort")!);
  await vi.waitFor(() => expect(abortDialog()).not.toBeNull());
  expect(abortDialog()!.textContent).toContain("진행 중인 리베이스 작업을 중단할까요?");
  // 위험 표시 — 처음 포커스는 취소다(Enter 한 번에 중단하지 않는다).
  expect(abortDialog()!.getAttribute("role")).toBe("alertdialog");
  expect(document.activeElement?.textContent).toBe("취소");
  expect(calls("git.operation.abort")).toHaveLength(0);
  const answers = () => [...abortDialog()!.querySelectorAll<HTMLButtonElement>("button")];
  await click(answers().find((b) => b.textContent === "취소")!);
  expect(abortDialog()).toBeNull();
  expect(calls("git.operation.abort")).toHaveLength(0);

  await click(bannerButton("abort")!);
  await vi.waitFor(() => expect(abortDialog()).not.toBeNull());
  // 되돌릴 수 없는 행동은 오른쪽 끝이다.
  await click(answers().at(-1)!);
  await vi.waitFor(() =>
    expect(calls("git.operation.abort")).toEqual([{ projectId: "p1", worktree: null }]),
  );
  await vi.waitFor(() => expect(toasts()).toContain("리베이스 작업을 중단했습니다"));
  // Host 가 HEAD 를 돌렸다 → 진행 중 작업이 없다고 다시 읽으면 배너가 사라진다.
  host.operation = null;
  await act(async () => host.emit("git.refsChanged", { worktree: null }));
  await vi.waitFor(() => expect(banner()).toBeNull());
});

it("edits the result with Korean IME composition and saves what was composed", async () => {
  await mount();
  await openMerge();
  const view = pane("result");
  // 구간 0(빈 충돌) 자리 = 「two」 줄 앞. 그 줄 앞에 조합해 넣는다.
  const at = rangeOf(0).from;
  // 입력기가 고치는 것은 지금 그 줄의 글자 노드다 — 장식이 바뀌어 줄을 다시 그리면 노드가 바뀌므로 매번 다시 찾는다.
  const node = () => {
    const found = view.domAtPos(view.state.doc.lineAt(at).from).node;
    return found.nodeType === Node.TEXT_NODE ? (found as Text) : (found.firstChild as Text);
  };
  expect(node().data).toBe("two");
  const step = async (type: string, data: string, text?: string) => {
    view.contentDOM.dispatchEvent(new CompositionEvent(type, { data }));
    if (text !== undefined) node().data = text;
    await new Promise((r) => setTimeout(r, 20));
  };
  await act(async () => {
    await step("compositionstart", "", "ㅎtwo");
    await step("compositionupdate", "하", "하two");
    await step("compositionupdate", "한", "한two");
    await step("compositionupdate", "한ㄱ", "한ㄱtwo");
    await step("compositionupdate", "한글", "한글two");
    await step("compositionend", "한글");
    await new Promise((r) => setTimeout(r, 30));
  });
  await settle();
  expect(view.state.doc.toString()).toContain("alpha\n한글two\nthree\n");
  // 조합으로 친 글은 그 충돌을 고친 것이다.
  expect(unresolvedText()).toBe("남은 충돌 1개");

  host.calls = [];
  await click(document.querySelector("[data-git-merge-save]")!);
  // 고르지 않은 충돌이 남아 먼저 묻는다.
  await vi.waitFor(() => expect(confirmDialog()).not.toBeNull());
  const buttons = confirmDialog()!.querySelectorAll("button");
  await click(buttons[buttons.length - 1]!);
  await vi.waitFor(() => expect(calls("git.conflict.resolve")).toHaveLength(1));
  const sent = calls("git.conflict.resolve")[0]!.content as { text: string };
  expect(sent.text).toBe(view.state.doc.toString());
  expect(sent.text).toContain("한글two\n");
});

it("re-reads on CONFLICT, keeps the result and saves with the new version", async () => {
  await mount();
  await openMerge();
  await click(regionButton("ours", 0, "apply")!);
  await click(regionButton("theirs", 2, "apply")!);
  const text = pane("result").state.doc.toString();
  host.refuseResolve = { code: -32004, message: "changed" };
  host.details.set("notes.txt", { ...structuredClone(FIXTURE.detail), version: "v2" });
  await click(document.querySelector("[data-git-merge-save]")!);
  await vi.waitFor(() =>
    expect(toasts()).toContain("파일이 변경되어 저장하지 않고 다시 불러왔습니다"),
  );
  expect(pane("result").state.doc.toString()).toBe(text);
  await click(document.querySelector("[data-git-merge-save]")!);
  await vi.waitFor(() => expect(calls("git.conflict.resolve")).toHaveLength(2));
  expect(calls("git.conflict.resolve")[1]!.content).toEqual({
    text,
    bom: false,
    expectedVersion: "v2",
  });
});

it("✕ puts a one-sided change back to base and «apply all non-conflicting» redoes it; base compare toggles", async () => {
  await mount();
  await openMerge();
  const applyAll = () => document.querySelector<HTMLButtonElement>("[data-git-merge-apply-all]")!;
  expect(applyAll().disabled).toBe(true);
  await click(regionButton("theirs", 1, "ignore")!);
  expect(pane("result").state.doc.toString()).toContain("mid1\nmid2\nmid3\n");
  expect(applyAll().disabled).toBe(false);
  await click(applyAll());
  expect(pane("result").state.doc.toString()).toBe(FIXTURE.detail.merged);

  const base = document.querySelector<HTMLElement>("[data-git-merge-base]")!;
  await click(base);
  expect(base.getAttribute("aria-pressed")).toBe("true");
  // 통합 보기: ours 칸에 base 와의 차이 표시가 붙는다.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge-pane=ours] .cm-changedLine")).not.toBeNull(),
  );
  await click(base);
  expect(document.querySelector("[data-git-merge-pane=ours] .cm-changedLine")).toBeNull();
});

it("offers only a side pick for a binary conflict", async () => {
  await mount();
  await act(async () => {
    windowRegistry()!.run("git.openMerge", { path: "image.bin" });
  });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge-pick-only=binary]")).not.toBeNull(),
  );
  await click(document.querySelector("[data-git-merge-pick-only] [data-git-pick=theirs]")!);
  await vi.waitFor(() =>
    expect(calls("git.conflict.resolve")).toEqual([
      expect.objectContaining({
        path: "image.bin",
        side: { pick: "theirs", expectedVersion: "fixture-version" },
      }),
    ]),
  );
});

/** `main`(내 브랜치)을 `theirs` 위로 rebase 하다 멈춘 충돌 — 진짜 pw-git 의 출력이다. */
function rebasing() {
  host.operation = FIXTURE.rebase.operation;
  host.conflicts = structuredClone(FIXTURE.rebase.conflicts);
  host.details = new Map([["conflict.txt", structuredClone(FIXTURE.rebase.detail)]]);
}

/** 두 쪽이 무엇인지 적은 줄들: [이름, 설명]. */
const legend = (within = "") =>
  [...document.querySelectorAll(`${within} [data-git-conflict-side]`)].map((row) =>
    [...row.children].map((c) => c.textContent),
  );
const pickButtons = (path: string) => [
  ...conflictRow(path)!.querySelectorAll<HTMLButtonElement>("[data-git-pick]"),
];
const paneOrder = () =>
  [...document.querySelectorAll<HTMLElement>("[data-git-merge-pane]")].map((p) => [
    p.dataset.gitMergePane,
    p.closest("section")!.getAttribute("aria-label"),
  ]);

async function openList(path: string) {
  await act(async () => {
    windowRegistry()!.run("git.resolveConflicts");
  });
  await vi.waitFor(() => expect(conflictRow(path)).not.toBeNull());
}

it("names both sides of a merge by branch and commit", async () => {
  await mount();
  await openList("notes.txt");
  const { ours, theirs } = FIXTURE.conflicts.sides;
  const names = [
    ["내 버전", `main · ${ours.commit!.slice(0, 7)}`],
    ["상대 버전", `theirs · ${theirs.commit!.slice(0, 7)} theirs`],
  ];
  expect(legend("[data-testid=git-conflicts-dialog]")).toEqual(names);
  expect(pickButtons("notes.txt").map((b) => [b.dataset.gitPick, b.textContent, b.title])).toEqual([
    ["ours", "내 버전", `내 버전: ${names[0]![1]}`],
    ["theirs", "상대 버전", `상대 버전: ${names[1]![1]}`],
  ]);
});

it("continues from the list once its last conflict is settled, not before", async () => {
  host.conflicts = {
    ...host.conflicts,
    files: host.conflicts.files.filter((f) => f.path === "notes.txt"),
  };
  await mount();
  await openList("notes.txt");
  const dialog = () => document.querySelector("[data-testid=git-conflicts-dialog]");
  const go = () => dialog()?.querySelector<HTMLButtonElement>("[data-git-conflicts-continue]");
  expect(go()).toBeNull();
  await click(pickButtons("notes.txt")[0]!);
  await vi.waitFor(() => expect(go()).not.toBeNull());
  expect(go()!.textContent).toBe("계속");
  await click(go()!);
  await vi.waitFor(() => expect(calls("git.operation.continue")).toHaveLength(1));
  expect(dialog()).toBeNull();
});

it("offers no Continue for conflicts that no operation waits for", async () => {
  host.operation = null;
  host.conflicts = { ...host.conflicts, files: [] };
  await mount();
  await act(async () => {
    windowRegistry()!.run("git.resolveConflicts");
  });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=git-conflicts-empty]")).not.toBeNull(),
  );
  expect(document.querySelector("[data-git-conflicts-continue]")).toBeNull();
});

it("points Yours at the replayed commit in a rebase, in the list and in the merge document", async () => {
  rebasing();
  await mount();
  await openList("conflict.txt");
  const { ours, theirs } = FIXTURE.rebase.conflicts.sides;
  const mine = `main · ${theirs.commit!.slice(0, 7)} ours`;
  const onto = `theirs · ${ours.commit!.slice(0, 7)}`;
  expect(legend("[data-testid=git-conflicts-dialog]")).toEqual([
    ["내 버전", mine],
    ["상대 버전", onto],
  ]);
  // git 의 이름(RPC 값)은 그대로고, 화면의 이름과 차례가 뒤집힌다.
  expect(pickButtons("conflict.txt").map((b) => [b.dataset.gitPick, b.textContent])).toEqual([
    ["theirs", "내 버전"],
    ["ours", "상대 버전"],
  ]);

  await click(conflictRow("conflict.txt")!.querySelector("[data-git-merge-open]")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge-pane=result] .cm-editor")).not.toBeNull(),
  );
  await settle();
  expect(paneOrder()).toEqual([
    ["theirs", `내 버전: ${mine}`],
    ["result", "결과"],
    ["ours", `상대 버전: ${onto}`],
  ]);
  // 왼쪽 칸(내 버전)의 ≫ 가 내 커밋의 줄을 넣는다.
  const apply = regionButton("theirs", 0, "apply")!;
  expect([apply.textContent, apply.getAttribute("aria-label")]).toEqual(["≫", "결과에 넣기(≫)"]);
  expect(regionButton("ours", 0, "apply")!.textContent).toBe("≪");
  await click(apply);
  expect(pane("result").state.doc.toString()).toBe("ours\n");
});

it("sends git's theirs when Yours is picked in a rebase", async () => {
  rebasing();
  await mount();
  await openList("conflict.txt");
  await click(pickButtons("conflict.txt").find((b) => b.textContent === "내 버전")!);
  await vi.waitFor(() =>
    expect(calls("git.conflict.resolve")).toEqual([
      expect.objectContaining({
        path: "conflict.txt",
        side: { pick: "theirs", expectedVersion: "fixture-version" },
      }),
    ]),
  );
});

it("picks nothing when the shown conflict has become another one", async () => {
  // 목록은 merge 의 것인데 그사이 같은 파일이 rebase 에서 충돌했다 — 「내 버전」 이 다른 쪽을 가리킨다.
  await mount();
  await openList("notes.txt");
  host.details.set("notes.txt", {
    ...structuredClone(FIXTURE.detail),
    sides: FIXTURE.rebase.detail.sides,
  });
  await click(pickButtons("notes.txt")[0]!);
  await vi.waitFor(() => expect(toasts()).toContain("파일이 변경되어 목록을 새로고침했습니다"));
  expect(calls("git.conflict.resolve")).toEqual([]);

  // 한쪽 고르기만 있는 문서도 같다.
  await act(async () => {
    windowRegistry()!.run("git.openMerge", { path: "image.bin" });
  });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge-pick-only]")).not.toBeNull(),
  );
  host.details.set("image.bin", { ...structuredClone(FIXTURE.image), version: "changed" });
  await click(document.querySelector("[data-git-merge-pick-only] [data-git-pick]")!);
  expect(calls("git.conflict.resolve")).toEqual([]);
});

it("does not call either side Yours when no operation tells whose it is", async () => {
  host.operation = null;
  const unknown = { role: "unknown", branch: null, commit: null, subject: null } as const;
  host.conflicts = {
    ...host.conflicts,
    sides: { ...host.conflicts.sides, mine: null, theirs: unknown },
    files: host.conflicts.files.map((f) => ({ ...f, kind: "deletedByUs" as const })),
  };
  await mount();
  await openList("notes.txt");
  expect(pickButtons("notes.txt").map((b) => b.textContent)).toEqual(["현재 버전", "적용할 버전"]);
  expect(legend("[data-testid=git-conflicts-dialog]")[1]).toEqual([
    "적용할 버전",
    "stash나 squash 등으로 적용한 변경",
  ]);
  expect(conflictRow("notes.txt")!.textContent).toContain("현재 버전에서 삭제");
});

it("names the side that deleted a file the way the buttons do in a rebase", async () => {
  rebasing();
  // git 의 「우리 쪽」 은 rebase 에서 상대다.
  host.conflicts.files[0]!.kind = "deletedByUs";
  await mount();
  await openList("conflict.txt");
  expect(conflictRow("conflict.txt")!.textContent).toContain("상대 쪽에서 삭제");
});

it("shows a clean conflict as three panes with nothing to pick and still resolves it on save", async () => {
  const ours = FIXTURE.detail.ours!.content as { text: string };
  host.details.set("notes.txt", {
    ...structuredClone(FIXTURE.detail),
    merged: ours.text,
    regions: [],
    clean: true,
  });
  await mount();
  await openMerge();
  expect(unresolvedText()).toContain("직접 선택할 충돌이 없습니다");
  expect(document.querySelector("[data-merge-action]")).toBeNull();
  await click(document.querySelector("[data-git-merge-save]")!);
  // 고를 것이 없으니 묻지 않고 푼다(index 는 아직 충돌이다).
  expect(confirmDialog()).toBeNull();
  await vi.waitFor(() =>
    expect(calls("git.conflict.resolve")).toEqual([
      expect.objectContaining({
        path: "notes.txt",
        content: { text: ours.text, bom: false, expectedVersion: "fixture-version" },
      }),
    ]),
  );
});

it("turns Merge… off for a file over 5 MiB and says why", async () => {
  host.conflicts = {
    ...host.conflicts,
    files: host.conflicts.files.map((f) => (f.path === "notes.txt" ? { ...f, large: true } : f)),
  };
  await mount();
  await act(async () => {
    windowRegistry()!.run("git.resolveConflicts");
  });
  await vi.waitFor(() => expect(conflictRow("notes.txt")).not.toBeNull());
  const merge =
    conflictRow("notes.txt")!.querySelector<HTMLButtonElement>("[data-git-merge-open]")!;
  expect(merge.disabled).toBe(true);
  expect(merge.title).toContain("5 MiB");
  // 한쪽 고르기는 된다.
  expect(
    conflictRow("notes.txt")!.querySelector<HTMLButtonElement>("[data-git-pick=theirs]")!.disabled,
  ).toBe(false);
});

const mergeTab = () => document.querySelector<HTMLElement>("[data-git-merge='notes.txt']");
const unsavedDialog = () => document.querySelector<HTMLElement>("[data-testid=unsaved-dialog]");
const dialogButton = (text: string) =>
  [...unsavedDialog()!.querySelectorAll<HTMLElement>("button")].find(
    (b) => b.textContent === text,
  )!;
const mergeHeader = () =>
  [...document.querySelectorAll<HTMLElement>("[data-editor-tab-header]")].find((h) =>
    h.textContent?.includes("notes.txt"),
  );

/** 구간 0 은 ≫, 구간 2 에는 직접 친다. 결과 칸의 글을 돌려준다. */
async function editMerge(): Promise<string> {
  await click(regionButton("ours", 0, "apply")!);
  await act(async () => {
    pane("result").dispatch({
      changes: { from: rangeOf(2).from, insert: FIXTURE.typed },
      userEvent: "input.type",
    });
  });
  await settle();
  return pane("result").state.doc.toString();
}

it("keeps the result through a pin, a language change, a theme switch and a tab switch", async () => {
  await mount();
  await openMerge();
  const text = await editMerge();
  expect(text).not.toBe(FIXTURE.detail.merged);
  const same = () => {
    expect(pane("result").state.doc.toString()).toBe(text);
    // 고른 단추는 거둔 채, 고르지 않은 쪽은 그대로다.
    expect(regionButton("ours", 0, "apply")).toBeNull();
    expect(regionButton("theirs", 0, "apply")).not.toBeNull();
  };

  await act(async () => {
    windowRegistry()!.run("editor.togglePin");
  });
  await settle();
  expect(mergeHeader()?.querySelector("[aria-label='고정됨']")).not.toBeNull();
  same();
  expect(unresolvedText()).toBe("모든 충돌을 선택했습니다");

  await act(async () => theme!.getState().setPreference("dark"));
  await settle();
  same();

  host.locale = "en";
  await act(async () => host.emitHostEvent("config.changed"));
  await vi.waitFor(() => expect(unresolvedText()).toBe("All conflicts picked"));
  same();

  // 다른 탭을 앞으로 가져왔다가 돌아온다.
  await act(async () => {
    windowRegistry()!.run("git.openMerge", { path: "image.bin" });
  });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-git-merge-pick-only=binary]")).not.toBeNull(),
  );
  await openMerge();
  same();
  // ⌘Z 는 이어진 기록으로 되돌린다(마지막 입력).
  await act(async () => {
    windowRegistry()!.run("editor.undo");
  });
  expect(pane("result").state.doc.toString()).not.toContain(FIXTURE.typed);
});

it("asks before closing an edited merge tab: cancel keeps it, discard drops it, save resolves", async () => {
  await mount();
  await openMerge();
  // 고치지 않은 탭은 묻지 않고 닫는다.
  await act(async () => {
    windowRegistry()!.run("editor.closeTab");
  });
  await settle();
  expect(unsavedDialog()).toBeNull();
  expect(mergeTab()).toBeNull();

  await openMerge();
  const text = await editMerge();
  expect(mergeHeader()?.dataset.dirty).toBe("");
  await act(async () => {
    windowRegistry()!.run("editor.closeTab");
  });
  await vi.waitFor(() => expect(unsavedDialog()).not.toBeNull());
  expect(unsavedDialog()!.textContent).toContain("notes.txt");
  await click(dialogButton("취소"));
  expect(mergeTab()).not.toBeNull();
  expect(pane("result").state.doc.toString()).toBe(text);

  await act(async () => {
    windowRegistry()!.run("editor.closeTab");
  });
  await vi.waitFor(() => expect(unsavedDialog()).not.toBeNull());
  await click(dialogButton("저장 안 함"));
  await vi.waitFor(() => expect(mergeTab()).toBeNull());
  expect(calls("git.conflict.resolve")).toHaveLength(0);
  // 다시 열면 처음부터다.
  await openMerge();
  expect(pane("result").state.doc.toString()).toBe(FIXTURE.detail.merged);

  await editMerge();
  await act(async () => {
    windowRegistry()!.run("editor.closeTab");
  });
  await vi.waitFor(() => expect(unsavedDialog()).not.toBeNull());
  await click(dialogButton("저장"));
  await vi.waitFor(() => expect(calls("git.conflict.resolve")).toHaveLength(1));
  expect(calls("git.conflict.resolve")[0]!.content).toEqual({
    text: FIXTURE.expected,
    bom: false,
    expectedVersion: "fixture-version",
  });
  await vi.waitFor(() => expect(mergeTab()).toBeNull());
  expect(unsavedDialog()).toBeNull();
});

it("asks about an edited merge tab when the window closes", async () => {
  await mount();
  await openMerge();
  await editMerge();
  let closing: Promise<boolean> | undefined;
  await act(async () => {
    closing = closeGuard!();
  });
  await vi.waitFor(() => expect(unsavedDialog()).not.toBeNull());
  await click(dialogButton("취소"));
  expect(await closing).toBe(false);
  expect(mergeTab()).not.toBeNull();

  await act(async () => {
    closing = closeGuard!();
  });
  await vi.waitFor(() => expect(unsavedDialog()).not.toBeNull());
  await click(dialogButton("저장 안 함"));
  expect(await closing).toBe(true);
  expect(calls("git.conflict.resolve")).toHaveLength(0);
});

it("warns that aborting drops the edited result of open merge tabs", async () => {
  await mount();
  await openMerge();
  await editMerge();
  await click(bannerButton("abort")!);
  await vi.waitFor(() => expect(abortDialog()).not.toBeNull());
  expect(abortDialog()!.querySelector("[role=alert]")!.textContent).toContain(
    "저장하지 않은 머지 탭 1개의 수정 내용도 사라집니다",
  );
});

it("draws the three panes' tooltips over the merge tab in the tooltip layer and hides them while another tab covers it", async () => {
  // 툴팁 층(editor/tooltip-layer.ts — 16-m5-plan M5-21): 패널 경계에 잘리지 않고, 탭이 가려지면 함께 숨는다.
  await mount();
  await openMerge();
  const tab = document.querySelector<HTMLElement>('[data-git-merge="notes.txt"]')!;
  const panes = (["ours", "result", "theirs"] as const).map(pane);
  const hosts = [];
  for (const view of panes) {
    const tip = await act(async () => showTestTooltip(view));
    hosts.push(expectOnTooltipLayer(view, tip, tab));
  }
  // 툴팁 안에 포커스가 있을 때의 키도 그 칸의 문맥이다 — 결과 칸은 에디터, 두 쪽은 git 문서.
  expect(hosts.map((h) => h.getAttribute("data-keymap-context"))).toEqual([
    "gitDocument",
    "editorFocus",
    "gitDocument",
  ]);
  expect(hosts.map((h) => h.hidden)).toEqual([false, false, false]);
  await act(async () => {
    windowRegistry()!.run("git.openMerge", { path: "image.bin" });
  });
  await settle();
  expect(tab.isConnected).toBe(false);
  expect(hosts.map((h) => h.hidden)).toEqual([true, true, true]);
  await openMerge();
  expect(pane("result")).toBe(panes[1]);
  expect(hosts.map((h) => h.hidden)).toEqual([false, false, false]);
});

it("selects conflicts and copies their paths, leaving the pick buttons to their own row", async () => {
  const copied = vi.fn<(text: string) => Promise<void>>(async () => {});
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(copied);
  await mount();
  await act(async () => void windowRegistry()!.run("git.resolveConflicts"));
  await vi.waitFor(() => expect(conflictRow("notes.txt")).not.toBeNull());
  const grid = conflictRow("notes.txt")!.closest<HTMLElement>("[role=grid]")!;
  const paths = [...grid.children].map((e) => (e as HTMLElement).dataset.gitConflict!);
  await click(conflictRow(paths[0]!)!);
  await act(async () => grid.focus());
  await act(async () => {
    grid.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", code: "KeyA", metaKey: true, bubbles: true }),
    );
  });
  expect(grid.querySelectorAll('[aria-selected="true"]')).toHaveLength(paths.length);
  // 대화상자가 떠 있는 동안 창의 키맵은 쉰다. 목록이 직접 받는다.
  const files = captureCopies();
  await act(async () => {
    grid.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", code: "KeyC", metaKey: true, bubbles: true }),
    );
  });
  await vi.waitFor(() =>
    expect(files.copied.map((c) => c.map((f) => f.name))).toEqual([
      paths.map((p) => p.split("/").at(-1)),
    ]),
  );
  files.restore();
  await act(async () => {
    conflictRow(paths[0]!)!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (e) => e.textContent === "상대 경로 복사",
    );
    if (!found) throw new Error("no menu");
    return found;
  });
  await click(item);
  await menuClosed();
  expect(copied).toHaveBeenCalledWith(paths.join("\n"));
  // 메뉴를 닫아도 목록 창은 남고, 고른 것이 여럿이어도 푸는 단추는 부르지 않았다.
  expect(conflictRow("notes.txt")).not.toBeNull();
  expect(calls("git.conflict.resolve")).toEqual([]);
});
