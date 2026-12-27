// @vitest-environment happy-dom
// 커밋 보내기 · 가져오기 화면(18-m7-plan M7-17 완료 기준 — 웹뷰 시험, StrictMode 는 test-support/strict-mode.ts):
// ① 마지막 대상이 먼저 골라진다 ② 멈춤에 git 원문이 보이고 대상이 바뀌지 않았다고 적는다 ③ [되돌리기] 는 그사이 대상 ref 가 바뀌었으면
// 하지 않는다. 덧붙여 — 확인 창의 두 머신 이름이 실제 원본 · 대상과 같다, 쓰기는 대상 머신 연결로만 간다, 대상 연결에서도
// `git.prompts` 를 듣는다(M7-16 보고 5), 원격 활성 체크아웃으로 가져올 때 그 머신의 미저장 문서를 묻는다(메인 판정 2026-11-23).
//
// 가짜 Host 는 연결 대상마다 따로이고 실제 범위 규칙대로 거절한다(fake-send-host.ts — M7-11 리뷰 B1). 이 머신(`?project=p1`)과 다른
// 머신 `MINI` 의 멤버(`r1`)가 **같은 작업 트리 경로**(`/work/demo`)를 가진다 — 머신을 섞으면 경로가 같아 티가 나지 않는 자리를 잡는다.

import { leaveFocus } from "../../test-support/focus";
import { clearToasts, TOAST, toastNodes } from "../../test-support/toasts";
import { EditorView } from "@codemirror/view";
import { ActionRegistry } from "@pitwall/keymap";
import type { DockviewApi } from "dockview-react";
import { act as reactAct } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../../extensions/theme-default/themes/default.json";
import { App } from "../../App";
import { checkoutKey, qualify } from "../../checkout/checkout";
import { openTab } from "../../editor/editor-tabs";
import { resetWindowFileTree } from "../../file-tree/project-view";
import type { KeymapNative } from "../../keymap/native";
import { activeWorktreeStore } from "../../open-with/active-worktree";
import { projectOpenInbox } from "../../project-open";
import { act, endTest, it } from "../../test-support/ended-test";
import { createThemeStore } from "../../theme/theme-store";
import { ThemeStoreProvider } from "../../theme/theme-switcher";
import { parseTheme } from "../../theme/tokens";
import { commit, createGitHost, createRepo, type FakeGitHost } from "./fake-send-host";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const MINI = "SHA256:mini/fingerprint";
const FILE = "/work/demo/src/main.rs";

const fake = vi.hoisted(() => ({
  git: new Map<string, unknown>(),
  files: new Map<string, Map<string, string>>(),
  lastTarget: null as unknown,
  /** `bundle.setLastSendTarget` 의 파라미터. */
  setLast: [] as unknown[],
  /** `remote.hosts.list` 가 보이는 mini 의 링크 상태 — 다른 누가(에이전트 세션) 붙여 둔 링크면 `connected`(M7-27). */
  miniStatus: { state: "disconnected", byUser: false, error: null } as Record<string, unknown>,
  /** 창이 연 `remote.connect`(링크 쥐기)의 수. */
  connects: 0,
  /** 창이 연 mini 멤버 연결의 수. */
  memberConnects: 0,
  /** Host 범위 연결의 구독자에게 이벤트를 보낸다(`remote.status`). */
  emit: [] as ((topic: string, payload: unknown) => void)[],
}));

// 뜬 순간의 잠금(git/askpass-dialog.test.tsx 가 본다)을 기다리지 않는다.
vi.mock("../../ui/armed", async (original) => ({
  ...(await original<typeof import("../../ui/armed")>()),
  ARM_DELAY_MS: 0,
}));

vi.mock("../../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../../keymap/default-keymap");
  const { i18nState } = await import("../../i18n/testing");
  const MINI_ID = "SHA256:mini/fingerprint";
  return {
    connectHost: async (target: Record<string, unknown>) => {
      const member =
        "member" in target ? (target.member as { host: string; project: string }) : undefined;
      const machine = member ? member.host : "local";
      if (member) fake.memberConnects += 1;
      const scope =
        "hostId" in target
          ? ({ kind: "host" } as const)
          : ({
              kind: "project",
              projectId: member ? member.project : String(target.projectId),
            } as const);
      const [client, server] = pair();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      const conn = { scope, send };
      const git = () => fake.git.get(machine) as FakeGitHost;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const params = (m.params ?? {}) as Record<string, unknown>;
        const files = fake.files.get(machine)!;
        // Host 의 범위 규칙: `remote.*` 는 Host 범위 연결만 받는다(pw-remote `host_scope`).
        if (m.method.startsWith("remote.") && scope.kind !== "host")
          return send({
            id: m.id,
            error: { code: -32001, message: "remote.* takes only a host connection", data: null },
          });
        if (m.method === "stream.cancel") {
          git().cancel(conn, (m.params as { streamId: number }).streamId);
          return;
        }
        if (m.method === "stream.credit") return;
        if (git().handle(conn, m.id, m.method, params, () => next++)) return;
        const path = String(params.path ?? "");
        const version = (p: string) => `v:${files.get(p)}`;
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({ snapshot: { files: [], notices: [] }, error: null });
          case "keymap.get":
            return reply({
              id: "pitwall-default",
              extension: "dev.pitwall.keymap-default",
              kind: "base",
              content: DEFAULT_KEYMAP_TOML,
            });
          case "project.get":
            return reply({
              id: "p1",
              name: "demo",
              host: "local",
              roots: ["/work/demo"],
              favorite: false,
              tags: [],
              configMode: "repository",
              slug: "demo",
              createdAt: 1,
              openedAt: null,
            });
          case "project.resolve":
            return reply(null);
          case "project.trust":
            return reply({ projectId: "p1", ownerId: "p1", state: "trusted" });
          case "project.state.get":
            return reply({ state: null, problem: null });
          case "project.state.set":
            return reply(null);
          case "bundle.list":
            if (machine !== "local") break;
            return reply([
              {
                id: "b-1",
                name: "demo",
                favorite: false,
                tags: [],
                openedAt: null,
                implicit: false,
                members: [
                  { machine: "local", projectId: "p1", lastTarget: fake.lastTarget },
                  { machine: MINI_ID, projectId: "r1", lastTarget: null },
                ],
              },
            ]);
          case "bundle.setLastSendTarget":
            if (machine !== "local") break;
            fake.setLast.push(params);
            return reply(null);
          case "remote.hosts.list":
            if (machine !== "local") break;
            return reply({
              hosts: [
                {
                  name: "mini",
                  host: "mini.lan",
                  user: null,
                  port: null,
                  source: "sshConfig",
                  machine: MINI_ID,
                  status: fake.miniStatus,
                  lastLink: null,
                },
              ],
              warnings: [],
            });
          case "remote.connect": {
            if (machine !== "local") break;
            fake.connects += 1;
            const streamId = next++;
            reply({ streamId });
            return send({
              method: "stream.chunk",
              params: { streamId, data: { state: "connected", machine: MINI_ID } },
            });
          }
          case "fs.stat":
            if (!files.has(path)) break;
            return reply({
              path,
              kind: "file",
              target: null,
              size: files.get(path)!.length,
              mtimeMs: 1,
              readonly: false,
              sizeClass: "editable",
            });
          case "fs.read":
            if (!files.has(path)) break;
            return reply({
              path,
              size: files.get(path)!.length,
              mtimeMs: 1,
              offset: 0,
              eof: true,
              version: version(path),
              content: { kind: "text", text: files.get(path)! },
              judgment: {
                binary: false,
                encoding: "UTF-8",
                lossy: false,
                bom: null,
                lineEnding: "lf",
                longLines: false,
                sizeClass: "editable",
                editable: true,
                highlight: false,
              },
            });
          // 조각 읽기(crates/pw-fs/src/chunks.rs 의 규칙 — 다른 머신 문서의 통째 읽기는 이것으로 온다, M7-13b).
          case "fs.readChunk": {
            if (!files.has(path)) break;
            const max = Number(params.maxBytes);
            if (!(max >= 16 && max <= 16 * 1024 * 1024))
              return send({ id: m.id, error: { code: -32602, message: "maxBytes", data: null } });
            if (params.expectedVersion != null && params.expectedVersion !== version(path))
              return send({
                id: m.id,
                error: { code: -32004, message: "conflict", data: { current: version(path) } },
              });
            const whole = files.get(path)!;
            const offset = Number(params.offset ?? 0);
            let end = whole.length;
            while (
              end > offset &&
              new TextEncoder().encode(JSON.stringify(whole.slice(offset, end))).length > max
            )
              end = offset + Math.floor((end - offset) / 2);
            return reply({
              path,
              size: whole.length,
              mtimeMs: 1,
              version: version(path),
              judgment: {
                binary: false,
                encoding: "UTF-8",
                lossy: false,
                bom: null,
                lineEnding: "lf",
                longLines: false,
                sizeClass: "editable",
                editable: true,
                highlight: false,
              },
              offset,
              next: end,
              total: whole.length,
              eof: end === whole.length,
              content: { kind: "text", text: whole.slice(offset, end) },
            });
          }
          case "lang.detect":
            return reply({
              files: (params.files as unknown[]).map(() => ({
                language: null,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            });
          case "events.subscribe": {
            const subscriptionId = next++;
            const sub = params as { projectId?: string; topics: string[] };
            if (scope.kind === "host")
              fake.emit.push((topic, payload) => {
                if (!sub.topics.includes(topic)) return;
                send({
                  method: "events.event",
                  params: { subscriptionId, projectId: null, topic, payload },
                });
              });
            return reply({ subscriptionId });
          }
          case "events.unsubscribe":
            return reply(null);
        }
        if (m.id !== undefined)
          send({ id: m.id, error: { code: -32601, message: `no ${m.method} on ${machine}` } });
      });
      return {
        transport: client,
        close: async () => git().closed(conn),
      };
    },
  };
});

let menuListener: ((action: string) => void) | undefined;
const native = {
  syncMenu: async () => {},
  onMenuAction: (listener: (action: string) => void) => {
    menuListener = listener;
    return () => {
      if (menuListener === listener) menuListener = undefined;
    };
  },
  openSettings: async () => {},
  closeWindow: async () => {},
} satisfies KeymapNative;

let root: Root | undefined;
let dock: DockviewApi | undefined;
let local: FakeGitHost;
let mini: FakeGitHost;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  local = createGitHost(createRepo("local", "p1", "/work/demo"));
  mini = createGitHost(createRepo(MINI, "r1", "/work/demo"));
  local.repo.branches.set("feat", "c0");
  commit(local.repo, "feat", "c1");
  local.repo.head = "feat";
  fake.git = new Map<string, unknown>([
    ["local", local],
    [MINI, mini],
  ]);
  fake.files = new Map([
    ["local", new Map([[FILE, "local text"]])],
    [MINI, new Map([[FILE, "remote text"]])],
  ]);
  fake.lastTarget = null;
  fake.setLast = [];
  fake.miniStatus = { state: "disconnected", byUser: false, error: null };
  fake.connects = 0;
  fake.memberConnects = 0;
  fake.emit = [];
  activeWorktreeStore.setState({ top: undefined });
  resetWindowFileTree();
  localStorage.clear();
});

afterEach(async () => {
  await endTest();
  await clearToasts();
  await reactAct(async () => root?.unmount());
  root = undefined;
  dock = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function mount() {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "800px";
  document.body.append(element);
  const store = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: () => {},
  });
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <ThemeStoreProvider store={store}>
        <App kind="project" native={native} onDockApi={(api) => (dock = api)} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
}

async function push(open: Parameters<typeof projectOpenInbox.push>[0]) {
  await act(async () => projectOpenInbox.push(open));
  await settle();
}

async function runAction(id: string) {
  await act(async () => menuListener?.(id));
  await settle();
}

const items = () => [...document.querySelectorAll<HTMLElement>("[data-checkout]")];
const itemFor = (machine: string, worktree?: string) =>
  items().find((e) => e.dataset.checkout === `checkout:${machine}:${worktree ?? ""}`);
const confirm = () => document.querySelector<HTMLElement>("[data-testid=git-send-confirm]");
const toasts = () => toastNodes();
const toastWith = (text: string) => toasts().find((t) => t.textContent?.includes(text));
const sendCalls = (host: FakeGitHost) =>
  host.repo.calls.filter((c) => c.method.startsWith("git.send.") || c.method === "git.reset");

/** 고르기 → 확인 → 보내기. */
async function sendTo(machine: string, worktree?: string) {
  await runAction("git.send.open");
  const item = await vi.waitFor(() => {
    const found = itemFor(machine, worktree);
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => item.click());
  await settle();
  const go = await vi.waitFor(() => {
    const button = confirm()?.querySelector<HTMLButtonElement>("[data-send-go]");
    expect(button?.disabled).toBe(false);
    return button!;
  });
  await act(async () => go.click());
  await settle();
}

it("preselects the source checkout's last target in the picker", async () => {
  fake.lastTarget = { machine: MINI, worktree: "/work/demo-wt" };
  await mount();
  await runAction("git.send.open");
  const picked = await vi.waitFor(() => {
    const selected = items().find((e) => e.getAttribute("aria-selected") === "true");
    expect(selected).toBeDefined();
    return selected!;
  });
  expect(picked.dataset.checkout).toBe(`checkout:${MINI}:/work/demo-wt`);
  // 다른 머신의 메인 체크아웃도 고를 수 있다. 이 머신(원본)은 대상 목록에 없다.
  expect(itemFor(MINI)).toBeDefined();
  expect(itemFor("local")).toBeUndefined();
});

it("names both real machines in the confirmation and writes only through the target machine's connection", async () => {
  local.repo.dirty = ["notes.txt"];
  mini.repo.runs = [{ worktree: null, state: "running" }];
  // 다른 워크트리의 터미널은 「대상 체크아웃에서 도는 것」 이 아니다(리뷰 R8).
  mini.repo.terminals = [{ worktree: "/work/demo-wt", state: "running" }];
  await mount();
  await runAction("git.send.open");
  const item = await vi.waitFor(() => itemFor(MINI)!);
  await act(async () => item.click());
  await settle();
  const dialog = await vi.waitFor(() => {
    expect(confirm()?.querySelector("[data-send-go]")?.hasAttribute("disabled")).toBe(false);
    return confirm()!;
  });
  // 확인의 원본 · 대상 머신이 실제 그 머신이고, 이름도 그 머신의 별명이다.
  const from = dialog.querySelector<HTMLElement>("[data-send-side=원본]")!;
  const to = dialog.querySelector<HTMLElement>("[data-send-side=대상]")!;
  expect(from.dataset.machine).toBe("local");
  expect(from.textContent).toContain("이 컴퓨터");
  expect(to.dataset.machine).toBe(MINI);
  expect(to.textContent).toContain("mini");
  expect(dialog.querySelector("h2")?.textContent).toContain("feat");
  // 훅 문장은 가져오기에만 싣는다(M7-27 · B11 — 사람의 보내기는 M7-17 판단 그대로).
  expect(dialog.querySelector("[data-send-note=hooks]")).toBeNull();
  // 원본의 커밋 안 한 변경 · 대상에서 도는 실행을 알린다(막지 않는다).
  expect(dialog.querySelector("[data-send-note=uncommitted]")).not.toBeNull();
  expect(dialog.querySelector("[data-send-note=busy]")?.textContent).toContain(
    "실행 1개와 터미널 0개",
  );

  await act(async () => dialog.querySelector<HTMLButtonElement>("[data-send-go]")!.click());
  await vi.waitFor(() => expect(mini.repo.branches.get("feat")).toBe("c1"));
  expect(mini.repo.head).toBe("feat");
  // 원본(이 머신)에는 읽기(prepare)만, 받기 · 맞추기는 대상 머신의 그 프로젝트(`r1`)로만.
  expect(sendCalls(local).map((c) => c.method)).toEqual(["git.send.prepare"]);
  const writes = sendCalls(mini).filter((c) => c.method !== "git.send.theirs");
  const methods = writes.map((c) => c.method);
  expect(methods[0]).toBe("git.send.receive.begin");
  expect(methods.slice(-2)).toEqual(["git.send.receive.finish", "git.send.apply"]);
  expect(new Set(methods.slice(1, -2))).toEqual(new Set(["git.send.receive.chunk"]));
  expect(
    writes.filter((c) => "projectId" in c.params).every((c) => c.params.projectId === "r1"),
  ).toBe(true);
  // 마지막 대상을 기억한다(원본 = 이 머신).
  expect(fake.setLast).toEqual([
    { bundleId: "b-1", source: "local", target: { machine: MINI, worktree: null } },
  ]);
  const done = await vi.waitFor(() => {
    const found = toastWith("mini에 feat 브랜치를 만들고 체크아웃했습니다");
    expect(found).toBeDefined();
    return found!;
  });
  // 만든 브랜치는 움직인 ref 가 없다 — [되돌리기] 가 없다.
  expect(done.textContent).not.toContain("되돌리기");
});

it("stops on a diverged target, shows git's text and says the target is unchanged", async () => {
  commit(mini.repo, "feat", "x9");
  await mount();
  await sendTo(MINI);
  const toast = await vi.waitFor(() => {
    const found = toastWith("대상은 변경되지 않았습니다");
    expect(found).toBeDefined();
    return found!;
  });
  expect(toast.textContent).toContain("fatal: Not possible to fast-forward, aborting.");
  expect(toast.textContent).toContain("refs/pitwall/incoming/local/feat");
  expect(mini.repo.branches.get("feat")).toBe("x9");
  // 멈춘 보내기에는 [되돌리기] 가 없다.
  expect(toast.textContent).not.toContain("되돌리기");
});

it("undoes a fast-forward on the target only while its ref has not moved since", async () => {
  // 대상에 feat 가 c0 에 있다 — 보내면 c0 → c1 로 올라간다(되돌릴 수 있는 이동).
  mini.repo.branches.set("feat", "c0");
  await mount();
  await sendTo(MINI);
  const undoButton = async () =>
    vi.waitFor(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>(`${TOAST} button`)].find(
        (b) => b.textContent === "되돌리기",
      );
      expect(button).toBeDefined();
      return button!;
    });
  const button = await undoButton();
  expect(mini.repo.branches.get("feat")).toBe("c1");
  // 그사이 대상 머신에서 누가 커밋을 더했다.
  commit(mini.repo, "feat", "c7");
  await act(async () => button.click());
  await settle();
  await vi.waitFor(() =>
    expect(mini.repo.calls.filter((c) => c.method === "git.reset")).toHaveLength(1),
  );
  const reset = mini.repo.calls.find((c) => c.method === "git.reset")!;
  expect(reset.params).toMatchObject({
    projectId: "r1",
    commit: "c0",
    expected: "c1",
    expectedRef: "refs/heads/feat",
  });
  // Host 가 거절했다 — 대상은 그대로다.
  expect(mini.repo.branches.get("feat")).toBe("c7");
  expect(local.repo.calls.some((c) => c.method === "git.reset")).toBe(false);
});

it("undoes an untouched fast-forward on the target machine", async () => {
  mini.repo.branches.set("feat", "c0");
  await mount();
  await sendTo(MINI);
  const button = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>(`${TOAST} button`)].find(
      (b) => b.textContent === "되돌리기",
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => button.click());
  await vi.waitFor(() => expect(mini.repo.branches.get("feat")).toBe("c0"));
  expect(local.repo.branches.get("feat")).toBe("c1");
});

it("asks about the remote checkout's unsaved document when receiving into it", async () => {
  // 활성 체크아웃은 그 머신의 메인 체크아웃이고, 그 머신의 파일을 고쳐 두었다(저장하지 않음).
  await mount();
  await push({ worktree: checkoutKey({ machine: MINI }), file: qualify(MINI, FILE) });
  const view = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".cm-editor")]
      .map((e) => EditorView.findFromDOM(e)!)
      .find((v) => v.state.doc.toString().includes("remote text"));
    expect(found).toBeDefined();
    return found!;
  });
  leaveFocus();
  await act(async () =>
    view.dispatch({ changes: { from: 0, insert: "edited " }, userEvent: "input.type" }),
  );
  await settle();
  // 이 머신의 feat 를 가져온다 — 대상은 활성(원격) 체크아웃이다.
  await runAction("git.receive.open");
  const item = await vi.waitFor(() => itemFor("local")!);
  await act(async () => item.click());
  await settle();
  const go = await vi.waitFor(() => {
    const b = confirm()?.querySelector<HTMLButtonElement>("[data-send-go]");
    expect(b?.disabled).toBe(false);
    return b!;
  });
  expect(confirm()!.querySelector<HTMLElement>("[data-send-side=대상]")!.dataset.machine).toBe(
    MINI,
  );
  // 가져오기 확인은 받은 커밋의 추적 훅이 대상 머신에서 돈다고 말한다 — 에이전트 승인 화면의 「Git hooks」 와 같은 문장(M7-27 · B11).
  const hooks = confirm()!.querySelector<HTMLElement>("[data-send-note=hooks]");
  expect(hooks?.dataset.machine).toBe(MINI);
  expect(hooks?.textContent).toBe(
    "가져오는 동안 mini에서 저장소의 git 훅이 실행됩니다. core.hooksPath가 작업 트리 안이면 가져온 커밋에 포함된 훅이 실행될 수 있습니다.",
  );
  await act(async () => go.click());
  // 맞추기가 바꿀 `src/main.rs` 는 그 머신의 미저장 문서다 — 묻는다.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=unsaved-dialog]")).not.toBeNull(),
  );
  expect(mini.repo.branches.has("feat")).toBe(false);
  void dock;
});

/** 창의 액션 레지스트리를 잡는다(키맵 공급자가 만든 것 — 맨 처음 등록을 받은 것). 마운트 전에 부른다. */
const undoIn = (toast: HTMLElement) =>
  [...toast.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "되돌리기",
  );

// 리뷰 B1 · F3: 대상이 활성 체크아웃 머신이 아닐 때의 [되돌리기] — `git.reset` keep 은 작업 트리 쓰기라 대상 Host 가 그 머신의
// `git.prompts` 를 듣는 창에 묻는다(가짜도 실제처럼 듣는 창이 없으면 `2006`). 잃을 변경이 있으면 확인 창이 뜨고, 그 머신 문장은
// 실제 대상 머신(mini)이다.
it("keeps listening on the target machine while undoing there and names that machine in the undo confirmation", async () => {
  mini.repo.branches.set("feat", "c0");
  await mount();
  await sendTo(MINI);
  const toast = await vi.waitFor(() => {
    const found = toasts().find((t) => undoIn(t));
    expect(found).toBeDefined();
    return found!;
  });
  // 보내기가 끝나 대상 듣기는 닫혔다. 그사이 대상 작업 트리에 커밋 안 한 변경이 생겼다 — 되돌리면 잃을 것이 있다.
  await vi.waitFor(() => expect(mini.listeners()).toBe(0));
  mini.repo.dirty = ["notes.txt"];
  await act(async () => undoIn(toast)!.click());
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=git-confirm-dialog]");
    expect(found).not.toBeNull();
    return found!;
  });
  const line = dialog.querySelector<HTMLElement>("[data-testid=target-machine]");
  expect(line?.dataset.machine).toBe(MINI);
  expect(line?.textContent).toContain("mini");
  const yes = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "되돌리기",
  )!;
  await act(async () => yes.click());
  await vi.waitFor(() => expect(mini.repo.branches.get("feat")).toBe("c0"));
  // 되돌리기가 끝나면 그 머신 듣기도 놓는다.
  await vi.waitFor(() => expect(mini.listeners()).toBe(0));
});

// 리뷰 F1: 활성 체크아웃은 이 머신이고 mini 의 파일 탭을 고쳐 둔 채 mini 로 보낸다 — 대상 듣기가 그 머신 접두로 미저장 문서를
// 찾아 묻는다(두 머신의 경로가 같다).
it("asks about an unsaved document of the inactive target machine before applying there", async () => {
  await mount();
  await act(
    async () =>
      void openTab(dock!, { path: qualify(MINI, FILE), worktree: checkoutKey({ machine: MINI }) }),
  );
  const view = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".cm-editor")]
      .map((e) => EditorView.findFromDOM(e)!)
      .find((v) => v.state.doc.toString().includes("remote text"));
    expect(found).toBeDefined();
    return found!;
  });
  leaveFocus();
  await act(async () =>
    view.dispatch({ changes: { from: 0, insert: "edited " }, userEvent: "input.type" }),
  );
  await settle();
  await sendTo(MINI);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=unsaved-dialog]")).not.toBeNull(),
  );
  expect(mini.repo.branches.has("feat")).toBe(false);
});

// 리뷰 F2: [거기서 실행] · [거기서 터미널] 은 대상 체크아웃(mini)을 싣는다 — 활성 체크아웃(이 머신)이 아니다.
it("opens Run There and Terminal There on the target checkout", async () => {
  // 두 액션은 실제로 등록된다(M7-14 — `args: true`). 단추가 그 인자를 실어 레지스트리로 부르는지만 본다 — 부른 것을 적고
  // 실제 액션(팝업 · 탭 열기)은 돌리지 않는다. 가짜를 `register` 로 심으면 실제 액션이 나중에 다시 등록돼 덮는다.
  const ids = ["run.chooseIn", "terminal.newTabIn"];
  const calls: unknown[] = [];
  const run = ActionRegistry.prototype.run;
  vi.spyOn(ActionRegistry.prototype, "run").mockImplementation(function (
    this: ActionRegistry,
    id: string,
    args?: unknown,
  ) {
    if (!ids.includes(id)) return run.call(this, id, args);
    calls.push([id, args]);
    return true;
  });
  await mount();
  await sendTo(MINI);
  const toast = await vi.waitFor(() => {
    const found = toastWith("대상에서 실행");
    expect(found).toBeDefined();
    return found!;
  });
  for (const label of ["대상에서 실행", "대상에서 터미널 열기"]) {
    const button = [...toast.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === label,
    )!;
    await act(async () => button.click());
  }
  expect(calls).toEqual([
    ["run.chooseIn", { checkout: { machine: MINI, worktree: null } }],
    ["terminal.newTabIn", { checkout: { machine: MINI, worktree: null } }],
  ]);
});

// ── 활성이 아닌 다른 머신 멤버의 git 질문(18-m7-plan M7-27 · A1) ──────────────────────────────────────────────────────────────
// 에이전트의 `checkout_send` 가 활성이 아닌 원격 체크아웃(mini)으로 보내면 그 머신 Host 의 `apply` 가 mini 프로젝트를 듣는 창에
// 미저장 확인을 묻는다. 창은 활성 체크아웃과 무관하게 붙어 있는 다른 머신 멤버마다 듣는다 — 링크를 쥐지 않는다(D56).

/** mini 의 링크를 다른 누가(에이전트 세션) 붙여 두었다 · 떼었다 — `remote.status` 로 알린다. */
async function miniLink(state: "connected" | "disconnected") {
  fake.miniStatus =
    state === "connected" ? { state, machine: MINI } : { state, byUser: false, error: null };
  await act(async () => {
    for (const emit of fake.emit) emit("remote.status", { name: "mini", status: fake.miniStatus });
  });
  await settle();
}

it("listens to a linked member machine that is not active, without holding its link, and stops when the link goes", async () => {
  await mount();
  await settle();
  expect(mini.listeners()).toBe(0);
  // 에이전트 세션이 mini 링크를 붙였다 — 창은 쥐지 않고 듣기만 한다.
  await miniLink("connected");
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  expect(fake.connects).toBe(0);
  // 열린 mini 문서가 없다 — 묻지 않고 진행으로 답한다(답은 mini 로 간다).
  expect(await mini.ask(["src/main.rs"])).toEqual({ kind: "proceed" });
  // 링크가 떨어지면 그 연결도 닫는다.
  await miniLink("disconnected");
  await vi.waitFor(() => expect(mini.listeners()).toBe(0));
});

it("asks, in a window whose active checkout is local, about an unsaved document of the linked member and answers that machine", async () => {
  await mount();
  // 이 머신의 같은 경로 문서를 고쳐 둔다 — mini 의 질문에 걸리면 안 된다(머신 접두로 가른다).
  await act(
    async () => void openTab(dock!, { path: FILE, worktree: checkoutKey({ machine: "local" }) }),
  );
  const localView = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".cm-editor")]
      .map((e) => EditorView.findFromDOM(e)!)
      .find((v) => v.state.doc.toString().includes("local text"));
    expect(found).toBeDefined();
    return found!;
  });
  leaveFocus();
  await act(async () =>
    localView.dispatch({ changes: { from: 0, insert: "edited " }, userEvent: "input.type" }),
  );
  await miniLink("connected");
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  expect(await mini.ask(["src/main.rs"])).toEqual({ kind: "proceed" });
  expect(document.querySelector("[data-testid=unsaved-dialog]")).toBeNull();

  // mini 의 같은 경로 문서를 고쳐 둔다 — 이제 묻는다. [취소] 는 mini 의 그 질문에 `cancel` 로 간다.
  await act(
    async () =>
      void openTab(dock!, { path: qualify(MINI, FILE), worktree: checkoutKey({ machine: MINI }) }),
  );
  const remoteView = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".cm-editor")]
      .map((e) => EditorView.findFromDOM(e)!)
      .find((v) => v.state.doc.toString().includes("remote text"));
    expect(found).toBeDefined();
    return found!;
  });
  leaveFocus();
  await act(async () =>
    remoteView.dispatch({ changes: { from: 0, insert: "edited " }, userEvent: "input.type" }),
  );
  await settle();
  // 탭이 mini 를 써도(링크를 쥔다) 듣기는 하나다.
  expect(mini.listeners()).toBe(1);
  const answer = mini.ask(["src/main.rs"]);
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=unsaved-dialog]");
    expect(found).not.toBeNull();
    return found!;
  });
  const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "취소",
  )!;
  await act(async () => cancel.click());
  await expect(answer).resolves.toEqual({ kind: "cancel" });
  expect(local.listeners()).toBe(1);
});

it("does not listen twice to the active member machine", async () => {
  await miniLink("connected");
  await mount();
  await push({ worktree: checkoutKey({ machine: MINI }), file: qualify(MINI, FILE) });
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  await settle();
  expect(mini.listeners()).toBe(1);
});

// 리뷰 F1: 비활성 멤버의 askpass 다이얼로그에는 그 머신 줄이 있다 — 털린 원격의 「Password for …」 가 이 Mac 의 질문처럼 보이지
// 않게(M7-15). 답은 그 머신 연결로만 간다.
it("names the member machine on its askpass dialog and answers only that machine", async () => {
  await miniLink("connected");
  await mount();
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  const answer = mini.askpass("Password for 'https://git.example.com':");
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=git-askpass-dialog]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(dialog.querySelector("[data-testid=git-askpass-machine]")?.textContent).toContain("mini");
  const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "취소",
  )!;
  await act(async () => cancel.click());
  await expect(answer).resolves.toEqual({ kind: "cancel" });
  expect(local.repo.calls.some((c) => c.method === "git.prompt.answer")).toBe(false);
});

// 리뷰 P1: 이 머신의 askpass 에 답하는 중에 온 다른 머신의 askpass 는 위로 뜨지 않고 차례를 기다린다.
it("shows one askpass dialog at a time across machines", async () => {
  await miniLink("connected");
  await mount();
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  const here = local.askpass("Password for 'https://here.example.com':");
  await vi.waitFor(() =>
    expect(document.querySelectorAll("[data-testid=git-askpass-dialog]")).toHaveLength(1),
  );
  const there = mini.askpass("Password for 'https://there.example.com':");
  await settle();
  const dialogs = () => [
    ...document.querySelectorAll<HTMLElement>("[data-testid=git-askpass-dialog]"),
  ];
  expect(dialogs()).toHaveLength(1);
  expect(dialogs()[0]!.textContent).toContain("here.example.com");
  expect(dialogs()[0]!.querySelector("[data-testid=git-askpass-machine]")).toBeNull();
  const cancelIn = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "취소",
    )!;
  await act(async () => cancelIn(dialogs()[0]!).click());
  await expect(here).resolves.toEqual({ kind: "cancel" });
  await vi.waitFor(() => expect(dialogs()[0]?.textContent).toContain("there.example.com"));
  expect(dialogs()).toHaveLength(1);
  expect(dialogs()[0]!.querySelector("[data-testid=git-askpass-machine]")?.textContent).toContain(
    "mini",
  );
  await act(async () => cancelIn(dialogs()[0]!).click());
  await expect(there).resolves.toEqual({ kind: "cancel" });
});

// 리뷰 F2 · P3: 사람의 보내기가 mini 를 쥐었다 놓아도(링크는 다른 누가 쥐어 붙은 채) 지켜보기 듣기가 남고, 멤버 연결을 다시 열지
// 않는다.
it("keeps listening to a linked member after a send there lets go of it, on the same connection", async () => {
  await miniLink("connected");
  await mount();
  await vi.waitFor(() => expect(mini.listeners()).toBe(1));
  const opened = fake.memberConnects;
  await sendTo(MINI);
  await vi.waitFor(() => expect(mini.repo.branches.get("feat")).toBe("c1"));
  await vi.waitFor(() =>
    expect(toastWith("mini에 feat 브랜치를 만들고 체크아웃했습니다")).toBeDefined(),
  );
  await settle();
  expect(mini.listeners()).toBe(1);
  expect(fake.memberConnects).toBe(opened);
});

// 리뷰 P4: 가져오기 확인의 en 문장은 에이전트 승인 화면의 「Git hooks」 문장(pw-mcp `checkout_tools.rs`)과 같다 — 가져오는 쪽이라
// 「sent」 가 「received」 이고 끝 마침표가 없는 것만 다르다.
it("words the receive hooks note like the agent approval's Git hooks line", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const rust = read("../../../../../crates/pw-mcp/src/server/checkout_tools.rs").replace(
    /\\\n\s*/g,
    "",
  );
  const agent = /"(Git runs the hooks[^"]*)"/.exec(rust)?.[1];
  expect(agent).toBeDefined();
  const en = /^git-send-receive-hooks = (.*)$/m.exec(
    read("../../../../../extensions/i18n-default/i18n/en/git-send.ftl"),
  )?.[1];
  expect(en).toBe(
    agent!.replace("{}", "{ $to }").replace("the sent commits.", "the received commits"),
  );
});
