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
  /**
   * 첫 동기화를 흉내 낼 때 켠다: 기준이 없는 동안 `first` 도 `resolutions` 도 없는 `sync.run` 은 `firstSyncChoice` 로 멈춘다
   * (엔진 계약 — 리뷰 B1: 기준 없는 해소는 `first` 없이 와도 합치기로 읽는다).
   */
  firstPending: false,
  /** 다음 받기 · 버리기 결과의 빠진 비밀 수. */
  dropped: 0,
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
            if (host.firstPending && !p.first && (p.resolutions ?? []).length === 0) {
              return reply(firstAsk());
            }
            for (const r of p.resolutions ?? []) host.file[r.key] = r[r.pick];
            const result = host.runs.shift() ?? synced();
            if (result.outcome === "synced") host.firstPending = false;
            return reply(result);
          }
          case "sync.review.list":
            return reply(host.review);
          case "sync.review.accept":
          case "sync.review.discard": {
            const ids = (m.params as { ids: string[] | null }).ids;
            const done = host.review.filter((r) => ids === null || ids.includes(r.id));
            host.review = host.review.filter((r) => !done.includes(r));
            return reply({
              done: done.map((r) => r.id),
              failed: [],
              remaining: host.review,
              secretsDropped: host.dropped,
            });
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
const firstAsk = () =>
  report({
    outcome: "failed",
    commit: null,
    error: { reason: "firstSyncChoice", message: "both hold settings" },
  });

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
    reasked: false,
    secretsDropped: 0,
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
    // 버린 버전을 다른 기기가 또 바꿔 다시 묻는 것(V1 실기 3회차 O-21).
    reasked: true,
    secretsDropped: 2,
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
  host.firstPending = false;
  host.dropped = 0;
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
  await vi.waitFor(() => expect(part().textContent).toContain(S(locale).title));
  await vi.waitFor(() => expect(calls("sync.review.list").length).toBeGreaterThan(0));
  await settle();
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
  await click(font.querySelector<HTMLInputElement>('input[value="remote"]')!);
  expect(apply.disabled).toBe(true);
  await click(save.querySelector<HTMLInputElement>('input[value="base"]')!);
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
  // 검토하는 동안 또 바뀐 것과 버린 뒤 다시 묻는 것은 다른 글이다(V1 실기 3회차 O-21).
  expect(args.querySelector("[data-changed]")!.textContent).toBe(Y.review.changed);
  expect(args.querySelector("[data-reasked]")).toBeNull();
  expect(args.textContent).toContain(Y.review.from("desktop", ""));
  const run = item(REVIEW[1]!.id);
  expect(run.querySelector("[data-reasked]")!.textContent).toBe(Y.review.reasked);
  expect(run.querySelector("[data-changed]")).toBeNull();
  expect(Y.review.reasked).not.toBe(Y.review.changed);
  expect(run.textContent).toContain(Y.review.wholeFile);
  expect(run.querySelector('[data-value="local"]')!.textContent).toBe(Y.none);

  await click(button(args, "accept"));
  expect(calls("sync.review.accept")).toEqual([{ ids: [REVIEW[0]!.id] }]);
  await vi.waitFor(() => expect(item(REVIEW[0]!.id)).toBeNull());
  await click(button(item(REVIEW[1]!.id), "discard"));
  expect(calls("sync.review.discard")).toEqual([{ ids: [REVIEW[1]!.id] }]);
  await vi.waitFor(() => expect(document.querySelector("[data-sync-review]")).toBeNull());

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

// V1 실기 3회차 O-20: 끈 뒤에도 검토 대기 목록과 [받기] · [버리기] 가 보였다. 끈 동안에는 숨기고 남은 수만 알리며, 대기 자료는
// 지우지 않는다 — 같은 저장소로 다시 켜면 그대로 보인다(다른 저장소로 켜면 비운다).
it("hides the review list and its buttons while sync is off and keeps the items", async () => {
  host.review = [...REVIEW];
  await mount();
  const Y = S();
  const list = () => part().querySelector<HTMLElement>("[data-sync-review]")!;
  await vi.waitFor(() => expect(list().querySelectorAll("[data-review]").length).toBe(2));

  await click(button(part(), "disable"));
  await vi.waitFor(() => expect(button(part(), "enable")).toBeTruthy());
  expect(list().querySelectorAll("[data-review]").length).toBe(0);
  for (const action of ["accept", "discard", "accept-all", "discard-all"])
    expect(part().querySelector(`button[data-action="${action}"]`)).toBeNull();
  expect(list().textContent).not.toContain(Y.review.intro);
  expect(list().querySelector("[data-sync-review-kept]")!.textContent).toBe(Y.review.kept(2));
  // 숨겼을 뿐 버리지 않았다.
  expect(calls("sync.review.discard")).toEqual([]);
  expect(host.review).toHaveLength(2);

  await click(button(part(), "enable"));
  await vi.waitFor(() => expect(list().querySelectorAll("[data-review]").length).toBe(2));
  expect(list().querySelector("[data-sync-review-kept]")).toBeNull();
});

// V1 실기 3회차 후속 리뷰 권고 3: 끈 동안 남은 검토 대기는 같은 저장소로 켤 때만 돌아온다(다른 주소로 켜면 비운다). 영어는
// 하나일 때 단수다.
it("says the kept review items come back with the same repository, in the singular and the plural", async () => {
  const en = S("en");
  expect(en.review.kept(1)).toMatch(
    /^1 unreviewed change remains\. Turn sync on again with the same repository to review it\.$/,
  );
  expect(en.review.kept(2)).toMatch(
    /^2 unreviewed changes remain\. Turn sync on again with the same repository to review them\.$/,
  );
  const ko = S("ko");
  expect(ko.review.kept(1)).toMatch(
    /^검토하지 않은 변경 1개가 남아 있습니다\. 같은 저장소로 다시 켜면 /,
  );
  expect(ko.review.kept(3)).toMatch(
    /^검토하지 않은 변경 3개가 남아 있습니다\. 같은 저장소로 다시 켜면 /,
  );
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

// 리뷰 B1: 「합치기」 로 시작해 충돌이 나면 고르기는 `first` 없이 해소만 싣고, Host 가 그것을 합치기로 읽어 맞춘다 — 첫 동기화
// 질문이 다시 나오지 않고 충돌 화면이 닫힌다.
it("finishes a first sync that merged into conflicts once the keys are picked", async () => {
  host.statuses = [status({ lastSyncedCommit: null })];
  host.firstPending = true;
  host.runs = [report({ outcome: "conflicts", commit: null, conflicts: [CONFLICTS[0]!] })];
  await mount();
  await click(button(part(), "run"));
  const ask = part().querySelector<HTMLElement>("[data-sync-first]")!;
  await click(button(ask, "merge"));
  expect(calls("sync.run").at(-1)).toEqual({ resolutions: [], first: "merge" });
  const screen = part().querySelector<HTMLElement>("[data-sync-conflicts]")!;
  await click(screen.querySelector<HTMLInputElement>('input[value="remote"]')!);
  await click(button(screen, "resolve"));
  expect(calls("sync.run").at(-1)).toMatchObject({
    resolutions: [{ key: "editor.font_size", pick: "remote" }],
  });
  expect(host.file).toEqual({ "editor.font_size": "14" });
  await vi.waitFor(() =>
    expect(part().querySelector("[data-sync-last]")!.getAttribute("data-sync-last")).toBe("synced"),
  );
  expect(part().querySelector("[data-sync-first]")).toBeNull();
  expect(part().querySelector("[data-sync-conflicts]")).toBeNull();
});

// 리뷰 B2: 받으면 빠지는 이 기기 비밀은 수만 알린다(검토 항목 · 받기 결과 · 동기화 결과).
it("tells how many of this machine's secrets taking a change drops", async () => {
  host.statuses = [status({ last: report({ secretsDropped: 3 }) })];
  host.review = [REVIEW[1]!];
  host.dropped = 2;
  await mount();
  const Y = S();
  const last = part().querySelector<HTMLElement>("[data-sync-last]")!;
  expect(last.querySelector("[data-sync-secrets-dropped]")!.textContent).toBe(Y.secretsDropped(3));
  const list = part().querySelector<HTMLElement>("[data-sync-review]")!;
  await vi.waitFor(() => expect(list.querySelector("[data-secrets-dropped]")).toBeTruthy());
  expect(list.querySelector("[data-secrets-dropped]")!.textContent).toBe(
    Y.review.secretsDropped(2),
  );
  expect(part().querySelector(`[data-review="${REVIEW[0]!.id}"]`)).toBeNull();
  await click(button(list, "accept"));
  await vi.waitFor(() =>
    expect(list.querySelector("[data-sync-secrets-dropped]")!.textContent).toBe(
      Y.secretsDropped(2),
    ),
  );
});

// 델타 리뷰 R-d: 받기 뒤의 빠진 비밀 알림은 다음 동기화 결과가 오면 사라진다.
it("clears the dropped-secrets notice once the next sync reports", async () => {
  host.review = [REVIEW[1]!];
  host.dropped = 2;
  await mount();
  const list = part().querySelector<HTMLElement>("[data-sync-review]")!;
  await vi.waitFor(() => expect(button(list, "accept")).toBeTruthy());
  await click(button(list, "accept"));
  await vi.waitFor(() => expect(list.querySelector("[data-sync-secrets-dropped]")).toBeTruthy());
  await click(button(part(), "run"));
  await vi.waitFor(() =>
    expect(part().querySelector("[data-sync-last]")!.getAttribute("data-sync-last")).toBe("synced"),
  );
  expect(part().querySelector("[data-sync-secrets-dropped]")).toBeNull();
});

// 델타 리뷰 R-b: 빠진 비밀 문장은 단수 · 복수가 언어마다 맞다(같은 ftl 로 만든 글끼리 견주지 않고 글로 단언).
it("words the dropped-secrets count in the singular and the plural", async () => {
  const en = S("en");
  expect(en.secretsDropped(1)).toMatch(
    /^1 secret was removed from this machine.* Enter it again\.$/,
  );
  expect(en.secretsDropped(2)).toMatch(
    /^2 secrets were removed from this machine.* Enter them again\.$/,
  );
  expect(en.review.secretsDropped(1)).toMatch(
    /^Accepting this removes 1 secret from .* Enter it again afterwards\.$/,
  );
  expect(en.review.secretsDropped(2)).toMatch(
    /^Accepting this removes 2 secrets from .* Enter them again afterwards\.$/,
  );
  const ko = S("ko");
  expect(ko.secretsDropped(1)).toMatch(/^이 기기의 비밀 값 1개가 삭제되었습니다/);
  expect(ko.secretsDropped(2)).toMatch(/^이 기기의 비밀 값 2개가 삭제되었습니다/);
  expect(ko.review.secretsDropped(1)).toMatch(/^수락하면 이 기기의 비밀 값 1개가 삭제됩니다/);
  expect(ko.review.secretsDropped(3)).toMatch(/^수락하면 이 기기의 비밀 값 3개가 삭제됩니다/);
});

// 리뷰 R2: 이미 도는 동기화와 겹친 결과는 오류 줄로만 — 보이던 충돌 화면이 남는다.
it("keeps the conflicts on screen when a sync is already running", async () => {
  host.statuses = [
    status({ last: report({ outcome: "conflicts", commit: null, conflicts: CONFLICTS }) }),
  ];
  host.runs = [
    report({ outcome: "failed", commit: null, error: { reason: "busy", message: "busy" } }),
  ];
  await mount();
  await click(button(part(), "run"));
  expect(part().querySelector("[data-sync-conflicts]")).toBeTruthy();
  expect(part().textContent).toContain(S().actionFailed(S().reason.busy));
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

    it(`draws the first-sync question, review list and off state in ${locale}`, async () => {
      host.statuses = [
        status({
          enabled: false,
          running: true,
          last: report({ ...firstAsk(), written: ["keymap.toml"], ignored: [IGNORED] }),
        }),
      ];
      host.review = [...REVIEW];
      await mount(locale);
      const Y = S(locale);
      // 꺼져 있는 동안 검토 대기는 수만 보인다(O-20).
      await vi.waitFor(() => expect(part().textContent).toContain(Y.review.kept(2)));
      const text = part().textContent!;
      for (const s of [
        Y.enable,
        Y.off,
        Y.running,
        Y.reason.firstSyncChoice,
        Y.lastWritten("keymap.toml"),
        Y.message,
        Y.ignored(`${IGNORED.file}: ${IGNORED.key}`),
        Y.first.title,
        Y.first.intro,
        ...FIRST_KEYS.flatMap((k) => [Y.first[k], Y.first[`${k}Note`]]),
      ]) {
        expect(text).toContain(s);
      }
      expect(text).not.toContain(Y.review.intro);
      expect(part().querySelector("[data-review]")).toBeNull();

      host.statuses = [status()];
      await act(async () => {
        root!.unmount();
      });
      document.body.innerHTML = "";
      await mount(locale);
      await vi.waitFor(() => expect(part().textContent).toContain(Y.review.title(2)));
      const list = part().textContent!;
      for (const s of [
        Y.review.wholeFile,
        Y.review.changed,
        Y.review.reasked,
        Y.review.acceptAll,
        Y.review.discardAll,
        Y.review.local,
        Y.review.remote,
        Y.review.fromUnknown(when(locale)),
        Y.review.secretsDropped(2),
      ]) {
        expect(list).toContain(s);
      }
    });

    it(`draws a synced result and an action failure in ${locale}`, async () => {
      host.statuses = [status({ last: report({ pushed: true, secretsDropped: 1 }) })];
      host.runs = [
        report({ outcome: "failed", commit: null, error: { reason: "busy", message: "busy" } }),
      ];
      await mount(locale);
      const Y = S(locale);
      const text = part().textContent!;
      expect(text).toContain(Y.lastPushed);
      expect(text).toContain(Y.secretsDropped(1));
      expect(text).toContain(Y.lastSynced(when(locale), 0));
      await click(button(part(), "run"));
      expect(part().textContent).toContain(Y.actionFailed(Y.reason.busy));
    });
  }
});

const when = (locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(AT));
const FIRST_KEYS = ["overwriteRepository", "takeRepository", "merge"] as const;
const IGNORED = { file: "settings.toml", key: "synctest.env.X" };
