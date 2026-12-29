// @vitest-environment happy-dom
// 프로젝트 창 전체를 진짜 Host 에 잇고 흐름 하나를 화면에서 만들어 끝까지 돌린다. Rust 시험(src-tauri/src/mcp_tests/flow_screen.rs)이 Host 와 DB 를
// 띄우고 이 파일을 돌린다 — 따로 돌리면 모두 건너뛴다. 그림의 끌기 대신 키보드로도 되는 길(목록 · 양식)만 쓴다.

import { connect } from "node:net";
import { createInterface } from "node:readline";

import type { Transport } from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { showEverything } from "../test-support/on-screen";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";

const port = Number(process.env.PW_TEST_HOST_PORT);

/** Host 가 받지 않은 연결. 화면에는 「연결 중」 으로만 보인다. */
const refusals = vi.hoisted((): string[] => []);
const dial = vi.hoisted(() => ({
  open: undefined as unknown as (first: object) => Promise<{
    answer: Record<string, unknown>;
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
    const line = await dial.open({ target });
    if (line.answer.refused) {
      refusals.push(`${JSON.stringify(target)}: ${String(line.answer.refused)}`);
      throw new Error(String(line.answer.refused));
    }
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

const noop = () => () => {};
let root: Root | undefined;

const q = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const id = (name: string) => q(`[data-testid="${name}"]`);
/** 화면의 글(스타일은 빼고). */
const shown = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll("style, script, .xterm")) el.remove();
  return copy.textContent;
};
const soon = <X,>(check: () => X) =>
  vi.waitFor(check, { timeout: 10_000, interval: 20 }).catch((error: unknown) => {
    throw new Error(`${String(error)}\nrefused: ${refusals.join("; ")}\non screen: ${shown()}`);
  });
/** 화면이 바뀔 때마다 보고, 될 때까지 기다린다. 시간을 재지 않는다 — 멈추면 시험의 상한이 끝낸다. */
const appears = (check: () => boolean) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (!check()) return;
      seen.disconnect();
      resolve();
    };
    const seen = new MutationObserver(look);
    seen.observe(document, { subtree: true, childList: true, attributes: true });
    look();
  });
/** 화면에 번역이 없어(시험의 Host) 글은 메시지 id 다. */
const field = (label: string) =>
  soon(() => {
    const found = [...document.querySelectorAll("label")].find((l) =>
      [label, `${label}*`, `${label} *`].includes(l.textContent?.trim() ?? ""),
    );
    const el =
      (found?.htmlFor && document.getElementById(found.htmlFor)) || q(`[aria-label="${label}"]`);
    expect(el, label).toBeTruthy();
    return el as HTMLInputElement | HTMLSelectElement;
  });
async function fill(label: string, value: string) {
  const el = await field(label);
  if (el instanceof HTMLSelectElement)
    await soon(() => expect([...el.options].map((o) => o.value)).toContain(value));
  const proto = Object.getPrototypeOf(el) as object;
  let at: object | null = proto;
  while (at && !Object.getOwnPropertyDescriptor(at, "value")) at = Object.getPrototypeOf(at);
  Object.getOwnPropertyDescriptor(at!, "value")!.set!.call(el, value);
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}
/** 키보드의 누름(`detail` 0). */
const press = (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
};
/** 단계를 더하고 그 양식이 열리기를 기다린다. 고른 단계 뒤에 이어진다. */
const KINDS = ["query", "command", "ssh", "confirm"] as const;
async function add(kind: (typeof KINDS)[number] | { flow: string }, expected: string) {
  const buttons = [...document.querySelectorAll('[aria-label="flow-add"] button')];
  press(
    typeof kind === "string"
      ? buttons[KINDS.indexOf(kind)]
      : buttons.find((b) => b.textContent === kind.flow),
  );
  await soon(() => expect(id("flow-form")?.dataset.step).toBe(expected));
}
const enabled = (el: () => HTMLElement | null) =>
  soon(() => expect(el()).toHaveProperty("disabled", false));

describe.runIf(port > 0)("a flow made in the window", () => {
  beforeEach(async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    showEverything();
    const { projectId } = await control("project");
    window.history.replaceState(null, "", `/?window=project&project=${String(projectId)}`);
    const element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
    root.render(
      <ThemeStoreProvider
        store={createThemeStore({
          system: { current: () => "light", subscribe: noop },
          storage: { read: () => undefined, write: () => {} },
          theme: parseTheme(defaultTheme),
          apply: () => {},
        })}
      >
        <App
          kind="project"
          native={{
            syncMenu: async () => {},
            onMenuAction: noop,
            openSettings: async () => {},
            closeWindow: async () => {},
            guardClose: noop,
          }}
        />
      </ThemeStoreProvider>,
    );
  });
  afterEach(() => {
    root?.unmount();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** 새 흐름의 편집기를 연다. */
  async function make(name: string) {
    const button = () => q<HTMLButtonElement>('[data-tool-window-button="flow"]');
    // 첫 화면을 다 그려야 단추가 켜진다. 바쁜 러너에서는 그것만 10초를 넘는다.
    await appears(() => button()?.disabled === false);
    // Host 에 붙고 저장된 배치를 되살리는 동안의 누름은 되돌아간다. 켜질 때까지 누른다.
    await soon(() => {
      const tool = button();
      if (tool?.getAttribute("aria-pressed") !== "true") tool?.click();
      expect(id("flow-list")).toBeTruthy();
    });
    press(id("flow-list")!.querySelector('[aria-label="flow-new"]'));
    await fill("flow-name", name);
    const create = () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="flow-new"] button')].find(
        (b) => b.textContent === "flow-create",
      ) ?? null;
    await enabled(create);
    press(create());
    await soon(() => expect(id("flow-settings")).toBeTruthy());
  }
  async function saved() {
    const save = () => id("flow-save");
    await soon(() => expect(id("flow-problems")!.textContent).toContain("flow-no-problem"));
    await enabled(save);
    press(save());
    // 저장하는 동안에도 꺼져 있다. 글자가 「저장 중」 에서 돌아와야 파일이 있다.
    await soon(() => {
      expect(save()).toHaveProperty("disabled", true);
      expect(save()!.textContent).toBe("flow-save");
    });
  }

  it("goes from an empty list to changed rows, and values stay text", async () => {
    await make("Reissue");
    await fill("flow-input-id", "month");
    const addInput = () =>
      [...id("flow-settings")!.querySelectorAll("button")].find(
        (b) => b.textContent === "flow-add-input",
      )!;
    await enabled(addInput);
    press(addInput());
    await soon(() => expect(q('[role="group"][aria-label="month"]')).toBeTruthy());

    await add("query", "query");
    await fill("flow-connection", "db");
    await fill("flow-sql", "select id from invoices where month = :month and status = 'failed'");
    await fill(":month", "${inputs.month}");

    await add("command", "command");
    await fill("flow-program", "sh");
    await fill("flow-args", "-c\ncat > in.json; cat out.json");
    await fill("flow-stdin", "${steps.query.rows}");
    await fill("flow-output", "json");

    await add("confirm", "confirm");
    await fill("flow-message", "Go on?");
    await fill("flow-show 1", "#json:command");
    await fill("flow-show 1: flow-value-field-name", "files");

    await add("query", "query-2");
    await fill("flow-connection", "db");
    await fill("flow-sql", "update invoices set status = 'ready', path = :path where id = :id");
    press(q('[data-testid="flow-form"] input[role="switch"]'));
    await fill("flow-batch", "#json:command");
    await fill("flow-batch: flow-value-field-name", "files");
    for (const name of ["id", "path"]) {
      await fill(`:${name}`, "#item");
      await fill(`:${name}: flow-value-field-name`, name);
    }
    await fill("flow-expect-each", "1");

    await saved();
    const { flow: text } = await control("files");
    expect(text).toContain('batch = "${steps.command.json.files}"');
    expect(text).toContain('needs = ["confirm"]');

    // 자리만 옮기면 흐름 파일은 그대로다.
    press(
      [...document.querySelectorAll('[data-testid="flow-document"] button')].find(
        (b) => b.textContent === "flow-arrange",
      ),
    );
    await vi.waitFor(async () => expect((await control("files")).layout).toContain("query-2"), {
      timeout: 5000,
    });
    expect((await control("files")).flow).toBe(text);

    const go = () => id("flow-run");
    await enabled(go);
    press(go());
    await fill("month", "2026-11");
    const run = () => q('[data-answer="run"]');
    await soon(() =>
      expect(document.querySelectorAll('[data-testid="flow-plan-step"]')).toHaveLength(4),
    );
    // 몇 번 도는지와 몇 행이 바뀌는지가 보인다.
    expect(id("flow-plan-batch")).toBeTruthy();
    expect(id("flow-plan-expect")!.textContent).toBe("flow-plan-expect-each");
    expect((await control("rows")).rows).toEqual([
      [17, "failed", null],
      [18, "failed", null],
      [19, "ready", null],
    ]);
    await enabled(run);
    press(run());

    const ask = () => id("flow-ask");
    await soon(() => expect(ask()).toBeTruthy());
    expect(ask()!.textContent).toContain("drop table invoices");
    expect(document.activeElement).toBe(q('[data-answer="stop"]'));
    const proceed = () => q('[data-answer="go"]');
    await enabled(proceed);
    press(proceed());

    const { nasty } = await control("project");
    await vi.waitFor(
      async () =>
        expect((await control("rows")).rows).toEqual([
          [17, "ready", nasty],
          [18, "ready", "b.pdf"],
          [19, "ready", null],
        ]),
      { timeout: 10_000 },
    );
    // 앞 단계의 행이 명령의 표준 입력으로 갔다.
    expect((await control("files")).stdin).toEqual([{ id: 17 }, { id: 18 }]);
    await soon(() => expect(id("flow-ask")).toBeNull());
  }, 60_000);

  it("calls a flow and a server, fails, and goes on without doing the finished part again", async () => {
    const { nasty, marker } = await control("project");
    await make("Outer");
    await soon(() => expect(q('[aria-label="flow-add"]')!.textContent).toContain("Inner"));
    await add({ flow: "Inner" }, "inner");
    await fill("id", "#typed");
    await fill("id: flow-type-value", "19");

    await add("ssh", "ssh");
    await fill("flow-host", "box");
    // 처음에는 표시만 남기고 실패한다.
    await fill(
      "flow-script",
      'if [ ! -e "$2" ]; then touch "$2"; echo not yet >&2; exit 3; fi\nprintf "%s" "$1"',
    );
    await fill("flow-args", `\${steps.inner.outputs.said}\n${String(marker)}`);

    await add("query", "query");
    await fill("flow-connection", "db");
    await fill("flow-sql", "update invoices set path = :path where id = 17");
    press(q('[data-testid="flow-form"] input[role="switch"]'));
    await fill(":path", "${steps.ssh.text}");
    await fill("flow-expect", "1");
    await saved();

    const steps = () => document.querySelectorAll('[data-testid="flow-plan-step"]').length;
    await enabled(() => id("flow-run"));
    press(id("flow-run"));
    // 부르는 흐름의 단계 둘까지 다섯이다.
    await soon(() => expect(steps()).toBe(5));
    expect(id("flow-plan-address")!.textContent).toMatch(/@/);
    await enabled(() => q('[data-answer="run"]'));
    press(q('[data-answer="run"]'));

    await enabled(() => id("flow-resume"));
    const rows = async () => (await control("rows")).rows as unknown[][];
    expect((await rows())[2]).toEqual([19, "readyx", null]);
    press(id("flow-resume"));
    await soon(() => expect(steps()).toBe(2));
    // 끝난 흐름이 준 값이 실제로 무엇인지 보인다.
    expect(id("flow-known-written")!.textContent).toBe("${steps.inner.outputs.said}");
    expect(id("flow-known-text")!.textContent).toContain("drop table invoices");
    const go = () => q('[data-answer="resume"]');
    await enabled(go);
    const button = go();
    press(button);
    press(button);
    await vi.waitFor(async () => expect((await rows())[0]).toEqual([17, "failed", nasty]), {
      timeout: 15_000,
    });
    expect((await rows())[2]).toEqual([19, "readyx", null]);
    await soon(() => expect(id("flow-resume-confirm")).toBeNull());
  }, 60_000);
});
