// @vitest-environment happy-dom
// 웰컴 창의 「원격 호스트」 탭(18-m7-plan M7-08 웹뷰 시험: 단계별 실패 표시 · 다시 시도). 앱(main.tsx)처럼 StrictMode 로 렌더한다 —
// `remote.connect` 스트림은 붙였다 떼고 다시 붙여도 하나만 남아야 한다. 가짜 Host 가 스트림에 상태를 보낸다.

import type {
  RemoteForward,
  ConfigView,
  HostInfo,
  KeymapFile,
  RemoteAccess,
  RemoteHostInfo,
  RelayDevice,
  RelayListen,
  RemoteOldRelay,
  RemoteRelays,
  RemoteStatus,
  RemoteStopOutcome,
} from "@pitwall/rpc-client";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { fakeTabsNative } from "../test-support/tabs";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { isConnectLimit } from "./remote-access";
import { stageMarks } from "./remote-hosts";
import { welcomeStrings } from "./strings";
import type { WelcomeNative } from "./native";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  hosts: [] as RemoteHostInfo[],
  calls: [] as { method: string; params: unknown }[],
  /** 열린 `remote.connect` 스트림(이름 → 보내기). 취소되면 빠진다. */
  connects: new Map<number, { name: string; send: (s: RemoteStatus) => void }>(),
  prompt: (_event: unknown) => {},
  /** 이 Host 가 그 링크에서 본 원격 Relay(`remote.relays`). */
  relays: null as RemoteRelays | null,
  /** 원격의 지금 옛 판 데몬(사람이 본 뒤 바뀔 수 있다 — 실제 Host 처럼 `remote.stopOld` 가 이것과 견준다). */
  remoteOld: [] as RemoteOldRelay[],
  /** 이 Host 의 포트 포워딩(`remote.forwards.list` — 18-m7-plan M7-22). */
  forwards: [] as RemoteForward[],
  /** 그 Relay 의 페어링 표(`remote.devices`). */
  devices: [] as RelayDevice[],
  /** `remote.pairCode` 가 돌려줄 만료 시각(없으면 5분 뒤). */
  codeExpiresAt: undefined as number | undefined,
  /** 그 Relay 의 직접 연결 듣기(`remote.devices` 의 `listen` — 18-m7-plan M7-24). */
  listen: null as RelayListen | null,
  /** 그 머신의 Relay 가 상주인가(`remote.residentStatus`). */
  resident: false,
  /** `remote.hosts.setAccess` 가 실패하는 글. */
  accessFails: undefined as string | undefined,
  /** 참이면 `remote.hosts.list` 가 실패한다(쓰는 수를 읽지 못한 꼴). */
  listFails: false,
}));

// 뜬 순간의 잠금(git/askpass-dialog.test.tsx 가 본다)을 기다리지 않는다.
vi.mock("../ui/armed", async (original) => ({
  ...(await original<typeof import("../ui/armed")>()),
  ARM_DELAY_MS: 0,
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        host.calls.push({ method: m.method, params: m.params });
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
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
          case "events.subscribe":
            return reply({ subscriptionId: next++ });
          case "events.unsubscribe":
            return reply(null);
          case "project.list":
          case "bundle.list":
            return reply([]);
          case "git.projectBranches":
            return reply({ projects: [] });
          case "project.storage":
            return reply({ kind: "ok", path: "/d/state.db" });
          case "remote.hosts.list":
            if (host.listFails)
              return send({ id: m.id, error: { code: -32603, message: "list failed" } });
            return reply({ hosts: host.hosts, warnings: [] });
          case "remote.forwards.list": {
            const { name } = m.params as { name: string | null };
            return reply(host.forwards.filter((f) => name === null || f.name === name));
          }
          case "remote.forward.close": {
            const { id } = m.params as { id: number };
            host.forwards = host.forwards.filter((f) => f.id !== id);
            return reply(null);
          }
          case "remote.log":
            return reply([
              {
                at: 1,
                stage: "ssh",
                level: "error",
                text: "ssh failed: Permission denied (publickey).",
              },
            ]);
          case "remote.hosts.setAccess": {
            if (host.accessFails)
              return send({ id: m.id, error: { code: -32000, message: host.accessFails } });
            const p = m.params as { name: string; access: RemoteAccess };
            host.hosts = host.hosts.map((h) =>
              h.name === p.name ? { ...h, access: p.access } : h,
            );
            return reply(null);
          }
          case "remote.disconnect":
          case "remote.retry":
          case "remote.prompt.answer":
            return reply(null);
          case "remote.relays":
            return reply(host.relays);
          case "remote.devices":
          case "remote.unpairDevice":
          case "remote.pairCode": {
            // 실제 Host 의 규칙: 그 호스트가 지금 사람이 본 머신에 붙어 있을 때만.
            const p = m.params as { machine: string; device?: string };
            if (p.machine !== "SHA256:abc")
              return send({
                id: m.id,
                error: { code: -32602, message: "not connected to that machine" },
              });
            if (m.method === "remote.devices")
              return reply({ devices: host.devices, listen: host.listen });
            if (m.method === "remote.unpairDevice") {
              const before = host.devices.length;
              host.devices = host.devices.filter((d) => d.device !== p.device);
              return reply({ removed: host.devices.length !== before });
            }
            return reply({
              code: "042917",
              expiresAtMs: host.codeExpiresAt ?? Date.now() + 300_000,
            });
          }
          case "remote.stopOld":
          case "remote.linkCommand": {
            // 실제 Host 의 규칙: 그 호스트가 지금 사람이 본 머신에 붙어 있을 때만(`RemoteHosts::linked_to`).
            const p = m.params as { machine: string; seen?: RemoteOldRelay; on?: boolean };
            if (!host.relays || p.machine !== host.relays.machine)
              return send({
                id: m.id,
                error: { code: -32602, message: "not connected to that machine" },
              });
            if (m.method === "remote.linkCommand") {
              host.relays = { ...host.relays, command: p.on ? "linked" : "absent" };
              return reply(null);
            }
            const now = host.remoteOld.find((o) => o.file === p.seen!.file);
            let outcome: RemoteStopOutcome;
            if (!now) outcome = { outcome: "gone" };
            else if (JSON.stringify(now) !== JSON.stringify(p.seen))
              outcome = { outcome: "changed", now };
            else {
              outcome = { outcome: "stopped" };
              host.remoteOld = host.remoteOld.filter((o) => o !== now);
            }
            host.relays = { ...host.relays, old: host.remoteOld };
            return reply(outcome);
          }
          case "remote.discover":
            return reply({
              found: [
                {
                  source: "tailscale",
                  label: "mini",
                  address: "mini.tail1234.ts.net",
                  port: 7420,
                  listening: true,
                },
                {
                  source: "lan",
                  label: "192.168.1.30",
                  address: "192.168.1.30",
                  port: 7500,
                  listening: false,
                },
              ],
              notes: [],
            });
          case "remote.pairDirect": {
            const p = m.params as { code: string; nickname: string };
            if (p.code !== "246810")
              return send({
                id: m.id,
                error: { code: -32000, message: "the relay refused the code" },
              });
            return reply({ name: p.nickname, machine: "SHA256:box", role: "owner" });
          }
          case "remote.residentStatus":
            return reply({ resident: host.resident });
          case "remote.resident": {
            host.resident = (m.params as { on: boolean }).on;
            return reply({ resident: host.resident });
          }
          case "remote.prompts": {
            const streamId = next++;
            reply({ streamId });
            host.prompt = (event) =>
              send({ method: "stream.chunk", params: { streamId, data: event } });
            return;
          }
          case "remote.connect": {
            const streamId = next++;
            reply({ streamId });
            host.connects.set(streamId, {
              name: (m.params as { name: string }).name,
              send: (data) => send({ method: "stream.chunk", params: { streamId, data } }),
            });
            return;
          }
          case "stream.cancel":
            host.connects.delete((m.params as { streamId: number }).streamId);
            return;
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

const keymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: vi.fn<KeymapNative["openSettings"]>(async () => {}),
  closeWindow: vi.fn<KeymapNative["closeWindow"]>(async () => {}),
} satisfies KeymapNative;

const native = {
  openProjectWindow: vi.fn<WelcomeNative["openProjectWindow"]>(async () => {}),
  openProjectBeside: async () => {},
  openFileWindow: vi.fn<WelcomeNative["openFileWindow"]>(async () => {}),
  takePendingFindProject: vi.fn<WelcomeNative["takePendingFindProject"]>(async () => null),
  onFindProjectRequested: vi.fn<WelcomeNative["onFindProjectRequested"]>(() => () => {}),
  pickFolder: vi.fn<WelcomeNative["pickFolder"]>(async () => null),
  reveal: vi.fn<WelcomeNative["reveal"]>(async () => {}),
  onDragDrop: vi.fn<WelcomeNative["onDragDrop"]>(() => () => {}),
  pathKind: vi.fn<WelcomeNative["pathKind"]>(async () => "dir"),
} satisfies WelcomeNative;

let root: Root | undefined;

function mini(
  status: RemoteStatus = { state: "disconnected", byUser: false, error: null },
): RemoteHostInfo {
  return {
    name: "mini",
    host: "mini.lan",
    user: "dev",
    port: null,
    source: "sshConfig",
    machine: null,
    status,
    lastLink: null,
    via: null,
    directTried: false,
    directStood: false,
    directPort: 7420,
    ssh: true,
  };
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  host.hosts = [mini()];
  host.calls = [];
  host.connects.clear();
  host.relays = null;
  host.remoteOld = [];
  host.forwards = [];
  host.devices = [];
  host.codeExpiresAt = undefined;
  host.listen = null;
  host.resident = false;
  host.listFails = false;
  host.accessFails = undefined;
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function mount() {
  const element = document.createElement("div");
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
      <StrictMode>
        <ThemeStoreProvider store={store}>
          <App
            kind="welcome"
            native={keymapNative}
            welcomeNative={native}
            tabsNative={fakeTabsNative().native}
          />
        </ThemeStoreProvider>
      </StrictMode>,
    ),
  );
  await settle();
}

async function click(el: Element) {
  await act(async () => (el as HTMLElement).click());
  await settle();
}

const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text);

/** 확인 창의 단추. 목록의 단추와 글이 같다. */
const answer = (text: string) =>
  [...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === text)!;

async function openRemoteTab() {
  await mount();
  await click(button("원격 호스트")!);
  await vi.waitFor(() => expect(document.querySelector("[data-remote-host=mini]")).not.toBeNull());
}

function stageMark(stage: string) {
  return document.querySelector(`[data-stage=${stage}]`)?.getAttribute("data-mark");
}

async function push(status: RemoteStatus) {
  await act(async () => {
    for (const c of host.connects.values()) c.send(status);
  });
  await settle();
}

it("connects through one remote.connect stream, shows each stage and the stage that failed, and retries", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  expect([...host.connects.values()][0]!.name).toBe("mini");

  await push({ state: "connecting", stage: "install" });
  expect(stageMark("ssh")).toBe("done");
  expect(stageMark("install")).toBe("active");
  expect(stageMark("daemon")).toBe("pending");
  expect(document.body.textContent).toContain("연결 중: 설치");

  await push({
    state: "disconnected",
    byUser: false,
    error: { stage: "daemon", kind: "link", message: "the link did not come up" },
  });
  expect(stageMark("install")).toBe("done");
  expect(stageMark("daemon")).toBe("failed");
  expect(document.querySelector("[data-testid=remote-status]")!.textContent).toContain(
    "데몬 단계에서 실패",
  );

  await click(button("다시 시도")!);
  await vi.waitFor(() =>
    expect(host.calls.filter((c) => c.method === "remote.retry")).toHaveLength(1),
  );
  expect(host.calls.find((c) => c.method === "remote.retry")!.params).toEqual({ name: "mini" });

  await push({ state: "connected", machine: "SHA256:abc" });
  // 연결된 뒤에는 단계를 보이지 않는다.
  expect(document.querySelector("[data-stage]")).toBeNull();
  await click(button("연결 해제")!);
  await vi.waitFor(() =>
    expect(host.calls.filter((c) => c.method === "remote.disconnect")).toHaveLength(1),
  );

  // 연결 로그는 원문 그대로 보인다.
  await click(button("연결 로그")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-log]")?.textContent).toContain(
      "Permission denied (publickey).",
    ),
  );
});

it("keeps the host while the window shows another page, and releases it on Disconnect", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  host.hosts = [mini({ state: "connected", machine: "SHA256:abc" })];
  await push({ state: "connected", machine: "SHA256:abc" });
  const opened = () => host.calls.filter((c) => c.method === "remote.connect").length;
  const before = opened();
  await click(button("현황")!);
  await click(button("원격 호스트")!);
  expect(opened()).toBe(before);
  expect(host.connects.size).toBe(1);
  await click(button("연결 해제")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(0));
  expect(disconnects()).toHaveLength(1);
});

it("offers only trusting the new machine when another machine answered", async () => {
  host.hosts = [mini({ state: "machineChanged", expected: "SHA256:old", found: "SHA256:new" })];
  await openRemoteTab();
  expect(document.body.textContent).toContain("SHA256:old");
  expect(button("연결")).toBeUndefined();
  await click(button("이 머신을 새로 신뢰")!);
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "remote.trustMachine")?.params).toEqual({
      name: "mini",
      machine: "SHA256:new",
    }),
  );
});

it("asks the remote ssh host key question with 취소 focused first and answers yes", async () => {
  await mount();
  await act(async () =>
    host.prompt({
      kind: "open",
      prompt: {
        promptId: 3,
        request: {
          kind: "askpass",
          text: "The authenticity of host 'mini (192.0.2.7)' can't be established.\nED25519 key fingerprint is SHA256:fp.\nAre you sure you want to continue connecting (yes/no/[fingerprint])?",
          hint: "secret",
        },
      },
    }),
  );
  const dialog = await vi.waitFor(() => {
    const el = document.querySelector("[data-testid=git-askpass-dialog]");
    if (!el) throw new Error("no dialog");
    return el;
  });
  expect(document.activeElement?.textContent).toBe("취소");
  const yes = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "예")!;
  await click(yes);
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "remote.prompt.answer")?.params).toEqual({
      promptId: 3,
      answer: { kind: "askpass", value: "yes" },
    }),
  );
});

it("marks the stages from the status", () => {
  const overSsh = { directTried: false, directStood: false };
  // 직접 연결을 해 보지 않고 SSH 로 붙었다 — 직접 연결은 ✓ 가 아니다(M7-30).
  expect(stageMarks({ state: "connected", machine: "m" }, overSsh)).toEqual({
    direct: "skipped",
    ssh: "done",
    install: "done",
    daemon: "done",
    handshake: "done",
  });
  // 해 보았으나 서지 않아 SSH 로 넘어갔다.
  expect(
    stageMarks({ state: "connected", machine: "m" }, { directTried: true, directStood: false }),
  ).toMatchObject({ direct: "fellBack", ssh: "done" });
  expect(
    stageMarks(
      { state: "connecting", stage: "install" },
      { directTried: true, directStood: false },
    ),
  ).toMatchObject({ direct: "fellBack", ssh: "done", install: "active" });
  expect(
    stageMarks({ state: "connecting", stage: "ssh" }, { directTried: false, directStood: false })
      .direct,
  ).toBe("skipped");
  // 직접 연결로 붙었다 — SSH · 설치 · 데몬은 거치지 않았다.
  expect(
    stageMarks({ state: "resuming", machine: "m" }, { directTried: true, directStood: true }),
  ).toEqual({
    direct: "done",
    ssh: "skipped",
    install: "skipped",
    daemon: "skipped",
    handshake: "done",
  });
  // 리뷰 F1: 직접 연결로 선 뒤의 실패(링크 닫힘 · 이미 다른 이름으로 붙은 머신)도 직접 연결은 ✓, SSH 쪽은 거치지 않았다.
  const stoodDirect = { directTried: true, directStood: true };
  for (const status of [
    {
      state: "reconnecting",
      attempt: 1,
      retryInMs: 1000,
      error: { stage: "handshake", kind: "link", message: "the link closed" },
    },
    {
      state: "disconnected",
      byUser: false,
      error: { stage: "handshake", kind: "alreadyConnected", message: "x" },
    },
  ] satisfies RemoteStatus[])
    expect(stageMarks(status, stoodDirect)).toEqual({
      direct: "done",
      ssh: "skipped",
      install: "skipped",
      daemon: "skipped",
      handshake: "failed",
    });
  // 직접 연결 단계에서의 실패 · 진행은 그대로.
  expect(
    stageMarks({ state: "connecting", stage: "direct" }, { directTried: true, directStood: false })
      .direct,
  ).toBe("active");
  expect(
    stageMarks(
      {
        state: "disconnected",
        byUser: false,
        error: { stage: "direct", kind: "link", message: "x" },
      },
      { directTried: true, directStood: false },
    ).direct,
  ).toBe("failed");
  expect(
    stageMarks(
      {
        state: "reconnecting",
        attempt: 2,
        retryInMs: 2000,
        error: { stage: "ssh", kind: "ssh", message: "x" },
      },
      overSsh,
    ).ssh,
  ).toBe("failed");
});

// M7-30(A8): 진단 칸은 해 보지 않은 직접 연결에 ✓ 를 그리지 않는다 — 목록의 `directTried` 를 따른다.
it("does not tick a direct connection that was not tried", async () => {
  host.hosts = [{ ...mini(), via: "ssh", directTried: false }];
  host.relays = relaysOf([]);
  await connectMini();
  // 단계는 연결된 동안에는 보이지 않는다 — 다시 연결하는 동안 지난 단계의 표시를 본다.
  await push({ state: "resuming", machine: "SHA256:abc" });
  const direct = document.querySelector("[data-stage=direct]")!;
  expect(direct.getAttribute("data-mark")).toBe("skipped");
  expect(direct.textContent).not.toContain("✓");
  expect(direct.getAttribute("title")).toBe("이번 연결에서는 시도하지 않음");
  expect(stageMark("ssh")).toBe("done");

  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  host.connects.clear();
  host.hosts = [{ ...mini(), via: "direct", directTried: true, directStood: true }];
  await connectMini();
  await push({ state: "resuming", machine: "SHA256:abc" });
  expect(stageMark("direct")).toBe("done");
  expect(document.querySelector("[data-stage=direct]")!.textContent).toContain("✓");
  expect(stageMark("ssh")).toBe("skipped");
});

// M7-30(A7): macOS 로컬 네트워크 차단은 할 일(시스템 설정의 로컬 네트워크)을 사람의 말로 보인다.
it("tells the person to allow the local network when macOS blocked it", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  await push({
    state: "disconnected",
    byUser: false,
    error: {
      stage: "ssh",
      kind: "localNetworkBlocked",
      message: "macOS blocked this app from the local network",
    },
  });
  const said = document.querySelector("[data-testid=remote-status]")!.textContent;
  expect(said).toContain("SSH 단계에서 실패");
  expect(said).toContain("개인정보 보호 및 보안 → 로컬 네트워크");
  // V1 실기 1회차 F-3: 잠에서 깬 직후의 일시 실패도 같은 오류라 단정하지 않고, 멈췄다는 것을 말한다.
  expect(said).toContain("차단했을 수 있습니다");
  expect(said).toContain("자동으로 다시 연결하지 않습니다");
  expect(said).not.toContain("‘다시 시도’를 누르세요");
  expect(button("다시 시도")).toBeDefined();
});

// V1 실기 1회차 F-3: 붙었다 끊긴 뒤 같은 실패로 다시 붙는 중이면 다시 붙기의 수와 할 일을 함께 보인다.
it("keeps counting the retries and names the local network setting while reconnecting", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  await push({
    state: "reconnecting",
    attempt: 3,
    retryInMs: 4000,
    error: {
      stage: "ssh",
      kind: "localNetworkBlocked",
      message: "macOS may have blocked this app from the local network",
    },
  });
  const said = document.querySelector("[data-testid=remote-status]")!.textContent;
  expect(said).toContain("4초 뒤 다시 연결(3번째)");
  expect(said).toContain("로컬 네트워크");
  expect(said).not.toContain("자동으로 다시 연결하지 않습니다");
  // 다시 붙는 중에는 [다시 시도] 단추가 없다 — 허용을 켜면 다음 시도에서 저절로 붙는다(리뷰 R-1).
  expect(said).not.toContain("다시 시도");
  expect(said).toContain("켜면 자동으로 다시 연결합니다");
  expect(button("다시 시도")).toBeUndefined();
});

it("names the local network setting while reconnecting in English without pointing at Retry", () => {
  const T = welcomeStrings(bundledTranslator("en")).remote;
  expect(T.localNetworkRetrying).toContain("System Settings → Privacy & Security → Local Network");
  expect(T.localNetworkRetrying).not.toContain("Retry");
});

// V1 실기 1회차 F-3 · O-3: 다른 창이 쥔 링크가 실패로 멈췄으면 이 창에도 [다시 시도] 가 있고, 누르면 쓰기 시작해 다시 붙인다.
it("offers Retry for a link another window held that stopped on a failure", async () => {
  host.hosts = [
    mini({
      state: "disconnected",
      byUser: false,
      error: { stage: "ssh", kind: "auth", message: "ssh could not sign in" },
    }),
  ];
  await openRemoteTab();
  const said = document.querySelector("[data-testid=remote-status]")!.textContent;
  expect(said).toContain("자동으로 다시 연결하지 않습니다");
  // 실패 글이 이미 [다시 시도] 를 말하면 멈춤 글은 그 단추를 되풀이하지 않는다(리뷰 P-4).
  expect(said.split("‘다시 시도’")).toHaveLength(2);
  expect(button("연결")).toBeUndefined();
  await click(button("다시 시도")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  expect([...host.connects.values()][0]!.name).toBe("mini");
});

// 리뷰 R5: en 문장도 할 일(설정 경로)을 말한다.
it("names the Local Network setting in English too", () => {
  const T = welcomeStrings(bundledTranslator("en")).remote;
  expect(T.failure.localNetworkBlocked).toContain(
    "System Settings → Privacy & Security → Local Network",
  );
  expect(T.stageFellBack).toContain("moved on to SSH");
});

const OLD: RemoteOldRelay = {
  file: "pitwall-relay-dev-0.9.0",
  version: "0.9.0",
  channel: "dev",
  pid: 4242,
  runs: 1,
  terminals: 2,
  links: 0,
};

function relaysOf(old: RemoteOldRelay[]): RemoteRelays {
  return {
    machine: "SHA256:abc",
    old,
    silent: [{ file: "pitwall-relay-dev-0.8.0", version: "0.8.0" }],
    command: "absent",
    removed: [],
  };
}

async function connectMini() {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  await push({ state: "connected", machine: "SHA256:abc" });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-relays]")).not.toBeNull(),
  );
}

const stops = () => host.calls.filter((c) => c.method === "remote.stopOld").map((c) => c.params);

it("shows the old relay daemons of the link and stops one with exactly the values seen", async () => {
  const shared: RemoteOldRelay = {
    ...OLD,
    file: "pitwall-relay-dev-0.9.5",
    version: "0.9.5",
    links: 2,
  };
  host.remoteOld = [OLD, shared];
  host.relays = relaysOf(host.remoteOld);
  await connectMini();
  const text = document.querySelector("[data-testid=remote-relays]")!.textContent;
  expect(text).toContain("이전 버전 Relay 0.9.0에 실행 1개와 터미널 2개가 남아 있습니다.");
  expect(text).toContain("이전 버전 Relay 0.8.0: 응답이 없어 종료할 수 없습니다");
  // 다른 Desktop 이 붙은 옛 판은 그 수와 「그 연결도 끊긴다」, 단추 글도 다르다.
  const sharedRow = document.querySelector(`[data-old-relay="${shared.file}"]`)!;
  expect(sharedRow.textContent).toContain("다른 Desktop 2대도 이 Relay에 연결되어 있습니다");
  expect(button("이전 버전 종료(연결 2개도 끊김)")).toBeDefined();
  // 답하지 않는 옛 판에는 끝내기 단추가 없다.
  expect(document.querySelector("[data-silent-relay] button")).toBeNull();

  const row = document.querySelector(`[data-old-relay="${OLD.file}"]`)!;
  await click(row.querySelector("button")!);
  await vi.waitFor(() => expect(stops()).toHaveLength(1));
  expect(stops()[0]).toEqual({ name: "mini", machine: "SHA256:abc", seen: OLD });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("이전 버전 Relay를 종료했습니다."),
  );
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-old-relay="${OLD.file}"]`)).toBeNull(),
  );

  // 다른 Desktop 이 붙은 옛 판도 보인 값(붙은 링크 수 포함) 그대로 싣는다.
  await click(button("이전 버전 종료(연결 2개도 끊김)")!);
  await vi.waitFor(() => expect(stops()).toHaveLength(2));
  expect(stops()[1]).toEqual({ name: "mini", machine: "SHA256:abc", seen: shared });
});

it("does not stop an old daemon that changed after it was seen and asks again with the new counts", async () => {
  host.remoteOld = [OLD];
  host.relays = relaysOf(host.remoteOld);
  await connectMini();
  // 사람이 본 뒤 원격에서 터미널이 하나 늘었다(화면은 아직 옛 수).
  const grown = { ...OLD, terminals: 3 };
  host.remoteOld = [grown];
  await click(button("이전 버전 종료")!);
  await vi.waitFor(() => expect(stops()).toHaveLength(1));
  expect(stops()[0]).toEqual({ name: "mini", machine: "SHA256:abc", seen: OLD });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("수가 변경되어 종료하지 않았습니다"),
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain("터미널 3개가 남아 있습니다"));
  await click(button("이전 버전 종료")!);
  await vi.waitFor(() => expect(stops()).toHaveLength(2));
  expect(stops()[1]).toEqual({ name: "mini", machine: "SHA256:abc", seen: grown });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("이전 버전 Relay를 종료했습니다."),
  );
});

it("names the old versions only when there are some, and keeps the check boxes outside that name", async () => {
  host.relays = { ...relaysOf([]), silent: [] };
  await connectMini();
  const named = () => document.querySelector('[aria-label="이전 버전 Relay"]');
  expect(document.querySelector("[data-testid=remote-relays] input[type=checkbox]")).not.toBeNull();
  expect(named()).toBeNull();
  act(() => root!.unmount());
  document.body.innerHTML = "";
  host.connects.clear();
  host.relays = relaysOf([OLD]);
  await connectMini();
  expect(named()!.textContent).toContain("0.9.0");
  expect(named()!.querySelector("input[type=checkbox]")).toBeNull();
});

it("links the pitwall command only when the person ticks it, on the machine it surveyed", async () => {
  host.relays = relaysOf([]);
  await connectMini();
  expect(host.calls.some((c) => c.method === "remote.linkCommand")).toBe(false);
  const box = document.querySelector<HTMLInputElement>(
    "[data-testid=remote-relays] input[type=checkbox]",
  )!;
  expect(box.checked).toBe(false);
  await click(box);
  await vi.waitFor(() =>
    expect(host.calls.find((c) => c.method === "remote.linkCommand")?.params).toEqual({
      name: "mini",
      machine: "SHA256:abc",
      on: true,
    }),
  );
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>("[data-testid=remote-relays] input[type=checkbox]")!
        .checked,
    ).toBe(true),
  );
});

it("says under 끊기 that the relay still holds the machine's runs while reconnecting", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  await push({ state: "connected", machine: "SHA256:abc" });
  expect(document.body.textContent).not.toContain("2분 동안 유지됩니다");
  await push({
    state: "reconnecting",
    attempt: 1,
    retryInMs: 1000,
    error: { stage: "handshake", kind: "link", message: "x" },
  });
  expect(button("연결 해제")).toBeDefined();
  expect(document.body.textContent).toContain(
    "연결을 해제해도 원격의 실행과 터미널은 2분 동안 유지됩니다.",
  );
});

it("locks the pitwall command box and says why when another file sits there", async () => {
  host.relays = { ...relaysOf([]), command: "other" };
  await connectMini();
  const box = document.querySelector<HTMLInputElement>(
    "[data-testid=remote-relays] input[type=checkbox]",
  )!;
  expect(box.disabled).toBe(true);
  expect(document.body.textContent).toContain(
    "~/.local/bin/pitwall에 다른 파일이 있어 설치할 수 없습니다.",
  );
  await click(box);
  expect(host.calls.some((c) => c.method === "remote.linkCommand")).toBe(false);
});

it("shows the old relay versions only while the host is connected", async () => {
  host.remoteOld = [OLD];
  host.relays = relaysOf(host.remoteOld);
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  for (const status of [
    { state: "connecting", stage: "daemon" },
    {
      state: "reconnecting",
      attempt: 1,
      retryInMs: 1000,
      error: { stage: "handshake", kind: "link", message: "x" },
    },
  ] satisfies RemoteStatus[]) {
    await push(status);
    expect(document.querySelector("[data-testid=remote-relays]")).toBeNull();
    expect(button("이전 버전 종료")).toBeUndefined();
  }
  await push({ state: "connected", machine: "SHA256:abc" });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-relays]")).not.toBeNull(),
  );
});

// 18-m7-plan M7-14 리뷰 F2: 링크가 이어 붙는 동안(`resuming`)에도 [끊기] 가 있다 — 이 행 전에는 그 동안 상태가 `connected` 였다.
it("keeps Disconnect while the link resumes", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  await push({ state: "resuming", machine: "SHA256:abc" });
  expect(document.querySelector("[data-testid=remote-status]")!.textContent).toContain(
    "다시 연결하는 중",
  );
  // [끊기] 아래 안내(M7-07b) — 이어 붙는 동안 끊어도 Relay 가 시한 동안 쥔다.
  expect(document.body.textContent).toContain("원격의 실행과 터미널은 2분 동안 유지됩니다");
  await click(button("연결 해제")!);
  await vi.waitFor(() =>
    expect(host.calls.filter((c) => c.method === "remote.disconnect")).toHaveLength(1),
  );
});

// 18-m7-plan M7-22 ⑤: 호스트 줄에 그 호스트의 포트 포워딩과 [끄기]. 열지 못한 설정의 포워딩(루프백이 아닌 local_host)은 그 까닭을
// 보인다.
it("lists the host's port forwards with the reason a setting was not opened and turns one off", async () => {
  host.forwards = [
    {
      id: 1,
      name: "mini",
      origin: "settings",
      localHost: "127.0.0.1",
      localPort: 8080,
      remoteHost: "localhost",
      remotePort: 8080,
      state: { state: "listening" },
      connections: 1,
      bytes: 2048,
    },
    {
      id: 2,
      name: "mini",
      origin: "settings",
      localHost: "0.0.0.0",
      localPort: 5005,
      remoteHost: "localhost",
      remotePort: 5005,
      state: {
        state: "failed",
        error: { kind: "notLoopback", message: "local_host is not a loopback address" },
      },
      connections: 0,
      bytes: 0,
    },
  ];
  await openRemoteTab();
  const rows = await vi.waitFor(() => {
    const r = [...document.querySelectorAll<HTMLElement>("[data-testid=remote-forward]")];
    expect(r).toHaveLength(2);
    return r;
  });
  expect(rows[0]!.textContent).toContain("127.0.0.1:8080");
  expect(rows[0]!.textContent).toContain("localhost:8080");
  expect(rows[1]!.dataset.state).toBe("failed");
  expect(rows[1]!.querySelector("[data-testid=remote-forward-why]")?.textContent).toContain(
    "0.0.0.0",
  );
  // 듣는 줄에는 이은 연결 수 · 바이트(V1-07), 열지 못한 줄에는 없다.
  expect(rows[0]!.querySelector("[data-testid=remote-forward-traffic]")?.textContent).toBe(
    "연결 1 · 2.0 KiB",
  );
  expect(rows[1]!.querySelector("[data-testid=remote-forward-traffic]")).toBeNull();
  // 설정에 새로 더한 포워딩은 붙어 있는 호스트에 곧바로 열린다는 안내(M7-30 · A13 → V1-07 · G3).
  expect(document.querySelector("[data-testid=remote-forwards-settings-hint]")!.textContent).toBe(
    "설정에 추가한 포워딩은 연결된 호스트에서 바로 열립니다.",
  );
  await click(rows[0]!.querySelector("[data-testid=remote-forward-off]")!);
  expect(host.calls.find((c) => c.method === "remote.forward.close")?.params).toEqual({ id: 1 });
});

function device(over: Partial<RelayDevice>): RelayDevice {
  return {
    device: "SHA256:me",
    key: "AAAA",
    name: "mac",
    role: "owner",
    pairedAtMs: 1_700_000_000_000,
    lastSeenMs: null,
    you: false,
    ...over,
  };
}

async function openDevices() {
  host.relays = relaysOf([]);
  await connectMini();
  await click(button("기기")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-devices] [data-device]")).not.toBeNull(),
  );
}

const unpairs = () =>
  host.calls.filter((c) => c.method === "remote.unpairDevice").map((c) => c.params);

it("lists the relay's devices with role and times and unpairs one after asking, on the machine seen", async () => {
  host.devices = [
    device({ device: "SHA256:me", you: true }),
    device({ device: "SHA256:tv", name: "tv", role: "readonly", lastSeenMs: 1_700_000_100_000 }),
  ];
  await openDevices();
  const panel = document.querySelector("[data-testid=remote-devices]")!;
  expect(host.calls.find((c) => c.method === "remote.devices")?.params).toEqual({
    name: "mini",
    machine: "SHA256:abc",
  });
  const tv = panel.querySelector('[data-device="SHA256:tv"]')!;
  expect(tv.textContent).toContain("readonly(조회만)");
  expect(tv.textContent).toContain("마지막 사용");
  expect(panel.querySelector('[data-device="SHA256:me"]')!.textContent).toContain("이 기기");
  expect(panel.querySelector('[data-device="SHA256:me"]')!.textContent).toContain(
    "마지막 사용 없음",
  );

  await click(tv.querySelector("button")!);
  expect(unpairs()).toHaveLength(0);
  expect(document.querySelector("[role=alertdialog]")!.textContent).toContain(
    "‘tv’ 기기의 연결과 터미널이 바로 끊기고",
  );
  await click(answer("해제"));
  await vi.waitFor(() => expect(unpairs()).toHaveLength(1));
  expect(unpairs()[0]).toEqual({ name: "mini", machine: "SHA256:abc", device: "SHA256:tv" });
  await vi.waitFor(() => expect(document.querySelector('[data-device="SHA256:tv"]')).toBeNull());
});

it("warns before this desktop unpairs itself as the last owner but does not block it", async () => {
  host.devices = [
    device({ you: true }),
    device({ device: "SHA256:tv", name: "tv", role: "readonly" }),
  ];
  await openDevices();
  const me = document.querySelector('[data-device="SHA256:me"]')!;
  await click(me.querySelector("button")!);
  const ask = document.querySelector("[role=alertdialog]")!;
  expect(ask.textContent).toContain("이 기기는 Relay의 마지막 owner입니다");
  expect(ask.textContent).toContain("SSH로 다시 페어링");
  // [취소] 가 처음 포커스다.
  expect(document.activeElement?.textContent).toBe("취소");
  await click(answer("해제"));
  await vi.waitFor(() => expect(unpairs()).toHaveLength(1));
});

it("shows a pairing code for the chosen role on screen only", async () => {
  const logs = [
    vi.spyOn(console, "log"),
    vi.spyOn(console, "info"),
    vi.spyOn(console, "warn"),
    vi.spyOn(console, "debug"),
  ];
  host.devices = [device({ you: true })];
  await openDevices();
  const select = document.querySelector<HTMLSelectElement>("[data-testid=remote-devices] select")!;
  await act(async () => {
    select.value = "mobile";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(button("코드 만들기")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=pairing-code]")?.textContent).toContain("042 917"),
  );
  expect(host.calls.find((c) => c.method === "remote.pairCode")?.params).toEqual({
    name: "mini",
    machine: "SHA256:abc",
    role: "mobile",
    deviceName: null,
  });
  for (const spy of logs)
    for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain("042917");
});

it("takes an expired pairing code off the screen", async () => {
  host.devices = [device({ you: true })];
  await openDevices();
  host.codeExpiresAt = Date.now() + 400;
  await click(button("코드 만들기")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=pairing-code]")?.textContent).toContain("042 917"),
  );
  await vi.waitFor(() => expect(document.querySelector("[data-testid=pairing-code]")).toBeNull());
});

// ── 직접 연결(18-m7-plan M7-24) ──────────────────────────────────────────────────────────────────────────────

const pairs = () => host.calls.filter((c) => c.method === "remote.pairDirect").map((c) => c.params);

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

function field(label: string): HTMLInputElement {
  const found = [...document.querySelectorAll("[data-testid=remote-direct] label")].find((l) =>
    l.textContent?.startsWith(label),
  );
  return found!.querySelector("input")!;
}

it("pairs a manually placed relay with an address picked from the search and a 6-digit code", async () => {
  await openRemoteTab();
  await click(button("코드로 연결…")!);
  await click(button("주변 검색")!);
  const picked = document.querySelector('[data-discovered="mini.tail1234.ts.net"]')!;
  expect(picked.textContent).toContain("Tailscale");
  expect(picked.textContent).toContain("응답함(신원은 페어링할 때 확인)");
  expect(document.querySelector('[data-discovered="192.168.1.30"]')!.textContent).toContain(
    "응답 없음",
  );
  await click(picked);
  expect(field("주소").value).toBe("mini.tail1234.ts.net");
  // 이미 있는 이름(mini)은 고를 수 없다 — 다른 이름을 준다.
  expect(button("페어링")!.disabled).toBe(true);
  await type(field("호스트 이름"), "mini-direct");
  await type(field("코드"), "135 79");
  expect(button("페어링")!.disabled).toBe(true);
  // 틀린 코드면 Host 의 거절을 보인다(코드는 글에 없다).
  await type(field("코드"), "135 791");
  await click(button("페어링")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-direct] [role=alert]")).not.toBeNull(),
  );
  expect(
    document.querySelector("[data-testid=remote-direct] [role=alert]")!.textContent,
  ).not.toContain("135791");
  await type(field("코드"), "246 810");
  await click(button("페어링")!);
  await vi.waitFor(() => expect(pairs()).toHaveLength(2));
  expect(pairs()[1]).toEqual({
    address: "mini.tail1234.ts.net",
    port: null,
    code: "246810",
    nickname: "mini-direct",
  });
  await vi.waitFor(() =>
    expect(
      document.querySelector("[data-testid=remote-direct] [role=status]")!.textContent,
    ).toContain("‘mini-direct’ 호스트를 추가했습니다"),
  );
  // 코드는 칸에서 지운다.
  expect(field("코드").value).toBe("");
});

it("says whether the link stands directly or over ssh", async () => {
  host.hosts = [{ ...mini(), via: "direct" }];
  host.relays = relaysOf([]);
  await connectMini();
  const via = document.querySelector("[data-testid=remote-via]")!;
  expect(via.getAttribute("data-via")).toBe("direct");
  expect(via.textContent).toBe("직접 연결(QUIC)");
});

it("makes the relay resident only when the person ticks it, and really turns it off", async () => {
  host.relays = relaysOf([]);
  await connectMini();
  const box = await vi.waitFor(() => {
    const el = document.querySelector<HTMLInputElement>("[data-testid=remote-resident] input");
    expect(el).not.toBeNull();
    return el!;
  });
  expect(box.checked).toBe(false);
  expect(host.calls.some((c) => c.method === "remote.resident")).toBe(false);
  await click(box);
  await vi.waitFor(() => expect(host.resident).toBe(true));
  expect(host.calls.find((c) => c.method === "remote.resident")?.params).toEqual({
    name: "mini",
    machine: "SHA256:abc",
    on: true,
  });
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLInputElement>("[data-testid=remote-resident] input")!.checked,
    ).toBe(true),
  );
  // 상주가 켜지면 판 올림 · Linux linger 안내(M7-30 · A14 · V1-08).
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-resident-hint]")!.textContent).toContain(
      "loginctl enable-linger",
    ),
  );
  // 판을 올려도 상주는 새 판이 잇는다 — 껐다 켜라는 안내는 없다(V1-08 — 판 독립 진입점). 두 언어 모두.
  const hint = document.querySelector("[data-testid=remote-resident-hint]")!.textContent!;
  expect(hint).not.toContain("껐다가 다시 켜세요");
  const enHint = welcomeStrings(bundledTranslator("en")).remote.residentHint;
  expect(enHint).toContain("loginctl enable-linger");
  expect(enHint).not.toContain("turn it off and on");
  await click(document.querySelector("[data-testid=remote-resident] input")!);
  await vi.waitFor(() => expect(host.resident).toBe(false));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-resident-hint]")).toBeNull(),
  );
});

it("has no resident box for a direct-only host", async () => {
  host.hosts = [{ ...mini(), ssh: false }];
  host.relays = relaysOf([]);
  await connectMini();
  expect(document.querySelector("[data-testid=remote-resident]")).toBeNull();
});

it("warns in the device section when the relay listens on every interface", async () => {
  host.devices = [device({ you: true })];
  host.listen = { port: 7420, interfaces: ["all"], wide: true, addresses: ["203.0.113.7:7420"] };
  await openDevices();
  expect(document.querySelector("[data-testid=relay-listen-wide]")!.textContent).toContain(
    "공인 주소를 포함한 모든 네트워크",
  );
  expect(document.querySelector("[data-testid=relay-listen]")!.textContent).toContain(
    "203.0.113.7:7420",
  );
});

// 18-m7-plan M7-29 · m7-18-review R5: 이 창이 쓰지 않아도(스트림 없음) 에이전트 세션이 링크를 쥐면 그 까닭이 보인다. 세션이 놓으면
// (`remote.status` 뒤 다시 읽은 목록의 수 0) 사라진다.
it("says when agent sessions hold the host's link though no window uses it", async () => {
  host.hosts = [{ ...mini({ state: "connected", machine: "SHA256:mini" }), agentSessions: 2 }];
  await openRemoteTab();
  const badge = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-testid=remote-agents]");
    expect(el).not.toBeNull();
    return el!;
  });
  expect(badge.textContent).toBe("에이전트 세션 2개 사용 중");
  expect(badge.title).toContain("창을 모두 닫아도");
  expect(host.connects.size).toBe(0);
});

it("shows no agent mark when no agent session holds the link", async () => {
  host.hosts = [{ ...mini({ state: "connected", machine: "SHA256:mini" }), agentSessions: 0 }];
  await openRemoteTab();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=remote-status]")).not.toBeNull(),
  );
  expect(document.querySelector("[data-testid=remote-agents]")).toBeNull();
});

// V1 실기 1회차 O-7: 다른 창(프로젝트 창)이 붙여 둔 링크도 「연결됨」 이면 [끊기] · [기기] · 상주 칸이 있다 — 이 창이 [연결] 을 누른
// 적이 없어도. [연결] 은 보이지 않고, [끊기] 는 이 창이 링크를 쥐지 않고 그대로 끊는다.
it("offers Disconnect, the devices and the resident box for a link another window connected", async () => {
  host.hosts = [
    {
      ...mini({ state: "connected", machine: "SHA256:abc" }),
      machine: "SHA256:abc",
      otherWindows: 1,
    },
  ];
  host.relays = relaysOf([]);
  await openRemoteTab();
  await vi.waitFor(() => expect(button("연결 해제")).toBeDefined());
  expect(button("연결")).toBeUndefined();
  expect(button("기기")).toBeDefined();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("로그인할 때 Relay 자동 실행"),
  );
  await click(button("연결 해제")!);
  await confirmDisconnect();
  await vi.waitFor(() => expect(disconnects()).toHaveLength(1));
  expect(host.connects.size).toBe(0);
});

const disconnects = () => host.calls.filter((c) => c.method === "remote.disconnect");
const asking = () => document.querySelector<HTMLElement>("[data-testid=remote-disconnect-ask]");
async function confirmDisconnect() {
  const ask = await vi.waitFor(() => {
    expect(asking()).not.toBeNull();
    return asking()!;
  });
  await click([...ask.querySelectorAll("button")].find((b) => b.textContent === "연결 해제")!);
}

// 후속 A 판정(끊기 전 묻기): 다른 창이나 에이전트 세션이 그 링크를 쓰면 [끊기] 가 먼저 그 수를 묻는다. [취소] 면 끊지 않는다.
it("asks before it disconnects a link other windows and agent sessions use", async () => {
  host.hosts = [
    {
      ...mini({ state: "connected", machine: "SHA256:abc" }),
      machine: "SHA256:abc",
      otherWindows: 2,
      agentSessions: 1,
    },
  ];
  await openRemoteTab();
  await click((await vi.waitFor(() => button("연결 해제")!))!);
  const ask = await vi.waitFor(() => {
    expect(asking()).not.toBeNull();
    return asking()!;
  });
  expect(ask.textContent).toContain(
    "다른 프로젝트 탭 2개 · 에이전트 1개에서 이 연결을 사용 중입니다",
  );
  expect(disconnects()).toHaveLength(0);
  await click([...ask.querySelectorAll("button")].find((b) => b.textContent === "취소")!);
  expect(asking()).toBeNull();
  expect(disconnects()).toHaveLength(0);
  await click(button("연결 해제")!);
  await confirmDisconnect();
  await vi.waitFor(() => expect(disconnects()).toHaveLength(1));
});

it("names only agent sessions when no other window uses the link", async () => {
  host.hosts = [
    { ...mini({ state: "connected", machine: "SHA256:abc" }), otherWindows: 0, agentSessions: 1 },
  ];
  await openRemoteTab();
  await click((await vi.waitFor(() => button("연결 해제")!))!);
  const ask = await vi.waitFor(() => {
    expect(asking()).not.toBeNull();
    return asking()!;
  });
  expect(ask.textContent).toContain("에이전트 1개에서 이 연결을 사용 중입니다");
  expect(ask.textContent).not.toContain("다른 프로젝트 탭");
});

// 이 웰컴 창만 쓰는 링크는 묻지 않고 끊는다 — 자기 쓰기는 「다른 창」 에 넣지 않는다.
it("disconnects at once when only this window uses the link", async () => {
  await openRemoteTab();
  await click(button("연결")!);
  await vi.waitFor(() => expect(host.connects.size).toBe(1));
  // Host 는 부른 창(이 웰컴 창)을 「다른 창」 에서 뺀다.
  host.hosts = [{ ...mini({ state: "connected", machine: "SHA256:abc" }), otherWindows: 0 }];
  await push({ state: "connected", machine: "SHA256:abc" });
  await click(button("연결 해제")!);
  await vi.waitFor(() => expect(disconnects()).toHaveLength(1));
  expect(asking()).toBeNull();
});

// 쓰는 수를 읽지 못하면 묻는 쪽으로 기운다.
it("asks before it disconnects when it could not read who uses the link", async () => {
  host.hosts = [{ ...mini({ state: "connected", machine: "SHA256:abc" }), otherWindows: 0 }];
  await openRemoteTab();
  await vi.waitFor(() => expect(button("연결 해제")).toBeDefined());
  host.listFails = true;
  await click(button("연결 해제")!);
  const ask = await vi.waitFor(() => {
    expect(asking()).not.toBeNull();
    return asking()!;
  });
  expect(ask.textContent).toContain("사용 중일 수 있습니다");
  expect(disconnects()).toHaveLength(0);
});

// 리뷰 P-5(10-ui 332): 다른 창이 쥔 링크가 다시 붙는 중이어도 [끊기] 가 있고 [연결] 은 없다.
it("offers Disconnect for a link another window holds while it reconnects", async () => {
  host.hosts = [
    {
      ...mini({
        state: "reconnecting",
        attempt: 2,
        retryInMs: 2000,
        error: { stage: "ssh", kind: "link", message: "the link dropped" },
      }),
      otherWindows: 1,
    },
  ];
  await openRemoteTab();
  await vi.waitFor(() => expect(button("연결 해제")).toBeDefined());
  expect(button("연결")).toBeUndefined();
  expect(document.body.textContent).toContain("원격의 실행과 터미널은 2분 동안 유지됩니다");
});

const W = welcomeStrings(bundledTranslator("ko")).access;
const accessDialog = () => document.querySelector<HTMLElement>("[data-testid=remote-access]");
const inDialog = (text: string) =>
  [...accessDialog()!.querySelectorAll("button")].find((b) => b.textContent === text)!;
const toggle = (label: string) =>
  accessDialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const approval = (value: string) =>
  accessDialog()!.querySelector<HTMLInputElement>(`input[type=radio][value=${value}]`)!;
const accessMark = () => document.querySelector("[data-testid=remote-access-mark]")?.textContent;
const saved = () =>
  host.calls.filter((c) => c.method === "remote.hosts.setAccess").map((c) => c.params);

async function openAccess(access?: RemoteAccess) {
  host.hosts = [{ ...mini(), source: "settings", access }];
  await openRemoteTab();
  await click(button(W.open)!);
}

it("opens a host to agents only through the dialog, starting closed", async () => {
  await openAccess();
  expect([toggle(W.production).checked, toggle(W.agent).checked]).toEqual([false, false]);
  expect(accessDialog()!.querySelector("input[type=radio]")).toBeNull();
  await click(toggle(W.agent));
  expect(approval("ask").checked).toBe(true);
  expect(accessDialog()!.querySelector("[data-testid=remote-access-warning]")).toBeNull();
  await click(approval("never"));
  expect(
    accessDialog()!.querySelector("[data-testid=remote-access-warning]")!.textContent,
  ).toContain(W.neverWarning);
  // 저장하기 전에는 아무것도 바뀌지 않았다.
  expect([saved(), accessMark()]).toEqual([[], undefined]);
  await click(inDialog(W.save));
  expect(saved()).toEqual([
    { name: "mini", access: { production: false, agent: true, agentApproval: "never" } },
  ]);
  expect(accessDialog()).toBeNull();
  expect(accessMark()).toBe(W.markAgent(W.never));
});

it("takes the times the settings file takes", () => {
  for (const text of ["5s", "90s", "5m", "1h", "60m"]) expect(isConnectLimit(text)).toBe(true);
  for (const text of ["", "4s", "61m", "2h", "500ms", "5 m", "-5s", "5M", "60"])
    expect(isConnectLimit(text)).toBe(false);
});

it("a production mark that was not saved does not look saved", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await openAccess({ production: false, agent: true, agentApproval: "session" });
  host.accessFails = "settings.toml is read-only";
  await click(toggle(W.production));
  expect(toggle(W.production).checked).toBe(true);
  await click(inDialog(W.save));
  expect(
    accessDialog()!.querySelector("[data-testid=remote-access-failure]")!.textContent,
  ).toContain(W.saveFailed("settings.toml is read-only"));
  expect([toggle(W.production).checked, toggle(W.agent).checked]).toEqual([false, true]);
  expect(accessMark()).toBe(W.markAgent(W.session));
});

it("closing a host that was not saved does not look closed", async () => {
  await openAccess({ production: false, agent: true, agentApproval: "never" });
  host.accessFails = "disk full";
  await click(toggle(W.agent));
  await click(inDialog(W.save));
  expect(toggle(W.agent).checked).toBe(true);
  expect(approval("never").checked).toBe(true);
  expect(accessMark()).toBe(W.markAgent(W.never));
  await click(inDialog(W.cancel));
  expect(accessMark()).toBe(W.markAgent(W.never));
});

it("a production host locks the agent switch, and ~/.ssh/config hosts have no access to change", async () => {
  await openAccess({ production: true, agent: true, agentApproval: "never" });
  expect(accessMark()).toBe(W.markProduction);
  expect([toggle(W.agent).checked, toggle(W.agent).disabled]).toEqual([false, true]);
  expect(accessDialog()!.querySelector("[data-testid=remote-access-warning]")).toBeNull();
  act(() => root!.unmount());
  document.body.innerHTML = "";
  host.hosts = [mini()];
  await openRemoteTab();
  expect(button(W.open)).toBeUndefined();
});
