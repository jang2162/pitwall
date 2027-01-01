// @vitest-environment happy-dom
// 통합 검색에서 실행 구성이 저절로 골라지는 때. 고른 줄에서 Enter 를 치면 바로 실행되므로, 이름이 같은 파일이 있으면 늘 파일이 먼저여야
// 하고, 파일의 답이 오기 전이나 아무것도 치지 않았을 때는 사람이 직접 고르기 전까지 어느 실행도 골라져 있지 않아야 한다.

import { LocalizationProvider } from "@fluent/react";
import { ActionRegistry } from "@pitwall/keymap";
import { Command } from "cmdk";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { act, endTest, it } from "../test-support/ended-test";
import {
  RUN_VALUE,
  type SearchMode,
  SearchEverywhere,
  type SearchResultsProps,
  type SearchSource,
} from "./search-everywhere";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.mock("../keymap/keymap-provider", () => ({
  useKeymap: () => ({ registry: new ActionRegistry(), runnable: () => true, shortcuts: () => [] }),
  useRegistryVersion: () => {},
  useKeymapPopup: () => {},
}));

vi.mock("../i18n/i18n-provider", () => ({ useI18n: () => ({ locales: ["ko"] }) }));

/** 시험이 답을 보낼 때까지 기다리는 결과 묶음. */
class Late {
  private state: { query?: string; names: readonly string[] } = { names: [] };
  private readonly listeners = new Set<() => void>();
  get = () => this.state;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  answer(query: string, names: readonly string[]) {
    this.state = { query, names };
    for (const l of this.listeners) l();
  }
}

const done: string[] = [];
let files: Late;
let symbols: Late;
let root: Root | undefined;

function late(id: "files" | "symbols", from: () => Late): SearchSource {
  return {
    id,
    Results: ({ query, choose, onResults, onSettled }: SearchResultsProps) => {
      const state = useSyncExternalStore(from().subscribe, from().get);
      useLayoutEffect(() => {
        if (state.query === undefined) return;
        if (state.query === query) onSettled?.();
        onResults();
      }, [state]);
      return state.names.map((name) => (
        <Command.Item
          key={name}
          value={`${id}:${name}`}
          onSelect={() => choose(() => done.push(`${id}:${name}`))}
        >
          {name}
        </Command.Item>
      ));
    },
  };
}

const runs: SearchSource = {
  id: "runs",
  Results: ({ query, choose }: SearchResultsProps) =>
    ["test", "test watch"]
      .filter((name) => name.includes(query))
      .map((name) => (
        <Command.Item
          key={name}
          value={`${RUN_VALUE}${name}`}
          onSelect={() => choose(() => done.push(`run:${name}`))}
        >
          {name}
        </Command.Item>
      )),
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  done.length = 0;
  files = new Late();
  symbols = new Late();
});
afterEach(async () => {
  await endTest();
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
const input = () => document.querySelector<HTMLInputElement>("[cmdk-input]")!;
const selected = () =>
  document.querySelector("[cmdk-item][aria-selected=true]")?.getAttribute("data-value");
const rows = () =>
  [...document.querySelectorAll("[cmdk-item]")].map((i) => i.getAttribute("data-value"));
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
async function key(name: string) {
  await act(async () => {
    input()?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, code: name }),
    );
  });
  await settle();
}
async function answer(who: Late, query: string, names: readonly string[]) {
  await act(async () => who.answer(query, names));
  await settle();
}

async function open(mode: SearchMode = "all") {
  const element = document.createElement("div");
  document.body.append(element);
  // 등록된 차례와 상관없이 파일이 위다.
  const sources = [runs, late("symbols", () => symbols), late("files", () => files)];
  function Opened() {
    const [m, setM] = useState<SearchMode | undefined>(mode);
    return <SearchEverywhere mode={m} onModeChange={setM} sources={sources} />;
  }
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <Opened />
      </LocalizationProvider>,
    ),
  );
  await settle();
}

it("does not pick a run while the files of the query are still on the way", async () => {
  await open();
  await type("test");
  expect(rows()).toEqual(["run:test", "run:test watch"]);
  expect(selected()).toBeUndefined();
  await key("Enter");
  expect(done).toEqual([]);

  await answer(files, "test", ["test"]);
  expect(rows()).toEqual(["files:test", "run:test", "run:test watch"]);
  expect(selected()).toBe("files:test");
  await key("Enter");
  expect(done).toEqual(["files:test"]);
});

it("runs the first configuration once no file has the name, and only once", async () => {
  await open();
  await type("test");
  await answer(files, "test", []);
  expect(selected()).toBe("run:test");
  await act(async () => {
    for (let i = 0; i < 2; i++)
      input().dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }),
      );
  });
  await settle();
  expect(done).toEqual(["run:test"]);
});

it("does not take the answer to an earlier query for the files of this one", async () => {
  await open();
  await type("tes");
  await type("test");
  await answer(files, "tes", []);
  expect(selected()).toBeUndefined();
  await answer(files, "test", []);
  expect(selected()).toBe("run:test");
});

it("picks no run until the person moves to one when nothing was typed", async () => {
  for (const mode of ["all", "runs"] as const) {
    await open(mode);
    expect(selected(), mode).toBeUndefined();
    await key("Enter");
    expect(done, mode).toEqual([]);
    await key("ArrowDown");
    expect(selected(), mode).toBe("run:test");
    await key("Enter");
    expect(done.splice(0), mode).toEqual(["run:test"]);
    await act(async () => root?.unmount());
    document.body.innerHTML = "";
  }
});

it("keeps the run the person moved to when more results arrive", async () => {
  await open();
  await type("test");
  await answer(files, "test", []);
  await key("ArrowDown");
  expect(selected()).toBe("run:test watch");
  await answer(symbols, "test", ["testing"]);
  expect(selected()).toBe("run:test watch");
});

it("does not pick the run under a pointer that rests where the popup opened", async () => {
  await open();
  const rest = () =>
    document
      .querySelector("[cmdk-item]")!
      .dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, screenX: 300, screenY: 200 }),
      );
  await act(async () => void rest());
  await act(async () => void rest());
  expect(selected()).toBeUndefined();
  await act(async () => {
    document
      .querySelector("[cmdk-item]")!
      .dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, screenX: 301, screenY: 200 }),
      );
  });
  await settle();
  expect(selected()).toBe("run:test");
});
