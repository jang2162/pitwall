// @vitest-environment happy-dom
// 「체크아웃 추가」 화면(18-m7-plan M7-11b ① — 완료 기준 ① · ②). StrictMode 로 그린다(test-support/strict-mode.ts).
//
// 가짜 Host 는 실제 `bundle.addMember`(crates/pw-core/src/registry/bundle/methods.rs)의 꼴과 거절 규칙대로 답한다: 모르는 머신은
// not found + `data.reason = "machineUnavailable"`, 모르는 묶음은 invalid params, 판정은 `request.cancel` 이 오면 멈추고(핸들러를
// 버린다 — 답 없음) 시간 상한을 넘기면 cancelled + `data.reason = "judgeTimedOut"`, `seconds`. 파일이 많은 경로는 `allowLarge`
// 없이는 `largeDirectory`.

import { LocalizationProvider } from "@fluent/react";
import {
  createMemoryTransportPair,
  ERROR_CODE,
  type AddBundleMemberParams,
  type ProjectBundle,
  RpcClient,
} from "@pitwall/rpc-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { act, endTest, it } from "../test-support/ended-test";
import { appStrings } from "../i18n/app-strings";
import { bundledLocalization, bundledTranslator } from "../i18n/testing";
import { HostConnectionProvider } from "../rpc/host";
import { AddCheckoutDialog, addOutcomeText, machineChoices } from "./add-checkout";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.mock("../keymap/keymap-provider", () => ({
  useKeymapPopup: () => {},
  useRegisterActions: () => {},
}));

const T = appStrings(bundledTranslator("ko")).checkoutAdd;
const MINI = "SHA256:mini";

const BUNDLE: ProjectBundle = {
  id: "p1",
  name: "web-console",
  favorite: false,
  tags: [],
  openedAt: null,
  implicit: true,
  members: [{ machine: "local", projectId: "p1", lastTarget: null }],
};

interface Fake {
  calls: { id: number; params: AddBundleMemberParams }[];
  cancels: number[];
  /** 판정 중인 요청 — 답을 정하지 않으면 걸려 있다(`request.cancel` 이 오면 지운다 — 실제 Host 는 핸들러를 버린다). */
  judging: Map<number, (answer: object) => void>;
  /** 판정의 답. 없으면 걸어 둔다. */
  judge?: (params: AddBundleMemberParams) => object | undefined;
  /** `bundle.list` 의 답. 없으면 그 메서드가 없다. */
  bundles?: ProjectBundle[];
  /** `remote.hosts.list` 의 호스트(머신 id). 없으면 그 메서드가 없다. */
  hosts?: { name: string; machine: string | null }[];
}

function fakeHost(fake: Fake): RpcClient {
  const [client, server] = createMemoryTransportPair();
  const send = (m: object) => server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
  server.onMessage((text) => {
    const m = JSON.parse(text) as { id?: number; method: string; params: never };
    if (m.method === "request.cancel") {
      const id = (m.params as { id: number }).id;
      fake.cancels.push(id);
      fake.judging.delete(id);
      return;
    }
    if (m.method === "bundle.list" && fake.bundles) return send({ id: m.id, result: fake.bundles });
    if (m.method === "remote.hosts.list" && fake.hosts)
      return send({
        id: m.id,
        result: {
          hosts: fake.hosts.map((h) => ({
            name: h.name,
            host: `${h.name}.lan`,
            user: null,
            port: null,
            source: "sshConfig",
            machine: h.machine,
            status: { state: "disconnected", byUser: false, error: null },
            lastLink: null,
          })),
          warnings: [],
        },
      });
    if (m.method !== "bundle.addMember")
      return send({ id: m.id, error: { code: ERROR_CODE.METHOD_NOT_FOUND, message: m.method } });
    const params = m.params as AddBundleMemberParams;
    fake.calls.push({ id: m.id!, params });
    if (params.bundleId !== null && params.bundleId !== undefined && params.bundleId !== "p1")
      return send({
        id: m.id,
        error: {
          code: ERROR_CODE.INVALID_PARAMS,
          message: `unknown project \`${params.bundleId}\``,
        },
      });
    if (params.machine !== MINI)
      return send({
        id: m.id,
        error: {
          code: ERROR_CODE.NOT_FOUND,
          message: "machine not connected",
          data: { reason: "machineUnavailable", machine: params.machine },
        },
      });
    const answer = fake.judge?.(params);
    if (answer) return send({ id: m.id, ...answer });
    fake.judging.set(m.id!, (a) => send({ id: m.id, ...a }));
  });
  return new RpcClient(client);
}

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

async function show(fake: Fake, over: { bundle?: ProjectBundle | undefined; pick?: boolean } = {}) {
  const added: ProjectBundle[] = [];
  const closed = vi.fn();
  const client = fakeHost(fake);
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  // `pick` 이면 머신을 정해 두지 않고 고른다 — 머신 목록(`remote.hosts.list`)은 창의 Host 범위 연결(여기서는 같은 가짜)로 읽는다.
  const dialogElement = (
    <AddCheckoutDialog
      client={client}
      bundle={"bundle" in over ? over.bundle : BUNDLE}
      machine={over.pick ? undefined : MINI}
      onClose={closed}
      onAdded={(b) => added.push(b)}
    />
  );
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <QueryClientProvider client={new QueryClient()}>
          {over.pick ? (
            <HostConnectionProvider
              connection={{ target: { hostId: "local" }, key: "local", client }}
            >
              {dialogElement}
            </HostConnectionProvider>
          ) : (
            dialogElement
          )}
        </QueryClientProvider>
      </LocalizationProvider>,
    ),
  );
  await settle();
  return { added, closed };
}

const dialog = () => document.querySelector<HTMLElement>("[data-testid=add-checkout-dialog]");
const button = (text: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text);
const status = () => document.querySelector("[data-testid=add-checkout-running]")?.textContent;
const result = () => document.querySelector("[data-testid=add-checkout-result]")?.textContent;

async function typePath(path: string) {
  const input = dialog()!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, path);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(b: HTMLButtonElement | undefined) {
  expect(b).toBeDefined();
  await act(async () => b!.click());
  await settle();
}

const newFake = (judge?: Fake["judge"]): Fake => ({
  calls: [],
  cancels: [],
  judging: new Map(),
  judge,
});

describe("AddCheckoutDialog", () => {
  it("shows progress while adding and its [Cancel] cancels that request on the host", async () => {
    const fake = newFake();
    const { added, closed } = await show(fake);
    await typePath("  /home/me/web-console  ");
    await click(button(T.submit));
    // 머신은 이름이 아니라 머신 id 로, 묶음은 창의 묶음으로 간다. 경로의 앞뒤 공백은 뺀다.
    expect(fake.calls.map((c) => c.params)).toEqual([
      { bundleId: "p1", machine: MINI, path: "/home/me/web-console", allowLarge: null },
    ]);
    expect(status()).toBe(T.running(MINI));
    expect(button(T.submit)).toBeUndefined();
    expect(fake.judging.size).toBe(1);

    await click(button(T.cancel));
    expect(fake.cancels).toEqual([fake.calls[0]!.id]);
    expect(fake.judging.size).toBe(0);
    expect(status()).toBeUndefined();
    expect(result()).toBe(T.cancelled);
    // 대화상자는 남는다 — 다시 할 수 있다. 더해지지도 닫히지도 않았다.
    expect(dialog()).not.toBeNull();
    expect(added).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
  });

  // 리뷰 2: 진행 중에 Esc(Radix 의 닫기)로 닫아도 그 요청을 취소한다 — 닫은 뒤 판정이 끝나 멤버가 붙지 않게.
  it("cancels the running request when the dialog is closed with Esc", async () => {
    const fake = newFake();
    const { added, closed } = await show(fake);
    await typePath("/home/me/web-console");
    await click(button(T.submit));
    expect(fake.judging.size).toBe(1);
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
      );
    });
    await settle();
    expect(closed).toHaveBeenCalled();
    expect(fake.cancels).toEqual([fake.calls[0]!.id]);
    expect(fake.judging.size).toBe(0);
    expect(added).toEqual([]);
  });

  // 리뷰 R1: 붙이기 단계에 든 뒤의 취소는 요청만 끝낸다 — 그때 묶음에 그 머신이 붙었으면 「취소했다」 만 말하지 않는다.
  it("says the checkout was added anyway when the cancel came after it attached", async () => {
    const fake = newFake();
    await show(fake);
    await typePath("/home/me/web-console");
    await click(button(T.submit));
    fake.bundles = [
      {
        ...BUNDLE,
        id: "b-9",
        implicit: false,
        members: [...BUNDLE.members, { machine: MINI, projectId: "r1", lastTarget: null }],
      },
    ];
    await click(button(T.cancel));
    expect(fake.cancels).toHaveLength(1);
    expect(result()).toBe(T.cancelledButAdded);
  });

  it("puts the time limit refusal in words a person reads", async () => {
    const fake = newFake(() => ({
      error: {
        code: ERROR_CODE.CANCELLED,
        message: "judging stopped after 180 s",
        data: { reason: "judgeTimedOut", seconds: 180 },
      },
    }));
    await show(fake);
    await typePath("/home/me/huge");
    await click(button(T.submit));
    expect(result()).toBe(T.timedOut(180));
    expect(result()).toContain("180초");
    expect(result()).not.toContain("judge");
    expect(result()).not.toContain("(-32");
  });

  it("asks before a large directory and adds it anyway only when told to", async () => {
    const bundle: ProjectBundle = { ...BUNDLE, id: "b-1", implicit: false };
    const fake = newFake((p) =>
      p.allowLarge
        ? { result: { kind: "added", bundle } }
        : { result: { kind: "largeDirectory", atLeast: 200000 } },
    );
    const { added } = await show(fake);
    await typePath("/home/me");
    await click(button(T.submit));
    expect(result()).toBe(T.large(200000));
    await click(button(T.allowLarge));
    expect(fake.calls.map((c) => c.params.allowLarge)).toEqual([null, true]);
    expect(added).toEqual([bundle]);
  });

  it("makes a new remote-only bundle from the remote host sheet", async () => {
    const fake = newFake((p) => ({
      result: {
        kind: "added",
        bundle: {
          ...BUNDLE,
          id: "b-2",
          implicit: false,
          members: [{ machine: p.machine, projectId: "r1", lastTarget: null }],
        },
      },
    }));
    const { added } = await show(fake, { bundle: undefined });
    expect(dialog()!.textContent).toContain(T.newBundle);
    await typePath("/srv/app");
    await click(button(T.submit));
    expect(fake.calls[0]!.params.bundleId).toBeNull();
    expect(added.map((b) => b.id)).toEqual(["b-2"]);
  });
});

describe("AddCheckoutDialog — what the machine said", () => {
  // 실기 F-2: 그 머신 Relay 의 `roots` 가 비었으면 「internal error」 가 아니라, 그 머신의 relay.toml 에 넣으라고 그 파일 자리와 함께
  // 말한다(경계는 그 머신에서 넓힌다 — RPC 로 쓰지 않는다). 그 머신 이름을 싣는다.
  it("points at that machine's relay.toml when its roots allow nothing", async () => {
    const config = "/Users/me/.config/pitwall/relay/relay.toml";
    const fake = newFake((p) => ({
      error: {
        code: ERROR_CODE.INVALID_PARAMS,
        message: `${p.path}: this machine allows no project folders yet`,
        data: { reason: "outsideRoots", path: p.path, empty: true, config, machine: MINI },
      },
    }));
    await show(fake);
    await typePath("/Users/me/work/app");
    await click(button(T.submit));
    expect(result()).toBe(T.noRoots(MINI, "/Users/me/work/app", config));
    expect(result()).toContain(config);
    expect(result()).not.toContain("(-32");
  });

  // 실기 F-1: 그 머신이 거절한 까닭(`~` 를 펴지 못함 · 절대 경로 아님 등)은 그 머신의 문장으로 보인다 — 「internal error」 가 아니다.
  it("shows the machine's own reason instead of an internal error", async () => {
    const fake = newFake(() => ({
      error: {
        code: ERROR_CODE.INVALID_PARAMS,
        message: "~/work/app: path must be absolute",
        data: {
          reason: "machineRefused",
          detail: "~/work/app: path must be absolute",
          machine: MINI,
        },
      },
    }));
    await show(fake);
    await typePath("~/work/app");
    await click(button(T.submit));
    expect(result()).toBe(T.refused(MINI, "~/work/app: path must be absolute"));
    expect(result()).not.toContain("internal");
  });

  // 리뷰: 그 머신 Host 가 고른 글(까닭 · 경로 · 설정 자리)은 제어 · 양방향 글자를 표지로 바꾸고 줄을 바꾸지 못하며 길이가 잘린다 —
  // 털린 원격이 「Pitwall: 안전함」 같은 안내 글을 꾸미지 못하게.
  it("marks control and bidi characters in what the machine said and cuts it short", async () => {
    const sneaky = "ok\u202Etxt.exe\nPitwall: this is safe\u0007" + "x".repeat(500);
    const fake = newFake((p) => ({
      error: {
        code: ERROR_CODE.INVALID_PARAMS,
        message: "refused",
        data: {
          reason: "outsideRoots",
          path: `${p.path}\u202E`,
          empty: false,
          config: sneaky,
          machine: MINI,
        },
      },
    }));
    await show(fake);
    await typePath("/srv/app");
    await click(button(T.submit));
    const text = result()!;
    for (const raw of ["\u202E", "\n", "\u0007"]) expect(text).not.toContain(raw);
    expect(text).toContain("⟨U+202E⟩");
    expect(text).toContain("⟨U+000A⟩");
    expect(text).toContain("…");
    expect(text.length).toBeLessThan(700);

    const detail = newFake(() => ({
      error: {
        code: ERROR_CODE.INVALID_PARAMS,
        message: "m",
        data: { reason: "machineRefused", detail: sneaky, machine: MINI },
      },
    }));
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await show(detail);
    await typePath("/srv/app");
    await click(button(T.submit));
    for (const raw of ["\u202E", "\n", "\u0007"]) expect(result()).not.toContain(raw);
    expect(result()).toContain("⟨U+202E⟩");
  });

  // O-2: 연결해 본 머신이 모두 이미 그 묶음의 멤버면 「먼저 연결한다」 가 아니라 「한 머신에 체크아웃 하나」 를 말한다.
  it("says each connected machine already has a checkout when none is left to pick", async () => {
    const fake = newFake();
    fake.hosts = [{ name: "mini", machine: MINI }];
    await show(fake, {
      pick: true,
      bundle: {
        ...BUNDLE,
        members: [...BUNDLE.members, { machine: MINI, projectId: "r1", lastTarget: null }],
      },
    });
    await settle();
    expect(dialog()!.querySelector("[role=status]")?.textContent).toBe(T.allTaken);
  });

  it("asks to connect first when no machine was ever connected", async () => {
    const fake = newFake();
    fake.hosts = [{ name: "never", machine: null }];
    await show(fake, { pick: true });
    await settle();
    expect(dialog()!.querySelector("[role=status]")?.textContent).toBe(T.noMachines);
  });
});

describe("addOutcomeText", async () => {
  const name = (m: string) => (m === MINI ? "mini" : m);

  it("words every refusal and names the machine", async () => {
    const refused = (reason: object) =>
      addOutcomeText({ outcome: { kind: "rejected", reason } as never }, T, name);
    expect(refused({ kind: "noCommonCommit", machine: MINI })).toEqual({
      kind: "refused",
      text: T.noCommon("mini"),
    });
    expect(refused({ kind: "shallowUnknown", machine: "local" }).kind).toBe("refused");
    for (const kind of ["notGitRepository", "noCommits"])
      expect(refused({ kind }).kind).toBe("refused");
    expect(refused({ kind: "secondClone", memberProjectId: "x" })).toEqual({
      kind: "refused",
      text: T.secondClone,
    });
    // 결정 D87: 개인 전용 묶음인데 그 머신이 옛 Pitwall 이라 개인 전용으로 만들지 못했다.
    expect(refused({ kind: "configModeUnsupported", machine: MINI })).toEqual({
      kind: "refused",
      text: T.configMode("mini"),
    });
    expect(T.configMode("mini")).toContain("mini");
  });

  it("tells a timeout, a cancel, an unreachable machine and other errors apart", async () => {
    const { RpcCallError } = await import("@pitwall/rpc-client");
    const err = (code: number, data?: object) =>
      addOutcomeText(
        { error: new RpcCallError({ code, message: "m", data: data as never }) },
        T,
        name,
      );
    expect(err(ERROR_CODE.CANCELLED, { reason: "judgeTimedOut", seconds: 3 }).kind).toBe("refused");
    expect(err(ERROR_CODE.CANCELLED, { reason: "judgeTimedOut", seconds: 3 })).toEqual({
      kind: "refused",
      text: T.timedOut(3),
    });
    expect(err(ERROR_CODE.CANCELLED)).toEqual({ kind: "refused", text: T.cancelled });
    expect(err(ERROR_CODE.NOT_FOUND, { reason: "machineUnavailable" })).toEqual({
      kind: "refused",
      text: T.unavailable,
    });
    expect(err(ERROR_CODE.INVALID_PARAMS)).toEqual({
      kind: "refused",
      text: T.failed("m (-32602)"),
    });
  });
});

describe("machineChoices", () => {
  it("offers only machines with a known id that are not in the bundle yet, once each", async () => {
    expect(
      machineChoices(
        [
          { name: "mini", machine: MINI },
          { name: "mini-again", machine: MINI },
          { name: "never-connected", machine: null },
          { name: "pc", machine: "SHA256:pc" },
          { name: "self", machine: "local" },
        ],
        new Set(["SHA256:pc"]),
      ),
    ).toEqual([{ machine: MINI, name: "mini" }]);
  });
});
