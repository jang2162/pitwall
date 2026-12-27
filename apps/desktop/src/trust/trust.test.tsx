// @vitest-environment happy-dom
// 프로젝트 창(App kind="project", `?project=p1`)을 가짜 Host 에 붙여 신뢰 흐름을 본다: 처음 여는 프로젝트에서 다이얼로그가 한 번
// 뜨고, 「신뢰」 를 누르면 상태바 표시가 사라지며 다시 열어도 묻지 않는다. 다른 창이 먼저 물었으면 묻지 않고 상태바에서 연다.

import type { ConfigView, HostInfo, KeymapFile, Project, ProjectTrust } from "@pitwall/rpc-client";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { bundledTranslator } from "../i18n/testing";
import type { KeymapNative } from "../keymap/native";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { projectStrings } from "../layout/strings";
import { TRUST_SAVE_WAIT_MS, trustName } from "./trust";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const host = vi.hoisted(() => ({
  /** Host 레지스트리의 신뢰 행. 없으면 아직 묻지 않음. */
  trust: undefined as boolean | undefined,
  claims: 0,
  sets: [] as boolean[],
  /** `project.storage` 의 상태. readOnly · memory 면 쓰기 둘이 `STORAGE_UNAVAILABLE` 로 거절된다. */
  storage: "ok" as "ok" | "memory",
  /** 참이면 `project.setTrust` 를 저장하되 답하지 않는다(답하지 않는 연결 — V1 실기 2회차 F-1). */
  setHangs: false,
  /** 받은 `project.setTrust` 요청의 id(차례대로). */
  setIds: [] as number[],
  /** 받은 `request.cancel` 의 요청 id(차례대로). */
  cancels: [] as number[],
  /** 있으면 `project.setTrust` 가 이 오류로 거절한다. */
  setError: undefined as { code: number; message: string; data?: string } | undefined,
  emit: (_topic: string, _payload: unknown) => {},
  /** `project.get` 의 이름 · 루트. */
  name: "demo",
  roots: ["/work/demo"],
  /** `project.get` 을 실패로 답한다. */
  projectFails: false,
  /** `project.get` 을 받은 수. */
  projectGets: 0,
  /** 있으면 `project.get` 의 답을 붙잡아 둔다 — 부르면 답한다. */
  heldProject: undefined as (() => void)[] | undefined,
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  return {
    connectHost: async () => {
      const [client, server] = pair();
      const subs = new Map<number, { projectId?: string; topics: string[] }>();
      let next = 1;
      const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      const state = (): ProjectTrust => ({
        projectId: "p1",
        ownerId: "p1",
        state: host.trust === undefined ? "unknown" : host.trust ? "trusted" : "untrusted",
      });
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
          // 상태바의 브랜치 항목(src/git/branch-state.ts)이 묻는다 — 이 시험은 저장소 없음으로 답한다.
          case "git.refs":
            return reply({
              workTree: null,
              head: null,
              branches: [],
              remoteBranches: [],
              tags: [],
              unsupported: null,
              broken: [],
            });
          case "git.operation":
            return reply({ operation: null });
          case "host.info":
            return reply({
              hostId: "local",
              kind: "local",
              version: "0",
              os: "t",
              arch: "t",
            } satisfies HostInfo);
          case "task.list":
            return reply([]);
          case "project.get": {
            host.projectGets++;
            if (host.projectFails)
              return send({ id: m.id, error: { code: -32602, message: "unknown project" } });
            const answer = () =>
              reply({
                id: "p1",
                name: host.name,
                host: "local",
                roots: host.roots,
                favorite: false,
                tags: [],
                configMode: "repository",
                slug: "demo",
                createdAt: 1,
                openedAt: null,
              } satisfies Project);
            if (host.heldProject) return void host.heldProject.push(answer);
            return answer();
          }
          case "project.trust":
            return reply(state());
          case "project.storage":
            return reply(
              host.storage === "ok"
                ? { kind: "ok", path: "/data/state.db" }
                : { kind: "memory", path: "/data/state.db", reason: "locked" },
            );
          case "project.claimTrustPrompt": {
            host.claims += 1;
            if (host.storage !== "ok")
              return send({
                id: m.id,
                error: { code: -32003, message: "storage unavailable", data: "locked" },
              });
            const first = host.trust === undefined;
            if (first) host.trust = false;
            return reply(first);
          }
          case "project.setTrust": {
            if (host.setError) return send({ id: m.id, error: host.setError });
            const { trusted } = m.params as { trusted: boolean };
            host.setIds.push(m.id!);
            host.sets.push(trusted);
            host.trust = trusted;
            if (host.setHangs) return;
            reply(state());
            return host.emit("project.changed", { kind: "trust", projectId: "p1" });
          }
          case "events.subscribe": {
            const id = next++;
            subs.set(id, m.params as { projectId?: string; topics: string[] });
            return reply({ subscriptionId: id });
          }
          case "events.unsubscribe":
            return reply(null);
          case "request.cancel":
            return void host.cancels.push((m.params as { id: number }).id);
          default:
            return send({ id: m.id, error: { code: -32601, message: `no ${m.method}` } });
        }
      });
      host.emit = (topic, payload) => {
        for (const [subscriptionId, s] of subs) {
          if (s.projectId !== undefined || !s.topics.includes(topic)) continue;
          send({
            method: "events.event",
            params: { subscriptionId, projectId: null, topic, payload },
          });
        }
      };
      return { transport: client, close: async () => {} };
    },
  };
});

const native: KeymapNative = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
};

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  host.trust = undefined;
  host.claims = 0;
  host.sets = [];
  host.setError = undefined;
  host.setHangs = false;
  host.setIds = [];
  host.cancels = [];
  host.storage = "ok";
  host.name = "demo";
  host.roots = ["/work/demo"];
  host.projectFails = false;
  host.heldProject = undefined;
  host.projectGets = 0;
  localStorage.clear();
});

afterEach(() => {
  unmount();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

/** 화면이 바뀌기를 기다린다. 느린 러너에서는 `settle` 의 20ms 안에 Host 의 답이 화면까지 오지 않는다. */
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5_000 });

function unmount() {
  act(() => root?.unmount());
  root = undefined;
}

/** 앱처럼 StrictMode 로 띄운다(src/main.tsx). */
async function mount() {
  const claims = host.claims;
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
      <StrictMode>
        <ThemeStoreProvider store={store}>
          <App kind="project" native={native} />
        </ThemeStoreProvider>
      </StrictMode>,
    ),
  );
  await eventually(() => expect(host.claims).toBeGreaterThan(claims));
  await settle();
}

const dialog = () => document.querySelector<HTMLElement>("[data-testid=trust-dialog]");
const trustStatus = () => document.querySelector<HTMLElement>("[data-testid=status-trust]");

async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("누를 요소가 없다");
  await act(async () => element.click());
  await settle();
}

function button(label: string): HTMLButtonElement | undefined {
  return [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
}

async function findAndRun(label: string) {
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyA",
        key: "KeyA",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await settle();
  const input = document.querySelector<HTMLInputElement>("[cmdk-input]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, label);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const item = () =>
    [...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) =>
      e.textContent?.startsWith(label),
    );
  // 없는 액션을 찾는 시험도 있어 기본 시한(1초)만 기다린다.
  await vi.waitFor(() => expect(item()).toBeDefined());
  await click(item());
}

it("asks once for a new project, and trusting it clears the status item for good", async () => {
  await mount();
  expect(host.claims).toBe(1);
  await eventually(() => expect(dialog()?.textContent).toContain("‘demo’ 프로젝트를 신뢰할까요?"));
  await eventually(() => expect(trustStatus()?.textContent).toBe("신뢰하지 않은 프로젝트"));

  await click(button("신뢰"));
  await eventually(() => expect(trustStatus()).toBeNull());
  expect(host.sets).toEqual([true]);
  expect(dialog()).toBeNull();

  // 다시 열어도 묻지 않는다.
  unmount();
  await mount();
  expect(host.claims).toBe(2);
  expect(dialog()).toBeNull();
  expect(trustStatus()).toBeNull();
});

// 실기 V1 1회차 O-1: 질문 제목은 프로젝트 id 가 아니라 이름이다. 프로젝트를 읽기 전에는 띄우지 않고, 이름이 비었으면 폴더 이름,
// 읽지 못했으면 이름 없는 제목이다.
it("asks once the project is read, naming it, and never shows its id", async () => {
  host.heldProject = [];
  await mount();
  expect(host.claims).toBe(1);
  expect(dialog()).toBeNull();
  const held = host.heldProject;
  host.heldProject = undefined;
  await act(async () => held.forEach((answer) => answer()));
  await settle();
  await eventually(() => expect(dialog()?.textContent).toContain("‘demo’ 프로젝트를 신뢰할까요?"));
  expect(dialog()?.textContent).not.toContain("p1");
});

it("names the project by its folder when the registry has no name", async () => {
  host.name = " ";
  host.roots = ["/work/sample/"];
  await mount();
  await eventually(() =>
    expect(dialog()?.textContent).toContain("‘sample’ 프로젝트를 신뢰할까요?"),
  );
});

it("asks without a name when the project cannot be read", async () => {
  host.projectFails = true;
  await mount();
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("이 프로젝트를 신뢰할까요?"));
  expect(dialog()?.textContent).not.toContain("p1");
});

// V1 e2e1-b 리뷰: 읽지 못한 프로젝트를 다시 읽기 시작해도(TanStack Query 가 실패 수를 0 으로 되돌린다) 질문은 사라지지 않고, 읽히면
// 이름으로 바뀐다. 되돌림은 재시도가 다 끝난 뒤의 새 읽기에서만 일어난다(재시도하는 동안의 무효화는 그 읽기를 이어 받는다) — 앱의
// 쿼리 기본값(처음 + 재시도 3회, 백오프 1 + 2 + 4 초)이 끝나기를 호출 수로 기다린다.
it("keeps asking while a project it could not read is read again, and names it once read", async () => {
  host.projectFails = true;
  await mount();
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("이 프로젝트를 신뢰할까요?"));
  await vi.waitFor(() => expect(host.projectGets).toBe(4), { timeout: 15_000 });
  await settle();
  host.projectFails = false;
  host.heldProject = [];
  const held = host.heldProject;
  await act(async () => host.emit("project.changed", { kind: "trust", projectId: "p1" }));
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
  await settle();
  expect(dialog()?.textContent).toContain("이 프로젝트를 신뢰할까요?");
  host.heldProject = undefined;
  await act(async () => held.forEach((answer) => answer()));
  await vi.waitFor(() => expect(dialog()?.textContent).toContain("‘demo’ 프로젝트를 신뢰할까요?"));
});

// 이 머신 프로젝트는 Windows 데스크톱에서 `\` 경로다(원격 Host 는 유닉스뿐). 루트가 `/` 하나면 폴더 이름이 없어 이름 없는 제목이다.
it("names a project by its folder on either kind of path", () => {
  const named = (roots: string[]) => trustName({ name: "", roots });
  expect(named(["C:\\work\\demo\\"])).toBe("demo");
  expect(named(["/work/sample/"])).toBe("sample");
  expect(named(["/"])).toBeUndefined();
  expect(named([])).toBeUndefined();
  expect(trustName(undefined)).toBeUndefined();
});

it("words the trust question in both languages", () => {
  const ko = projectStrings(bundledTranslator("ko")).trust;
  const en = projectStrings(bundledTranslator("en")).trust;
  expect(ko.titleUnnamed).toBe("이 프로젝트를 신뢰할까요?");
  expect(en.titleUnnamed).toBe("Trust this project?");
  expect(ko.title("demo")).toContain("demo");
  expect(en.title("demo")).toContain("demo");
});

it("does not ask when another window already did, and opens the dialog from the status bar", async () => {
  host.trust = false;
  await mount();
  expect(host.claims).toBe(1);
  expect(dialog()).toBeNull();

  await eventually(() => expect(trustStatus()).not.toBeNull());
  await click(trustStatus());
  expect(dialog()).not.toBeNull();
  await click(button("신뢰하지 않음"));
  await eventually(() => expect(dialog()).toBeNull());
  expect(host.sets).toEqual([false]);
  expect(trustStatus()).not.toBeNull();
});

it("untrusts from an action and reports a failed save", async () => {
  host.trust = true;
  await mount();
  expect(trustStatus()).toBeNull();
  await findAndRun("이 프로젝트 신뢰 해제");
  await eventually(() => expect(trustStatus()).not.toBeNull());
  expect(host.sets).toEqual([false]);

  // 그사이 레지스트리가 잠겨 메모리로 떨어졌다: 저장이 거절되면 저장소 상태를 다시 읽어 항목이 바뀐다.
  host.setError = { code: -32003, message: "storage unavailable", data: "the registry is locked" };
  await click(trustStatus());
  host.storage = "memory";
  await click(button("신뢰"));
  await eventually(() => expect(trustStatus()?.textContent).toBe("신뢰를 저장할 수 없음"));
  expect(document.body.textContent).toContain("프로젝트 신뢰를 저장하지 못했습니다");
  expect(document.body.textContent).toContain("the registry is locked");
});

// V1 실기 2회차 F-1: 다른 머신이 신뢰를 저장하고도 답이 오지 않으면 두 버튼이 영영 잠겼다. 상한까지만 기다리고, 넘으면 다이얼로그를
// 풀고 까닭을 알리며 신뢰를 다시 읽는다 — 저장됐으면 상태바가 그 값을 따른다.
it("stops waiting for a trust save that gets no answer, says why, and reads the trust again", async () => {
  await mount();
  await eventually(() => expect(button("신뢰")).toBeDefined());
  host.setHangs = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => button("신뢰")!.click());
  await act(async () => vi.advanceTimersByTimeAsync(TRUST_SAVE_WAIT_MS - 1));
  expect(host.sets).toEqual([true]);
  expect(button("신뢰")?.disabled).toBe(true);
  expect(button("신뢰하지 않음")?.disabled).toBe(true);
  const cancelledSets = () => host.cancels.filter((id) => host.setIds.includes(id));
  expect(cancelledSets()).toEqual([]);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  await settle();
  // 기다리기를 멈추며 그 요청을 거둔다 — Host 에 `request.cancel` 이 간다(리뷰 R-3).
  expect(host.setIds).toHaveLength(1);
  expect(cancelledSets()).toEqual(host.setIds);
  expect(dialog()).toBeNull();
  expect(document.body.textContent).toContain("프로젝트 신뢰를 저장하지 못했습니다");
  expect(document.body.textContent).toContain(
    "15초 동안 응답이 없습니다. 저장되었는지 상태바의 신뢰 표시에서 확인하세요.",
  );
  // Host 는 저장했다 — 다시 읽은 신뢰가 상태바 항목을 걷는다.
  await eventually(() => expect(trustStatus()).toBeNull());
});

it("words the no-answer reason in both languages", () => {
  const seconds = TRUST_SAVE_WAIT_MS / 1000;
  expect(projectStrings(bundledTranslator("ko")).trust.noAnswer(seconds)).toBe(
    "15초 동안 응답이 없습니다. 저장되었는지 상태바의 신뢰 표시에서 확인하세요.",
  );
  expect(projectStrings(bundledTranslator("en")).trust.noAnswer(seconds)).toBe(
    "No answer for 15 seconds, so it stopped waiting. Check the trust item in the status bar to see whether it was saved",
  );
});

it("neither asks nor offers trust when the registry cannot be saved", async () => {
  host.storage = "memory";
  await mount();
  expect(host.claims).toBe(1);
  expect(dialog()).toBeNull();
  await eventually(() => expect(trustStatus()?.textContent).toBe("신뢰를 저장할 수 없음"));
  const item = trustStatus();
  expect(item?.tagName).toBe("SPAN");
  await click(item);
  expect(dialog()).toBeNull();
  await findAndRun("이 프로젝트 신뢰…").catch(() => {});
  expect(dialog()).toBeNull();
  expect(host.sets).toEqual([]);
});

it("focuses 신뢰하지 않음 first, so Enter or Space right after the dialog opens does not trust", async () => {
  await mount();
  await eventually(() => expect(button("신뢰하지 않음")).toBeDefined());
  expect(document.activeElement).toBe(button("신뢰하지 않음"));

  // 브라우저는 포커스된 단추에 Enter · Space 가 오면 그 단추를 누른다(happy-dom 은 이 기본 동작이 없어 직접 누른다).
  // IME 조합 중의 Enter 도 같은 단추로 가므로 포커스가 신뢰 쪽이 아니면 신뢰가 되지 않는다.
  await click(document.activeElement as HTMLElement);
  expect(host.sets).toEqual([false]);
  expect(host.trust).toBe(false);
  expect(trustStatus()).not.toBeNull();
});

it("trusts only after moving focus to 신뢰", async () => {
  await mount();
  await eventually(() => expect(button("신뢰")).toBeDefined());
  button("신뢰")!.focus();
  expect(document.activeElement).toBe(button("신뢰"));
  await click(document.activeElement as HTMLElement);
  expect(host.sets).toEqual([true]);
  expect(host.trust).toBe(true);
});
