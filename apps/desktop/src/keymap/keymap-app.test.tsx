// @vitest-environment happy-dom
// 앱(App)을 가짜 Host 에 붙여 띄우고 키 이벤트를 넣는다: 한글 입력 상태의 ⌘⇧A, 툴 윈도우 다시 열기,
// keymap.toml 덮어쓰기가 Host 범위 config.changed 로 재시작 없이 반영되는 것, 메뉴 accelerator 동기화.

import type { ConfigView, HostInfo, KeymapFile } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { fakeTabsNative } from "../test-support/tabs";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { installTooltips } from "../ui/tooltip-dom";
import { DEFAULT_KEYMAP_TOML as DEFAULT_KEYMAP_TOML_FOR_TEST } from "./default-keymap";
import type { KeymapNative } from "./native";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  keymap: undefined as unknown,
  /** `keymap.get` 의 응답 파일 텍스트. `undefined` 면 번들 기본 키맵과 같은 파일, `null` 이면 오류로 답한다. */
  registryKeymap: undefined as string | null | undefined,
  /** `keymap.get` 응답을 늦출 시간(ms). 설정보다 늦게 오는 경우를 만든다. */
  registryDelayMs: 0,
  keymapGets: 0,
  error: null as ConfigView["error"],
  emitHostEvent: (_topic: string) => {},
  hostSubscriptions: [] as string[][],
  /** `i18n.get` 이 돌려줄 설정 값(사람이 적은 그대로). 고른 언어는 언제나 한국어다. */
  languageSetting: "ko",
}));

/** 창이 가려진 키를 가린 횟수. 메뉴 동기화(`menuAccelerators`)가 패키지 안에서 부르는 것은 세지 않는다. */
const reachable = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@pitwall/keymap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@pitwall/keymap")>();
  return {
    ...real,
    reachableBindings: (bindings: Parameters<typeof real.reachableBindings>[0]) => {
      reachable.calls++;
      return real.reachableBindings(bindings);
    },
  };
});

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("./default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      const subs = new Map<number, { projectId?: string; topics: string[] }>();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
        switch (m.method) {
          // 화면 문자열을 한국어로 고정한다 — 액션 이름으로 찾는 시험이 브라우저 언어에 기대지 않게.
          case "i18n.get":
            return reply(i18nState("ko", host.languageSetting));
          case "config.get":
            return reply({
              snapshot: {
                files:
                  host.keymap === undefined
                    ? []
                    : [{ id: "keymap", value: host.keymap as never, layers: [] }],
                notices: [],
              },
              error: host.error,
            } satisfies ConfigView);
          case "keymap.get": {
            host.keymapGets++;
            const answer = () => {
              if (host.registryKeymap === null) {
                return send({ id: m.id, error: { code: -32603, message: "internal error" } });
              }
              reply({
                id: "pitwall-default",
                extension: "dev.pitwall.keymap-default",
                kind: "base",
                content: host.registryKeymap ?? DEFAULT_KEYMAP_TOML,
              } satisfies KeymapFile);
            };
            if (host.registryDelayMs > 0) setTimeout(answer, host.registryDelayMs);
            else answer();
            return;
          }
          case "host.info":
            return reply({
              hostId: "local",
              kind: "local",
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "events.subscribe": {
            const id = next++;
            const p = m.params as { projectId?: string; topics: string[] };
            subs.set(id, p);
            if (p.projectId === undefined) host.hostSubscriptions.push(p.topics);
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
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
      return { transport: client, close: async () => {} };
    },
  };
});

const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };

let root: Root | undefined;
let menuListener: ((action: string) => void) | undefined;
const native = {
  syncMenu: vi.fn<KeymapNative["syncMenu"]>(async () => {}),
  onMenuAction: vi.fn<KeymapNative["onMenuAction"]>((listener) => {
    menuListener = listener;
    return () => {
      if (menuListener === listener) menuListener = undefined;
    };
  }),
  openSettings: vi.fn<KeymapNative["openSettings"]>(async () => {}),
  closeWindow: vi.fn<KeymapNative["closeWindow"]>(async () => {}),
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  host.keymap = undefined;
  host.registryKeymap = undefined;
  host.registryDelayMs = 0;
  host.keymapGets = 0;
  host.error = null;
  host.hostSubscriptions = [];
  host.languageSetting = "ko";
  localStorage.clear();
  native.syncMenu.mockClear();
  native.closeWindow.mockClear();
  native.openSettings.mockClear();
  log.info.mockClear();
  log.warn.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function mount(kind: "project" | "settings") {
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
        <App kind={kind} native={native} tabsNative={fakeTabsNative().native} log={log} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

async function press(code: string, mods: Partial<KeyboardEventInit> = {}, key = code) {
  let prevented = false;
  await act(async () => {
    const event = new KeyboardEvent("keydown", {
      code,
      key,
      bubbles: true,
      cancelable: true,
      ...mods,
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
    prevented = event.defaultPrevented;
    document.body.dispatchEvent(new KeyboardEvent("keyup", { code, key, bubbles: true, ...mods }));
  });
  await settle();
  return prevented;
}

const dialog = () => document.querySelector("[data-popup]");

it("opens Find Action with ⌘⇧A even when the IME sends a hangul key, but not while composing", async () => {
  await mount("settings");
  expect(await press("KeyA", { metaKey: true, shiftKey: true, isComposing: true }, "ㅁ")).toBe(
    false,
  );
  expect(dialog()).toBeNull();

  expect(await press("KeyA", { metaKey: true, shiftKey: true }, "ㅁ")).toBe(true);
  expect(dialog()).not.toBeNull();
  const items = [...document.querySelectorAll("[cmdk-item]")].map((e) => e.textContent);
  expect(items).toContain("설정⌘,");
});

// M3-13: 한글 입력 상태의 ⌘8 — 입력기가 ⌘ 조합을 「처리한 키」(keyCode 229, key "Process")로 보내도 물리 키(`Digit8`)로 DB 탐색기를
// 연다. 조합 중(`isComposing`)인 키는 가져가지 않는다.
it("opens the database explorer with ⌘8 even when the IME reports the key as processed, but not while composing", async () => {
  await mount("project");
  const explorer = () => document.querySelector('[data-tool-window="database"]');
  expect(explorer()).toBeNull();
  expect(await press("Digit8", { metaKey: true, isComposing: true }, "Process")).toBe(false);
  expect(explorer()).toBeNull();

  const hangul = { metaKey: true, keyCode: 229 } as KeyboardEventInit;
  expect(await press("Digit8", hangul, "Process")).toBe(true);
  expect(explorer()).not.toBeNull();
  // 한 번 더 누르면 접는다(툴 윈도우 키의 토글) — 같은 키가 계속 받힌다.
  expect(await press("Digit8", hangul, "Process")).toBe(true);
});

it("finds an action from a half-composed hangul query and runs it", async () => {
  await mount("settings");
  await press("KeyA", { metaKey: true, shiftKey: true }, "ㅁ");
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "설ㅈ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const items = [...document.querySelectorAll("[cmdk-item]")];
  expect(items.map((e) => e.textContent)).toEqual(["설정⌘,"]);
  await act(async () => (items[0] as HTMLElement).click());
  await settle();
  expect(dialog()).toBeNull();
  expect(native.openSettings).toHaveBeenCalledTimes(1);
});

it("reopens a closed tool window with its shortcut", async () => {
  await mount("project");
  const terminalTab = () =>
    [...document.querySelectorAll<HTMLElement>(".dv-tab")].find((t) =>
      t.textContent?.includes("터미널"),
    );
  // 터미널을 닫는다(탭의 × 와 같은 경로) — 앱은 숨김으로 기록한다.
  await act(async () =>
    terminalTab()!.querySelector<HTMLElement>(".dv-default-tab-action")!.click(),
  );
  await settle();
  expect(terminalTab()).toBeUndefined();

  expect(await press("F12", { altKey: true })).toBe(true);
  expect(terminalTab()).toBeDefined();
  // 다시 연 툴 윈도우가 앞에 보인다.
  expect(document.querySelector('[data-tool-window="terminal"]')).not.toBeNull();
});

it("applies a keymap.toml change without a restart and syncs the menu", async () => {
  await mount("settings");
  expect(host.hostSubscriptions).toContainEqual([
    "config.changed",
    "config.error",
    "project.changed",
    "runtime.changed",
  ]);
  // owner 만의 MCP 토픽은 따로 구독한다(18-m7-plan M7-29 — rpc/host.tsx `OWNER_ONLY`).
  expect(host.hostSubscriptions).toContainEqual(["mcp.sessionsChanged", "mcp.activity"]);
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "action.find": "Super+Shift+KeyA", "settings.open": "Super+Comma" }),
  );

  host.keymap = { bindings: [{ action: "action.find", key: "cmd+k" }] };
  await act(async () => host.emitHostEvent("config.changed"));
  await settle();
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "action.find": "Super+KeyK" }),
  );
  expect(await press("KeyA", { metaKey: true, shiftKey: true })).toBe(false);
  expect(dialog()).toBeNull();
  expect(await press("KeyK", { metaKey: true })).toBe(true);
  expect(dialog()).not.toBeNull();
});

it("keeps the previous keymap and shows the error when keymap.toml is malformed", async () => {
  host.keymap = { bindings: [{ action: "action.find", key: "cmd+k" }] };
  await mount("settings");
  vi.spyOn(console, "warn").mockImplementation(() => {});

  host.keymap = { bindings: [{ action: "action.find", key: "cmd+nope" }] };
  await act(async () => host.emitHostEvent("config.changed"));
  await settle();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("cmd+nope");
  expect(await press("KeyK", { metaKey: true })).toBe(true);
  expect(dialog()).not.toBeNull();
});

const fromMenu = async (action: string) => {
  await act(async () => menuListener!(action));
  await settle();
};

it("runs an action once when the same press also arrives from the menu", async () => {
  await mount("settings");
  expect(await press("Comma", { metaKey: true }, ",")).toBe(true);
  await fromMenu("settings.open");
  expect(native.openSettings).toHaveBeenCalledTimes(1);
  // 시간 창이 지난 뒤 메뉴에서 고른 것은 실행한다.
  await act(async () => new Promise((r) => setTimeout(r, 320)));
  await fromMenu("settings.open");
  expect(native.openSettings).toHaveBeenCalledTimes(2);
});

it("closes a settings window on ⌘W and from the menu, and shows ⌘W on the menu item", async () => {
  await mount("settings");
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "window.close": "Super+KeyW" }),
  );
  expect(await press("KeyW", { metaKey: true }, "w")).toBe(true);
  expect(native.closeWindow).toHaveBeenCalledTimes(1);
  await act(async () => new Promise((r) => setTimeout(r, 320)));
  await fromMenu("window.close");
  expect(native.closeWindow).toHaveBeenCalledTimes(2);
});

it("does not run shortcuts behind an open Find Action popup", async () => {
  await mount("settings");
  await press("KeyA", { metaKey: true, shiftKey: true });
  expect(dialog()).not.toBeNull();
  expect(await press("Comma", { metaKey: true }, ",")).toBe(false);
  expect(native.openSettings).not.toHaveBeenCalled();
  expect(dialog()).not.toBeNull();
});

it("closes Find Action and runs an action picked from the menu", async () => {
  await mount("settings");
  await press("KeyA", { metaKey: true, shiftKey: true });
  await fromMenu("settings.open");
  expect(dialog()).toBeNull();
  expect(native.openSettings).toHaveBeenCalledTimes(1);
});

it("does not toggle a tool window again while its key is held", async () => {
  await mount("project");
  const collapsedDocks = () => document.querySelectorAll("[data-dock-collapsed]").length;
  await press("Digit1", { metaKey: true }, "1");
  // 구조 · 실행 · 알림 칸은 처음부터 접혀 있다.
  expect(collapsedDocks()).toBe(3);
  // 누르고 있는 동안 오는 반복 keydown 은 토글하지 않는다.
  for (let i = 0; i < 3; i++) await press("Digit1", { metaKey: true, repeat: true }, "1");
  expect(collapsedDocks()).toBe(3);
  // 다시 누르면 토글한다 — 접힘을 이 속성으로 볼 수 있다는 확인이기도 하다.
  await press("Digit1", { metaKey: true }, "1");
  expect(collapsedDocks()).toBe(4);
});

it("uses the last good keymap in a window opened while keymap.toml is malformed", async () => {
  host.keymap = { bindings: [{ action: "action.find", key: "cmd+k" }] };
  await mount("settings");
  act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";

  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.keymap = { bindings: [{ action: "action.find", key: "cmd+nope" }] };
  native.syncMenu.mockClear();
  await mount("settings");
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "action.find": "Super+KeyK" }),
  );
  expect(await press("KeyK", { metaKey: true })).toBe(true);
  expect(dialog()).not.toBeNull();
});

it("leaves a default key another action took off the menu", async () => {
  host.keymap = { bindings: [{ action: "settings.open", key: "cmd+shift+a" }] };
  await mount("settings");
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "action.find": null, "settings.open": "Super+Shift+KeyA" }),
  );
});

it("takes the default keymap from the extension registry", async () => {
  host.registryKeymap = `schema = 1

[[bindings]]
action = "action.find"
mac = "cmd+j"
win = "ctrl+j"
linux = "ctrl+j"
`;
  await mount("settings");
  expect(native.syncMenu).toHaveBeenLastCalledWith(
    expect.objectContaining({ "action.find": "Super+KeyJ" }),
  );
  expect(await press("KeyJ", { metaKey: true })).toBe(true);
  expect(dialog()).not.toBeNull();
  expect(log.info).toHaveBeenCalledWith(
    "keymap pitwall-default applied from extension dev.pitwall.keymap-default",
    "keymap",
  );
});

it("keeps the bundled default keymap when the registry fails or sends a broken file", async () => {
  for (const reply of [null, "schema = 1\n[[bindings]]\naction = 1\n"]) {
    host.registryKeymap = reply;
    await mount("settings");
    expect(native.syncMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ "action.find": "Super+Shift+KeyA" }),
    );
    expect(await press("KeyA", { metaKey: true, shiftKey: true })).toBe(true);
    expect(dialog()).not.toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^keymap pitwall-default not loaded from the extension registry, using the bundled copy: /,
      ),
      "keymap",
    );
    expect(log.info).not.toHaveBeenCalledWith(expect.stringMatching(/^keymap /), "keymap");
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    log.warn.mockClear();
  }
});

it("applies a registry default keymap that arrives after a malformed keymap.toml", async () => {
  host.keymap = { bindings: [{ action: "action.find", key: "cmd+nope" }] };
  host.registryKeymap = DEFAULT_KEYMAP_TOML_FOR_TEST.replace('mac = "cmd+,"', 'mac = "cmd+j"');
  host.registryDelayMs = 50;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await mount("settings");
  // 레지스트리 응답(50ms 뒤)이 오면 메뉴가 다시 동기화된다 — 고정 시간이 아니라 그 결과를 기다린다.
  await vi.waitFor(() =>
    expect(native.syncMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ "settings.open": "Super+KeyJ", "action.find": "Super+Shift+KeyA" }),
    ),
  );
  expect(document.querySelector("[role=alert]")?.textContent).toContain("cmd+nope");
});

it("asks the registry for the default keymap once, not on every focus", async () => {
  await mount("settings");
  expect(host.keymapGets).toBe(1);
  await act(async () => {
    // TanStack Query 의 focusManager 는 window 의 visibilitychange 를 듣는다.
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await settle();
  expect(host.keymapGets).toBe(1);
  expect(log.warn).not.toHaveBeenCalled();
});

/** 툴 윈도우 바의 단추 · 툴바의 「다음에서 열기」 단추에 달린 단축키. */
const shownKey = (selector: string) =>
  document.querySelector(selector)!.getAttribute("data-tooltip-shortcut");
const TERMINAL_BUTTON = '[data-tool-window-button="terminal"]';
const OPEN_WITH_BUTTON = '[data-toolbar-action="openWith.popup"]';

const changeKeymap = async (bindings: { action: string; key: string }[]) => {
  host.keymap = { bindings };
  await act(async () => host.emitHostEvent("config.changed"));
  await settle();
};

it("follows a keymap change in the tooltip on screen, the toolbar and Find Action", async () => {
  const uninstall = installTooltips();
  try {
    await mount("project");
    const shownTooltip = () => document.querySelector("[data-pw-tooltip-shortcut]")?.textContent;
    expect(shownKey(OPEN_WITH_BUTTON)).toBe("⌥F1");
    // 키보드로 온 포커스에는 툴팁이 곧바로 뜬다.
    await press("Tab");
    await act(async () => document.querySelector<HTMLElement>(TERMINAL_BUTTON)!.focus());
    expect(shownTooltip()).toBe("⌥F12");

    await changeKeymap([
      { action: "toolWindow.terminal", key: "cmd+k" },
      { action: "openWith.popup", key: "cmd+j" },
    ]);
    expect(shownTooltip()).toBe("⌘K");
    expect(shownKey(OPEN_WITH_BUTTON)).toBe("⌘J");
    // 다른 액션이 그 키를 가져가면 가려진 키는 사라진다.
    await changeKeymap([{ action: "settings.open", key: "alt+f12" }]);
    expect(shownTooltip()).toBeUndefined();
    expect(shownKey(TERMINAL_BUTTON)).toBeNull();
    expect(shownKey(OPEN_WITH_BUTTON)).toBe("⌥F1");

    await press("KeyA", { metaKey: true, shiftKey: true });
    const settings = () =>
      document.querySelector('[cmdk-item][data-value="action:settings.open"]')?.textContent;
    expect(settings()).toBe("설정⌥F12");
    await changeKeymap([{ action: "settings.open", key: "cmd+j" }]);
    expect(settings()).toBe("설정⌘J");
  } finally {
    uninstall();
  }
});

it("shows the shortcuts of a registry default keymap that arrives after the window is drawn", async () => {
  host.registryKeymap = DEFAULT_KEYMAP_TOML_FOR_TEST.replace('mac = "alt+f12"', 'mac = "cmd+j"');
  host.registryDelayMs = 50;
  await mount("project");
  await vi.waitFor(() => expect(shownKey(TERMINAL_BUTTON)).toBe("⌘J"));
});

it("draws shortcuts in the keyboard layout once the browser tells it", async () => {
  let answer!: (layout: ReadonlyMap<string, string>) => void;
  const layout = new Promise<ReadonlyMap<string, string>>((resolve) => (answer = resolve));
  Object.defineProperty(navigator, "keyboard", {
    configurable: true,
    value: { getLayoutMap: () => layout },
  });
  try {
    host.keymap = { bindings: [{ action: "toolWindow.terminal", key: "cmd+q" }] };
    await mount("project");
    expect(shownKey(TERMINAL_BUTTON)).toBe("⌘Q");
    await act(async () => answer(new Map([["KeyQ", "a"]])));
    await settle();
    expect(shownKey(TERMINAL_BUTTON)).toBe("⌘A");
  } finally {
    Reflect.deleteProperty(navigator, "keyboard");
  }
});

// 단추마다 렌더할 때 가려진 키를 다시 가리면 창을 그리는 시간이 단추 수만큼 는다(keymap-provider.tsx `labels`). 시간은 기기마다 달라
// 횟수로 본다.
it("works out the reachable keys once per keymap, not once per button", async () => {
  await mount("project");
  const buttons = document.querySelectorAll("[data-tool-window-button]").length;
  expect(buttons).toBeGreaterThan(4);
  reachable.calls = 0;
  await changeKeymap([{ action: "toolWindow.terminal", key: "cmd+k" }]);
  expect(shownKey(TERMINAL_BUTTON)).toBe("⌘K");
  expect(reachable.calls).toBeGreaterThan(0);
  // StrictMode 는 메모한 셈을 두 번 부른다.
  expect(reachable.calls).toBeLessThanOrEqual(2);
});

/** 설정 값이 등록 태그와 다르게 적혀 있어도(`ko-KR`) 설정 창의 언어 고르기는 실제로 쓰는 한국어를 보인다 — 「시스템」이 아니다. */
it("shows the language in use in the settings window when the setting names it as ko-KR", async () => {
  host.languageSetting = "ko-KR";
  await mount("settings");
  const select = [...document.querySelectorAll<HTMLSelectElement>("main select")].find((s) =>
    [...s.options].some((o) => o.value === "ko"),
  )!;
  expect(select.value).toBe("ko");
  expect(select.selectedOptions[0]?.textContent).toBe("한국어");
});
