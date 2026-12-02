// @vitest-environment happy-dom
// 원격 문서의 언어 서버 상태 · 설치(18-m7-plan M7-31 — A11 의 앞 절반, 결정 M7-D7 「그 머신에서 받는다」 — 웹뷰 시험, StrictMode 는
// test-support/strict-mode.ts). 묶음 창(`?project=p1`)이 이 머신(p1)과 다른 머신 `MINI`(멤버 r1)를 안다. 두 머신에 **같은 경로**의
// Rust 파일이 있고 두 머신의 서버 상태가 다르다(이 머신은 준비, MINI 는 설치 필요) — 상태바 · 배너가 이 머신 표로 찾으면 MINI 문서에
// 이 머신 상태가 보이고 [설치] 가 이 머신 연결로 간다.
//
// 가짜 Host 는 연결 대상마다 따로이고 실제 범위 규칙대로 거절한다(editor/reconnect-window.test.tsx 와 같은 틀): `remote.*` 는 Host 범위
// 연결만, 프로젝트 · 멤버 연결은 자기 프로젝트의 `projectId` 만, `tools.install` 은 프로젝트(멤버) 연결만. 설치기의 확인 기록
// (`4001` — 결정 M4-D2 「처음 한 번」)은 **머신마다** 따로다 — 이 머신이 받은 동의는 MINI 설치기의 기록이 아니다.

import type { DockviewApi } from "dockview-react";
import { act as reactAct } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { checkoutKey, qualify } from "../checkout/checkout";
import { openTab } from "../editor/editor-tabs";
import { resetWindowFileTree } from "../file-tree/project-view";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { projectOpenInbox } from "../project-open";
import { act, endTest, it } from "../test-support/ended-test";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { toolsStrings } from "../tools/strings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

// 창 하나를 통째로 그리고 두 머신을 오가는 시나리오다 — 여러 워크트리가 함께 빌드하는 부하에서 기본 5초를 넘을 수 있다.
vi.setConfig({ testTimeout: 20_000 });

const MINI = "SHA256:mini/fingerprint";
const FILE = "/work/demo/src/main.rs";

const fake = vi.hoisted(() => ({
  /** 머신 → (경로 → 내용). */
  files: new Map<string, Map<string, string>>(),
  /** 머신 → 받은 호출(문서 동기화 · 구독 밖). */
  calls: new Map<string, { method: string; params: Record<string, unknown> }[]>(),
  /** 머신 → Rust 문서를 맡는 인스턴스의 상태. */
  state: new Map<string, Record<string, unknown>>(),
  /** 머신 → 그 머신 설치기가 확인을 바라는 값(없으면 확인 기록이 덮는다 — 묻지 않고 설치한다). */
  consent: new Map<string, Record<string, unknown> | undefined>(),
  /** 열린 `remote.connect` 스트림에 상태를 보낸다. */
  links: new Set<(status: unknown) => void>(),
  /** 구독(머신 · 보내기 · 번호 · 토픽 · 프로젝트). */
  subs: [] as {
    machine: string;
    send(m: object): void;
    id: number;
    topics: string[];
    projectId: string;
    closed(): boolean;
  }[],
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  const MINI_ID = "SHA256:mini/fingerprint";
  return {
    connectHost: async (target: Record<string, unknown>) => {
      const member =
        "member" in target ? (target.member as { host: string; project: string }) : undefined;
      const machine = member?.host ?? "local";
      const hostScope = "hostId" in target;
      const project = member?.project ?? (target.projectId as string | undefined);
      const [client, server] = pair();
      let next = 1;
      let closed = false;
      const streams = new Map<number, () => void>();
      const send = (m: object) => {
        if (!closed) server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      };
      let doc = 0;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        const fail = (code: number, message: string, data: unknown = null) =>
          send({ id: m.id, error: { code, message, data } });
        const params = (m.params ?? {}) as Record<string, unknown>;
        const files = fake.files.get(machine)!;
        const path = String(params.path ?? "");
        if (/^(lsp\.(status|server)|tools\.)/.test(m.method))
          fake.calls.get(machine)!.push({ method: m.method, params });
        // 범위 규칙(pw-remote `host_scope`, 프로젝트 범위 연결의 `projectId` 검사).
        if (m.method.startsWith("remote.") && !hostScope)
          return fail(-32001, "remote.* takes only a host connection");
        if (/^(tools\.install|lsp\.)/.test(m.method) && hostScope)
          return fail(-32001, `${m.method} takes a project window connection`);
        if ("projectId" in params && !hostScope && params.projectId !== project)
          return fail(-32001, `this connection is scoped to ${project}`);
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
            return reply({ projectId: project, ownerId: project, state: "trusted" });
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
                  { machine: "local", projectId: "p1", lastTarget: null },
                  { machine: MINI_ID, projectId: "r1", lastTarget: null },
                ],
              },
            ]);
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
          case "remote.connect": {
            if (machine !== "local") break;
            const streamId = next++;
            const push = (status: unknown) =>
              send({ method: "stream.chunk", params: { streamId, data: status } });
            fake.links.add(push);
            streams.set(streamId, () => fake.links.delete(push));
            reply({ streamId });
            return push({ state: "connected", machine: MINI_ID });
          }
          case "stream.cancel": {
            const { streamId } = m.params as { streamId: number };
            streams.get(streamId)?.();
            streams.delete(streamId);
            return;
          }
          case "fs.list":
            return reply({ path, entries: [] });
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
              version: "1",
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
          // 조각 읽기(crates/pw-fs/src/chunks.rs) — 이 시험의 파일은 한 조각이다.
          case "fs.readChunk": {
            if (!files.has(path)) break;
            const text = files.get(path)!;
            return reply({
              path,
              size: text.length,
              mtimeMs: 1,
              version: "1",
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
              offset: 0,
              next: text.length,
              total: text.length,
              eof: true,
              content: { kind: "text", text },
            });
          }
          case "fs.watch": {
            const streamId = next++;
            reply({ streamId });
            return send({
              method: "stream.chunk",
              params: { streamId, data: { roots: [{ path: "/work/demo", mode: "native" }] } },
            });
          }
          case "lang.detect":
            return reply({
              files: (params.files as { path: string }[]).map((f) => ({
                language: f.path.endsWith(".rs") ? "Rust" : null,
                source: "extension",
                vendored: false,
                generated: false,
                documentation: false,
              })),
            });
          case "lsp.document.open":
            return reply({ docId: `${machine}-d${++doc}`, off: null, instances: [] });
          case "lsp.document.change":
          case "lsp.document.save":
          case "lsp.document.close":
            return reply(null);
          case "lsp.document.capabilities":
            return reply({ features: {}, staleVersion: false });
          case "lsp.status.document":
            return reply({
              language: "rust",
              servers: ["rust-analyzer"],
              instances: [
                {
                  server: "rust-analyzer",
                  root: "/work/demo",
                  state: fake.state.get(machine),
                  progress: null,
                },
              ],
            });
          case "lsp.servers.list":
            return reply({
              servers: [
                {
                  id: "rust-analyzer",
                  extension: "dev.pitwall.x",
                  languages: [],
                  mason: "rust-analyzer",
                  command: "rust-analyzer",
                  args: [],
                  env: {},
                  rootMarkers: [],
                  requires: [],
                  disabledFeatures: [],
                  enabled: true,
                  settings: {},
                  initializationOptions: {},
                  resolution: { kind: "notFound", tried: [] },
                  installPrompt: true,
                },
              ],
              trusted: true,
              problem: null,
              warnings: [],
            });
          case "lsp.server.restart":
            fake.state.set(machine, { kind: "ready" });
            return reply(null);
          case "tools.registry.get":
            return fail(-32602, "no such package");
          case "tools.install": {
            // 그 머신 설치기의 확인 기록: 확인 값이 없거나 바라는 값과 다르면 `4001`. 받으면 기록이 남아 다시 묻지 않는다.
            const want = fake.consent.get(machine);
            const c = params.confirmed as { version: string } | null;
            if (want && c?.version !== want.version)
              return fail(4001, "confirmation required", { ...want, rejected: null });
            fake.consent.set(machine, undefined);
            return reply({
              name: params.name,
              version: "2026-11-30",
              previous: null,
              outcome: "installed",
              checksum: want?.checksum ?? "pinned",
              taskId: 7,
              joined: false,
            });
          }
          case "tools.updates":
            return reply({ items: [], registryVersion: "r1" });
          case "events.subscribe": {
            const id = next++;
            fake.subs.push({
              machine,
              send,
              id,
              topics: (params.topics as string[] | undefined) ?? [],
              projectId: String(params.projectId),
              closed: () => closed,
            });
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
        }
        if (m.id !== undefined) fail(-32601, `no ${m.method} on ${machine}`);
      });
      return {
        transport: client,
        close: async () => {
          closed = true;
          for (const end of streams.values()) end();
          client.close();
        },
      };
    },
  };
});

const native = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
  guardClose: () => () => {},
} satisfies KeymapNative;

let root: Root | undefined;
let dock: DockviewApi | undefined;

/** 그 머신 설치기가 바라는 확인 값(`checksum` 은 kotlin-server 의 배포처 체크섬 — 06-roadmap.md 결정 D86). */
const CONSENT = (machine: string) => ({
  name: "rust-analyzer",
  version: machine === "local" ? "2026-11-24" : "2026-11-30",
  licenses: ["MIT OR Apache-2.0"],
  sourceDomains: ["github.com"],
  size: null,
  checksum: machine === "local" ? "pinned" : "vendor",
  note: null,
});

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  fake.files = new Map([
    ["local", new Map([[FILE, "fn local() {}\n"]])],
    [MINI, new Map([[FILE, "fn mini() {}\n"]])],
  ]);
  fake.calls = new Map([
    ["local", []],
    [MINI, []],
  ]);
  // 이 머신은 서버가 있고(준비) 확인 기록도 있다. MINI 는 서버가 없고 확인 기록도 없다.
  fake.state = new Map<string, Record<string, unknown>>([
    ["local", { kind: "ready" }],
    [MINI, { kind: "notInstalled", mason: "rust-analyzer" }],
  ]);
  fake.consent = new Map<string, Record<string, unknown> | undefined>([
    ["local", undefined],
    [MINI, CONSENT(MINI)],
  ]);
  fake.links = new Set();
  fake.subs = [];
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

const T = toolsStrings(bundledTranslator("ko"));
const REMOTE_MAIN = checkoutKey({ machine: MINI });
const RECONNECTING = {
  state: "reconnecting",
  attempt: 1,
  retryInMs: 200,
  error: { kind: "io", message: "link lost" },
};

const calls = (machine: string, method: string) =>
  fake.calls.get(machine)!.filter((c) => c.method === method);
const item = () => document.querySelector<HTMLElement>("[data-testid=status-lsp]");
const banner = () =>
  document.querySelector<HTMLElement>(".dv-active-group [data-testid=lsp-banner]:not([hidden])");
const bannerButton = (action: string) =>
  banner()?.querySelector<HTMLButtonElement>(`button[data-action=${action}]`);
const dialog = () => document.querySelector<HTMLElement>("[data-testid=tool-confirm-dialog]");

async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
}

/** 링크 상태를 그 머신을 쓰는 모든 `remote.connect` 스트림에 보낸다. */
async function link(status: object) {
  await act(async () => {
    for (const push of fake.links) push(status);
  });
  await settle();
}

/** 그 머신의 `lsp.status` 를 그 머신의 구독마다 보낸다. */
async function statusChanged(machine: string) {
  await act(async () => {
    for (const sub of fake.subs)
      if (sub.machine === machine && !sub.closed() && sub.topics.includes("lsp.status"))
        sub.send({
          method: "events.event",
          params: {
            subscriptionId: sub.id,
            projectId: sub.projectId,
            topic: "lsp.status",
            payload: { projectId: sub.projectId, instances: [] },
          },
        });
  });
  await settle();
}

/** 그 탭을 앞으로 한다(같은 경로라 머신으로 가른다). */
async function activate(remote: boolean) {
  const panel = dock!.panels.find(
    (p) =>
      p.params?.path !== undefined &&
      String(p.params.path).startsWith("pitwall-remote://") === remote,
  );
  expect(panel).toBeDefined();
  await act(async () => panel!.api.setActive());
  await settle();
}

/** 이 머신의 탭과 MINI 의 같은 경로 탭을 열고 MINI 탭을 앞으로 한다. 활성 체크아웃은 이 머신. */
async function openBoth() {
  await mount();
  await act(async () => projectOpenInbox.push({ file: FILE }));
  await settle();
  await act(async () => void openTab(dock!, { path: qualify(MINI, FILE), worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(banner()?.dataset.machine).toBe(MINI));
}

it("finds a remote document's server state on that machine and installs it over that machine's connection, naming the machine", async () => {
  await openBoth();
  // 배너: MINI 의 상태(설치 필요)를 MINI 이름(Desktop 별명)과 함께.
  expect(banner()!.dataset.kind).toBe("notInstalled");
  expect(banner()!.textContent).toContain("mini");
  expect(banner()!.textContent).toContain("rust-analyzer");
  // 상태 · 서버 정의는 MINI 연결의 MINI 프로젝트 · 접두 없는 그 머신 경로로 물었다.
  expect(calls(MINI, "lsp.status.document").map((c) => c.params)).toContainEqual(
    expect.objectContaining({ projectId: "r1", path: FILE, language: "Rust" }),
  );
  // 상태바: MINI 의 상태와 그 머신 이름.
  await vi.waitFor(() => expect(item()?.dataset.machine).toBe(MINI));
  expect(item()!.dataset.state).toBe("notInstalled");
  expect(item()!.querySelector("[data-testid=status-lsp-label]")!.textContent).toBe(
    T.status.notInstalled,
  );
  expect(item()!.querySelector("[data-testid=status-lsp-machine]")!.textContent).toBe("mini");

  // [설치] — MINI 의 설치기가 확인을 바란다. 확인 창에 그 머신 이름, 무결성은 그 머신이 준 값(배포처 체크섬 — D86).
  await click(bannerButton("install"));
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(calls(MINI, "tools.install")).toHaveLength(1);
  expect(calls(MINI, "tools.install")[0]!.params).toMatchObject({
    name: "rust-analyzer",
    confirmed: null,
  });
  expect(calls("local", "tools.install")).toHaveLength(0);
  const line = dialog()!.querySelector<HTMLElement>("[data-testid=tool-confirm-machine]");
  expect(line?.dataset.machine).toBe(MINI);
  expect(line?.textContent).toBe(T.confirm.machine("mini"));
  expect(dialog()!.textContent).toContain(T.confirm.integrityVendor);
  expect(dialog()!.textContent).toContain("2026-11-30");

  // 받아들이면 그 확인 값으로 MINI 에서 설치하고, MINI 의 그 서버를 다시 띄운다.
  await click(document.querySelector("[data-testid=tool-confirm-accept]"));
  await vi.waitFor(() => expect(calls(MINI, "lsp.server.restart")).toHaveLength(1));
  expect(calls(MINI, "tools.install")[1]!.params.confirmed).toMatchObject({
    version: "2026-11-30",
  });
  expect(calls(MINI, "lsp.server.restart")[0]!.params).toMatchObject({
    projectId: "r1",
    server: "rust-analyzer",
  });
  expect(calls("local", "tools.install")).toHaveLength(0);
  expect(calls("local", "lsp.server.restart")).toHaveLength(0);
  await vi.waitFor(() => expect(item()?.dataset.state).toBe("ready"));
  expect(banner()).toBeNull();

  // 이 머신의 탭: 이 머신의 상태(준비) — 머신 이름 없음.
  await activate(false);
  await vi.waitFor(() => expect(item()?.dataset.machine).toBe("local"));
  expect(item()!.dataset.state).toBe("ready");
  expect(item()!.querySelector("[data-testid=status-lsp-machine]")).toBeNull();
});

it("does not let this machine's consent open an install on another machine", async () => {
  // 이 머신에도 서버가 없고 이 머신 설치기도 확인을 바란다 — 이 머신에서 먼저 받는다.
  fake.state.set("local", { kind: "notInstalled", mason: "rust-analyzer" });
  fake.consent.set("local", CONSENT("local"));
  await openBoth();
  await activate(false);
  await vi.waitFor(() => expect(banner()?.dataset.machine).toBe("local"));
  // 이 머신의 배너에는 머신 이름을 붙이지 않는다.
  expect(banner()!.textContent).not.toContain("mini");
  await click(bannerButton("install"));
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(dialog()!.querySelector("[data-testid=tool-confirm-machine]")).toBeNull();
  await click(document.querySelector("[data-testid=tool-confirm-accept]"));
  await vi.waitFor(() => expect(calls("local", "lsp.server.restart")).toHaveLength(1));
  expect(calls("local", "tools.install")).toHaveLength(2);
  expect(fake.consent.get("local")).toBeUndefined();

  // MINI 의 설치는 그 머신의 설치기에 처음부터 묻는다 — 이 머신이 받은 동의를 싣지 않는다.
  await activate(true);
  await vi.waitFor(() => expect(banner()?.dataset.machine).toBe(MINI));
  await click(bannerButton("install"));
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(calls(MINI, "tools.install").map((c) => c.params.confirmed)).toEqual([null]);
  expect(
    dialog()!.querySelector<HTMLElement>("[data-testid=tool-confirm-machine]")?.dataset.machine,
  ).toBe(MINI);
  // 취소하면 MINI 에 아무것도 더 부르지 않는다.
  await click(document.querySelector("[data-testid=tool-confirm-cancel]"));
  expect(calls(MINI, "tools.install")).toHaveLength(1);
  expect(calls(MINI, "lsp.server.restart")).toHaveLength(0);
  expect(calls("local", "tools.install")).toHaveLength(2);
});

it("shows Disconnected with Install off while that machine's link is down and reads its state again after it reconnects", async () => {
  await openBoth();
  await vi.waitFor(() => expect(item()?.dataset.machine).toBe(MINI));
  await link(RECONNECTING);
  await vi.waitFor(() => expect(banner()?.dataset.link).toBe("disconnected"));
  expect(banner()!.querySelector("span")!.textContent).toBe(T.banner.offline("mini"));
  expect(bannerButton("install")!.disabled).toBe(true);
  expect(bannerButton("dontAsk")!.disabled).toBe(true);
  await vi.waitFor(() => expect(item()?.dataset.link).toBe("disconnected"));
  expect(item()!.querySelector("[data-testid=status-lsp-label]")!.textContent).toBe(
    T.status.offline,
  );
  // 꺼진 단추를 눌러도(또는 팝업의 [설치…]) 어느 머신에도 설치를 부르지 않는다.
  await click(bannerButton("install"));
  await click(item());
  const popupInstall = document.querySelector<HTMLButtonElement>(
    "[data-testid=lsp-status-install]",
  );
  expect(popupInstall?.disabled).toBe(true);
  // 그 머신에 가는 다른 동작도 끈다(리뷰 R3 — 누르면 다시 붙기를 기다렸다 늦게 돈다).
  for (const id of ["lsp-status-log", "lsp-status-disable"])
    expect(document.querySelector<HTMLButtonElement>(`[data-testid=${id}]`)?.disabled).toBe(true);
  await click(popupInstall);
  await click(document.querySelector("[data-testid=lsp-status-close]"));
  expect(calls(MINI, "tools.install")).toHaveLength(0);
  expect(calls("local", "tools.install")).toHaveLength(0);
  expect(dialog()).toBeNull();

  // 끊긴 사이 그 머신에 서버가 깔렸다(다른 창 · 사람) — 다시 붙으면 그 머신에서 다시 읽는다.
  fake.state.set(MINI, { kind: "ready" });
  const before = calls(MINI, "lsp.status.document").length;
  await link({ state: "connected", machine: MINI });
  await vi.waitFor(() => expect(calls(MINI, "lsp.status.document").length).toBeGreaterThan(before));
  await vi.waitFor(() => expect(item()?.dataset.state).toBe("ready"));
  expect(item()!.dataset.link).toBeUndefined();
  expect(banner()).toBeNull();
  // 다시 붙은 뒤의 상태 이벤트도 그 머신 연결에서 듣는다.
  fake.state.set(MINI, { kind: "notInstalled", mason: "rust-analyzer" });
  await statusChanged(MINI);
  await vi.waitFor(() => expect(banner()?.dataset.kind).toBe("notInstalled"));
  expect(bannerButton("install")!.disabled).toBe(false);
});
