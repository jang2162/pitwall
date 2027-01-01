// @vitest-environment happy-dom
// 묶음 창의 체크아웃별 연결(18-m7-plan M7-11 완료 기준 — 웹뷰 시험, StrictMode 는 test-support/strict-mode.ts):
// ① 활성 체크아웃을 바꿔도 다른 머신의 탭은 남고 그 머신 연결로 읽고 쓴다 ② 원격 탭의 저장은 그 머신 연결로 간다(활성 체크아웃 ·
// 창의 연결로 가지 않는다) ④ 머신 표지가 글로 있다(타이틀바 · 상태바 · 탭 머리). 가짜 Host 는 연결 대상마다 따로다 — 이 머신
// (`?project=p1`)과 다른 머신 `MINI` 의 멤버(`r1`). 두 머신에 **같은 경로**의 파일이 있다 — 섞이면 내용 · 저장이 바뀐다.

import { EditorView } from "@codemirror/view";
import type { McpApprovalRequest } from "@pitwall/rpc-client";
import type { DockviewApi } from "dockview-react";
import { act as reactAct } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { openTab } from "../editor/editor-tabs";
import { resetWindowFileTree } from "../file-tree/project-view";
import type { KeymapNative } from "../keymap/native";
import {
  approvalStore,
  approvalStoreFor,
  dismiss,
  listening,
  opened,
  resetApprovals,
} from "../mcp/approvals";
import type { TabMarks } from "../tabs/contract";
import type { TabList } from "../tabs/contract";
import { tauriTabsNative } from "../tabs/native";
import { activeWorktree, activeWorktreeStore } from "../open-with/active-worktree";
import { projectOpenInbox } from "../project-open";
import { leaveFocus } from "../test-support/focus";
import { showPanel } from "../layout/project-layout";
import { act, endTest, it } from "../test-support/ended-test";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { checkoutKey, qualify } from "./checkout";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const MINI = "SHA256:mini/fingerprint";
const FILE = "/work/demo/src/main.rs";

const fake = vi.hoisted(() => ({
  /** 머신 → (경로 → 내용). */
  files: new Map<string, Map<string, string>>(),
  /** 머신 → 받은 `fs.*` 호출. */
  calls: new Map<string, { method: string; params: Record<string, unknown> }[]>(),
  /** 연 연결의 대상. */
  targets: [] as unknown[],
  /** 열린 `remote.connect` 스트림 수. */
  linkStreams: 0,
  /** 탭 줄에 알린 표지. */
  marks: [] as TabMarks[],
  /** 열린 `mcp.approvals` 스트림: 스트림 id → (머신, 들은 프로젝트). */
  approvals: new Map<number, { machine: string; projectId: unknown }>(),
  /** 다른 머신의 `mcp.approvals` 가 열리면 보낼 승인 요청(그 머신 Relay 에서 도는 에이전트의 것 — M7-20). */
  remoteApproval: undefined as Record<string, unknown> | undefined,
  /** 받은 `mcp.approval.answer`: (머신, 인자). */
  answers: [] as { machine: string; params: Record<string, unknown> }[],
  /** `bundle.list` 의 답(이 머신 연결만). */
  bundles: [] as unknown[],
  /** 다른 머신이 신뢰 묻기를 처음 한 번 넘겨주는가(`project.claimTrustPrompt` — 실제 Host 는 한 번만 `true`). */
  remoteClaim: false,
  /** 이 머신 프로젝트(`p1`) · 다른 머신 프로젝트(`r1`)의 신뢰(`project.trust`). */
  localTrust: "trusted" as "trusted" | "untrusted",
  remoteTrust: "trusted" as "trusted" | "untrusted",
  /** 다른 머신의 `git.prompts` 가 처음 열리면 보낼 askpass 질문(그 머신 프로젝트 `r1` 의 스트림만 — 실제 Host 처럼). */
  remotePrompt: undefined as string | undefined,
  /** 열린 `remote.prompts` 마다 질문 이벤트를 보내는 함수(스트림 id 가 연결마다라 배열로 둔다). */
  remotePrompts: [] as ((event: unknown) => void)[],
  /** 연결 대상(JSON) → 받은 호출(메서드 · 인자). */
  byTarget: new Map<string, { method: string; params: Record<string, unknown> }[]>(),
  /** `lang.detect` 가 내는 언어(없으면 `null` — 언어 서버에 열지 않는다). */
  language: null as string | null,
  /** 다른 머신 프로젝트(`r1`)의 루트. */
  remoteRoot: "/work/demo",
  /** 열린 Host 범위 구독마다 토픽 이벤트를 보내는 함수(`emit`). */
  emitters: [] as ((topic: string) => void)[],
  /** 묶음 창의 [다시 열기](`reopenProjectWindow`)가 받은 것. */
  reopened: [] as { projectId: string; state: unknown }[],
  /** 창 OS 제목(`setWindowTitle`). */
  titles: [] as string[],
  /** 이 머신 연결의 `project.state.get` 이 줄 저장본(없으면 `null`). */
  savedState: null as unknown,
  /** 받은 `project.state.set` 의 상태(차례대로). */
  stateSets: [] as Record<string, unknown>[],
  /** `remote.connect` 가 처음 보낼 다른 머신 링크 상태(없으면 붙었다). */
  link: undefined as unknown,
}));

/** Host 범위 토픽 이벤트(`events.event`)를 모든 연결의 구독에 보낸다. */
function emit(topic: string) {
  for (const send of fake.emitters) send(topic);
}

// 뜬 순간의 잠금(git/askpass-dialog.test.tsx 가 본다)을 기다리지 않는다.
vi.mock("../ui/armed", async (original) => ({
  ...(await original<typeof import("../ui/armed")>()),
  ARM_DELAY_MS: 0,
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  const MINI_ID = "SHA256:mini/fingerprint";
  return {
    connectHost: async (target: Record<string, unknown>) => {
      fake.targets.push(target);
      const machine = "member" in target ? (target.member as { host: string }).host : "local";
      // Host 의 범위 규칙: `remote.*` 는 Host 범위 연결만 받는다(pw-remote `host_scope`) — 프로젝트 · 멤버 대상 연결은 거절.
      const hostScope = "hostId" in target;
      const [client, server] = pair();
      let next = 1;
      const streams = new Set<number>();
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const params = (m.params ?? {}) as Record<string, unknown>;
        const key = JSON.stringify(target);
        if (!fake.byTarget.has(key)) fake.byTarget.set(key, []);
        fake.byTarget.get(key)!.push({ method: m.method, params });
        const files = fake.files.get(machine)!;
        if (m.method.startsWith("fs.")) fake.calls.get(machine)!.push({ method: m.method, params });
        if (m.method.startsWith("remote.") && !hostScope)
          return send({
            id: m.id,
            error: { code: -32001, message: "remote.* takes only a host connection", data: null },
          });
        const path = String(params.path ?? "");
        const version = (p: string) => `v:${files.get(p)}`;
        // 실제 Host 처럼 그 머신이 모르는 프로젝트 id 의 파일 읽기는 invalid params(실기 F-4 — 앞 머신의 프로젝트 id 로 묻으면).
        if (
          (m.method.startsWith("fs.") || m.method === "lang.detect") &&
          params.projectId !== undefined &&
          params.projectId !== (machine === "local" ? "p1" : "r1")
        )
          return send({
            id: m.id,
            error: { code: -32602, message: `unknown project \`${String(params.projectId)}\`` },
          });
        // 다른 머신의 신뢰는 그 머신 레지스트리의 그 머신 프로젝트(`r1`)만 안다 — 다른 id 는 실제 Host 처럼 invalid params.
        if (
          machine !== "local" &&
          m.method.startsWith("project.") &&
          m.method !== "project.state.get"
        ) {
          if (params.id !== "r1")
            return send({
              id: m.id,
              error: { code: -32602, message: `unknown project \`${String(params.id)}\`` },
            });
          if (m.method === "project.claimTrustPrompt") {
            const first = fake.remoteClaim;
            fake.remoteClaim = false;
            return reply(first);
          }
          if (m.method === "project.setTrust") return reply(null);
          if (m.method === "project.trust")
            return reply({ projectId: "r1", ownerId: "r1", state: fake.remoteTrust });
          if (m.method === "project.get")
            return reply({
              id: "r1",
              name: "demo-on-mini",
              host: "local",
              roots: [fake.remoteRoot],
              favorite: false,
              tags: [],
              configMode: "repository",
              slug: "demo",
              createdAt: 1,
              openedAt: null,
            });
        }
        if (m.method === "git.prompts" && machine !== "local" && fake.remotePrompt !== undefined) {
          if (params.projectId !== "r1")
            return send({ id: m.id, error: { code: -32602, message: "unknown project" } });
          const streamId = next++;
          reply({ streamId });
          // 실제 Host 처럼 듣기 시작할 때 아직 열린 질문을 다시 보낸다(StrictMode 의 다시 듣기에도).
          const text = fake.remotePrompt;
          return send({
            method: "stream.chunk",
            params: {
              streamId,
              data: {
                kind: "open",
                prompt: { promptId: 1, request: { kind: "askpass", text, hint: "secret" } },
              },
            },
          });
        }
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
            return reply({ projectId: "p1", ownerId: "p1", state: fake.localTrust });
          case "project.state.get":
            return reply({ state: machine === "local" ? fake.savedState : null, problem: null });
          case "project.state.set":
            if (machine === "local") fake.stateSets.push(params.state as Record<string, unknown>);
            return reply(null);
          case "bundle.list":
            if (machine !== "local") break;
            return reply(fake.bundles);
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
                  status: { state: "disconnected", byUser: false, error: null },
                  lastLink: null,
                },
              ],
              warnings: [],
            });
          case "remote.prompts": {
            const streamId = next++;
            reply({ streamId });
            fake.remotePrompts.push((data) =>
              send({ method: "stream.chunk", params: { streamId, data } }),
            );
            return;
          }
          case "remote.prompt.answer":
            return reply(null);
          case "remote.connect": {
            if (machine !== "local") break;
            const streamId = next++;
            streams.add(streamId);
            fake.linkStreams++;
            reply({ streamId });
            return send({
              method: "stream.chunk",
              params: { streamId, data: fake.link ?? { state: "connected", machine: MINI_ID } },
            });
          }
          case "host.info":
            // 연결한 머신의 Host 가 답한다 — 다른 머신은 그 Relay(상태바 「원격 연결」 의 툴팁, V1-40).
            return reply(
              machine === "local"
                ? { hostId: "local", kind: "local", version: "1.0.0", os: "macos", arch: "aarch64" }
                : { hostId: MINI_ID, kind: "relay", version: "9.9.9", os: "linux", arch: "x86_64" },
            );
          case "mcp.approvals": {
            // 실제 Host 처럼 그 창 연결의 프로젝트만 듣게 한다(`scope_may_write`) — 멤버 연결은 그 머신의 프로젝트 id 다.
            // 창 연결은 그 대상 id(로컬 프로젝트 또는 원격만 묶음의 묶음 id)다.
            const project =
              "member" in target ? "r1" : ((target as { projectId?: string }).projectId ?? "p1");
            if (params.projectId !== project)
              return send({
                id: m.id,
                error: { code: -32001, message: "not this project's window", data: null },
              });
            const streamId = next++;
            fake.approvals.set(streamId, { machine, projectId: params.projectId });
            reply({ streamId });
            if (machine !== "local" && fake.remoteApproval !== undefined)
              send({
                method: "stream.chunk",
                params: { streamId, data: { kind: "open", request: fake.remoteApproval } },
              });
            return;
          }
          case "mcp.approval.answer":
            fake.answers.push({ machine, params });
            return reply(null);
          case "stream.cancel": {
            const { streamId } = m.params as { streamId: number };
            if (streams.delete(streamId)) fake.linkStreams--;
            fake.approvals.delete(streamId);
            return;
          }
          case "fs.list": {
            const prefix = path.endsWith("/") ? path : `${path}/`;
            const names = new Map<string, "file" | "dir">();
            for (const f of files.keys()) {
              if (!f.startsWith(prefix)) continue;
              const rest = f.slice(prefix.length).split("/");
              names.set(rest[0]!, rest.length > 1 ? "dir" : "file");
            }
            if (names.size === 0) break;
            return reply({
              path,
              entries: [...names].map(([name, kind]) => ({
                name,
                kind,
                target: null,
                outside: false,
                size: 0,
                mtimeMs: 1,
                ignored: false,
              })),
            });
          }
          case "fs.stat":
            // 체크아웃의 꼭대기 같은 폴더: 그 아래 파일이 있으면 폴더, 없으면 없다(NOT_FOUND).
            if (!files.has(path)) {
              if ([...files.keys()].some((f) => f.startsWith(`${path}/`)))
                return reply({
                  path,
                  kind: "dir",
                  target: null,
                  size: 0,
                  mtimeMs: 1,
                  readonly: false,
                  sizeClass: "editable",
                });
              return send({ id: m.id, error: { code: -32005, message: "not found", data: null } });
            }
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
          case "fs.write": {
            const content = params.content as { text: string };
            if (params.expectedVersion !== version(path))
              return send({ id: m.id, error: { code: -32004, message: "conflict", data: null } });
            files.set(path, content.text);
            return reply({ path, size: content.text.length, mtimeMs: 2, version: version(path) });
          }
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
                language: fake.language,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            });
          case "run.list":
          case "run.history.list":
            if (params.projectId !== (machine === "local" ? "p1" : "r1"))
              return send({ id: m.id, error: { code: -32001, message: "not this project" } });
            return reply(
              m.method === "run.list"
                ? { runs: [] }
                : { entries: [], more: false, enabled: true, logs: true },
            );
          case "events.subscribe": {
            const subscriptionId = next++;
            const topics = (params.topics ?? []) as string[];
            if (params.projectId == null)
              fake.emitters.push((topic) => {
                if (topics.includes(topic))
                  send({
                    method: "events.event",
                    params: { subscriptionId, projectId: null, topic, payload: {} },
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
      return { transport: client, close: async () => {} };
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
  reopenProjectWindow: async (projectId: string, state: unknown) => {
    fake.reopened.push({ projectId, state });
    return "moved" as const;
  },
  setWindowTitle: async (title: string) => {
    fake.titles.push(title);
  },
} satisfies KeymapNative;

const setMarks = async (marks: TabMarks) => void fake.marks.push(marks);

let root: Root | undefined;
let dock: DockviewApi | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  fake.files = new Map([
    ["local", new Map([[FILE, "local text"]])],
    [MINI, new Map([[FILE, "remote text"]])],
  ]);
  fake.calls = new Map([
    ["local", []],
    [MINI, []],
  ]);
  fake.targets = [];
  fake.linkStreams = 0;
  fake.marks = [];
  fake.approvals = new Map();
  fake.remoteApproval = undefined;
  fake.answers = [];
  fake.byTarget = new Map();
  fake.remoteClaim = false;
  fake.localTrust = "trusted";
  fake.remoteTrust = "trusted";
  fake.remotePrompt = undefined;
  fake.remotePrompts = [];
  fake.language = null;
  fake.remoteRoot = "/work/demo";
  fake.emitters = [];
  fake.reopened = [];
  fake.titles = [];
  fake.savedState = null;
  fake.stateSets = [];
  fake.link = undefined;
  fake.bundles = [
    {
      id: "b-1",
      name: "demo",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [
        { machine: "local", projectId: "p1", lastTarget: null },
        { machine: MINI, projectId: "r1", lastTarget: null },
      ],
    },
  ];
  activeWorktreeStore.setState({ top: undefined });
  resetWindowFileTree();
  localStorage.clear();
});

afterEach(async () => {
  await endTest();
  await reactAct(async () => root?.unmount());
  root = undefined;
  dock = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

/** 탭 목록을 듣는 것들. 시험이 「앞에 있는 창」 을 바꾼다. */
const tabWatchers = new Set<(list: TabList) => void>();
const watchTabs = (listener: (list: TabList) => void) => {
  tabWatchers.add(listener);
  return () => void tabWatchers.delete(listener);
};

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
        <App
          kind="project"
          native={native}
          tabsNative={{ ...tauriTabsNative, watch: watchTabs, setMarks, self: () => "project-p1" }}
          onDockApi={(api) => (dock = api)}
        />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
}

const REMOTE_FILE = qualify(MINI, FILE);
const REMOTE_MAIN = checkoutKey({ machine: MINI });

const views = () =>
  [...document.querySelectorAll<HTMLElement>(".cm-editor")].map((e) => EditorView.findFromDOM(e)!);
const viewWith = (text: string) => views().find((v) => v.state.doc.toString().includes(text));
const headers = () => [...document.querySelectorAll<HTMLElement>("[data-editor-tab-header]")];
const remoteHeader = () =>
  headers().find((h) => h.title === FILE && h.querySelector(`[data-machine]`));
const writes = (machine: string) =>
  fake.calls
    .get(machine)!
    .filter((c) => c.method === "fs.write")
    .map((c) => c.params);

async function push(open: Parameters<typeof projectOpenInbox.push>[0]) {
  await act(async () => projectOpenInbox.push(open));
  await settle();
}

async function save(view: EditorView, text: string) {
  leaveFocus();
  await act(async () =>
    view.dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" }),
  );
  // 메뉴의 저장(⌘S 와 같은 액션) — 활성 탭을 저장한다. 키 입력은 포커스를 옮겨 트리에서 온 시험과 다투지 않게 피한다.
  await act(async () => menuListener?.("editor.save"));
  await settle();
}

it("keeps another machine's tab on its own connection while the active checkout changes, and saves it there", async () => {
  await mount();
  await push({ file: FILE });
  // 활성 체크아웃은 이 머신 — 다른 머신의 파일을 그 체크아웃으로 연다(활성 체크아웃을 바꾸지 않는다).
  await act(async () => void openTab(dock!, { path: REMOTE_FILE, worktree: REMOTE_MAIN }));
  await vi.waitFor(() => expect(viewWith("remote text")).toBeDefined());
  const localHeader = () =>
    headers().find((h) => h.title === FILE && !h.querySelector("[data-machine]"));
  expect(localHeader()).toBeDefined();
  expect(fake.targets).toContainEqual({ member: { host: MINI, project: "r1" } });
  expect(fake.calls.get(MINI)!.find((c) => c.method === "fs.readChunk")?.params).toMatchObject({
    projectId: "r1",
    path: FILE,
    worktree: null,
  });
  // ④ 다른 머신의 탭 머리에 그 머신의 이름(별명)이 글로 있다.
  expect(remoteHeader()?.querySelector("[data-machine]")?.textContent).toBe("mini");

  // 활성 체크아웃을 이 머신의 다른 워크트리로 — 이 머신의 탭은 닫히고 다른 머신의 탭은 남는다.
  fake.files.get("local")!.set("/work/wt1/x.rs", "wt");
  await push({ worktree: "/work/wt1" });
  expect(localHeader()).toBeUndefined();
  expect(remoteHeader()).toBeDefined();
  await act(async () => dock!.panels.find((p) => p.title === "main.rs")?.api.setActive());
  await settle();
  const remote = viewWith("remote text");
  expect(remote).toBeDefined();

  // ② 남은 탭의 저장은 그 머신 연결로, 그 머신의 경로 · 프로젝트로 간다.
  await save(remote!, "edited ");
  expect(writes(MINI)).toHaveLength(1);
  expect(writes(MINI)[0]).toMatchObject({ projectId: "r1", path: FILE });
  expect(writes("local")).toHaveLength(0);
  expect(fake.files.get(MINI)!.get(FILE)).toBe("edited remote text");
  expect(fake.files.get("local")!.get(FILE)).toBe("local text");
});

it("marks its project tab with unsaved edits, waiting approvals and the other machine, only when they change", async () => {
  await mount();
  expect(fake.marks).toEqual([]);
  await push({ file: FILE });
  await vi.waitFor(() => expect(viewWith("local text")).toBeDefined());
  const type = (insert: string) =>
    act(async () => {
      leaveFocus();
      viewWith("local text")!.dispatch({ changes: { from: 0, insert } });
    });
  await type("a");
  await type("b");
  await type("c");
  await settle();
  const none = { unsaved: false, approvals: 0, machine: null };
  expect(fake.marks, "편집마다 알리지 않는다").toEqual([{ ...none, unsaved: true }]);
  await save(viewWith("local text")!, "d");
  await vi.waitFor(() => expect(fake.marks.at(-1)).toEqual(none));

  // Esc 로 닫은 요청도 답을 기다린다. 다른 머신 Relay 의 요청도 센다.
  const request = (id: number) =>
    ({
      id,
      client: "c",
      tool: "t",
      expiresAt: Date.now() + 60_000,
    }) as McpApprovalRequest;
  const mini = approvalStoreFor(MINI);
  const stop = listening(MINI, mini);
  await act(async () => {
    for (const id of [1, 2]) opened(approvalStore, request(id));
    for (const id of [1, 2]) dismiss(approvalStore, id);
    opened(mini, request(1));
    dismiss(mini, 1);
  });
  await settle();
  expect(fake.marks.at(-1)).toEqual({ ...none, approvals: 3 });
  await act(async () => {
    stop();
    resetApprovals(mini);
    resetApprovals();
  });
  await settle();
  expect(fake.marks.at(-1)).toEqual(none);

  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  await vi.waitFor(() => expect(fake.marks.at(-1)).toEqual({ ...none, machine: "mini" }));
  await push({ mainCheckout: true });
  await vi.waitFor(() => expect(fake.marks.at(-1)).toEqual(none));
});

it("shows the active machine as text in the title and status bars and unmarks its own tabs", async () => {
  await mount();
  expect(document.querySelector("header [data-machine]")).toBeNull();
  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  await vi.waitFor(() => expect(viewWith("remote text")).toBeDefined());
  expect(document.querySelector("header [data-machine]")?.textContent).toBe("mini");
  // 상태바의 머신 표지는 「원격 연결」(Host 항목)이 겸한다 — 그 이름이 상태바에 한 번만 있다(V1-D6).
  const footer = document.querySelector<HTMLElement>("footer[aria-label]")!;
  expect([...footer.querySelectorAll("[data-machine]")].map((e) => e.textContent)).toEqual([
    "mini",
  ]);
  expect(footer.querySelector("[data-testid=status-host] [data-machine]")?.textContent).toBe(
    "mini",
  );
  expect(footer.textContent!.split("mini")).toHaveLength(2);
  // 활성 체크아웃 머신의 탭에는 표지가 없다.
  expect(headers().some((h) => h.querySelector("[data-machine]"))).toBe(false);
  // 그 머신을 쓰는 동안 링크 스트림 하나(StrictMode 의 붙였다 떼기 뒤에도).
  expect(fake.linkStreams).toBe(1);

  await push({ mainCheckout: true });
  expect(document.querySelector("header [data-machine]")).toBeNull();
  expect(footer.querySelector("[data-machine]")).toBeNull();
  // 떠나는 체크아웃(그 머신)의 탭은 닫히고, 그 머신을 쓰는 것이 없으니 링크 스트림을 닫는다.
  expect(viewWith("remote text")).toBeUndefined();
  await vi.waitFor(() => expect(fake.linkStreams).toBe(0));
});

// V1-40: 상태바의 「원격 연결」 은 활성 체크아웃의 Host — 다른 머신이면 그 머신 표지(V1-D6)와 그 Host 의 정보(툴팁).
it("names the active checkout's Host in the status bar, with that Host's details in the tooltip", async () => {
  await mount();
  const host = () => document.querySelector<HTMLElement>("[data-testid=status-host]")!;
  await vi.waitFor(() => expect(host().textContent).toBe("local"));
  expect(host().title).toBe("local · v1.0.0 · macos/aarch64");

  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  await vi.waitFor(() => expect(host().textContent).toBe("mini"));
  expect(host().querySelector("[data-machine]")?.getAttribute("data-machine")).toBe(MINI);
  expect(host().title).toBe(`${MINI} · v9.9.9 · linux/x86_64`);

  await push({ mainCheckout: true });
  await vi.waitFor(() => expect(host().textContent).toBe("local"));
});

// V1-40 리뷰 F1: 링크가 실패로 멈춘 다른 머신은 그 연결이 열리지 않아 `host.info` 가 실패하지도 않는다 — 링크 상태로 「연결 실패」.
it("says the connection failed when the active checkout's machine link stopped on a failure", async () => {
  fake.link = {
    state: "disconnected",
    byUser: false,
    error: { stage: "ssh", kind: "ssh", message: "ssh: connect to host mini.lan: refused" },
  };
  await mount();
  const host = () => document.querySelector<HTMLElement>("[data-testid=status-host]")!;
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  // 실패해도 어느 머신인지는 표지로 남는다.
  await vi.waitFor(() => expect(host().textContent).toBe("mini연결 실패"));
  expect(host().querySelector("[data-machine]")?.textContent).toBe("mini");
  expect(host().title).toBe("ssh: connect to host mini.lan: refused");
});

// V1-12(18 「M8 이월」 G10): 같은 머신의 두 체크아웃 사이를 옮겨도 그 머신 링크는 닫혔다 다시 열리지 않는다 — 새 체크아웃이 그 머신을
// 잡은 뒤에 앞 체크아웃이 놓는다. 놓기가 먼저면 쓰는 수가 0 이 되는 틈에 스트림이 닫히고 `remote.connect` 가 다시 불린다.
it("keeps that machine's link open while the active checkout moves between two checkouts on it", async () => {
  await mount();
  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  await vi.waitFor(() => expect(viewWith("remote text")).toBeDefined());
  const connects = () =>
    (fake.byTarget.get(JSON.stringify({ hostId: "local" })) ?? []).filter(
      (c) => c.method === "remote.connect",
    ).length;
  const before = connects();
  expect(fake.linkStreams).toBe(1);

  fake.files.get(MINI)!.set("/work/wt2/x.rs", "wt2");
  await push({ worktree: qualify(MINI, "/work/wt2") });
  expect(activeWorktreeStore.getState().top).toBe(qualify(MINI, "/work/wt2"));
  expect(document.querySelector("header [data-machine]")?.textContent).toBe("mini");
  expect(connects()).toBe(before);
  expect(fake.linkStreams).toBe(1);
});

// M7-18: Desktop 의 승인 허브는 활성 체크아웃과 무관하게 창의 이 머신 연결 · 이 머신 프로젝트 id 로 듣는다 — 원격이 활성인 동안에도
// 이 Desktop 세션의 승인 요청(다른 머신을 겨눈 것 포함 — 묶음의 로컬 멤버 id 로 온다)을 받는다.
it("keeps hearing this Desktop's approvals on this machine's connection while another machine's checkout is active", async () => {
  await mount();
  const heard = () => [...fake.approvals.values()];
  await vi.waitFor(() => expect(heard()).toEqual([{ machine: "local", projectId: "p1" }]));
  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  await vi.waitFor(() => expect(viewWith("remote text")).toBeDefined());
  expect(document.querySelector("[data-testid=status-host] [data-machine]")?.textContent).toBe(
    "mini",
  );
  await settle();
  // 이 Desktop 의 허브는 그대로 이 머신 연결로 듣고, 그 머신 연결이 열린 동안 그 머신 Relay 의 허브도 그 머신 프로젝트 id 로 듣는다(M7-20).
  await vi.waitFor(() =>
    expect(heard()).toEqual([
      { machine: "local", projectId: "p1" },
      { machine: MINI, projectId: "r1" },
    ]),
  );
});

// 18-m7-plan M7-20 ③ ④: 그 머신에서 도는 에이전트의 요청은 그 머신 Relay 의 허브에서 온다 — 다이얼로그에 「<머신> 의 에이전트」 를 Desktop
// 별명으로 보이고, 답은 그 머신 연결로 간다(이 머신 허브에 가지 않는다 — 요청 id 는 허브마다 따로다).
it("shows another machine's agent request with that machine's name and answers it on that machine", async () => {
  fake.remoteApproval = {
    id: 1,
    projectId: "r1",
    machine: null,
    notThisProject: false,
    session: "s-remote",
    client: "claude-code 1.0",
    cli: false,
    tool: "run_config_upsert",
    tier: "write",
    plan: {
      method: "run.tool.configUpsert",
      tier: "write",
      summary: "write a run configuration",
      changes: [],
      hash: "h",
      rules: { remember: { kind: "tool" }, autoApprove: true, policyAuto: false },
      seen: [],
    },
    answers: ["deny", "once", "session"],
    timeoutSecs: 300,
    expiresAt: Date.now() + 300_000,
  };
  await mount();
  await push({ worktree: REMOTE_MAIN, file: REMOTE_FILE });
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=mcp-approval-dialog]");
    expect(found).not.toBeNull();
    return found!;
  });
  const origin = dialog.querySelector<HTMLElement>("[data-testid=mcp-approval-origin]");
  expect(origin?.dataset.machine).toBe(MINI);
  await vi.waitFor(() => expect(origin?.textContent).toContain("mini"));
  expect(origin?.textContent).not.toContain(MINI);
  // 그 머신에서 도는 에이전트다 — 「다른 머신을 겨눈」 줄(이 Desktop 세션의 다른 머신 호출)이 아니다.
  expect(dialog.querySelector("[data-testid=mcp-approval-machine]")).toBeNull();
  await act(async () => dialog.querySelector<HTMLButtonElement>("[data-answer=deny]")!.click());
  await settle();
  expect(fake.answers).toEqual([{ machine: MINI, params: { id: 1, answer: "deny" } }]);
});

it("lists the bundle's other machine in the branch popup and makes its checkout the active one", async () => {
  await mount();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        code: "KeyB",
        key: "B",
        ctrlKey: true,
        shiftKey: true,
      }),
    );
  });
  await settle();
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) =>
      e.querySelector(`[data-machine="${MINI}"]`),
    );
    expect(found?.textContent).toContain("mini");
    return found!;
  });
  await act(async () => item.click());
  await settle();
  expect(activeWorktreeStore.getState().top).toBe(REMOTE_MAIN);
  expect(document.querySelector("header [data-machine]")?.textContent).toBe("mini");
});

// 리뷰 B2: 원격 체크아웃이 활성일 때 그 머신의 파일 트리에서 연 파일은 **그 머신의 파일**이다 — Host 가 돌려준 접두 없는 경로를
// 이 머신의 같은 경로로 읽지 않는다. 저장도 그 머신으로 가고 이 머신의 파일은 그대로다.
it("opens a file from the active remote checkout's file tree on that machine and saves it there", async () => {
  // happy-dom 은 배치를 하지 않는다 — 트리의 가상화가 읽는 보이는 높이만 준다(file-tree/testing.ts 의 일부). 파일을 연 뒤 되돌린다.
  const isTree = (el: HTMLElement) => el.getAttribute("role") === "tree";
  const layout = (["offsetHeight", "clientHeight"] as const).map((prop) =>
    vi.spyOn(HTMLElement.prototype, prop, "get").mockImplementation(function (this: HTMLElement) {
      return isTree(this) ? 600 : 0;
    }),
  );
  await mount();
  await push({ worktree: REMOTE_MAIN });
  const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`);
  const click = async (el: HTMLElement, type: "click" | "dblclick") => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    });
    await settle();
  };
  await vi.waitFor(() => expect(row("/work/demo/src")).not.toBeNull());
  await click(row("/work/demo/src")!, "dblclick");
  await vi.waitFor(() => expect(row(FILE)).not.toBeNull());
  await click(row(FILE)!, "click");
  const view = await vi.waitFor(() => {
    const found = viewWith("remote text");
    expect(found).toBeDefined();
    return found!;
  });
  for (const spy of layout) spy.mockRestore();
  expect(viewWith("local text")).toBeUndefined();
  const localFileCalls = () =>
    fake.calls.get("local")!.filter((c) => ["fs.stat", "fs.read", "fs.write"].includes(c.method));
  expect(localFileCalls()).toHaveLength(0);
  await save(view, "edited ");
  expect(writes(MINI)).toHaveLength(1);
  expect(writes(MINI)[0]).toMatchObject({ projectId: "r1", path: FILE });
  expect(writes("local")).toHaveLength(0);
  expect(fake.files.get("local")!.get(FILE)).toBe("local text");

  // 탭을 바로 여는 자리(`openTab` — DB · git 문서 말고 파일 탭)도 같은 규칙이다(리뷰어의 탐침 P2): 그 머신의 다른 파일.
  fake.files.get(MINI)!.set("/work/demo/src/other.rs", "remote other");
  fake.files.get("local")!.set("/work/demo/src/other.rs", "local other");
  await act(
    async () =>
      void openTab(dock!, { path: "/work/demo/src/other.rs", worktree: activeWorktree() }),
  );
  await vi.waitFor(() => expect(viewWith("remote other")).toBeDefined());
  expect(viewWith("local other")).toBeUndefined();
  expect(localFileCalls()).toHaveLength(0);
});

// 이월(M7-15 ② — 18-m7-plan M7-11b): 원격 셸의 `pitwall <파일>` 은 체크아웃을 실어 온다(`checkout`). 창은 **활성 체크아웃을 바꾸지 않고**
// 그 체크아웃의 탭으로 연다 — 파일은 그 머신의 경로라 이 머신의 같은 경로로 읽지 않는다.
it("opens a file sent from another machine's shell in that checkout's tab without changing the active checkout", async () => {
  await mount();
  // 활성 체크아웃은 이 머신의 워크트리 — 파일만 온 요청이면 메인 체크아웃으로 바뀔 자리다.
  fake.files.get("local")!.set("/work/wt1/src/main.rs", "local text");
  await push({ worktree: "/work/wt1", file: "/work/wt1/src/main.rs" });
  await vi.waitFor(() => expect(viewWith("local text")).toBeDefined());
  await push({ file: FILE, line: 1, checkout: { machine: MINI, worktree: null } });
  await vi.waitFor(() => expect(viewWith("remote text")).toBeDefined());
  expect(activeWorktreeStore.getState().top).toBe("/work/wt1");
  // 이 머신의 탭은 그대로 남고(같은 묶음의 뒤 탭은 그리지 않아 머리로 본다), 그 머신의 탭에는 그 머신의 표지가 있다.
  expect(
    headers().some(
      (h) => h.title === "/work/wt1/src/main.rs" && !h.querySelector("[data-machine]"),
    ),
  ).toBe(true);
  expect(remoteHeader()?.querySelector("[data-machine]")?.textContent).toBe("mini");
  expect(fake.calls.get(MINI)!.find((c) => c.method === "fs.readChunk")?.params).toMatchObject({
    projectId: "r1",
    path: FILE,
  });
  expect(
    fake.calls.get("local")!.filter((c) => c.method === "fs.read" || c.method === "fs.readChunk"),
  ).toHaveLength(1);

  // 리뷰 3: 그 머신의 링크드 워크트리 파일이면 그 워크트리(그 머신의 열쇠)의 탭으로 열고 읽기에 그 워크트리를 싣는다.
  fake.files.get(MINI)!.set("/work/wt-mini/src/lib.rs", "remote worktree text");
  await push({
    file: "/work/wt-mini/src/lib.rs",
    checkout: { machine: MINI, worktree: "/work/wt-mini" },
  });
  await vi.waitFor(() => expect(viewWith("remote worktree text")).toBeDefined());
  expect(activeWorktreeStore.getState().top).toBe("/work/wt1");
  const tab = dock!.panels.find(
    (p) => (p.params as { path?: string }).path === qualify(MINI, "/work/wt-mini/src/lib.rs"),
  );
  expect((tab?.params as { worktree?: string } | undefined)?.worktree).toBe(
    checkoutKey({ machine: MINI, worktree: "/work/wt-mini" }),
  );
  expect(
    fake.calls
      .get(MINI)!
      .find((c) => c.method === "fs.readChunk" && c.params.path === "/work/wt-mini/src/lib.rs")
      ?.params,
  ).toMatchObject({ projectId: "r1", worktree: "/work/wt-mini" });
});

// 18-m7-plan M7-11b ②: 원격만인 묶음 창(`project-b-…` — 로컬 멤버 없음). 처음 활성 체크아웃은 그 묶음 첫 멤버의 메인 체크아웃이고,
// 제목은 묶음 이름, 창 상태는 창 id(묶음 id)로 읽는다. 이 머신의 프로젝트가 아닌 묶음 id 로 이 머신 기능(신뢰 · 프로젝트 · 파일)을
// 부르지 않는다.
it("starts a remote-only bundle window on its remote checkout, named after the bundle", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-2");
  fake.bundles = [
    {
      id: "b-2",
      name: "farm",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: MINI, projectId: "r1", lastTarget: null }],
    },
  ];
  fake.files.get(MINI)!.set("/work/demo/src/farm.rs", "remote farm");
  await mount();
  await vi.waitFor(() => expect(activeWorktreeStore.getState().top).toBe(REMOTE_MAIN));
  expect(document.querySelector("header.titlebar")?.textContent).toContain("farm");
  expect(document.querySelector("header [data-machine]")?.textContent).toBe("mini");
  const own = fake.byTarget.get(JSON.stringify({ projectId: "b-2" })) ?? [];
  expect(own.filter((c) => c.method === "project.state.get").map((c) => c.params)).toContainEqual({
    projectId: "b-2",
  });
  // 묶음 id 를 이 머신의 프로젝트로 다루는 호출이 없다(창 상태와 승인 듣기만 그 id 다). 승인은 창 연결로 그 묶음 id 를 듣는다 —
  // 그 묶음의 다른 머신을 겨눈 이 Desktop 세션의 요청이 묶음 id 로 온다(18-m7-plan M7-20 · M7-11b 판정).
  const misused = [...fake.byTarget.values()]
    .flat()
    .filter(
      (c) =>
        !c.method.startsWith("project.state.") &&
        c.method !== "mcp.approvals" &&
        (c.params.projectId === "b-2" || c.params.id === "b-2"),
    );
  expect(misused).toEqual([]);
  await vi.waitFor(() =>
    expect([...fake.approvals.values()]).toContainEqual({ machine: "local", projectId: "b-2" }),
  );
  // 파일은 그 머신 연결로 연다.
  await push({ file: qualify(MINI, "/work/demo/src/farm.rs"), worktree: REMOTE_MAIN });
  await vi.waitFor(() => expect(viewWith("remote farm")).toBeDefined());
  expect(fake.targets).toContainEqual({ member: { host: MINI, project: "r1" } });
});

// 18-m7-plan M7-11b ①: 브랜치 팝업 끝의 「+ 원격 체크아웃 추가…」 가 이 창의 묶음에 더하는 화면을 연다.
it("opens the add-checkout screen for this window's bundle from the branch popup", async () => {
  await mount();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        code: "KeyB",
        key: "B",
        ctrlKey: true,
        shiftKey: true,
      }),
    );
  });
  await settle();
  const item = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[cmdk-item][data-value="action:checkout.addRemote"]',
    );
    expect(found?.textContent).toBe("+ 원격 체크아웃 추가…");
    return found!;
  });
  await act(async () => item.click());
  await settle();
  const dialog = document.querySelector("[data-testid=add-checkout-dialog]");
  expect(dialog?.textContent).toContain("‘demo’ 프로젝트에 다른 머신의 체크아웃을 추가합니다");
  // 이미 그 묶음의 멤버인 머신(mini)은 고를 수 없다 — 다른 머신이 없다. 까닭은 「먼저 연결하라」 가 아니라 「한 머신에 체크아웃
  // 하나」 다(실기 O-2 — mini 는 붙어 있다).
  expect(dialog?.textContent).toContain(
    "연결한 모든 머신에 이미 이 프로젝트의 체크아웃이 있습니다",
  );
  expect(dialog?.textContent).not.toContain("먼저 연결하세요");
});

// 이월(M7-12 ① — 18-m7-plan M7-11b): 활성 체크아웃이 다른 머신이면 그 머신 프로젝트의 신뢰를 묻는다. 다이얼로그 문장에 그 머신 이름이
// 있고, 답은 **그 머신 연결로 그 머신 프로젝트**에 간다 — 이 머신 프로젝트의 신뢰를 바꾸지 않는다.
it("asks to trust another machine's checkout naming that machine, and answers on that machine", async () => {
  fake.remoteClaim = true;
  await mount();
  await push({ worktree: REMOTE_MAIN });
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=trust-dialog]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(dialog.textContent).toContain("demo-on-mini");
  expect(dialog.querySelector("[data-testid=target-machine]")?.textContent).toBe(
    "mini의 체크아웃에서 실행합니다",
  );
  const trustButton = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "신뢰");
  await act(async () => trustButton!.click());
  await settle();
  const sets = (target: unknown) =>
    (fake.byTarget.get(JSON.stringify(target)) ?? []).filter(
      (c) => c.method === "project.setTrust",
    );
  expect(sets({ member: { host: MINI, project: "r1" } }).map((c) => c.params)).toEqual([
    { id: "r1", trusted: true },
  ]);
  expect(sets({ projectId: "p1" })).toEqual([]);
  expect(document.querySelector("[data-testid=trust-dialog]")).toBeNull();
});

// 19-v1-plan V1-06: 신뢰 상태바 항목은 활성 체크아웃 머신 프로젝트의 것이다. 이 머신 프로젝트가 미신뢰여도 신뢰된 다른 머신
// 체크아웃이 활성이면 항목이 없다.
it("shows the trust status item of this machine only while its checkout is active", async () => {
  fake.localTrust = "untrusted";
  await mount();
  const item = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=status-trust]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(item.dataset.trustMachine).toBe("local");
  expect(item.querySelector("[data-machine]")).toBeNull();
  await push({ worktree: REMOTE_MAIN });
  await vi.waitFor(() => expect(document.querySelector("[data-testid=status-trust]")).toBeNull());
  // 이 머신 체크아웃으로 돌아오면 이 머신의 항목이 돌아온다(다른 머신의 것이 빠질 때 함께 사라지지 않는다).
  await push({ mainCheckout: true });
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLElement>("[data-testid=status-trust]")?.dataset.trustMachine,
    ).toBe("local"),
  );
});

// 19-v1-plan V1-06: 다른 머신 체크아웃이 활성이면 신뢰 상태바 항목은 그 머신 프로젝트의 신뢰이고 그 머신 이름을 글로 단다. 누르면
// 그 머신 프로젝트를 신뢰한다(그 머신 연결로) — 이 머신 프로젝트의 신뢰는 그대로다.
it("shows and acts on another machine's trust in the status bar while its checkout is active", async () => {
  fake.remoteTrust = "untrusted";
  await mount();
  expect(document.querySelector("[data-testid=status-trust]")).toBeNull();
  await push({ worktree: REMOTE_MAIN });
  const item = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=status-trust]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(item.dataset.trustMachine).toBe(MINI);
  expect(item.querySelector("[data-machine]")?.textContent).toBe("mini");
  await act(async () => item.click());
  await settle();
  const dialog = document.querySelector<HTMLElement>("[data-testid=trust-dialog]");
  expect(dialog?.textContent).toContain("demo-on-mini");
  const trustButton = [...dialog!.querySelectorAll("button")].find((b) => b.textContent === "신뢰");
  await act(async () => trustButton!.click());
  await settle();
  const sets = (target: unknown) =>
    (fake.byTarget.get(JSON.stringify(target)) ?? []).filter(
      (c) => c.method === "project.setTrust",
    );
  expect(sets({ member: { host: MINI, project: "r1" } }).map((c) => c.params)).toEqual([
    { id: "r1", trusted: true },
  ]);
  expect(sets({ projectId: "p1" })).toEqual([]);
});

// 이월(M7-15 — 18-m7-plan M7-11b): 활성 체크아웃이 다른 머신이면 그 머신 연결로 `git.prompts` 를 듣고, 암호 질문 다이얼로그에 그
// 머신 이름을 글로 보인다.
it("shows another machine's git password prompt with that machine's name", async () => {
  fake.remotePrompt = "Password for 'https://me@git.example':";
  await mount();
  await push({ worktree: REMOTE_MAIN });
  const text = await vi.waitFor(() => {
    const found = document.body.textContent ?? "";
    expect(found).toContain("Password for");
    return found;
  });
  expect(text).toContain("요청한 머신: mini");
});

// 실기 2회차 F-7: 원격 체크아웃(활성)의 암호 질문에 넣은 값이 그 머신 연결의 `git.prompt.answer` 에 그대로 실린다 — 빈 값으로 가지
// 않는다. 넣고 나서 창이 몇 번 다시 그려져도(링크 상태 · 목록 다시 읽기) 칸이 비지 않는다. Rust 쪽 길(Relay askpass → git)은
// apps/relay/tests/askpass.rs `real_git_over_http_gets_both_answers_from_the_linked_window`.
it("sends what was typed in another machine's git password prompt to that machine", async () => {
  const SECRET = "pw-f7-typed-secret";
  fake.remotePrompt = "Username for 'http://127.0.0.1:18766': ";
  await mount();
  await push({ worktree: REMOTE_MAIN });
  const input = await vi.waitFor(() => {
    const el = document.querySelector<HTMLInputElement>("[data-testid=git-askpass-dialog] input");
    if (!el) throw new Error("no askpass dialog");
    return el;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, SECRET);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await settle();
  const submit = document.querySelector<HTMLButtonElement>(
    "[data-testid=git-askpass-dialog] button[data-variant=primary]",
  )!;
  await act(async () => submit.click());
  await settle();
  const answers = (target: unknown) =>
    (fake.byTarget.get(JSON.stringify(target)) ?? [])
      .filter((c) => c.method === "git.prompt.answer")
      .map((c) => c.params);
  expect(answers({ member: { host: MINI, project: "r1" } })).toEqual([
    { projectId: "r1", promptId: 1, answer: { kind: "askpass", value: SECRET } },
  ]);
  expect(answers({ projectId: "p1" })).toEqual([]);
});

const askpassDialogs = () => [...document.querySelectorAll("[data-testid=git-askpass-dialog]")];
const sshAsks = (promptId: number, text: string) =>
  act(async () => {
    for (const send of fake.remotePrompts)
      send({
        kind: "open",
        prompt: {
          promptId,
          request: { kind: "askpass", text, hint: "secret", remoteHost: "mini" },
        },
      });
  });
const HOST = JSON.stringify({ hostId: "local" });

// PT-04 리뷰 F1: 새 탭이 프로젝트로 바뀌면 ssh 의 질문을 받을 웰컴 화면이 없다 — 프로젝트 탭이 스스로 듣는다.
it("asks the remote ssh question in a project tab, and listens before it opens the link", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-2");
  fake.bundles = [
    {
      id: "b-2",
      name: "farm",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: MINI, projectId: "r1", lastTarget: null }],
    },
  ];
  await mount();
  await vi.waitFor(() => expect(fake.linkStreams).toBeGreaterThan(0));
  const order = fake.byTarget.get(HOST)!.map((c) => c.method);
  expect(order).toContain("remote.prompts");
  expect(order.indexOf("remote.prompts")).toBeLessThan(order.indexOf("remote.connect"));

  await sshAsks(7, "me@mini's password: ");
  await vi.waitFor(() => expect(askpassDialogs()).toHaveLength(1));
  const dialog = askpassDialogs()[0]!;
  expect(dialog.textContent).toContain("me@mini's password");
  expect(dialog.querySelector("h2")?.textContent).toContain("ssh");
  expect(dialog.querySelector("[data-testid=git-askpass-host]")?.textContent).toBe(
    "원격 호스트: mini",
  );
  dialog.querySelector<HTMLInputElement>("input")!.value = "typed";
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>("button[data-variant=primary]")!.click(),
  );
  await settle();
  expect(askpassDialogs()).toHaveLength(0);
  expect(fake.byTarget.get(HOST)!.filter((c) => c.method === "remote.prompt.answer")).toEqual([
    {
      method: "remote.prompt.answer",
      params: { promptId: 7, answer: { kind: "askpass", value: "typed" } },
    },
  ]);
});

it("keeps a remote ssh question off a hidden tab until the tab is shown", async () => {
  let shown = false;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    shown ? "visible" : "hidden",
  );
  const show = async (now: boolean) => {
    shown = now;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };
  await mount();
  await sshAsks(7, "me@mini's password: ");
  await settle();
  expect(askpassDialogs()).toHaveLength(0);
  await show(true);
  expect(askpassDialogs()).toHaveLength(1);
  // 감추는 것은 취소가 아니다 — 다른 탭이 이어서 묻는다.
  await show(false);
  expect(askpassDialogs()).toHaveLength(0);
  expect(fake.byTarget.get(HOST)!.filter((c) => c.method === "remote.prompt.answer")).toEqual([]);
  // 다른 탭에서 답했다.
  await act(async () => {
    for (const send of fake.remotePrompts) send({ kind: "closed", promptId: 7 });
  });
  await show(true);
  await settle();
  expect(askpassDialogs()).toHaveLength(0);
});

it("asks for a remote ssh password only in the window in front", async () => {
  let revision = 0;
  const front = (front: boolean) =>
    act(async () => {
      const list = {
        revision: ++revision,
        window: "main-1",
        active: "project-p1",
        front,
        tabs: [],
      };
      for (const send of tabWatchers) send(list);
    });
  await mount();
  await front(false);
  await sshAsks(7, "me@mini's password: ");
  await settle();
  expect(askpassDialogs()).toHaveLength(0);
  await front(true);
  expect(askpassDialogs()).toHaveLength(1);
  // 다른 창이 앞에 왔다 — 거기서 이어서 묻는다.
  await front(false);
  expect(askpassDialogs()).toHaveLength(0);
  expect(fake.byTarget.get(HOST)!.filter((c) => c.method === "remote.prompt.answer")).toEqual([]);
});

it("asks one question at a time when git and the remote ssh both ask", async () => {
  fake.remotePrompt = "Password for 'https://me@git.example':";
  await mount();
  await push({ worktree: REMOTE_MAIN });
  await vi.waitFor(() => expect(askpassDialogs()).toHaveLength(1));
  await sshAsks(7, "me@mini's password: ");
  await settle();
  expect(askpassDialogs()).toHaveLength(1);
  expect(askpassDialogs()[0]!.textContent).toContain("me@git.example");
  await act(async () =>
    askpassDialogs()[0]!.querySelector<HTMLButtonElement>("button[data-variant=primary]")!.click(),
  );
  await vi.waitFor(() => expect(askpassDialogs()[0]?.textContent).toContain("me@mini's password"));
  expect(askpassDialogs()).toHaveLength(1);
});

// 실기 F-4: 활성 체크아웃을 다른 머신으로 갔다가 돌아와도 파일 트리는 그 머신의 루트를 **그 머신 연결 · 그 머신 프로젝트로** 읽는다 —
// 앞 머신의 프로젝트 id 로 묻어 「Could not read: invalid params」 로 멈추지 않는다. 두 번째부터는 루트(`project.get`)를 이미 읽어
// 둬 루트가 곧바로 온다 — 그때 연결 · 프로젝트가 늦게 옮겨지면 깨졌다.
it("reads the file tree on each machine with that machine's project after switching back and forth", async () => {
  const isTree = (el: HTMLElement) => el.getAttribute("role") === "tree";
  const layout = (["offsetHeight", "clientHeight"] as const).map((prop) =>
    vi.spyOn(HTMLElement.prototype, prop, "get").mockImplementation(function (this: HTMLElement) {
      return isTree(this) ? 600 : 0;
    }),
  );
  // 실기처럼 두 머신의 루트가 다르다(같은 경로면 루트가 바뀌지 않아 드러나지 않는다).
  fake.remoteRoot = "/srv/demo";
  fake.files.get("local")!.set("/work/demo/only-local.txt", "l");
  fake.files.get(MINI)!.set("/srv/demo/only-mini.txt", "m");
  await mount();
  await act(async () => void dock!.getPanel("project")?.api.setActive());
  const row = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`);
  const treeError = () => document.querySelector("[role=tree]")?.textContent?.includes("-32602");
  await vi.waitFor(() => expect(row("/work/demo/only-local.txt")).not.toBeNull());
  for (const [checkout, mine, theirs] of [
    [REMOTE_MAIN, "/srv/demo/only-mini.txt", "/work/demo/only-local.txt"],
    [checkoutKey({ machine: "local" }), "/work/demo/only-local.txt", "/srv/demo/only-mini.txt"],
    [REMOTE_MAIN, "/srv/demo/only-mini.txt", "/work/demo/only-local.txt"],
    [checkoutKey({ machine: "local" }), "/work/demo/only-local.txt", "/srv/demo/only-mini.txt"],
  ] as const) {
    await push(checkout === REMOTE_MAIN ? { worktree: REMOTE_MAIN } : { mainCheckout: true });
    await vi.waitFor(() => expect(row(mine)).not.toBeNull());
    expect(row(theirs)).toBeNull();
    expect(treeError()).toBeFalsy();
  }
  for (const spy of layout) spy.mockRestore();
  // 어느 머신에도 다른 머신의 프로젝트 id 로 파일을 묻지 않았다.
  expect(fake.calls.get("local")!.filter((c) => c.params.projectId === "r1")).toEqual([]);
  expect(fake.calls.get(MINI)!.filter((c) => c.params.projectId === "p1")).toEqual([]);
});

// 실기 F-3: 원격만인 묶음 창(이 머신 체크아웃이 없다)에서도 그 머신 파일의 언어 서버 상태는 그 머신에 묻고(M7-31 의 표), 실행 툴
// 윈도우는 그 머신 연결로 실행을 따라간다 — 「Host 에 연결되지 않았다」 가 아니다. 이 머신 Host 에 언어 서버 · 실행을 묻지 않는다.
it("asks that machine for language servers and runs in a remote-only bundle window", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-2");
  fake.bundles = [
    {
      id: "b-2",
      name: "farm",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: MINI, projectId: "r1", lastTarget: null }],
    },
  ];
  fake.language = "Rust";
  fake.files.get(MINI)!.set("/work/demo/src/farm.rs", "fn main() {}");
  await mount();
  await vi.waitFor(() => expect(activeWorktreeStore.getState().top).toBe(REMOTE_MAIN));
  const member = () => fake.byTarget.get(JSON.stringify({ member: { host: MINI, project: "r1" } }));
  const asked = (method: string) =>
    (member() ?? []).filter((c) => c.method === method).map((c) => c.params);

  // 실행: 그 머신 연결 · 그 머신 프로젝트로 목록을 읽고, 툴 윈도우는 「연결 안 됨」 이 아니다.
  await vi.waitFor(() => expect(asked("run.list")).toContainEqual({ projectId: "r1" }));
  await act(async () => showPanel(dock!, "run"));
  await settle();
  const runWindow = document.querySelector("[data-tool-window=run]");
  expect(runWindow?.textContent).not.toContain("Host에 연결되지 않았습니다");
  // 지난 실행도 그 머신의 것을 읽는다.
  expect(asked("run.history.list")).toContainEqual(expect.objectContaining({ projectId: "r1" }));
  expect(runWindow?.textContent).toContain("실행한 작업이 없습니다");

  // 언어 서버: 그 머신 파일을 열면 그 머신의 언어 서버에 열고, 상태 표가 그 머신에 그 문서의 상태를 묻는다.
  await push({ file: qualify(MINI, "/work/demo/src/farm.rs"), worktree: REMOTE_MAIN });
  await vi.waitFor(() => expect(viewWith("fn main")).toBeDefined());
  await vi.waitFor(() =>
    expect(asked("lsp.status.document")).toContainEqual(
      expect.objectContaining({
        projectId: "r1",
        path: "/work/demo/src/farm.rs",
        language: "Rust",
      }),
    ),
  );
  expect(asked("lsp.document.open")).toContainEqual(
    expect.objectContaining({ projectId: "r1", path: "/work/demo/src/farm.rs" }),
  );
  // 이 머신 Host 에는 언어 서버 · 실행을 묻지 않았다(이 창에는 이 머신 프로젝트가 없다).
  const own = [...fake.byTarget.entries()]
    .filter(([target]) => !target.includes("member"))
    .flatMap(([, calls]) => calls)
    .filter((c) => c.method.startsWith("lsp.") || c.method.startsWith("run."));
  expect(own).toEqual([]);
});

// 19-v1-plan V1-06: 묶음 창이 연 뒤 그 묶음이 사라지면(원격 멤버를 빼 다시 암묵 묶음) 배너를 띄우고, 그동안 창 상태를 쓰지 않는다.
// [다시 열기] 는 미저장 편집을 묻고(취소하면 열지 않는다), 탭 묶음을 담은 상태와 함께 옛 로컬 멤버의 묶음 id 로 다시 연다.
it("asks to reopen a bundle window whose bundle went away, without saving its state meanwhile", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-1");
  await mount();
  await push({ file: FILE });
  const view = await vi.waitFor(() => {
    const found = viewWith("local text");
    expect(found).toBeDefined();
    return found!;
  });
  leaveFocus();
  await act(async () =>
    view.dispatch({ changes: { from: 0, insert: "edited " }, userEvent: "input.type" }),
  );
  expect(document.querySelector("[data-testid=bundle-changed]")).toBeNull();

  fake.bundles = [
    {
      id: "p1",
      name: "demo",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: true,
      members: [{ machine: "local", projectId: "p1", lastTarget: null }],
    },
  ];
  await act(async () => emit("project.changed"));
  const banner = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=bundle-changed]");
    expect(found).not.toBeNull();
    return found!;
  });
  expect(banner.textContent).toContain("이 프로젝트의 체크아웃이 변경되었습니다");
  // 붙잡은 보기 — 열린 탭은 그대로다.
  expect(viewWith("edited local text")).toBeDefined();

  // 배너 동안 창 상태를 쓰지 않는다: 탭을 바꾸고(새 탭) 페이지를 떠나며 미뤄 둔 쓰기를 마저 하게 해도.
  const stateSets = () =>
    [...fake.byTarget.values()].flat().filter((c) => c.method === "project.state.set").length;
  const before = stateSets();
  fake.files.get("local")!.set("/work/demo/src/lib.rs", "lib text");
  await push({ file: "/work/demo/src/lib.rs" });
  await vi.waitFor(() => expect(viewWith("lib text")).toBeDefined());
  await act(async () => new Promise((r) => setTimeout(r, 400)));
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  await settle();
  expect(stateSets()).toBe(before);

  const reopenButton = () =>
    [...banner.querySelectorAll("button")].find((b) => b.textContent === "다시 열기")!;
  const unsavedButton = (text: string) =>
    [...document.querySelectorAll("[data-testid=unsaved-dialog] button")].find((b) =>
      b.textContent?.includes(text),
    ) as HTMLButtonElement | undefined;
  await act(async () => reopenButton().click());
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=unsaved-dialog]")).not.toBeNull(),
  );
  await act(async () => unsavedButton("취소")!.click());
  await settle();
  expect(fake.reopened).toEqual([]);

  await act(async () => reopenButton().click());
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=unsaved-dialog]")).not.toBeNull(),
  );
  await act(async () => unsavedButton("저장 안 함")!.click());
  await vi.waitFor(() => expect(fake.reopened).toHaveLength(1));
  expect(fake.reopened[0]!.projectId).toBe("p1");
  expect(fake.reopened[0]!.state).toMatchObject({ version: expect.any(Number) });
});

// 19-v1-plan V1-06: 묶음이 로컬 멤버를 잃어 원격만이 되면 다시 열 곳은 그 묶음 자신이다(같은 창 id).
it("reopens a bundle window on the same bundle once it lost its checkout on this machine", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-1");
  await mount();
  fake.bundles = [
    {
      id: "b-1",
      name: "demo",
      favorite: false,
      tags: [],
      openedAt: null,
      implicit: false,
      members: [{ machine: MINI, projectId: "r1", lastTarget: null }],
    },
  ];
  await act(async () => emit("project.changed"));
  const banner = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-testid=bundle-changed]");
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () =>
    [...banner.querySelectorAll("button")].find((b) => b.textContent === "다시 열기")!.click(),
  );
  await vi.waitFor(() => expect(fake.reopened.map((r) => r.projectId)).toEqual(["b-1"]));
});

// 19-v1-plan V1-06: 묶음 이름이 바뀌면(`bundle.update` → `project.changed`) 창 제목 줄과 OS 제목이 따라간다.
it("follows a renamed bundle in the title bar and the window title", async () => {
  window.history.replaceState(null, "", "/?window=project&project=b-1");
  await mount();
  await vi.waitFor(() => expect(fake.titles.at(-1)).toBe("demo"));
  fake.bundles = [{ ...(fake.bundles[0] as object), name: "demo renamed" }];
  await act(async () => emit("project.changed"));
  await vi.waitFor(() => expect(fake.titles.at(-1)).toBe("demo renamed"));
  expect(document.querySelector("header.titlebar")?.textContent).toContain("demo renamed");
  expect(document.querySelector("[data-testid=bundle-changed]")).toBeNull();
});

// V1 실기 1회차 O-6(사람의 판정): 다시 연 창은 마지막 활성 체크아웃을 기억한다 — 프로젝트 상태(이 기기의
// `$DATA/projects/<id>/state.json` — 동기화하지 않는다)의 `active` 다.
const notices = () => document.body.textContent ?? "";

it("reopens on the last active checkout of this machine", async () => {
  fake.files.get("local")!.set("/work/wt2/x.rs", "wt2");
  fake.savedState = { version: 1, worktrees: {}, active: "/work/wt2" };
  await mount();
  await vi.waitFor(() => expect(activeWorktreeStore.getState().top).toBe("/work/wt2"));
});

it("reopens on the last active checkout of another machine of the bundle", async () => {
  fake.files.get(MINI)!.set("/work/wt2/x.rs", "wt2");
  fake.savedState = { version: 1, worktrees: {}, active: qualify(MINI, "/work/wt2") };
  await mount();
  await vi.waitFor(() =>
    expect(activeWorktreeStore.getState().top).toBe(qualify(MINI, "/work/wt2")),
  );
  expect(document.querySelector("header [data-machine]")?.textContent).toBe("mini");
});

it("opens the main checkout and says why when the remembered machine left the bundle", async () => {
  fake.savedState = {
    version: 1,
    worktrees: {},
    active: checkoutKey({ machine: "SHA256:gone/machine" }),
  };
  await mount();
  await vi.waitFor(() => expect(notices()).toContain("left this project"));
  expect(activeWorktreeStore.getState().top).toBeUndefined();
});

it("opens the main checkout and says why when the remembered checkout is gone", async () => {
  fake.savedState = { version: 1, worktrees: {}, active: "/work/gone" };
  await mount();
  await vi.waitFor(() => expect(notices()).toContain("/work/gone is gone"));
  expect(activeWorktreeStore.getState().top).toBeUndefined();
});

it("remembers the active checkout when it changes and forgets it back on the main checkout", async () => {
  await mount();
  await push({ worktree: REMOTE_MAIN });
  await vi.waitFor(() => expect(fake.stateSets.at(-1)?.active).toBe(REMOTE_MAIN));
  await push({ mainCheckout: true });
  await vi.waitFor(() => expect(fake.stateSets.at(-1)).not.toHaveProperty("active"));
});
