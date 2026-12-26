// @vitest-environment happy-dom
// 프로젝트 창(App kind="project")을 가짜 Host 에 붙여 터미널 툴 윈도우를 띄운다: ⌥F12 로 탭이 열리고 활성 워크트리로 셸을 띄우는 것,
// 터미널 포커스의 키 경계(Ctrl+C 는 셸로, ⌘W 는 터미널 탭 닫기), 한글 조합 입력이 셸에 한 번만 가는 것, 외관을 바꾸면 터미널 색이
// 따라 바뀌는 것, 셸이 끝나면 탭에 표시되는 것, 파일 드롭이 경로로 붙는 것.

import type { ConfigView, HostInfo, KeymapFile } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import type { KeymapNative } from "../keymap/native";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { createThemeStore, type ThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { windowTerminals } from "./terminal-tabs";
import { act, endTest, it } from "../test-support/ended-test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  creates: [] as { streamId: number; params: Record<string, unknown> }[],
  inputs: [] as string[],
  cancelled: [] as number[],
  send: (_m: object) => {},
  drop: undefined as
    | ((e: {
        payload: { type: string; paths: string[]; position: { x: number; y: number } };
      }) => void)
    | undefined,
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: typeof host.drop) => {
      host.drop = handler;
      // Tauri 의 떼기처럼 자기 리스너만 뗀다 — StrictMode 가 먼저 건 구독이 늦게 떼질 때 다시 건 구독을 지우지 않게.
      return () => {
        if (host.drop === handler) host.drop = undefined;
      };
    },
  }),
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
      host.send = send;
      server.onMessage((text) => {
        const m = JSON.parse(text) as { id?: number; method: string; params: never };
        const reply = (result: unknown) => send({ id: m.id, result });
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
          case "project.get":
            return reply({ id: "p1", name: "demo", roots: ["/main"] });
          case "project.trust":
            return reply({ trusted: true, ownerId: "p1", asked: true });
          case "task.list":
            return reply([]);
          case "events.subscribe":
            return reply({ subscriptionId: next++ });
          case "terminal.create": {
            const streamId = next++;
            host.creates.push({ streamId, params: m.params });
            return reply({ streamId });
          }
          case "terminal.input":
            host.inputs.push((m.params as { data: string }).data);
            return reply(null);
          case "terminal.resize":
            return reply(null);
          case "stream.cancel":
            host.cancelled.push((m.params as { streamId: number }).streamId);
            return;
          case "stream.credit":
            return;
          default:
            return m.id === undefined
              ? undefined
              : send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      return { transport: client, close: async () => {} };
    },
  };
});

let menuAction: ((action: string) => void) | undefined;
const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: (handler) => {
    menuAction = handler;
    return () => {
      menuAction = undefined;
    };
  },
  openSettings: async () => {},
  // 창은 렌더할 때 이 함수를 잡아 둔다(App.tsx) — 마운트 뒤에 spy 를 걸면 보지 못하므로 처음부터 기록한다.
  closeWindow: vi.fn(async () => {}),
};

let root: Root | undefined;
let store: ThemeStore;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(native.closeWindow).mockClear();
  host.creates = [];
  host.inputs = [];
  host.cancelled = [];
  localStorage.clear();
  window.history.replaceState(null, "", "/?window=project&project=p1");
  activeWorktreeStore.setState({ top: "/wt" });
});

afterEach(async () => {
  await endTest();
  act(() => windowTerminals().disposeAll());
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  activeWorktreeStore.setState({ top: undefined });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function mount() {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "800px";
  document.body.append(element);
  store = createThemeStore({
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
}

async function keydown(target: Element, code: string, init: Partial<KeyboardEventInit> = {}) {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { code, key: code, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle();
}

function chunk(streamId: number, data: object) {
  host.send({ method: "stream.chunk", params: { streamId, data } });
}

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const textarea = () => document.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")!;
const tabs = () => [...document.querySelectorAll<HTMLElement>("[data-testid=terminal-tab]")];

/** ⌥F12 로 터미널을 열고 셸(`shell`)이 떴다고 알린다. 돌려주는 것은 그 스트림 id. */
async function openTerminal(shell = ["/bin/zsh", "-l"]): Promise<number> {
  await keydown(document.body, "F12", { altKey: true });
  await vi.waitFor(() => expect(host.creates).toHaveLength(1));
  const { streamId } = host.creates[0]!;
  await act(async () =>
    chunk(streamId, {
      kind: "started",
      terminalId: 1,
      pid: 10,
      shell,
      cwd: "/wt/project",
    }),
  );
  await settle();
  return streamId;
}

it("opens a tab on ⌥F12 and starts the shell in the active worktree", async () => {
  await mount();
  expect(tabs()).toHaveLength(0);
  const streamId = await openTerminal();
  expect(host.creates[0]!.params).toMatchObject({ projectId: "p1", worktree: "/wt" });
  expect(tabs().map((t) => t.textContent)).toEqual(["로컬"]);
  await act(async () => chunk(streamId, { kind: "output", data: b64("hello 가나\r\n") }));
  await settle();
  const instance = windowTerminals().active()!;
  expect(instance.term.buffer.active.getLine(0)!.translateToString(true)).toBe("hello 가나");
});

it("sends Ctrl+C to the shell but takes ⌘W to close the terminal tab, not the window", async () => {
  await mount();
  const streamId = await openTerminal();
  textarea().focus();
  await keydown(textarea(), "KeyC", { key: "c", keyCode: 67, ctrlKey: true });
  await vi.waitFor(() => expect(host.inputs).toEqual(["\x03"]));
  await keydown(textarea(), "KeyW", { key: "w", keyCode: 87, metaKey: true });
  expect(tabs()).toHaveLength(0);
  expect(host.cancelled).toEqual([streamId]);
  expect(native.closeWindow).not.toHaveBeenCalled();
});

it("hides the terminal on ⌥F12 from inside it instead of sending the key to the shell", async () => {
  await mount();
  await openTerminal();
  textarea().focus();
  const collapsed = () => document.querySelectorAll("[data-dock-collapsed]").length;
  const before = collapsed();
  // xterm 은 ⌥F12 를 셸의 이스케이프 시퀀스로 바꿔 보내고 이벤트를 멈춘다 — 양보하지 않으면 창이 이 키를 받지 못한다.
  await keydown(textarea(), "F12", { key: "F12", keyCode: 123, altKey: true });
  expect(host.inputs).toEqual([]);
  expect(windowTerminals().store.getState().tabs).toHaveLength(1);
  // 툴 윈도우 토글이 돌았다: 하단 dock 이 접힌다.
  expect(collapsed()).toBe(before + 1);
});

it("drops the menu's Close that the same ⌘W press brings after closing the terminal tab", async () => {
  await mount();
  await openTerminal();
  textarea().focus();
  await act(async () => {
    textarea().dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyW",
        key: "w",
        keyCode: 87,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    // 같은 눌림이 네이티브 메뉴의 「닫기」(window.close) accelerator 로도 왔다.
    menuAction!("window.close");
  });
  await settle();
  expect(tabs()).toHaveLength(0);
  expect(native.closeWindow).not.toHaveBeenCalled();
});

/** WebKit 이 두벌식으로 「가나다」 를 칠 때처럼: 키마다 keyCode 229 의 keydown, 조합 이벤트, 조합 중 input. */
async function composeGanada(ta: HTMLTextAreaElement) {
  ta.focus();
  const steps = ["ㄱ", "가", "간", "가나", "가낟", "가나다"];
  await act(async () => ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "" })));
  for (const text of steps) {
    await act(async () => {
      ta.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Process", code: "KeyR", keyCode: 229, bubbles: true }),
      );
      ta.value = text;
      ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: text }));
      ta.dispatchEvent(
        new InputEvent("input", { data: text, inputType: "insertCompositionText", bubbles: true }),
      );
    });
  }
  await act(async () =>
    ta.dispatchEvent(new CompositionEvent("compositionend", { data: "가나다" })),
  );
  await settle();
}

it("sends a Korean composition to the shell once, as composed", async () => {
  await mount();
  await openTerminal();
  await composeGanada(textarea());
  expect(host.inputs.join("")).toBe("가나다");
  expect(host.inputs).toEqual(["가나다"]);
});

it("still sends a composition once after the terminal is attached again", async () => {
  await mount();
  await openTerminal();
  const terminals = windowTerminals();
  const first = terminals.store.getState().activeId!;
  const instance = terminals.active()!;
  const attach = vi.spyOn(instance, "attach");
  // 다른 탭으로 갔다가 돌아온다 — 첫 탭의 xterm 이 다시 붙는다.
  await act(async () => void terminals.open());
  await settle();
  await act(async () => terminals.activate(first));
  await settle();
  // 툴 윈도우를 숨겼다(터미널 안에서 ⌥F12) 다시 연다.
  await keydown(instance.term.textarea!, "F12", { key: "F12", keyCode: 123, altKey: true });
  await keydown(document.body, "F12", { altKey: true });
  // 처음 붙은 뒤에 건 스파이다 — 한 번이라도 불렸으면 다시 붙은 것이다.
  expect(attach).toHaveBeenCalled();
  expect(terminals.active()).toBe(instance);
  await composeGanada(instance.term.textarea!);
  expect(host.inputs).toEqual(["가나다"]);
});

it("repaints open terminals when the appearance changes", async () => {
  await mount();
  await openTerminal();
  const theme = parseTheme(defaultTheme);
  const term = windowTerminals().active()!.term;
  expect(term.options.theme?.background).toBe(theme.variants.light!["terminal.background"]);
  expect(term.options.theme?.blue).toBe(theme.variants.light!["terminal.ansi.blue"]);
  await act(async () => store.getState().setPreference("dark"));
  await settle();
  expect(term.options.theme?.background).toBe(theme.variants.dark!["terminal.background"]);
  expect(term.options.theme?.blue).toBe(theme.variants.dark!["terminal.ansi.blue"]);
});

it("marks the tab when the shell exits", async () => {
  await mount();
  const streamId = await openTerminal();
  await act(async () => {
    chunk(streamId, { kind: "exited", code: 0 });
    host.send({ method: "stream.end", params: { streamId, status: "completed" } });
  });
  await settle();
  expect(tabs()[0]!.dataset.ended).toBe("true");
  expect(tabs()[0]!.textContent).toContain("종료됨");
});

it("goes to a tab from anywhere on its head and keeps renaming and closing apart", async () => {
  await mount();
  const streamId = await openTerminal();
  const terminals = windowTerminals();
  const first = terminals.store.getState().activeId!;
  await act(async () => {
    chunk(streamId, { kind: "exited", code: 0 });
    host.send({ method: "stream.end", params: { streamId, status: "completed" } });
  });
  let second = 0;
  await act(async () => void (second = terminals.open()));
  await settle();
  const active = () => terminals.store.getState().activeId;
  const click = async (el: Element) => {
    await act(async () => (el as HTMLElement).click());
    await settle();
  };
  const head = tabs()[0]!;
  const ended = [...head.querySelectorAll("span")].find((s) => s.textContent === "종료됨")!;
  for (const el of [head, ended]) {
    await act(async () => terminals.activate(second));
    await click(el);
    expect(active()).toBe(first);
  }
  const tab = head.querySelector<HTMLElement>("[role=tab]")!;
  expect(tab.tagName).toBe("BUTTON");
  expect(tab.getAttribute("aria-selected")).toBe("true");
  expect(tab.querySelector("button")).toBeNull();
  // 이름을 고치는 칸을 눌러도 고치기가 끝나지 않는다.
  await act(async () => tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  const input = head.querySelector("input")!;
  expect(document.activeElement).toBe(input);
  await click(input);
  expect(head.querySelector("input")).toBe(input);
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await settle();
  // 보지 않는 탭을 닫아도 보던 탭이 남는다.
  await act(async () => terminals.activate(second));
  await click(head.querySelector('[aria-label$="닫기"]')!);
  expect(tabs()).toHaveLength(1);
  expect(active()).toBe(second);
});

it("opens a menu on right click, but leaves the click to a program that takes the mouse", async () => {
  await mount();
  const streamId = await openTerminal();
  const items = () =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((e) => e.dataset.menu);
  const rightClick = async (init: MouseEventInit = {}) => {
    await act(async () =>
      document
        .querySelector("[data-testid=terminal-view]")!
        .dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ...init }),
        ),
    );
    await settle();
  };
  // vim · htop 처럼 마우스를 받는 프로그램.
  await act(async () => chunk(streamId, { kind: "output", data: b64("\x1b[?1000hhi") }));
  await settle();
  await rightClick();
  expect(items()).toEqual([]);
  await rightClick({ shiftKey: true });
  expect(items()).toEqual(["copy", "paste"]);
  const readText = vi.fn(async () => "붙인 글");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
  await act(async () => document.querySelector<HTMLElement>("[data-menu=paste]")!.click());
  await vi.waitFor(() => expect(host.inputs.join("")).toBe("붙인 글"));
});

it("pastes the quoted paths of files dropped on the terminal", async () => {
  await mount();
  await openTerminal();
  await vi.waitFor(() => expect(host.drop).toBeDefined());
  const view = document.querySelector<HTMLElement>("[data-testid=terminal-view]")!.parentElement!;
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 400, 800, 200));
  // Retina: 드롭 위치는 물리 픽셀(CSS 의 2배)로 온다. (20, 900) → CSS (10, 450) 은 터미널 안.
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
  await act(async () =>
    host.drop!({
      payload: { type: "drop", paths: ["/a/b.txt", "/a/my file.txt"], position: { x: 20, y: 900 } },
    }),
  );
  await settle();
  // 위치(물리 픽셀 / devicePixelRatio)가 터미널 밖이면 붙이지 않는다.
  await act(async () =>
    host.drop!({ payload: { type: "drop", paths: ["/x"], position: { x: 20, y: 10 } } }),
  );
  await settle();
  expect(host.inputs.join("")).toBe("/a/b.txt '/a/my file.txt' ");
});

it("quotes dropped paths for the terminal's shell and pastes none it cannot take safely", async () => {
  await mount();
  await openTerminal(["/opt/homebrew/bin/fish", "-l"]);
  await vi.waitFor(() => expect(host.drop).toBeDefined());
  const view = document.querySelector<HTMLElement>("[data-testid=terminal-view]")!.parentElement!;
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  const drop = (paths: string[]) =>
    act(async () => host.drop!({ payload: { type: "drop", paths, position: { x: 10, y: 10 } } }));
  // POSIX 식 따옴표면 fish 에서 `echo pwned` 가 따옴표 밖으로 나오는 이름.
  await drop([String.raw`/a/x\';echo pwned;#`]);
  await settle();
  expect(host.inputs.join("")).toBe(String.raw`'/a/x\\\';echo pwned;#' `);
  // 개행이 든 경로가 하나라도 있으면 아무것도 붙이지 않고 알린다.
  await drop(["/a/ok", "/a/new\nline"]);
  await settle();
  expect(host.inputs.join("")).toBe(String.raw`'/a/x\\\';echo pwned;#' `);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "이 셸에 안전하게 입력할 수 없는 경로가 있어 붙여넣지 않았습니다",
    ),
  );
});
