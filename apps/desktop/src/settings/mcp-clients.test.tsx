// @vitest-environment happy-dom
// 설정 > MCP 의 「자동 등록」(19-v1-plan V1-23): 감지한 클라이언트마다 항목 상태를 보이고, 등록 · 해제 · 바꾸기는 `mcp.clients.plan` 의
// 변경(diff · CLI 명령줄)을 보인 뒤 사람이 「승인하고 쓰기」 를 누를 때만 그 `digest` 로 `mcp.clients.apply` 를 부른다. 다른 항목은
// 「바꾸는 변경 보기」 뒤에만 `replace` 계획을 세운다. 가짜 Host 는 판정을 흉내 내지 않는다 — 돌려줄 값을 시험이 정한다(파일 ·
// CLI 쪽은 crates/pw-mcp-clients 의 시험).

import type {
  HostInfo,
  McpClientPlan,
  McpClientTarget,
  McpClientsView,
  McpSettingsView,
  Project,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { mcpStrings } from "../mcp/strings";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { act, endTest, it } from "../test-support/ended-test";
import { commandLine } from "./mcp-clients";
import type { SettingsNative } from "./native";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  views: {} as Record<string, import("@pitwall/rpc-client").McpClientsView>,
  /** 다음 `mcp.clients.plan` 들이 차례로 돌려줄 계획. */
  plans: [] as import("@pitwall/rpc-client").McpClientPlan[],
  /** 다음 `mcp.clients.apply` 를 이 오류로 거절한다. */
  applyError: undefined as { code: number; message: string; data?: unknown } | undefined,
  calls: [] as { method: string; params: unknown }[],
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      let next = 1;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params?: unknown };
        const reply = (result: unknown) => send({ id: m.id, result });
        host.calls.push({ method: m.method, params: m.params });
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
            return reply({
              hostId: "local",
              kind: "local",
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "project.list":
            return reply([{ id: "p1", name: "alpha" }] as Project[]);
          case "mcp.settings.get":
            return reply(settingsView());
          case "mcp.tools.list":
            return reply([]);
          case "mcp.clients.detect": {
            const p = m.params as { projectId: string | null };
            return reply(host.views[p.projectId ?? ""]);
          }
          case "mcp.clients.plan":
            return reply(host.plans.shift());
          case "mcp.clients.apply": {
            if (host.applyError) {
              const error = host.applyError;
              host.applyError = undefined;
              return send({ id: m.id, error });
            }
            return reply(host.views[""]!.targets[0]);
          }
          case "events.subscribe":
            return reply({ subscriptionId: next++ });
          case "events.unsubscribe":
            return reply(null);
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

const C = mcpStrings(bundledTranslator("ko")).settings.clients;
const PROGRAM = "/Applications/Pitwall App.app/Contents/MacOS/pitwall";

function settingsView(): McpSettingsView {
  return {
    file: "/home/me/.config/pitwall/settings.toml",
    preset: "standard",
    autoApprove: ["read"],
    groups: [],
    retentionDays: 90,
    defaultRetentionDays: 90,
    maxRetentionDays: 3650,
    warnings: [],
    project: null,
    http: null,
  };
}

function target(over: Partial<McpClientTarget>): McpClientTarget {
  return {
    client: "claudeCode",
    scope: "global",
    installed: true,
    configPath: "/home/me/.claude.json",
    entry: { kind: "absent" },
    writer: { kind: "file" },
    ...over,
  };
}

function views(): Record<string, McpClientsView> {
  const command = { program: PROGRAM, args: ["mcp"] };
  const global = [
    target({}),
    target({
      client: "codex",
      configPath: "/home/me/.codex/config.toml",
      entry: { kind: "same" },
      writer: { kind: "cli", program: "/usr/local/bin/codex", version: "codex-cli 0.80.0" },
    }),
    target({
      client: "cursor",
      installed: false,
      configPath: "/home/me/.cursor/mcp.json",
      entry: { kind: "different", existing: '{\n  "command": "/old/pitwall"\n}' },
    }),
  ];
  return {
    "": { command, commandProblem: null, targets: global },
    p1: {
      command,
      commandProblem: null,
      targets: [
        ...global,
        target({ scope: "project", configPath: "/work/alpha/.mcp.json" }),
        target({ client: "cursor", scope: "project", configPath: "/work/alpha/.cursor/mcp.json" }),
      ],
    },
  };
}

const filePlan: McpClientPlan = {
  kind: "ready",
  change: {
    kind: "file",
    path: "/home/me/.claude.json",
    via: null,
    diff: '--- /home/me/.claude.json\n+++ /home/me/.claude.json\n@@ -1,2 +1,3 @@\n {\n+  "mcpServers": {}\n }\n',
    created: false,
  },
  committable: false,
  backup: "/home/me/.local/state/pitwall/backup",
  digest: "00000000000000aa",
};

const keymapNative: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
};

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "info").mockImplementation(() => {});
  host.calls = [];
  host.views = views();
  host.plans = [];
  host.applyError = undefined;
  localStorage.clear();
});

afterEach(async () => {
  await endTest();
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const part = () => document.querySelector<HTMLElement>('[data-setting="clients"]')!;
const line = (id: string) => part().querySelector<HTMLElement>(`[data-client="${id}"]`)!;
const button = (scope: HTMLElement, action: string) =>
  scope.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!;
const approval = (id: string) => line(id).querySelector<HTMLElement>("[data-approval]");
const calls = (method: string) =>
  host.calls.filter((c) => c.method === method).map((c) => c.params);

async function mount() {
  const element = document.createElement("div");
  document.body.append(element);
  const store = createThemeStore({
    system: { current: () => "light", subscribe: () => () => {} },
    storage: { read: () => undefined, write: () => {} },
    theme: parseTheme(defaultTheme),
    apply: () => {},
  });
  const native: SettingsNative = { copyText: async () => {} };
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <ThemeStoreProvider store={store}>
        <App kind="settings" native={keymapNative} settingsNative={native} />
      </ThemeStoreProvider>,
    ),
  );
  await vi.waitFor(() => expect(line("claudeCode-global")).toBeTruthy());
  await vi.waitFor(() => expect(part().textContent).toContain(C.title));
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
  await settle();
}

it("shows each client's entry, how it is written and the command it registers", async () => {
  await mount();
  expect(part().querySelector("[data-clients-command]")!.textContent).toBe(C.command(PROGRAM));
  const claude = line("claudeCode-global");
  expect(claude.querySelector("[data-entry]")!.textContent).toBe(C.entry.absent);
  expect(claude.textContent).toContain(C.writerFile);
  expect(button(claude, "register")).toBeTruthy();
  const codex = line("codex-global");
  expect(codex.querySelector("[data-entry]")!.textContent).toBe(C.entry.same);
  expect(codex.textContent).toContain(C.writerCli("codex-cli 0.80.0"));
  expect(button(codex, "unregister")).toBeTruthy();
  expect(button(codex, "register")).toBeNull();
  const cursor = line("cursor-global");
  expect(cursor.querySelector("[data-entry]")!.textContent).toBe(C.entry.different);
  expect(cursor.textContent).toContain(C.notInstalled);
  expect(button(cursor, "replace")).toBeTruthy();
  // 프로젝트를 고르기 전에는 프로젝트 줄이 없고 고르라는 안내가 있다.
  expect(line("claudeCode-project")).toBeNull();
  expect(part().textContent).toContain(C.projectHint);
});

it("writes nothing until the shown change is approved, then applies that digest", async () => {
  await mount();
  host.plans = [filePlan];
  await click(button(line("claudeCode-global"), "register"));
  expect(calls("mcp.clients.plan")).toEqual([
    { client: "claudeCode", scope: "global", projectId: null, action: "register", replace: false },
  ]);
  const shown = approval("claudeCode-global")!;
  expect(shown.querySelector("[data-diff]")!.textContent).toBe(
    filePlan.kind === "ready" && filePlan.change.kind === "file" ? filePlan.change.diff : "",
  );
  expect(shown.textContent).toContain(C.approvalBackup("/home/me/.local/state/pitwall/backup"));
  expect(shown.querySelector("[data-committable]")).toBeNull();
  // 계획을 본 것만으로는 쓰지 않는다.
  expect(calls("mcp.clients.apply")).toEqual([]);

  const detects = calls("mcp.clients.detect").length;
  await click(button(shown, "approve"));
  expect(calls("mcp.clients.apply")).toEqual([
    {
      client: "claudeCode",
      scope: "global",
      projectId: null,
      action: "register",
      replace: false,
      digest: "00000000000000aa",
    },
  ]);
  expect(approval("claudeCode-global")).toBeNull();
  expect(line("claudeCode-global").querySelector("[role=status]")!.textContent).toBe(C.done);
  await vi.waitFor(() => expect(calls("mcp.clients.detect").length).toBeGreaterThan(detects));
});

it("cancelling an approval writes nothing", async () => {
  await mount();
  host.plans = [filePlan];
  await click(button(line("claudeCode-global"), "register"));
  await click(button(approval("claudeCode-global")!, "cancel"));
  expect(approval("claudeCode-global")).toBeNull();
  expect(calls("mcp.clients.apply")).toEqual([]);
});

it("asks before replacing another pitwall entry and plans the replacement only when chosen", async () => {
  await mount();
  host.plans = [
    { kind: "conflict", existing: '{\n  "command": "/old/pitwall"\n}' },
    { ...filePlan, digest: "00000000000000bb" },
  ];
  await click(button(line("cursor-global"), "replace"));
  const asked = approval("cursor-global")!;
  expect(asked.textContent).toContain(C.conflict);
  expect(asked.querySelector("[data-existing]")!.textContent).toContain("/old/pitwall");
  expect(button(asked, "approve")).toBeNull();
  await click(button(asked, "show-replace"));
  expect(calls("mcp.clients.plan")).toEqual([
    { client: "cursor", scope: "global", projectId: null, action: "register", replace: false },
    { client: "cursor", scope: "global", projectId: null, action: "register", replace: true },
  ]);
  await click(button(approval("cursor-global")!, "approve"));
  expect(calls("mcp.clients.apply")).toEqual([
    {
      client: "cursor",
      scope: "global",
      projectId: null,
      action: "register",
      replace: true,
      digest: "00000000000000bb",
    },
  ]);
});

it("shows the cli command lines to run and unregisters through them", async () => {
  await mount();
  host.plans = [
    {
      kind: "ready",
      change: {
        kind: "cli",
        commands: [{ argv: ["/usr/local/bin/codex", "mcp", "remove", "pitwall"], cwd: "/home/me" }],
      },
      committable: false,
      backup: null,
      digest: "00000000000000cc",
    },
  ];
  await click(button(line("codex-global"), "unregister"));
  const shown = approval("codex-global")!;
  expect(shown.textContent).toContain(C.approvalCli);
  expect(shown.querySelector('[data-command="0"] code')!.textContent).toBe(
    "/usr/local/bin/codex mcp remove pitwall",
  );
  expect(shown.textContent).toContain(C.approvalCwd("/home/me"));
  await click(button(shown, "approve"));
  expect(calls("mcp.clients.apply")).toEqual([
    {
      client: "codex",
      scope: "global",
      projectId: null,
      action: "unregister",
      replace: false,
      digest: "00000000000000cc",
    },
  ]);
});

it("project registration says the file may be committed", async () => {
  await mount();
  const picker = document
    .querySelector<HTMLElement>('[data-setting="project"]')!
    .querySelector("select")!;
  await act(async () => {
    picker.selectedIndex = [...picker.options].findIndex((o) => o.value === "p1");
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(line("claudeCode-project")).toBeTruthy());
  expect(line("claudeCode-project").textContent).toContain(C.scope.project);
  host.plans = [
    {
      ...filePlan,
      change: {
        kind: "file",
        path: "/work/alpha/.mcp.json",
        via: null,
        diff: "+{}\n",
        created: true,
      },
      committable: true,
      backup: null,
    },
  ];
  await click(button(line("claudeCode-project"), "register"));
  expect(calls("mcp.clients.plan")).toEqual([
    { client: "claudeCode", scope: "project", projectId: "p1", action: "register", replace: false },
  ]);
  const shown = approval("claudeCode-project")!;
  expect(shown.querySelector("[data-committable]")!.textContent).toBe(C.approvalCommittable);
  expect(shown.textContent).toContain(C.approvalCreated);
});

it("a change that went stale is planned again and shown, not written", async () => {
  await mount();
  host.plans = [filePlan, { ...filePlan, digest: "00000000000000dd" }];
  host.applyError = { code: -32004, message: "changed", data: { reason: "stale" } };
  await click(button(line("claudeCode-global"), "register"));
  await click(button(approval("claudeCode-global")!, "approve"));
  await vi.waitFor(() => expect(approval("claudeCode-global")!.textContent).toContain(C.stale));
  expect(calls("mcp.clients.plan")).toHaveLength(2);
  await click(button(approval("claudeCode-global")!, "approve"));
  expect(calls("mcp.clients.apply").map((p) => (p as { digest: string }).digest)).toEqual([
    "00000000000000aa",
    "00000000000000dd",
  ]);
});

it("quotes only the arguments with spaces when showing a command line", async () => {
  expect(commandLine(["/bin/claude", "mcp", "add", "--", PROGRAM, "mcp"])).toBe(
    `/bin/claude mcp add -- "${PROGRAM}" mcp`,
  );
  // 사람이 읽는 문장은 두 언어가 따로 있다.
  const en = mcpStrings(bundledTranslator("en")).settings.clients;
  expect(en.approve).toBe("Approve and write");
  expect(C.approve).toBe("승인하고 쓰기");
  expect(en.approvalCommittable).not.toBe(C.approvalCommittable);
});

it("a linked project file shows why and offers nothing to do", async () => {
  host.views.p1!.targets[3] = target({
    scope: "project",
    configPath: "/work/alpha/.mcp.json",
    entry: { kind: "linked", link: "/work/alpha/.mcp.json" },
  });
  await mount();
  const picker = document
    .querySelector<HTMLElement>('[data-setting="project"]')!
    .querySelector("select")!;
  await act(async () => {
    picker.selectedIndex = [...picker.options].findIndex((o) => o.value === "p1");
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(line("claudeCode-project")).toBeTruthy());
  const row = line("claudeCode-project");
  expect(row.querySelector("[data-entry]")!.textContent).toBe(
    C.entry.linked("/work/alpha/.mcp.json"),
  );
  expect(row.querySelector("button")).toBeNull();
});

it("a global file reached through a link shows the real path that is written", async () => {
  await mount();
  host.plans = [
    {
      ...filePlan,
      change: {
        kind: "file",
        path: "/home/me/dotfiles/claude.json",
        via: "/home/me/.claude.json",
        diff: "+x\n",
        created: false,
      },
    },
  ];
  await click(button(line("claudeCode-global"), "register"));
  expect(approval("claudeCode-global")!.querySelector("[data-via]")!.textContent).toBe(
    C.approvalVia("/home/me/.claude.json", "/home/me/dotfiles/claude.json"),
  );
  // 계획이 링크로 거절되면 이유만 보이고 승인 단추가 없다.
  await click(button(approval("claudeCode-global")!, "cancel"));
  host.plans = [{ kind: "linked", link: "/home/me/.claude.json" }];
  await click(button(line("claudeCode-global"), "register"));
  expect(approval("claudeCode-global")!.textContent).toContain(
    C.entry.linked("/home/me/.claude.json"),
  );
  expect(button(approval("claudeCode-global")!, "approve")).toBeNull();
  const en = mcpStrings(bundledTranslator("en")).settings.clients;
  expect(en.entry.linked("x")).not.toBe(C.entry.linked("x"));
});

it("a codex project registration says codex reads it only in a trusted project", async () => {
  host.views.p1!.targets.push(
    target({ client: "codex", scope: "project", configPath: "/work/alpha/.codex/config.toml" }),
  );
  await mount();
  const picker = document
    .querySelector<HTMLElement>('[data-setting="project"]')!
    .querySelector("select")!;
  await act(async () => {
    picker.selectedIndex = [...picker.options].findIndex((o) => o.value === "p1");
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(line("codex-project")).toBeTruthy());
  host.plans = [{ ...filePlan, committable: true }];
  await click(button(line("codex-project"), "register"));
  expect(approval("codex-project")!.querySelector("[data-codex-trust]")!.textContent).toBe(
    C.approvalCodexTrust,
  );
  expect(C.approvalCodexTrust).toBe(
    "Codex 는 그 프로젝트를 Codex 에서 신뢰해야 프로젝트 설정을 읽는다.",
  );
  expect(mcpStrings(bundledTranslator("en")).settings.clients.approvalCodexTrust).toBe(
    "Codex reads a project's settings only after you trust that project in Codex.",
  );
  // 다른 클라이언트의 프로젝트 등록에는 없다.
  await click(button(approval("codex-project")!, "cancel"));
  host.plans = [filePlan];
  await click(button(line("claudeCode-project"), "register"));
  expect(approval("claudeCode-project")!.querySelector("[data-codex-trust]")).toBeNull();
});
