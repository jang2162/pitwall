// @vitest-environment happy-dom
// 「에이전트 활동」 의 머신 고르기(18-m7-plan M7-29 — M7-P11). 묶음 창(`?project=p1`)이 이 머신(p1)과 다른 머신 둘을 안다 — `MINI`(멤버
// r1, 링크가 붙어 있다)와 `BOX`(멤버 r2, 링크 없음). 가짜 Host 는 연결 대상마다 따로이고 받은 호출을 머신마다 적는다. 감사 행의 id 가
// 머신마다 같다 — 섞이면 엉뚱한 머신의 행이 보인다. 완료 기준: 머신을 바꾸면 패널의 읽기가 그 머신 연결로만 간다(이 머신 연결의
// `mcp.audit.list` 0), 링크가 없는 머신은 「연결 안 됨」 이고 링크를 열지 않는다.

import type { AuditRow, McpAuditListParams } from "@pitwall/rpc-client";
import { act as reactAct } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { act, endTest, it } from "../test-support/ended-test";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { mcpStrings } from "./strings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.setConfig({ testTimeout: 20_000 });

const MINI = "SHA256:mini/fingerprint";
const BOX = "SHA256:box/fingerprint";

const fake = vi.hoisted(() => ({
  /** 머신 → 받은 호출(메서드 · 인자). */
  calls: new Map<string, { method: string; params: Record<string, unknown> }[]>(),
  /** 머신 → 감사 행. */
  audit: new Map<string, AuditRow[]>(),
  /** 구독(머신 · 보내기 · 번호 · 토픽 · 프로젝트). */
  subs: [] as {
    machine: string;
    send(m: object): void;
    id: number;
    topics: string[];
    projectId: string | undefined;
  }[],
  /** 묶음에서 mini 를 뺐다(그 뒤 `bundle.list` 에 mini 멤버가 없다). */
  miniGone: false,
  /** 머신 → 처음 것 뒤에 더 열린 세션의 클라이언트 이름(호출 없음 — `mcp.activity` 가 오지 않는다). */
  laterSessions: new Map<string, string[]>(),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  const MINI_ID = "SHA256:mini/fingerprint";
  const BOX_ID = "SHA256:box/fingerprint";
  return {
    connectHost: async (target: Record<string, unknown>) => {
      const machine = "member" in target ? (target.member as { host: string }).host : "local";
      const hostScope = "hostId" in target;
      const project =
        "member" in target
          ? (target.member as { project: string }).project
          : "projectId" in target
            ? String(target.projectId)
            : undefined;
      const [client, server] = pair();
      let next = 1;
      let closed = false;
      const send = (m: object) => {
        if (!closed) server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      };
      server.onClose?.(() => (closed = true));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params?: never };
        const params = (m.params ?? {}) as Record<string, unknown>;
        const reply = (result: unknown) => send({ id: m.id, result });
        const fail = (code: number, message: string) =>
          send({ id: m.id, error: { code, message, data: null } });
        fake.calls.get(machine)!.push({ method: m.method, params });
        if (m.method.startsWith("remote.") && !hostScope)
          return fail(-32001, "remote.* takes only a host connection");
        // 감사 · 세션은 그 연결의 프로젝트 것만(멤버 연결은 그 머신 프로젝트의 범위).
        if (m.method.startsWith("mcp.audit") && !hostScope && params.projectId !== project)
          return fail(-32001, "another project");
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
          case "host.info":
            return reply({ hostId: machine, kind: "local", version: "0", os: "t", arch: "t" });
          case "task.list":
            return reply([]);
          case "project.get":
          case "project.list": {
            const p = {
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
            };
            return reply(m.method === "project.list" ? [p] : p);
          }
          case "project.resolve":
            return reply(null);
          case "project.trust":
            return reply({ projectId: project, ownerId: project, state: "trusted" });
          case "project.claimTrustPrompt":
            return reply(false);
          case "project.storage":
            return reply({ kind: "ok", path: "/data/state.db" });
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
                  ...(fake.miniGone
                    ? []
                    : [{ machine: MINI_ID, projectId: "r1", lastTarget: null }]),
                  { machine: BOX_ID, projectId: "r2", lastTarget: null },
                ],
              },
            ]);
          case "remote.hosts.list":
            return reply({
              hosts: [
                {
                  name: "mini",
                  host: "mini.lan",
                  user: null,
                  port: null,
                  source: "sshConfig",
                  machine: MINI_ID,
                  status: { state: "connected", machine: MINI_ID },
                  lastLink: null,
                  ssh: true,
                },
                {
                  name: "box",
                  host: "box.lan",
                  user: null,
                  port: null,
                  source: "sshConfig",
                  machine: BOX_ID,
                  status: { state: "disconnected", byUser: false, error: null },
                  lastLink: null,
                  ssh: true,
                },
              ],
              warnings: [],
            });
          case "mcp.sessions":
            return reply([
              {
                id: `s-${machine}`,
                client: `agent-on-${machine === "local" ? "local" : machine.slice(7, 11)}`,
                projectId: project ?? "p1",
                transport: "socket",
                startedAt: 1,
                calls: 1,
              },
              ...(fake.laterSessions.get(machine) ?? []).map((client, i) => ({
                id: `s-${machine}-${i}`,
                client,
                projectId: project ?? "p1",
                transport: "socket",
                startedAt: 2 + i,
                calls: 0,
              })),
            ]);
          case "mcp.tools.list":
            return reply([{ name: "fs_read" }]);
          case "mcp.audit.list": {
            const p = params as unknown as McpAuditListParams;
            const entries = [...(fake.audit.get(machine) ?? [])]
              .filter((r) => r.projectId === p.projectId || r.projectId === null)
              .sort((a, b) => b.id - a.id);
            return reply({ entries, nextCursor: null });
          }
          case "events.subscribe": {
            const id = next++;
            fake.subs.push({
              machine,
              send,
              id,
              topics: (params.topics as string[] | undefined) ?? [],
              projectId: params.projectId as string | undefined,
            });
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
        }
        return fail(-32601, `no ${m.method}`);
      });
      return { transport: client, close: async () => {} };
    },
  };
});

const T = mcpStrings(bundledTranslator("ko")).activity;

function row(id: number, extra: Partial<AuditRow> = {}): AuditRow {
  return {
    id,
    at: Date.UTC(2026, 11, 2, 1, 0, 0) + id * 1000,
    session: "s1",
    client: "claude-code 2.1.0",
    projectId: "p1",
    tool: "fs_read",
    args: `{"path":"src/f${id}.rs"}`,
    outcome: "ok",
    detail: null,
    resultSize: 10,
    durationMs: 12,
    approval: null,
    planHash: null,
    transport: "socket",
    ...extra,
  };
}

const native = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
} satisfies KeymapNative;

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  for (const machine of ["local", MINI, BOX]) fake.calls.set(machine, []);
  fake.subs = [];
  fake.miniGone = false;
  fake.laterSessions = new Map();
  fake.audit = new Map([
    ["local", [row(1, { tool: "git_status" }), row(2, { tool: "fs_read" })]],
    [
      MINI,
      [
        row(1, { projectId: "r1", tool: "run_start", approval: "machine", planHash: "sha256:m" }),
        row(2, { projectId: "r1", tool: "fs_read", client: "relay-agent 1.0" }),
      ],
    ],
    [BOX, [row(1, { projectId: "r2", tool: "db_execute" })]],
  ]);
  activeWorktreeStore.setState({ top: undefined });
  localStorage.clear();
  sessionStorage.clear();
  for (const prop of ["offsetHeight", "clientHeight"] as const)
    vi.spyOn(HTMLElement.prototype, prop, "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "table" ? 400 : 0;
    });
});

afterEach(async () => {
  await endTest();
  await reactAct(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function openPanel() {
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
      <ThemeStoreProvider store={store}>
        <App kind="project" native={native} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
  const item = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-testid=status-mcp]");
    expect(el).not.toBeNull();
    return el!;
  });
  await act(async () => item.click());
  await settle();
  await vi.waitFor(() => expect(panel()).not.toBeNull());
  await settle();
}

const panel = () => document.querySelector<HTMLElement>('[data-tool-window="agent"]');
const picker = () => panel()!.querySelector<HTMLSelectElement>("[data-testid=mcp-machine]");
const tools = () =>
  [...panel()!.querySelectorAll<HTMLElement>("[data-mcp-row]")].map(
    (r) => r.querySelector("[data-mcp-cell=tool]")?.textContent ?? r.textContent,
  );
const calls = (machine: string, method: string) =>
  fake.calls.get(machine)!.filter((c) => c.method === method);

async function pick(machine: string) {
  const select = picker()!;
  await act(async () => {
    select.value = machine;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

it("reads the picked machine's audit over that machine's connection only", async () => {
  await openPanel();
  await vi.waitFor(() => expect(panel()!.querySelectorAll("[data-mcp-row]").length).toBe(2));
  expect(tools().join(" ")).toContain("git_status");
  // 이 Desktop · 링크가 붙은 mini · 링크 없는 box — 이름은 Desktop 의 별명이다.
  const options = [...picker()!.options].map((o) => [o.value, o.textContent]);
  expect(options.map(([v]) => v)).toEqual(["local", MINI, BOX]);
  expect(options.slice(1).map(([, t]) => t)).toEqual(["mini", "box"]);
  expect(calls(MINI, "mcp.audit.list")).toHaveLength(0);

  const localBefore = fake.calls.get("local")!.length;
  await pick(MINI);
  await vi.waitFor(() => expect(tools().join(" ")).toContain("run_start"));
  expect(tools().join(" ")).not.toContain("git_status");
  expect(calls(MINI, "mcp.audit.list").at(-1)!.params).toMatchObject({ projectId: "r1" });
  // 그 머신의 행: 승인 방식 `machine` 은 「머신 허용」 으로 보인다.
  const machineRow = [...panel()!.querySelectorAll<HTMLElement>("[data-mcp-row]")].find((r) =>
    r.textContent!.includes("run_start"),
  )!;
  expect(machineRow.textContent).toContain(T.approval.machine);
  // 고른 뒤 패널의 읽기(감사 · 세션 · 툴)는 이 머신 연결로 가지 않는다.
  const localAfter = fake.calls
    .get("local")!
    .slice(localBefore)
    .map((c) => c.method)
    .filter((m) => m.startsWith("mcp."));
  expect(localAfter).toEqual([]);
  expect(calls(MINI, "mcp.sessions").length).toBeGreaterThan(0);
  // 새 행은 그 머신 연결의 구독으로 온다.
  // 마지막 것 — StrictMode 가 먼저 연 구독은 정리됐다.
  const sub = fake.subs
    .filter((s) => s.machine === MINI && s.projectId === "r1" && s.topics.includes("mcp.activity"))
    .at(-1);
  expect(sub).toBeDefined();
  fake.audit.get(MINI)!.push(row(3, { projectId: "r1", tool: "checkout_send" }));
  await act(async () =>
    sub!.send({
      method: "events.event",
      params: {
        subscriptionId: sub!.id,
        topic: "mcp.activity",
        payload: { id: 3, projectId: "r1" },
      },
    }),
  );
  await settle();
  await vi.waitFor(() => expect(tools().join(" ")).toContain("checkout_send"));
  expect(calls("local", "mcp.audit.list").length).toBe(
    fake.calls
      .get("local")!
      .slice(0, localBefore)
      .filter((c) => c.method === "mcp.audit.list").length,
  );
});

// V1-13(18 「M8 이월」 G11): 다른 머신을 고른 패널은 그 머신 연결로 `mcp.sessionsChanged`(Host 범위, owner 만의 토픽)를 구독한다 — 호출
// 없이 열린 새 세션(`mcp.activity` 가 오지 않는다)이 곧 「연결된 에이전트」 에 보인다.
it("shows a new session on the picked machine at once, before it makes any call", async () => {
  await openPanel();
  await pick(MINI);
  const sessions = () =>
    [...panel()!.querySelectorAll<HTMLElement>("[data-testid=mcp-session]")].map(
      (e) => e.textContent ?? "",
    );
  await vi.waitFor(() => expect(sessions().join(" ")).toContain("agent-on-mini"));
  const sub = await vi.waitFor(() => {
    const found = fake.subs
      .filter((s) => s.machine === MINI && s.topics.includes("mcp.sessionsChanged"))
      .at(-1);
    expect(found).toBeDefined();
    return found!;
  });
  // Host 범위 — 프로젝트를 싣지 않는다.
  expect(sub.projectId).toBeUndefined();
  fake.laterSessions.set(MINI, ["codex 0.9"]);
  await act(async () =>
    sub.send({
      method: "events.event",
      params: { subscriptionId: sub.id, topic: "mcp.sessionsChanged", payload: { count: 2 } },
    }),
  );
  await settle();
  await vi.waitFor(() => expect(sessions().join(" ")).toContain("codex 0.9"));
});

it("shows Not connected for a machine without a link and does not open one", async () => {
  await openPanel();
  await vi.waitFor(() => expect(picker()).not.toBeNull());
  const localAudit = calls("local", "mcp.audit.list").length;
  await pick(BOX);
  await vi.waitFor(() =>
    expect(panel()!.querySelector("[data-testid=mcp-machine-offline]")?.textContent).toBe(
      T.machineOffline,
    ),
  );
  expect(panel()!.querySelector("[data-testid=mcp-call-log]")).toBeNull();
  expect(fake.calls.get(BOX)).toEqual([]);
  expect(calls("local", "remote.connect")).toEqual([]);
  expect(calls("local", "mcp.audit.list")).toHaveLength(localAudit);

  // 다시 이 Desktop 을 고르면 이 머신 연결로 읽는다.
  await pick("local");
  await vi.waitFor(() => expect(tools().join(" ")).toContain("git_status"));
  expect(calls("local", "mcp.audit.list").length).toBeGreaterThan(localAudit);
});

// 리뷰 R2: 고른 머신의 링크(멤버 연결)는 남았는데 그 머신이 묶음에서 빠져 프로젝트 id 가 없으면 빈 패널이 아니라 「연결 안 됨」 이다 —
// 프로젝트 id 없이 그 연결로 읽지 않는다.
it("shows Not connected when the picked machine keeps its link but leaves the bundle", async () => {
  await openPanel();
  await vi.waitFor(() => expect(picker()).not.toBeNull());
  await pick(MINI);
  await vi.waitFor(() => expect(tools().join(" ")).toContain("run_start"));
  const miniAudit = calls(MINI, "mcp.audit.list").length;
  fake.miniGone = true;
  // 묶음이 바뀌었다 — 창의 Host 범위 구독에 `project.changed` 를 보내 `bundle.list` 를 다시 읽게 한다.
  await act(async () => {
    for (const sub of fake.subs.filter(
      (s) =>
        s.machine === "local" && s.projectId === undefined && s.topics.includes("project.changed"),
    ))
      sub.send({
        method: "events.event",
        params: { subscriptionId: sub.id, topic: "project.changed", payload: { kind: "bundle" } },
      });
  });
  await settle();
  await vi.waitFor(() =>
    expect(panel()!.querySelector("[data-testid=mcp-machine-offline]")?.textContent).toBe(
      T.machineOffline,
    ),
  );
  expect(panel()!.querySelector("[data-testid=mcp-call-log]")).toBeNull();
  expect(calls(MINI, "mcp.audit.list")).toHaveLength(miniAudit);
});
