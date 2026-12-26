// @vitest-environment happy-dom
// 새 탭 화면을 진짜 Host 에 이어 다른 머신의 링크를 본다. 가짜 Host 로는 화면이 놓은 링크를 Host 가 닫는 것이 보이지 않는다. Rust 시험
// (src-tauri/src/mcp_tests/new_tab_links.rs)이 Host 를 띄우고 이 파일을 돌린다 — 따로 돌리면 모두 건너뛴다.

import { connect } from "node:net";
import { createInterface } from "node:readline";

import type { Transport } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import type { bundledTranslator } from "../i18n/testing";
import { mcpStrings } from "../mcp/strings";
import { showEverything } from "../test-support/on-screen";
import { fakeTabsNative } from "../test-support/tabs";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import type { WelcomeNative } from "./native";
import { welcomeStrings } from "./strings";

const port = Number(process.env.PW_TEST_HOST_PORT);

/** 첫 줄을 보내고 답 한 줄을 받는다. 그 뒤의 줄은 `onLine` 이 받는다. */
const dial = vi.hoisted(() => ({
  open: undefined as unknown as (first: object) => Promise<{
    answer: Record<string, unknown> | null;
    send(line: string): void;
    onLine(listener: (line: string) => void): void;
    onClose(listener: () => void): void;
    end(): void;
  }>,
}));
dial.open = (first) =>
  new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const listeners = new Set<(line: string) => void>();
    const closers = new Set<() => void>();
    let answered = false;
    socket.on("error", reject);
    socket.on("close", () => closers.forEach((f) => f()));
    createInterface({ input: socket }).on("line", (line) => {
      if (answered) return listeners.forEach((f) => f(line));
      answered = true;
      resolve({
        answer: JSON.parse(line),
        send: (text) => void socket.write(`${text}\n`),
        onLine: (f) => void listeners.add(f),
        onClose: (f) => void closers.add(f),
        end: () => socket.destroy(),
      });
    });
    socket.write(`${JSON.stringify(first)}\n`);
  });

vi.mock("../tauri-transport", () => ({
  connectHost: async (target: object) => {
    const line = await dial.open(target);
    if (line.answer?.refused) throw new Error(String(line.answer.refused));
    const messages = new Set<(text: string) => void>();
    const closes = new Set<() => void>();
    line.onLine((text) => messages.forEach((f) => f(text)));
    line.onClose(() => closes.forEach((f) => f()));
    const transport: Transport = {
      send: line.send,
      onMessage: (f) => (messages.add(f), () => messages.delete(f)),
      onClose: (f) => (closes.add(f), () => closes.delete(f)),
    };
    return { transport, close: async () => line.end() };
  },
}));

const control = async (command: string) => (await dial.open({ control: command })).answer;

/** 시험의 Host 에는 번역이 없어 화면은 메시지 id 를 보인다. */
const ids = ((id: string) => id) as ReturnType<typeof bundledTranslator>;
const T = welcomeStrings(ids);
const A = mcpStrings(ids).approval;
const noop = () => () => {};
const native = {
  openProjectWindow: async () => {},
  openProjectBeside: async () => {},
  openFileWindow: async () => {},
  takePendingFindProject: async () => null,
  onFindProjectRequested: noop,
  pickFolder: async () => null,
  reveal: async () => {},
  onDragDrop: noop,
  pathKind: async () => "dir" as const,
} satisfies WelcomeNative;

let root: Root | undefined;

const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text);
const nav = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("nav button, nav a")].find((b) =>
    b.textContent?.startsWith(text),
  )!;
const row = () =>
  document.querySelector<HTMLElement>("[data-testid=overview-request][data-origin='SHA256:mini']");
/** 기다리다 말면 화면에 있던 글을 함께 알린다. */
const soon = <X,>(check: () => X) =>
  vi.waitFor(check, { timeout: 10_000, interval: 20 }).catch((error: unknown) => {
    throw new Error(`${String(error)}\non screen: ${document.body.textContent}`);
  });

async function connectHere() {
  nav(T.nav.remoteHosts).click();
  await soon(() => expect(button(T.remote.connect)).toBeDefined());
  button(T.remote.connect)!.click();
  await soon(() => expect(button(T.remote.disconnect)).toBeDefined());
}

/** `mini` 의 에이전트가 청한 끝. 줄이 뜨기 전에 끝난 것(새 탭이 아직 그 머신을 듣지 않는다)은 다시 청한다. */
async function asked() {
  for (;;) {
    const outcome = control("ask") as Promise<{ error: boolean; text: string }>;
    let ended = false;
    void outcome.then(() => (ended = true));
    await soon(() => expect(ended || row() !== null).toBe(true));
    if (row()) return outcome;
  }
}

async function saysItDisconnected(outcome: Promise<{ error: boolean; text: string }>) {
  await soon(() => {
    expect(row()?.querySelector("[role=status]")?.textContent).toBe(
      T.overview.stale(T.overview.justNow),
    );
    expect(row()!.querySelectorAll("button")).toHaveLength(0);
    expect(row()!.textContent).toContain("far-app");
  });
  expect((await outcome).error).toBe(true);
}

describe.runIf(port > 0)("the new tab on a real host", () => {
  beforeEach(async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    showEverything();
    const element = document.createElement("div");
    document.body.append(element);
    const store = createThemeStore({
      system: { current: () => "light", subscribe: noop },
      storage: { read: () => undefined, write: () => {} },
      theme: parseTheme(defaultTheme),
      apply: () => {},
    });
    root = createRoot(element);
    root.render(
      <ThemeStoreProvider store={store}>
        <App
          kind="welcome"
          native={{
            syncMenu: async () => {},
            onMenuAction: noop,
            openSettings: async () => {},
            closeWindow: async () => {},
          }}
          welcomeNative={native}
          tabsNative={fakeTabsNative().native}
        />
      </ThemeStoreProvider>,
    );
    await soon(() => expect(nav(T.nav.remoteHosts)).toBeDefined());
  });

  afterEach(async () => {
    await control("otherWindowLeaves");
    await control("reachable");
    root?.unmount();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the link while the person goes to the overview to answer", async () => {
    await connectHere();
    const outcome = asked();
    nav(T.overview.title).click();
    // 링크를 놓는 화면이면 이 사이에 요청이 거부로 끝난다.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const deny = [...row()!.querySelectorAll("button")].find((b) => b.textContent === A.deny)!;
    deny.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect((await outcome).text).toContain("was denied in Pitwall");
  });

  it("a request loses its buttons when the person disconnects the machine", async () => {
    await connectHere();
    const outcome = asked();
    await soon(() => expect(row()).not.toBeNull());
    button(T.remote.disconnect)!.click();
    await saysItDisconnected(outcome);
    // 붙잡은 것도 놓았다 — 다시 [연결] 이다.
    await soon(() => expect(button(T.remote.connect)).toBeDefined());
  });

  it("a request loses its buttons when the app lets the link go", async () => {
    await control("otherWindowHolds");
    const outcome = asked();
    await soon(() => expect(row()).not.toBeNull());
    await control("otherWindowLeaves");
    await saysItDisconnected(outcome);
  });

  it("a request loses its buttons when the machine drops the link", async () => {
    await connectHere();
    const outcome = asked();
    await soon(() => expect(row()).not.toBeNull());
    await control("peerDrops");
    await saysItDisconnected(outcome);
  });
});
