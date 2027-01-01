// @vitest-environment happy-dom
// 설정 창(19-v1-plan V1-21): 왼쪽 메뉴와 검색, 키마다 레이어 표시와 「기본값으로」, 프로젝트별 설정의 공유 · 개인 레이어 고르기. 가짜 Host 는 `config.keys` · `config.values` · `config.set` 을 받아 부른 것을 적는다 — 판정(표 · 연결)은 Host 의
// 일이라 crates/pw-core/src/config/{set,values}_tests.rs 가 본다. 여기서는 화면이 그 키 하나 · 고른 레이어로 부르는지를 본다.

import type {
  ConfigValues,
  HostInfo,
  JsonValue,
  Project,
  SettingKeyInfo,
} from "@pitwall/rpc-client";
import { readFileSync } from "node:fs";

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { mcpStrings } from "../mcp/strings";
import { runStrings } from "../run/strings";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { act, endTest, it } from "../test-support/ended-test";
import { LONG_VALUE } from "./key-table";
import type { SettingsNative } from "./native";
import { askSettings, takeSettingsAsk } from "./ask";
import { settingEntries } from "./entries";
import type { PaneId } from "./panes";
import { settingsStrings } from "./strings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  keys: [] as import("@pitwall/rpc-client").SettingKeyInfo[],
  /** `layers` 를 빼면 `entries` 를 레이어마다 나눠 싣는다(이긴 값 밑에 깔린 값이 없는 꼴). */
  values: {} as Record<
    string,
    Omit<import("@pitwall/rpc-client").ConfigValues, "layers"> &
      Partial<Pick<import("@pitwall/rpc-client").ConfigValues, "layers">>
  >,
  projects: [] as import("@pitwall/rpc-client").Project[],
  /** 다음 `config.set` 에 돌려줄 오류(없으면 성공). */
  refuse: null as null | { code: number; message: string; data: unknown },
  calls: [] as { method: string; params: unknown }[],
  /** `config.get` 의 settings.toml. */
  settings: undefined as undefined | Record<string, unknown>,
  /** Host 의 전역 설정이 다시 읽혔다. */
  configChanged: () => {},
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
      const subscribed: { id: number; topics: string[] }[] = [];
      host.configChanged = () => {
        for (const { id, topics } of subscribed)
          if (topics.includes("config.changed"))
            send({
              method: "events.event",
              params: { subscriptionId: id, projectId: null, topic: "config.changed", payload: {} },
            });
      };
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params?: unknown };
        const reply = (result: unknown) => send({ id: m.id, result });
        host.calls.push({ method: m.method, params: m.params });
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({
              snapshot: {
                files: host.settings ? [{ id: "settings", value: host.settings }] : [],
                notices: [],
              },
              error: null,
            });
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
            return reply(host.projects);
          case "config.keys":
            return reply(host.keys);
          case "config.values": {
            const p = m.params as { projectId?: string | null };
            const v = host.values[p.projectId ?? ""]!;
            const order = ["builtin", "global", "shared", "personal"] as const;
            const layers =
              v.layers ??
              order.map((layer) => ({
                layer,
                entries: v.entries.filter((e) => e.layer === layer),
              }));
            return reply({ ...v, layers });
          }
          case "config.set": {
            if (host.refuse) {
              const error = host.refuse;
              host.refuse = null;
              return send({ id: m.id, error });
            }
            return reply({ path: "/x", changed: true });
          }
          case "events.subscribe":
            subscribed.push({ id: next, topics: (m.params as { topics: string[] }).topics });
            return reply({ subscriptionId: next++ });
          case "events.unsubscribe":
            return reply(null);
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

const ALL = settingsStrings(bundledTranslator("ko"));
const T = ALL.keys;

function key(
  name: string,
  type: SettingKeyInfo["type"],
  scope: SettingKeyInfo["scope"],
  extra: Partial<SettingKeyInfo> = {},
): SettingKeyInfo {
  return {
    key: name,
    type,
    default: null,
    scope,
    layers: "any",
    description: { ko: `${name} 설명`, en: `${name} description` },
    secret: false,
    agentWritable: true,
    remoteWritable: false,
    sync: "synced",
    ...extra,
  };
}

function entry(k: string, value: JsonValue, layer: ConfigValues["entries"][number]["layer"]) {
  return { key: k, value, layer, redacted: false };
}

const PROJECT: Project = {
  id: "p1",
  name: "alpha",
  host: "local",
  roots: ["/work/alpha"],
  favorite: false,
  tags: [],
  configMode: "repository",
  slug: "alpha",
  createdAt: 0,
  openedAt: null,
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "info").mockImplementation(() => {});
  host.calls = [];
  host.refuse = null;
  host.projects = [PROJECT];
  host.keys = [
    key("db.grid_max_rows", { kind: "int", min: 1, max: 1_000_000 }, "global", {
      default: 100_000,
    }),
    key("editor.font_family", { kind: "text" }, "global"),
    key("editor.font_size", { kind: "int", min: 6, max: 72 }, "global", { default: 13 }),
    key("run.history.enabled", { kind: "bool" }, "global", { default: true }),
    key("run.history.logs", { kind: "bool" }, "global", { default: true }),
    key("lsp.*.enabled", { kind: "bool" }, "both"),
    key("open_with.default", { kind: "text" }, "both"),
    key("sample.api_token", { kind: "text" }, "both", { secret: true, agentWritable: false }),
  ];
  host.values = {
    "": {
      projectId: null,
      entries: [
        entry("editor.font_size", 14, "global"),
        { key: "sample.api_token", value: null, layer: "global", redacted: true },
      ],
      files: [],
      targets: [{ scope: "global", path: "/cfg/settings.toml", exists: true, link: false }],
    },
    p1: {
      projectId: "p1",
      entries: [
        entry("lsp.rust.enabled", true, "shared"),
        entry("open_with.default", "zed", "global"),
      ],
      files: [],
      targets: [
        { scope: "global", path: "/cfg/settings.toml", exists: true, link: false },
        { scope: "shared", path: "/work/alpha/.pitwall/project.toml", exists: true, link: false },
        {
          scope: "personal",
          path: "/work/alpha/.pitwall/project.local.toml",
          exists: false,
          link: false,
        },
      ],
    },
  };
  localStorage.clear();
  host.settings = undefined;
});

afterEach(async () => {
  await endTest();
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const keymapNative: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
};

let root: Root | undefined;
let opened: unknown[] = [];

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const project = () => document.querySelector<HTMLElement>("[data-settings-keys=project]");
const pane = (id: PaneId) => document.querySelector<HTMLElement>(`[data-settings-pane="${id}"]`)!;
const nav = (id: PaneId) => document.querySelector<HTMLElement>(`[data-settings-nav="${id}"]`);
/** 화면에 보이는가 — 고르지 않은 묶음과 검색에 맞지 않는 줄은 그려져 있어도 보이지 않는다. */
const visible = (el: Element | null) =>
  el !== null && el.closest("[hidden], [data-missed]") === null;
const visiblePanes = () =>
  [...document.querySelectorAll<HTMLElement>("[data-settings-pane]")]
    .filter(visible)
    .map((p) => p.dataset.settingsPane);
/** 「기본값으로」. 이 자리에 적힌 값일 때만 있다. */
const reset = (of: HTMLElement) => of.querySelector<HTMLElement>(`button[aria-label="${T.reset}"]`);
const row = (k: string) => document.querySelector<HTMLElement>(`[data-setting-key='${k}']`);
/** 「프로젝트별 설정」 의 줄. 같은 키가 전역 묶음에도 그려져 있다. */
const own = (k: string) =>
  project()?.querySelector<HTMLElement>(`[data-setting-key='${k}']`) ?? null;
const sets = () => host.calls.filter((c) => c.method === "config.set").map((c) => c.params);

async function mount(more: Partial<SettingsNative> = {}) {
  opened = [];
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
        <App
          kind="settings"
          native={keymapNative}
          settingsNative={{
            copyText: async () => {},
            openFile: async (path) => {
              opened.push(path);
            },
            openSettingsFile: async (target) => {
              opened.push(target);
            },
            ...more,
          }}
        />
      </ThemeStoreProvider>,
    ),
  );
  await vi.waitFor(() => expect(row("editor.font_size")).toBeTruthy());
  // UI 언어(ko)는 `i18n.get` 응답이 따로 들여온다 — 표가 먼저 그려지면 그 사이는 기본 언어(en)다. 시험이 그 사이에 글을 읽지 않게
  // 언어가 바뀐 것까지 기다린다(Windows CI 가 en 을 읽었다, run 47308333863).
  await vi.waitFor(() => expect(nav("look")?.textContent).toBe(ALL.panes.look));
}

function setValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
}

async function type(k: string, text: string) {
  const input = row(k)!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    setValue(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

async function find(text: string) {
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    setValue(search, text);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

async function openProject() {
  await click(nav("project")!);
  const select = project()!.querySelector("select")!;
  await act(async () => {
    setValue(select, "p1");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(own("lsp.rust.enabled")).toBeTruthy());
}

it("writes only the editor key that changed, to the global settings", async () => {
  await mount();
  const font = row("editor.font_size")!;
  expect(font.querySelector("input")!.value).toBe("14");
  expect(font.querySelector("[data-layer]")!.textContent).toBe(T.layer.global);
  expect(row("editor.font_family")!.querySelector("[data-layer]")).toBeNull();
  await type("editor.font_size", "16");
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "editor.font_size", value: 16 },
  ]);
  // 「기본값으로」 는 그 키를 지운다(`null`) — 전역에 적힌 값일 때만 보인다.
  expect(reset(row("editor.font_family")!)).toBeNull();
  await click(reset(font)!);
  expect(sets()[1]).toEqual({
    scope: "global",
    projectId: null,
    key: "editor.font_size",
    value: null,
  });
});

it("leaves the keys of the feature sections to those sections", async () => {
  await mount();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-settings-file] button")?.getAttribute("title")).toBe(
      "/cfg/settings.toml",
    ),
  );
  expect(row("db.grid_max_rows")).toBeNull();
  // 기록의 두 설정은 「실행」 에 한 번씩만 있다.
  for (const k of ["run.history.enabled", "run.history.logs"]) {
    expect(document.querySelectorAll(`[data-setting-key="${k}"]`)).toHaveLength(1);
    expect(pane("run").contains(row(k))).toBe(true);
  }
});

it("changes the interface size at once and remembers it for the next window", async () => {
  host.settings = { ui: { density: "compact" } };
  await mount();
  const size = () => document.documentElement.dataset.density;
  await vi.waitFor(() => expect(size()).toBe("compact"));
  // 표에는 없다 — 외관 절이 맡는다.
  expect(row("ui.density")).toBeNull();
  const label = settingsStrings(bundledTranslator("ko")).appearance.size;
  const select = [...document.querySelectorAll("select")].find((s) =>
    [...s.labels].some((l) => l.textContent?.includes(label)),
  )!;
  expect(select.value).toBe("compact");
  await act(async () => {
    setValue(select, "default");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "ui.density", value: "default" },
  ]);
  host.settings = { ui: { density: "default" } };
  await act(async () => host.configChanged());
  await vi.waitFor(() => expect(size()).toBe("default"));
  expect(localStorage.getItem("pitwall.density")).toBe("default");
  // 더 새 버전이 적은 모르는 값은 기본 크기다.
  host.settings = { ui: { density: "cosy" } };
  await act(async () => host.configChanged());
  await settle();
  expect(size()).toBe("default");
});

it("turns the run history off, and its logs with it", async () => {
  await mount();
  const toggle = (k: string) => row(k)!.querySelector<HTMLInputElement>("input[role=switch]")!;
  await vi.waitFor(() => expect(toggle("run.history.enabled").checked).toBe(true));
  expect(toggle("run.history.logs").checked).toBe(true);
  // 저장하면 Host 가 새 값을 준다.
  host.values[""]!.entries.push(entry("run.history.enabled", false, "global"));
  await click(toggle("run.history.enabled"));
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "run.history.enabled", value: false },
  ]);
  await vi.waitFor(() => expect(toggle("run.history.enabled").checked).toBe(false));
  expect(toggle("run.history.logs").checked).toBe(false);
  await click(toggle("run.history.logs"));
  expect(sets()).toHaveLength(1);
});

it("says why the run history could not be turned off, and stays on", async () => {
  await mount();
  const toggle = () => row("run.history.enabled")!.querySelector<HTMLInputElement>("input")!;
  await vi.waitFor(() => expect(toggle().getAttribute("aria-disabled")).not.toBe("true"));
  host.refuse = { code: -32001, message: "denied", data: null };
  await click(toggle());
  expect(row("run.history.enabled")!.querySelector("[role=alert]")).not.toBeNull();
  expect(toggle().checked).toBe(true);
});

// V1 실기 2회차 O-9: 다른 묶음에 다녀오면 고른 프로젝트가 풀렸다.
it("keeps the picked project and layer across a trip to another group", async () => {
  await mount();
  await openProject();
  await click(project()!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  await click(nav("look")!);
  expect(project()).toBeNull();
  await click(nav("project")!);
  expect(project()!.querySelector("select")!.value).toBe("p1");
  await vi.waitFor(() => expect(own("lsp.rust.enabled")).toBeTruthy());
  expect(project()!.querySelector<HTMLInputElement>('input[value="personal"]')!.checked).toBe(true);
});

it("shows one group of the menu at a time, and where each setting went", async () => {
  await mount();
  expect(visiblePanes()).toEqual(["look"]);
  expect(nav("look")!.getAttribute("aria-current")).not.toBeNull();
  // 어느 묶음에도 없는 키(더 새 Host 의 것)는 첫 묶음의 「기타 설정」 에 남는다.
  expect(visible(row("sample.api_token"))).toBe(true);
  for (const [id, key] of [
    ["editor", "editor.font_size"],
    ["editor", "open_with.default"],
    ["run", "run.history.enabled"],
  ] as const) {
    await click(nav(id)!);
    expect(visiblePanes()).toEqual([id]);
    expect(visible(row(key)), key).toBe(true);
  }
  expect(visible(row("sample.api_token"))).toBe(false);
});

it("keeps what was typed but not saved when the person looks at another group or searches", async () => {
  await mount();
  await click(nav("editor")!);
  const input = () => row("editor.font_family")!.querySelector("input")!;
  await act(async () => {
    setValue(input(), "Iosevka");
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(nav("git")!);
  await find("테마");
  await find("");
  await click(nav("editor")!);
  expect(input().value).toBe("Iosevka");
  expect(sets()).toEqual([]);
});

it("finds settings in every group, by what the screen says and by the key", async () => {
  await mount();
  const S = ALL.panes;
  for (const [text, panes] of [
    [ALL.appearance.theme, ["look"]],
    ["dark", ["look"]],
    [S.sync, ["sync"]],
    ["동기화", ["sync"]],
    ["mcp", ["agentTools", "agentConnect"]],
    ["font_family", ["editor"]],
    ["run.history.logs", ["run"]],
  ] as const) {
    await find(text);
    expect(visiblePanes(), text).toEqual(panes);
  }
  await find("font_family");
  expect(visible(row("editor.font_family"))).toBe(true);
  expect(visible(row("editor.font_size"))).toBe(false);
  // 묶음의 이름은 그 말만 맡는다. 나머지 말은 줄에 있어야 한다.
  await find("실행 로그");
  expect(visible(row("run.history.logs"))).toBe(true);
  expect(visible(row("run.history.enabled"))).toBe(false);
  // 검색하는 동안에는 메뉴의 어느 것도 고른 것이 아니고, 누르면 검색을 끝내고 그리로 간다.
  expect(document.querySelector("[data-settings-nav][aria-current]")).toBeNull();
  await click(nav("git")!);
  expect(document.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("");
  expect(visiblePanes()).toEqual(["git"]);
});

it("shows every setting that Search Everywhere offers, when it is asked for one", async () => {
  // 앱이 아는 키 모두. 이름의 목록은 Rust 의 시험이 지킨다(panes.test.ts 와 같은 원천).
  const source = readFileSync("src-tauri/src/settings_keys.rs", "utf8");
  const names = [
    ...new Set([...source.matchAll(/"([a-z_]+(?:\.(?:[a-z_]+|\*))+)"/g)].map((m) => m[1]!)),
  ];
  expect(names.length).toBeGreaterThan(40);
  const known = new Map(host.keys.map((k) => [k.key, k]));
  host.keys = names.map(
    (key) =>
      known.get(key) ?? {
        ...host.keys[0]!,
        key,
        description: { ko: `${key} 의 설명`, en: `about ${key}` },
      },
  );
  await mount({ checkForUpdates: async () => {} });
  const t = bundledTranslator("ko");
  const entries = settingEntries(
    host.keys,
    true,
    settingsStrings(t),
    mcpStrings(t).settings,
    runStrings(t).settings,
  );
  // 이 세 묶음은 이 가짜 Host 가 답하지 않는다 — mcp-section.test.tsx 와 db-section.test.tsx 가 본다.
  const elsewhere: readonly PaneId[] = ["agentTools", "agentConnect", "db"];
  for (const entry of entries.filter((e) => !elsewhere.includes(e.pane))) {
    await act(async () => {
      askSettings(entry);
      // 다른 창이 적으면 브라우저가 이 창에 알린다.
      window.dispatchEvent(
        new StorageEvent("storage", { key: "pitwall.settings.ask", newValue: "x" }),
      );
    });
    await settle();
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search.value, entry.id).toBe(entry.find);
    expect(visiblePanes(), entry.id).toContain(entry.pane);
    if (entry.find !== "")
      expect(
        [...pane(entry.pane).querySelectorAll("section")].filter(visible).length,
        entry.id,
      ).toBeGreaterThan(0);
  }
});

it("opens where another window asked, once, and forgets what it could not show in time", async () => {
  askSettings({ pane: "db", find: "" });
  await mount();
  await settle();
  expect(visiblePanes()).toEqual(["db"]);
  expect(localStorage.getItem("pitwall.settings.ask")).toBeNull();
  // 설정 창이 열리지 못했던 오래된 부탁과 모르는 묶음은 쓰지 않는다.
  for (const old of [
    { pane: "git", find: "", at: Date.now() - 60_000 },
    { pane: "later", find: "", at: Date.now() },
  ]) {
    localStorage.setItem("pitwall.settings.ask", JSON.stringify(old));
    expect(takeSettingsAsk()).toBeUndefined();
  }
});

it("says when nothing matches", async () => {
  await mount();
  const none = () => [...document.querySelectorAll("p")].find((p) => p.textContent === T.none);
  expect(none()).toBeUndefined();
  await find("없는 설정");
  expect(none()).toBeDefined();
  expect(visiblePanes()).toEqual([]);
  await find("테마");
  expect(none()).toBeUndefined();
});

it("names the project in the results, apart from the same key of the global settings", async () => {
  await mount();
  await find("open_with");
  expect(visiblePanes()).toEqual(["editor"]);
  await find("");
  await openProject();
  await find("open_with");
  expect(visiblePanes()).toEqual(["editor", "project"]);
  expect(pane("project").querySelector("h2")!.textContent).toBe("프로젝트별 설정: alpha");
  await vi.waitFor(() => expect(visible(own("open_with.default"))).toBe(true));
  expect(visible(own("lsp.rust.enabled"))).toBe(false);
});

it("searches the keys by name and description", async () => {
  await mount();
  await find("open_with.default 설명");
  expect(visible(row("open_with.default"))).toBe(true);
  expect(visible(row("editor.font_family"))).toBe(false);
});

it("shows the version of the app with the updates", async () => {
  await mount();
  await click(nav("update")!);
  await vi.waitFor(() =>
    expect(pane("update").querySelector("[data-app-version]")?.textContent).toBe("0"),
  );
  // 네이티브가 확인할 수 없는 곳(브라우저)에는 버튼이 없다.
  expect(document.querySelector("[data-check-updates]")).toBeNull();
});

it("checks for updates once at a time, whoever started the check", async () => {
  let end: () => void = () => {};
  const check = vi.fn(() => new Promise<void>((done) => (end = done)));
  let heard: (checking: boolean) => void = () => {};
  const stop = vi.fn();
  await mount({
    checkForUpdates: check,
    onUpdateChecking: (listener) => {
      heard = listener;
      return stop;
    },
  });
  await click(nav("update")!);
  const button = () => document.querySelector<HTMLButtonElement>("[data-check-updates]")!;
  expect(button().textContent).toBe("업데이트 확인");
  await click(button());
  expect(button().disabled).toBe(true);
  expect(button().textContent).toBe("확인하는 중…");
  await click(button());
  expect(check).toHaveBeenCalledTimes(1);
  await act(async () => end());
  await settle();
  expect(button().disabled).toBe(false);
  // 메뉴로 시작한 확인.
  await act(async () => heard(true));
  expect(button().disabled).toBe(true);
  await act(async () => heard(false));
  expect(button().disabled).toBe(false);
  expect(check).toHaveBeenCalledTimes(1);
});

it("says why the check could not start, and lets the person try again", async () => {
  await mount({ checkForUpdates: async () => Promise.reject(new Error("not allowed")) });
  await click(nav("update")!);
  const button = () => document.querySelector<HTMLButtonElement>("[data-check-updates]")!;
  await click(button());
  expect(pane("update").querySelector("[role=alert]")!.textContent).toBe(
    "업데이트를 확인하지 못했습니다: not allowed",
  );
  expect(button().disabled).toBe(false);
});

it("names the update channels in the app's language and keeps the stored values", async () => {
  host.keys.push(
    key("update.channel", { kind: "choice", choices: ["stable", "preview"] }, "global", {
      default: "stable",
      description: { ko: "업데이트 채널", en: "Update channel" },
    }),
  );
  // 앞 버전이 저장한 값이 그대로 읽힌다.
  host.values[""]!.entries.push(entry("update.channel", "preview", "global"));
  await mount();
  const line = row("update.channel")!;
  const select = line.querySelector("select")!;
  expect([...select.options].map((o) => [o.value, o.text])).toEqual([
    ["stable", "정식"],
    ["preview", "시험"],
  ]);
  expect(select.value).toBe("preview");
  expect(line.textContent).toContain("업데이트 채널");
  expect(line.textContent).toContain("시험을 선택하면 출시 전 버전도 받습니다");
  expect(line.textContent).toContain("더 높은 정식 버전이 나올 때까지 현재 버전을 사용합니다");
  expect(line.textContent).toContain("기본값 정식");
  await act(async () => {
    setValue(select, "stable");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "update.channel", value: "stable" },
  ]);
  await find("시험");
  expect(visible(row("update.channel"))).toBe(true);
  expect(visible(row("editor.font_size"))).toBe(false);
  const en = settingsStrings(bundledTranslator("en")).keys.named["update.channel"]!;
  expect(en.values).toEqual({ stable: "Stable", preview: "Preview" });
  expect(en.hint).toContain("keeps this version until a higher stable version is released");
});

it("does not show a secret value", async () => {
  await mount();
  const secret = row("sample.api_token")!;
  expect(secret.querySelector("[data-secret]")).toBeTruthy();
  const input = secret.querySelector<HTMLInputElement>("input")!;
  expect(input.type).toBe("password");
  expect(input.value).toBe("");
  await type("sample.api_token", "new-one");
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "sample.api_token", value: "new-one" },
  ]);
  expect(secret.querySelector("input")!.value).toBe("");
  expect(document.body.textContent).not.toContain("new-one");
});

it("writes to the personal layer when it is picked", async () => {
  await mount();
  await openProject();
  const enabled = own("lsp.rust.enabled")!;
  expect(enabled.querySelector("[data-layer]")!.textContent).toBe(T.layer.shared);
  expect(own("open_with.default")!.querySelector("[data-layer]")!.textContent).toBe(T.layer.global);
  // 전역에만 놓이는 키는 프로젝트 탭에 없다.
  expect(own("editor.font_size")).toBeNull();
  expect(project()!.textContent).toContain(T.writesTo("/work/alpha/.pitwall/project.toml"));
  await click(enabled.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(sets()).toEqual([
    { scope: "shared", projectId: "p1", key: "lsp.rust.enabled", value: false },
  ]);

  await click(project()!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  expect(project()!.textContent).toContain(T.writesTo("/work/alpha/.pitwall/project.local.toml"));
  expect(project()!.textContent).toContain(T.fileMissing);
  await click(own("lsp.rust.enabled")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(sets()[1]).toEqual({
    scope: "personal",
    projectId: "p1",
    key: "lsp.rust.enabled",
    value: false,
  });
});

// V1 실기 2회차 F-6: 공유 탭에서 개인 레이어가 이긴 키를 고쳐도 화면이 그대로라 아무 일 없어 보였다. 공유 탭은 공유 파일까지의 값을
// 보이고 그 자리에 쓰며, 그 줄에 「개인 파일의 값이 이긴다」 와 이긴 값, 「개인 값 지우기」(개인 자리에서 그 키를 지운다)를 보인다.
it("shows in the shared tab that the personal file wins a key, writes the shared value, and clears the personal one", async () => {
  host.values.p1!.entries = [entry("lsp.rust.enabled", false, "personal")];
  host.values.p1!.layers = [
    { layer: "shared", entries: [entry("lsp.rust.enabled", true, "shared")] },
    { layer: "personal", entries: [entry("lsp.rust.enabled", false, "personal")] },
  ];
  await mount();
  await openProject();
  const enabled = own("lsp.rust.enabled")!;
  // 공유 파일의 값(켬)과 그 레이어 — 「기본값으로」 는 공유 파일의 그 키를 지운다.
  expect(enabled.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(enabled.querySelector("[data-layer]")!.textContent).toBe(T.layer.shared);
  expect(reset(enabled)).not.toBeNull();
  const note = enabled.querySelector<HTMLElement>("[data-overridden=personal]")!;
  expect(note.textContent).toContain(T.overridden("project.local.toml"));
  expect(note.querySelector("code")!.textContent).toBe("false");

  await click(enabled.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(sets()).toEqual([
    { scope: "shared", projectId: "p1", key: "lsp.rust.enabled", value: false },
  ]);
  await click(own("lsp.rust.enabled")!.querySelector<HTMLElement>("[data-clear-winner]")!);
  expect(sets()[1]).toEqual({
    scope: "personal",
    projectId: "p1",
    key: "lsp.rust.enabled",
    value: null,
  });

  // 개인 탭에서는 개인이 맨 위라 안내가 없다.
  await click(project()!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  expect(own("lsp.rust.enabled")!.querySelector("[data-overridden]")).toBeNull();
  expect(
    own("lsp.rust.enabled")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
  ).toBe(false);
});

// 리뷰 R-4: 이긴 쪽(개인)이 비밀이면 그 값도, 고른 자리(공유)의 값도 그리지 않는다 — Host 가 값을 실어 보냈어도.
it("draws neither the winning secret value nor the shared value under it", async () => {
  host.keys.push(key("other.token", { kind: "text" }, "project"));
  const secret = { key: "other.token", value: "winning-secret", layer: "personal", redacted: true };
  host.values.p1!.entries.push(secret as ConfigValues["entries"][number]);
  host.values.p1!.layers = [
    { layer: "shared", entries: [entry("other.token", "shared-plain", "shared")] },
    { layer: "personal", entries: [secret as ConfigValues["entries"][number]] },
  ];
  await mount();
  await openProject();
  const r = own("other.token")!;
  expect(r.querySelector("[data-overridden=personal]")).toBeTruthy();
  expect(r.textContent).not.toContain("winning-secret");
  expect(r.textContent).not.toContain("shared-plain");
  expect(r.querySelector<HTMLInputElement>("input")!.type).toBe("password");
  expect(r.querySelector<HTMLInputElement>("input")!.value).toBe("");
});

it("words the personal-wins note in both languages", async () => {
  const ko = settingsStrings(bundledTranslator("ko")).keys;
  const en = settingsStrings(bundledTranslator("en")).keys;
  expect(ko.overridden("project.local.toml")).toBe(
    "개인 파일(project.local.toml)의 값이 우선 적용됩니다. 여기서 변경한 값은 개인 값을 삭제해야 적용됩니다.",
  );
  expect(en.overridden("project.local.toml")).toBe(
    "The personal file (project.local.toml) takes priority. A change here applies once the personal value is removed.",
  );
  expect(ko.overriddenClear).toBe("개인 값 삭제");
  expect(en.overriddenClear).toBe("Remove the Personal Value");
});

it("writes a new name under a star key", async () => {
  await mount();
  await openProject();
  const add = project()!.querySelector<HTMLElement>("[data-setting-new='lsp.*.enabled']")!;
  const name = add.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    setValue(name, "my.server");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(add.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(sets()).toEqual([
    { scope: "shared", projectId: "p1", key: 'lsp."my.server".enabled', value: true },
  ]);
});

it("opens the file the host named", async () => {
  await mount();
  await click(document.querySelector<HTMLElement>("[data-settings-file] button")!);
  // 경로가 아니라 자리를 보낸다 — 열 파일은 Host 가 정한다.
  expect(opened).toEqual([{ scope: "global", projectId: null }]);
});

it("shows why the host refused", async () => {
  await mount();
  host.refuse = {
    code: -32602,
    message: "refused",
    data: { key: "editor.font_size", reason: { kind: "range", min: 6, max: 72 } },
  };
  await type("editor.font_size", "100");
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "editor.font_size", value: 100 },
  ]);
  expect(row("editor.font_size")!.querySelector("[role=alert]")!.textContent).toBe(
    T.refused.range(6, 72),
  );
  host.refuse = {
    code: -32001,
    message: "only the settings window may write settings",
    data: { reason: "notSettingsWindow" },
  };
  await type("editor.font_size", "15");
  // 오류 글(RpcCallError 의 message — 코드가 붙는다)을 거절 문장에 싣는다.
  const denied = row("editor.font_size")!.querySelector("[role=alert]")!.textContent!;
  expect(denied.startsWith(T.refused.denied(""))).toBe(true);
  expect(denied).toContain("only the settings window may write settings");
});

/** 공유 자리 파일이 링크면 Host 는 경로를 주지 않는다 — 화면은 경로 · 「파일로 열기」 없이 까닭만 보인다(V1-21 리뷰 F1). */
it("does not offer a linked shared file", async () => {
  host.values.p1!.targets[1] = { scope: "shared", path: null, exists: false, link: true };
  await mount();
  await openProject();
  const target = project()!.querySelector<HTMLElement>('[data-target="shared"]')!;
  expect(target.textContent).toBe(T.link);
  expect(target.querySelector("button")).toBeNull();
  expect(project()!.textContent).not.toContain("/work/alpha/.pitwall/project.toml");
});

/** 비밀 판정 셋은 각각 따로 잡힌다(겹친 가드가 서로를 가리지 않게 — V1-21 리뷰 R-a). */
it("hides a value the host redacted even when the table does not say secret", async () => {
  host.keys.push(key("other.note", { kind: "text" }, "global"));
  host.values[""]!.entries.push({
    key: "other.note",
    value: "[redacted]",
    layer: "global",
    redacted: true,
  });
  await mount();
  const r = row("other.note")!;
  expect(r.querySelector("[data-secret]")).toBeTruthy();
  expect(r.querySelector<HTMLInputElement>("input")!.type).toBe("password");
  expect(r.textContent).not.toContain("[redacted]");
});

it("hides a value the table calls secret even if the host sent it", async () => {
  host.keys.push(key("other.hidden", { kind: "text" }, "global", { secret: true }));
  host.values[""]!.entries.push(entry("other.hidden", "leaked-value", "global"));
  await mount();
  const r = row("other.hidden")!;
  expect(r.querySelector("[data-secret]")).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("leaked-value");
});

it("does not show the default of a secret key", async () => {
  host.keys.push(
    key("other.default_secret", { kind: "text" }, "global", {
      secret: true,
      default: "default-secret-value",
    }),
  );
  await mount();
  expect(row("other.default_secret")!.querySelector("[data-secret]")).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("default-secret-value");
});

it("says that a secret list or table is edited in the file", async () => {
  host.keys.push(key("other.secret_map", { kind: "textMap" }, "global", { secret: true }));
  host.values[""]!.entries.push({
    key: "other.secret_map.a",
    value: null,
    layer: "global",
    redacted: true,
  });
  await mount();
  const r = row("other.secret_map")!;
  expect(r.textContent).toContain(T.secretStructured);
  expect(r.querySelector("input")).toBeNull();
});

/** 키 이름 · 값의 양방향 · 제어 문자는 보이는 표지로 그린다(V1-21 리뷰 R-c). */
it("marks bidi and control characters in key names and values", async () => {
  host.values[""]!.entries.push(entry('lsp."x\u202Eyz".enabled', true, "global"));
  host.values[""]!.entries.push(entry("open_with.default", "zed\u0007\u2066", "global"));
  await mount();
  const name = document.querySelector<HTMLElement>(
    "[data-setting-key='lsp.\"x\u202Eyz\".enabled'] code",
  )!;
  expect([...name.querySelectorAll("[data-hidden-char]")].map((m) => m.textContent)).toEqual([
    "\\u{202E}",
  ]);
  const value = row("open_with.default")!.querySelector("[data-value-hidden-chars]")!;
  expect([...value.querySelectorAll("[data-hidden-char]")].map((m) => m.textContent)).toEqual([
    "\\u{0007}",
    "\\u{2066}",
  ]);
});

/** 아주 긴 값은 접어 앞부분만 보이고 펼친다. 줄바꿈이 든 값은 여러 줄 칸이다(R-d). */
it("folds a very long value and keeps line breaks", async () => {
  const long = "a".repeat(LONG_VALUE + 50);
  host.values[""]!.entries.push(entry("editor.font_family", long, "global"));
  host.values[""]!.entries.push(entry("open_with.default", "one\ntwo", "global"));
  await mount();
  const family = row("editor.font_family")!;
  expect(family.querySelector("input")).toBeNull();
  const expand = family.querySelector<HTMLButtonElement>("[data-collapsed] button")!;
  expect(expand.textContent).toBe(T.expand(LONG_VALUE + 50));
  await click(expand);
  expect(row("editor.font_family")!.querySelector("input")!.value).toBe(long);
  const multi = row("open_with.default")!.querySelector("textarea")!;
  expect(multi.value).toBe("one\ntwo");
});
