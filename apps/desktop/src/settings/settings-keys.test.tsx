// @vitest-environment happy-dom
// 설정 창의 표 기반 화면(19-v1-plan V1-21): 전역 · 프로젝트 탭, 검색, 키마다 레이어 표시와 「기본값으로」, 프로젝트 탭의 공유 · 개인
// 레이어 고르기. 가짜 Host 는 `config.keys` · `config.values` · `config.set` 을 받아 부른 것을 적는다 — 판정(표 · 연결)은 Host 의
// 일이라 crates/pw-core/src/config/{set,values}_tests.rs 가 본다. 여기서는 화면이 그 키 하나 · 고른 레이어로 부르는지를 본다.

import type {
  ConfigValues,
  HostInfo,
  JsonValue,
  Project,
  SettingKeyInfo,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { act, endTest, it } from "../test-support/ended-test";
import { LONG_VALUE } from "./key-table";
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

const T = settingsStrings(bundledTranslator("ko")).keys;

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
const table = (which: "global" | "project") =>
  document.querySelector<HTMLElement>(`[data-settings-keys="${which}"]`);
const tab = (id: "global" | "project") =>
  document.querySelector<HTMLElement>(`[role=tab][data-key="${id}"]`);
/** 「기본값으로」. 이 자리에 적힌 값일 때만 있다. */
const reset = (of: HTMLElement) => of.querySelector<HTMLElement>(`button[aria-label="${T.reset}"]`);
const row = (k: string) => document.querySelector<HTMLElement>(`[data-setting-key='${k}']`);
const sets = () => host.calls.filter((c) => c.method === "config.set").map((c) => c.params);

async function mount() {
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
          }}
        />
      </ThemeStoreProvider>,
    ),
  );
  await vi.waitFor(() => expect(row("editor.font_size")).toBeTruthy());
  // UI 언어(ko)는 `i18n.get` 응답이 따로 들여온다 — 표가 먼저 그려지면 그 사이는 기본 언어(en)다. 시험이 그 사이에 글을 읽지 않게
  // 언어가 바뀐 것까지 기다린다(Windows CI 가 en 을 읽었다, run 47308333863).
  await vi.waitFor(() => expect(tab("global")?.textContent).toBe(T.tab.global));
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

async function openProjectTab() {
  await click(tab("project")!);
  const select = table("project")!.querySelector("select")!;
  await act(async () => {
    setValue(select, "p1");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(() => expect(row("lsp.rust.enabled")).toBeTruthy());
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
    expect(table("global")?.textContent).toContain(T.writesTo("/cfg/settings.toml")),
  );
  expect(row("db.grid_max_rows")).toBeNull();
  expect(table("global")!.querySelector("[data-setting-key^='run.history']")).toBeNull();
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

// V1 실기 2회차 O-9: 전역 탭에 다녀오면 고른 프로젝트가 풀렸다.
it("keeps the picked project and layer across a trip to the global tab", async () => {
  await mount();
  await openProjectTab();
  await click(table("project")!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  await click(tab("global")!);
  expect(table("project")).toBeNull();
  await click(tab("project")!);
  expect(table("project")!.querySelector("select")!.value).toBe("p1");
  await vi.waitFor(() => expect(row("lsp.rust.enabled")).toBeTruthy());
  expect(
    table("project")!.querySelector<HTMLInputElement>('input[value="personal"]')!.checked,
  ).toBe(true);
});

// V1 실기 2회차 O-9: 검색은 「그 밖의 설정」 표만 거르는데 그 표가 기능별 절 아래라 맞는 줄이 안 보였다.
it("puts the searched table above the feature sections while searching", async () => {
  await mount();
  const main = document.querySelector("main")!;
  const other = () => [...main.querySelectorAll("h2")].find((h) => h.textContent === T.other)!;
  const before = (a: Node, b: Node) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const firstSection = () => main.querySelector("h2")!;
  expect(firstSection()).not.toBe(other());
  // 검색을 시작 · 끝내도 기능별 절은 다시 마운트되지 않는다 — 같은 DOM 노드가 남는다(리뷰 R-7).
  const sectionsNode = main.querySelector("[data-settings-part=sections]")!;
  const sectionTitle = firstSection();
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    setValue(search, "font");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(firstSection()).toBe(other());
  // 표가 기능별 절의 첫 제목보다 앞에 있다.
  expect(before(table("global")!, [...main.querySelectorAll("h2")][1]!)).toBe(true);
  expect(sectionTitle.isConnected).toBe(true);
  expect(main.querySelector("[data-settings-part=sections]")).toBe(sectionsNode);
  await act(async () => {
    setValue(search, "");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  expect(firstSection()).toBe(sectionTitle);
});

it("searches the keys by name and description", async () => {
  await mount();
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    setValue(search, "font_family");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(row("editor.font_family")).toBeTruthy();
  expect(row("editor.font_size")).toBeNull();
  await act(async () => {
    setValue(search, "open_with.default 설명");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(row("open_with.default")).toBeTruthy();
  expect(row("editor.font_family")).toBeNull();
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
  expect(line.textContent).toContain("정식 버전이 나오기 전에 먼저 써 보는 버전");
  expect(line.textContent).toContain("더 높은 정식 버전이 나오면 업데이트합니다");
  expect(line.textContent).toContain("기본값 정식");
  await act(async () => {
    setValue(select, "stable");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  expect(sets()).toEqual([
    { scope: "global", projectId: null, key: "update.channel", value: "stable" },
  ]);
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    setValue(search, "시험");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(row("update.channel")).toBeTruthy();
  expect(row("editor.font_size")).toBeNull();
  const en = settingsStrings(bundledTranslator("en")).keys.named["update.channel"]!;
  expect(en.values).toEqual({ stable: "Stable", preview: "Preview" });
  expect(en.hint).toContain("keeps its current version until a higher stable version is released");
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
  await openProjectTab();
  const enabled = row("lsp.rust.enabled")!;
  expect(enabled.querySelector("[data-layer]")!.textContent).toBe(T.layer.shared);
  expect(row("open_with.default")!.querySelector("[data-layer]")!.textContent).toBe(T.layer.global);
  // 전역에만 놓이는 키는 프로젝트 탭에 없다.
  expect(row("editor.font_size")).toBeNull();
  expect(table("project")!.textContent).toContain(T.writesTo("/work/alpha/.pitwall/project.toml"));
  await click(enabled.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(sets()).toEqual([
    { scope: "shared", projectId: "p1", key: "lsp.rust.enabled", value: false },
  ]);

  await click(table("project")!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  expect(table("project")!.textContent).toContain(
    T.writesTo("/work/alpha/.pitwall/project.local.toml"),
  );
  expect(table("project")!.textContent).toContain(T.fileMissing);
  await click(row("lsp.rust.enabled")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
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
  await openProjectTab();
  const enabled = row("lsp.rust.enabled")!;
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
  await click(row("lsp.rust.enabled")!.querySelector<HTMLElement>("[data-clear-winner]")!);
  expect(sets()[1]).toEqual({
    scope: "personal",
    projectId: "p1",
    key: "lsp.rust.enabled",
    value: null,
  });

  // 개인 탭에서는 개인이 맨 위라 안내가 없다.
  await click(table("project")!.querySelector<HTMLInputElement>('input[value="personal"]')!);
  expect(row("lsp.rust.enabled")!.querySelector("[data-overridden]")).toBeNull();
  expect(
    row("lsp.rust.enabled")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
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
  await openProjectTab();
  const r = row("other.token")!;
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
  await openProjectTab();
  const add = document.querySelector<HTMLElement>("[data-setting-new='lsp.*.enabled']")!;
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
  await click(
    [...table("global")!.querySelectorAll("button")].find((b) => b.textContent === T.openFile)!,
  );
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
  await openProjectTab();
  const target = table("project")!.querySelector<HTMLElement>('[data-target="shared"]')!;
  expect(target.textContent).toBe(T.link);
  expect(target.querySelector("button")).toBeNull();
  expect(table("project")!.textContent).not.toContain("/work/alpha/.pitwall/project.toml");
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
