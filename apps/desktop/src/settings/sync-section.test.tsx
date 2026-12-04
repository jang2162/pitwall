// @vitest-environment happy-dom
// 설정 > 동기화(19-v1-plan V1-30): 충돌 키를 고르면 고른 쪽과 그때 본 세 값을 `sync.run` 의 `resolutions` 로 넘기고, Host 가 맞춘
// 결과로 충돌 화면을 닫는다. 검토 대기는 하나씩 · 전부 받기 · 버리기(`sync.review.*`), 값은 글로만 그린다. 첫 켜기에서 Host 가
// `firstSyncChoice` 로 멈추면 세 갈래를 물어 `first` 로 다시 부른다. 가짜 Host 는 엔진을 흉내 내지 않는다 — 받은 고르기를 가짜
// 파일에 놓기만 하고, 돌려줄 값은 시험이 정한다(병합 · 쓰기는 crates/pw-sync 의 시험).

import type {
  HostInfo,
  Project,
  SyncConflict,
  SyncReport,
  SyncReviewItem,
  SyncRunParams,
  SyncStatus,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { act, endTest, it } from "../test-support/ended-test";
import type { SettingsNative } from "./native";
import { settingsStrings } from "./strings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  locale: "ko",
  /** `sync.status` 가 차례로 돌려줄 상태(마지막 것은 계속). */
  statuses: [] as import("@pitwall/rpc-client").SyncStatus[],
  /** 다음 `sync.run` 들이 차례로 돌려줄 결과. 비면 맞춘 결과. */
  runs: [] as import("@pitwall/rpc-client").SyncReport[],
  review: [] as import("@pitwall/rpc-client").SyncReviewItem[],
  /** 가짜 파일(키 → 값 글): `sync.run` 의 고르기를 놓는다. */
  file: {} as Record<string, string | null>,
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
            return reply(i18nState(host.locale));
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
            return reply([] as Project[]);
          case "sync.status":
            return reply(host.statuses.length > 1 ? host.statuses.shift() : host.statuses[0]);
          case "sync.configure": {
            const p = m.params as { repo: string | null; enabled: boolean };
            const now = { ...host.statuses[0]!, repo: p.repo, enabled: p.enabled };
            host.statuses = [now];
            return reply(now);
          }
          case "sync.run": {
            const p = m.params as SyncRunParams;
            for (const r of p.resolutions ?? []) host.file[r.key] = r[r.pick];
            return reply(host.runs.shift() ?? synced());
          }
          case "sync.review.list":
            return reply(host.review);
          case "sync.review.accept":
          case "sync.review.discard": {
            const ids = (m.params as { ids: string[] | null }).ids;
            const done = host.review.filter((r) => ids === null || ids.includes(r.id));
            host.review = host.review.filter((r) => !done.includes(r));
            return reply({ done: done.map((r) => r.id), failed: [], remaining: host.review });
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

const AT = Date.UTC(2026, 11, 4, 3, 0);
const REPO = "git@example.com:me/pitwall-settings.git";
const S = (locale = "ko") => settingsStrings(bundledTranslator(locale)).sync;

function status(over: Partial<SyncStatus> = {}): SyncStatus {
  return {
    repo: REPO,
    enabled: true,
    includeProjects: true,
    lastSyncedCommit: "abc",
    last: null,
    running: false,
    reviewPending: 0,
    device: "laptop",
    ...over,
  };
}

function report(over: Partial<SyncReport> = {}): SyncReport {
  return {
    outcome: "synced",
    at: AT,
    written: [],
    pushed: false,
    commit: "def",
    conflicts: [],
    ignored: [],
    error: null,
    review: [],
    ...over,
  };
}

const synced = () => report({ written: ["settings.toml"] });

const CONFLICTS: SyncConflict[] = [
  {
    file: "settings.toml",
    key: "editor.font_size",
    local: "16",
    remote: "14",
    base: "13",
  },
  {
    file: "keymap.toml",
    key: "bindings.save",
    local: '"cmd+s"',
    remote: null,
    base: '"ctrl+s"',
  },
];

const HOSTILE = '"<img src=x onerror=alert(1)>"';

const REVIEW: SyncReviewItem[] = [
  {
    id: "settings.toml#lsp.rust.args",
    file: "settings.toml",
    key: "lsp.rust.args",
    local: '["--a"]',
    remote: HOSTILE,
    from: "desktop",
    at: AT,
    changed: true,
  },
  {
    id: "projects/p/run/dev.toml",
    file: "projects/p/run/dev.toml",
    key: null,
    local: null,
    remote: 'command = "make"\n',
    from: null,
    at: AT,
    changed: false,
  },
];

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
  host.locale = "ko";
  host.calls = [];
  host.statuses = [status()];
  host.runs = [];
  host.review = [];
  host.file = {};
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
const part = () => document.querySelector<HTMLElement>('[data-setting="sync"]')!;
const button = (scope: HTMLElement, action: string) =>
  scope.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!;
const calls = (method: string) =>
  host.calls.filter((c) => c.method === method).map((c) => c.params);

async function mount(locale = "ko") {
  host.locale = locale;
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
  await vi.waitFor(() => expect(part().querySelector("[data-sync-review]")).toBeTruthy());
  await vi.waitFor(() => expect(part().textContent).toContain(S(locale).title));
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
  await settle();
}

it("sends only the picked values with what was seen and closes the conflicts once synced", async () => {
  host.statuses = [
    status({ last: report({ outcome: "conflicts", commit: null, conflicts: CONFLICTS }) }),
  ];
  await mount();
  const Y = S();
  const screen = part().querySelector<HTMLElement>("[data-sync-conflicts]")!;
  const row = (id: string) => screen.querySelector<HTMLElement>(`[data-conflict="${id}"]`)!;
  const font = row("settings.toml#editor.font_size");
  // 키마다 세 값이 글로 보인다(없는 값은 「없음」).
  expect(font.querySelector('[data-value="local"]')!.textContent).toBe("16");
  expect(font.querySelector('[data-value="remote"]')!.textContent).toBe("14");
  expect(font.querySelector('[data-value="base"]')!.textContent).toBe("13");
  const save = row("keymap.toml#bindings.save");
  expect(save.querySelector('[data-value="remote"]')!.textContent).toBe(Y.none);
  // 모든 키를 고르기 전에는 동기화하지 않는다.
  const apply = button(screen, "resolve");
  await click(font.querySelector<HTMLInputElement>('[data-pick="remote"]')!);
  expect(apply.disabled).toBe(true);
  await click(save.querySelector<HTMLInputElement>('[data-pick="base"]')!);
  expect(apply.disabled).toBe(false);
  expect(calls("sync.run")).toEqual([]);

  await click(apply);
  expect(calls("sync.run")).toEqual([
    {
      resolutions: [
        {
          file: "settings.toml",
          key: "editor.font_size",
          pick: "remote",
          local: "16",
          remote: "14",
          base: "13",
        },
        {
          file: "keymap.toml",
          key: "bindings.save",
          pick: "base",
          local: '"cmd+s"',
          remote: null,
          base: '"ctrl+s"',
        },
      ],
      first: null,
    },
  ]);
  // 고른 값만 놓였다 — 이 기기 값(16 · "cmd+s")이 아니다.
  expect(host.file).toEqual({ "editor.font_size": "14", "bindings.save": '"ctrl+s"' });
  await vi.waitFor(() => expect(part().querySelector("[data-sync-conflicts]")).toBeNull());
  expect(part().querySelector("[data-sync-last]")!.getAttribute("data-sync-last")).toBe("synced");
});

it("takes or discards one item or all of them and draws received values as text only", async () => {
  host.review = [...REVIEW];
  await mount();
  const Y = S();
  const list = () => part().querySelector<HTMLElement>("[data-sync-review]")!;
  const item = (id: string) => list().querySelector<HTMLElement>(`[data-review="${id}"]`)!;
  await vi.waitFor(() => expect(item(REVIEW[0]!.id)).toBeTruthy());
  expect(list().textContent).toContain(Y.review.title(2));
  const args = item(REVIEW[0]!.id);
  // 받은 값은 HTML 로 해석하지 않는다.
  expect(args.querySelector('[data-value="remote"]')!.textContent).toBe(HOSTILE);
  expect(document.querySelector("img")).toBeNull();
  expect(args.querySelector("[data-changed]")!.textContent).toBe(Y.review.changed);
  expect(args.textContent).toContain(Y.review.from("desktop", ""));
  const run = item(REVIEW[1]!.id);
  expect(run.textContent).toContain(Y.review.wholeFile);
  expect(run.querySelector('[data-value="local"]')!.textContent).toBe(Y.none);

  await click(button(args, "accept"));
  expect(calls("sync.review.accept")).toEqual([{ ids: [REVIEW[0]!.id] }]);
  await vi.waitFor(() => expect(item(REVIEW[0]!.id)).toBeNull());
  await click(button(item(REVIEW[1]!.id), "discard"));
  expect(calls("sync.review.discard")).toEqual([{ ids: [REVIEW[1]!.id] }]);
  await vi.waitFor(() => expect(list().textContent).toContain(Y.review.none));

  // 여럿이면 전부 받기 · 전부 버리기.
  host.review = [...REVIEW];
  await act(async () => {
    root!.unmount();
  });
  document.body.innerHTML = "";
  await mount();
  await vi.waitFor(() => expect(button(list(), "discard-all")).toBeTruthy());
  await click(button(list(), "discard-all"));
  expect(calls("sync.review.discard").at(-1)).toEqual({ ids: null });
  host.review = [...REVIEW];
  await act(async () => {
    root!.unmount();
  });
  document.body.innerHTML = "";
  await mount();
  await vi.waitFor(() => expect(button(list(), "accept-all")).toBeTruthy());
  await click(button(list(), "accept-all"));
  expect(calls("sync.review.accept").at(-1)).toEqual({ ids: null });
});

describe("first sync", () => {
  for (const first of ["overwriteRepository", "takeRepository", "merge"] as const) {
    it(`asks how to start when the repository holds settings, then syncs with ${first}`, async () => {
      host.statuses = [status({ repo: null, enabled: false, lastSyncedCommit: null, device: "" })];
      host.runs = [
        report({
          outcome: "failed",
          commit: null,
          error: { reason: "firstSyncChoice", message: "both hold settings" },
        }),
      ];
      await mount();
      const Y = S();
      const input = part().querySelector<HTMLInputElement>("[data-sync-repo]")!;
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        set.call(input, REPO);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click(button(part(), "enable"));
      expect(calls("sync.configure")).toEqual([
        { repo: REPO, enabled: true, includeProjects: null },
      ]);
      expect(calls("sync.run")).toEqual([{ resolutions: [], first: null }]);
      const ask = part().querySelector<HTMLElement>("[data-sync-first]")!;
      expect(ask.textContent).toContain(Y.first.title);
      for (const label of [Y.first.overwriteRepository, Y.first.takeRepository, Y.first.merge]) {
        expect(ask.textContent).toContain(label);
      }
      await click(button(ask, first));
      expect(calls("sync.run").at(-1)).toEqual({ resolutions: [], first });
      await vi.waitFor(() => expect(part().querySelector("[data-sync-first]")).toBeNull());
    });
  }
});

it("turns sync off but keeps the repository address", async () => {
  await mount();
  await click(button(part(), "disable"));
  expect(calls("sync.configure")).toEqual([{ repo: REPO, enabled: false, includeProjects: null }]);
  await vi.waitFor(() => expect(part().textContent).toContain(S().off));
  expect(part().querySelector<HTMLInputElement>("[data-sync-repo]")!.value).toBe(REPO);
});

it("shows a sync that is already running at startup until it ends", async () => {
  host.statuses = [
    status({ running: true }),
    status({ running: true }),
    status({ running: true }),
    status(),
  ];
  await mount();
  expect(part().querySelector("[data-sync-running]")!.textContent).toBe(S().running);
  expect(button(part(), "run").disabled).toBe(true);
  await vi.waitFor(() => expect(part().querySelector("[data-sync-running]")).toBeNull(), {
    timeout: 3000,
  });
  expect(button(part(), "run").disabled).toBe(false);
});

it("names the failure reason and shows git's words as text", async () => {
  host.statuses = [
    status({
      last: report({
        outcome: "failed",
        commit: null,
        error: { reason: "remoteMoved", message: "remote: <b>rejected</b>" },
      }),
    }),
  ];
  await mount();
  const last = part().querySelector<HTMLElement>("[data-sync-last]")!;
  expect(last.textContent).toContain(S().reason.remoteMoved);
  expect(last.querySelector("[data-sync-message]")!.textContent).toBe("remote: <b>rejected</b>");
  expect(last.querySelector("b")).toBeNull();
});

// 문장: 화면의 글이 고른 UI 언어의 것이다(빠진 id 는 src/i18n/resources.test.ts 가 언어마다 본다).
describe("strings", () => {
  for (const locale of ["ko", "en"]) {
    it(`draws the sync section in ${locale}`, async () => {
      host.statuses = [
        status({ last: report({ outcome: "conflicts", commit: null, conflicts: CONFLICTS }) }),
      ];
      host.review = [REVIEW[0]!];
      await mount(locale);
      const Y = S(locale);
      await vi.waitFor(() => expect(part().textContent).toContain(Y.review.title(1)));
      const text = part().textContent!;
      for (const s of [
        Y.title,
        Y.intro,
        Y.twoWays,
        Y.network,
        Y.repo,
        Y.run,
        Y.disable,
        Y.device("laptop"),
        Y.conflicts.title,
        Y.conflicts.local,
        Y.conflicts.remote,
        Y.conflicts.base,
        Y.conflicts.apply,
        Y.review.intro,
        Y.review.accept,
        Y.review.discard,
      ]) {
        expect(text).toContain(s);
      }
      // 두 언어의 글은 서로 다르다(폴백으로 같은 글이 나오지 않는다).
      expect(S("ko").title).not.toBe(S("en").title);
    });
  }
});
