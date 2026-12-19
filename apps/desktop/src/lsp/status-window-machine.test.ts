// 머신마다의 상태 표(18-m7-plan M7-31): 표는 자기 머신의 문서만 맡는다. 길이 없는 머신(묶음 멤버가 아님)의 문서는 창의 이 머신
// `services` 를 쥐지만(lsp-sessions.ts — 그 문서는 열지 않는다) 이 머신의 것이 아니다 — 이 머신 표가 같은 언어로 이 머신 설치를
// 내밀면 [설치] 가 이 머신에 깔린다. 그 밖에 리뷰가 짚은 것: 끊긴 동안 표가 스스로 설치를 거절하는가(단추를 거치지 않는 진입점이
// 생겨도), 머신이 묶음에서 빠지거나 그 머신의 프로젝트가 바뀌면 표를 걷는가, 다른 머신의 미신뢰 배너에 이 창의 신뢰 단추가 없는가.

import { createStore } from "zustand/vanilla";
import { describe, expect, it } from "vitest";

import type { CheckoutHosts } from "../checkout/checkout-hosts";
import { bundledTranslator } from "../i18n/testing";
import { toolsStrings } from "../tools/strings";
import { bannerFor } from "./install-banner";
import type { LspDocument, LspRoute, LspServices, LspSessions } from "./lsp-sessions";
import { followMachineWindows, type StatusGroupState } from "./lsp-status";
import {
  createStatusWindow,
  type StatusWindowDeps,
  statusWindowForDoc,
  statusWindowOf,
} from "./status-window";

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const OTHER = "SHA256:other/x";
const MINI = "SHA256:mini/fingerprint";

function services(
  state: Record<string, unknown> = { kind: "notInstalled", mason: "rust-analyzer" },
) {
  const calls: string[] = [];
  const s: LspServices = {
    call: (async (method: string) => {
      calls.push(method);
      switch (method) {
        case "lsp.status.document":
          return {
            language: "rust",
            servers: ["rust-analyzer"],
            instances: [{ server: "rust-analyzer", root: "/work/demo", state, progress: null }],
          };
        case "lsp.servers.list":
          return {
            servers: [{ id: "rust-analyzer", mason: "rust-analyzer", installPrompt: true }],
            trusted: true,
            problem: null,
            warnings: [],
          };
        case "tools.install":
        case "tools.update":
          return { name: "rust-analyzer", version: "1", outcome: "installed" };
        default:
          throw new Error(`no ${method}`);
      }
    }) as LspServices["call"],
    subscribe: () => () => {},
  };
  return { s, calls };
}

const base = (): Omit<StatusWindowDeps, "services" | "projectId"> => ({
  strings: () => toolsStrings(bundledTranslator("ko")),
  notify: () => {},
  trust: () => {},
  openSettings: () => {},
});

function doc(machine: string | undefined, s: LspServices): LspDocument {
  return {
    projectId: "p1",
    path: "/work/demo/src/main.rs",
    language: "Rust",
    machine,
    services: s,
  } as unknown as LspDocument;
}

describe("a status window per machine", () => {
  it("offers this machine's install only for this machine's documents", async () => {
    const { s } = services();
    const win = createStatusWindow({ ...base(), services: s, projectId: "p1" });
    const other = doc(OTHER, s);
    const mine = doc("local", s);
    win.track(other);
    win.track(mine);
    await settle();
    expect(win.machine).toBe("local");
    expect(bannerFor(win, mine)?.kind).toBe("notInstalled");
    expect(bannerFor(win, other)).toBeUndefined();
    win.dispose();
  });

  // 리뷰 F1: 상태바 항목이 그릴 표. 길이 없는 머신의 문서에 이 머신 표를 주면 상태바가 이 머신의 상태를 보이고 팝업의 [설치…] 가
  // 이 머신에 깐다.
  it("gives the status bar no window for a document of a machine without a route", () => {
    const { s } = services();
    const win = createStatusWindow({ ...base(), services: s, projectId: "p1" });
    expect(statusWindowForDoc({ services: s, machine: "local" })).toBe(win);
    expect(statusWindowForDoc({ services: s })).toBe(win);
    expect(statusWindowForDoc({ services: s, machine: OTHER })).toBeUndefined();
    win.dispose();
  });

  // 리뷰 R1: 표 자체가 끊긴 동안의 설치 · 업데이트를 거절한다(지금은 단추도 꺼지지만, 단추를 거치지 않는 진입점이 생겨도).
  it("refuses to install or update on a machine whose link is down", async () => {
    const { s, calls } = services();
    let connected = false;
    const listeners = new Set<() => void>();
    const win = createStatusWindow({
      ...base(),
      services: s,
      projectId: "r1",
      machine: MINI,
      link: {
        connected: () => connected,
        subscribe: (l) => {
          listeners.add(l);
          return () => void listeners.delete(l);
        },
      },
    });
    win.track(doc(MINI, s));
    await settle();
    expect(win.store.getState().offline).toBe(true);
    await win.install("rust-analyzer", undefined);
    await win.update("rust-analyzer", undefined);
    expect(calls.filter((m) => m === "tools.install" || m === "tools.update")).toEqual([]);
    // 다시 붙으면 부른다.
    connected = true;
    for (const l of listeners) l();
    await win.install("rust-analyzer", undefined);
    expect(calls).toContain("tools.install");
    win.dispose();
  });

  // 리뷰 R4: 창의 신뢰 액션은 이 머신 프로젝트의 것이라 다른 머신의 미신뢰를 풀지 못한다.
  it("puts no trust button on another machine's untrusted banner", async () => {
    const remote = services({ kind: "untrusted" });
    const here = services({ kind: "untrusted" });
    const far = createStatusWindow({
      ...base(),
      services: remote.s,
      projectId: "r1",
      machine: MINI,
      machineName: () => "mini",
    });
    const near = createStatusWindow({ ...base(), services: here.s, projectId: "p1" });
    const farDoc = doc(MINI, remote.s);
    const nearDoc = doc("local", here.s);
    far.track(farDoc);
    near.track(nearDoc);
    await settle();
    expect(bannerFor(far, farDoc)?.kind).toBe("untrusted");
    expect(bannerFor(far, farDoc)?.buttons).toEqual([]);
    expect(bannerFor(far, farDoc)?.text.startsWith("mini")).toBe(true);
    expect(bannerFor(near, nearDoc)?.buttons.map((b) => b.id)).toEqual(["trust"]);
    far.dispose();
    near.dispose();
  });
});

// 리뷰 R2: 머신의 표는 그 머신 길의 `services` 에 묶인다 — 그 머신의 프로젝트가 바뀌어 길이 바뀌거나 묶음에서 빠지면 옛 표를 걷는다
// (낡은 표 · 낡은 확인 창이 남지 않게 — 걷을 때 대기 중인 확인은 「취소」 로 닫힌다).
describe("followMachineWindows", () => {
  it("replaces a machine's window when its route changes and drops it when the machine leaves", async () => {
    const store = createStore(() => ({ directory: { members: new Map([[MINI, "r1"]]) } }));
    const routes = new Map<string, LspRoute>([
      [`${MINI}\u0000r1`, { projectId: "r1", source: {} as never, services: services().s }],
      [`${MINI}\u0000r2`, { projectId: "r2", source: {} as never, services: services().s }],
    ]);
    const hosts = {
      store,
      connection: () => ({ client: {} }),
    } as unknown as CheckoutHosts;
    const sessions = {
      route: (machine: string) => {
        const project = store.getState().directory.members.get(machine);
        return project === undefined ? undefined : routes.get(`${machine}\u0000${project}`);
      },
    } as unknown as LspSessions;
    const group = createStore<StatusGroupState>()(() => ({ windows: [] }));
    const stop = followMachineWindows(hosts, sessions, group, base);
    const first = routes.get(`${MINI}\u0000r1`)!.services;
    const second = routes.get(`${MINI}\u0000r2`)!.services;
    const win = statusWindowOf(first)!;
    expect(win.projectId).toBe("r1");
    expect(group.getState().windows).toEqual([win]);
    // 확인을 기다리는 중에 걷히면 「취소」 로 닫힌다.
    let answered: boolean | undefined;
    win.store.setState({
      confirm: {
        request: {} as never,
        kind: "install",
        resolve: (ok) => (answered = ok),
      },
    });

    store.setState({ directory: { members: new Map([[MINI, "r2"]]) } });
    await settle();
    expect(statusWindowOf(first)).toBeUndefined();
    expect(answered).toBe(false);
    const next = statusWindowOf(second)!;
    expect(next.projectId).toBe("r2");
    expect(group.getState().windows).toEqual([next]);

    store.setState({ directory: { members: new Map() } });
    await settle();
    expect(statusWindowOf(second)).toBeUndefined();
    expect(group.getState().windows).toEqual([]);
    stop();
  });
});

/** 만료 상태 하나와 `tools.update` 의 결과를 정하는 가짜 길 — 부른 메서드를 적는다. */
function expiredServices(external: string | null, outcome: "installed" | "alreadyInstalled") {
  const calls: string[] = [];
  const s: LspServices = {
    call: (async (method: string) => {
      calls.push(method);
      switch (method) {
        case "lsp.status.document":
          return {
            language: "rust",
            servers: ["rust-analyzer"],
            instances: [
              {
                server: "rust-analyzer",
                root: "/work/demo",
                state: { kind: "expired", mason: "rust-analyzer", external },
                progress: null,
              },
            ],
          };
        case "lsp.servers.list":
          return {
            servers: [{ id: "rust-analyzer", mason: "rust-analyzer", installPrompt: true }],
            trusted: true,
            problem: null,
            warnings: [],
          };
        case "tools.install":
        case "tools.update":
          return { name: "rust-analyzer", version: "1", outcome };
        case "lsp.server.restart":
          return null;
        default:
          throw new Error(`no ${method}`);
      }
    }) as LspServices["call"],
    subscribe: () => () => {},
  };
  return { s, calls };
}

// 19-v1-plan.md V1-09: 만료된 서버의 [업데이트] 가 「업데이트했는데 그대로」 로 끝나지 않게.
describe("updating an expired server", () => {
  // Pitwall 이 설치하지 않은 실행 파일(PATH · 설정 경로)은 해석 순서상 설치본보다 먼저라 설치본을 만들어도 만료가 풀리지 않는다 —
  // 표는 설치하지 않고 그 경로를 알린다(단추를 거치지 않는 진입점이 생겨도).
  it("installs nothing for an executable Pitwall did not install and says why", async () => {
    const { s, calls } = expiredServices("/usr/local/bin/rust-analyzer", "installed");
    const notes: { level: string; title: string }[] = [];
    const win = createStatusWindow({
      ...base(),
      notify: (n) => void notes.push(n),
      services: s,
      projectId: "p1",
    });
    win.track(doc("local", s));
    await settle();
    await win.update("rust-analyzer", undefined);
    expect(calls.filter((m) => m.startsWith("tools.") || m === "lsp.server.restart")).toEqual([]);
    expect(notes).toEqual([
      {
        level: "warning",
        title:
          "rust-analyzer 언어 서버가 만료됐다. 이 서버는 Pitwall 이 설치한 것이 아니다 — /usr/local/bin/rust-analyzer. 그 실행 파일을 새 판으로 바꾼 뒤 [다시 시작] 한다.",
      },
    ]);
    win.dispose();
  });

  // 최신 registry 에도 새 판이 없으면(`alreadyInstalled`) 다시 띄우지 않는다 — 곧 만료로 돌아온다.
  it("does not start the server again when no newer build exists, and says so", async () => {
    const { s, calls } = expiredServices(null, "alreadyInstalled");
    const notes: { level: string; title: string }[] = [];
    const win = createStatusWindow({
      ...base(),
      notify: (n) => void notes.push(n),
      services: s,
      projectId: "p1",
    });
    win.track(doc("local", s));
    await settle();
    await win.update("rust-analyzer", undefined);
    expect(calls).toContain("tools.update");
    expect(calls).not.toContain("lsp.server.restart");
    expect(notes).toEqual([
      {
        level: "warning",
        title:
          "rust-analyzer 의 새 판이 아직 없다 — 지금 판도 만료됐다. 새 판이 나오면 다시 업데이트한다.",
      },
    ]);
    win.dispose();
  });

  // 새 판을 받았으면 만료된 인스턴스를 다시 띄운다(위 두 갈래가 이 길을 막지 않는다).
  it("starts the server again after a newer build is installed", async () => {
    const { s, calls } = expiredServices(null, "installed");
    const win = createStatusWindow({ ...base(), services: s, projectId: "p1" });
    win.track(doc("local", s));
    await settle();
    await win.update("rust-analyzer", undefined);
    expect(calls).toContain("lsp.server.restart");
    win.dispose();
  });
});

// 19-v1-plan.md V1-16(18 「M8 이월」 G14): 다른 머신의 설치 · 업데이트가 실패하면 알림 제목 앞에 그 머신 이름이 붙는다(`onMachine`) —
// 사람이 어느 머신의 서버가 실패했는지 안다. UI 언어(ko · en)마다.
describe("a failed install or update on another machine", () => {
  function failing() {
    const s: LspServices = {
      call: (async (method: string) => {
        switch (method) {
          case "lsp.status.document":
            return {
              language: "rust",
              servers: ["rust-analyzer"],
              instances: [
                {
                  server: "rust-analyzer",
                  root: "/work/demo",
                  state: { kind: "expired", mason: "rust-analyzer", external: null },
                  progress: null,
                },
              ],
            };
          case "lsp.servers.list":
            return {
              servers: [{ id: "rust-analyzer", mason: "rust-analyzer", installPrompt: true }],
              trusted: true,
              problem: null,
              warnings: [],
            };
          case "tools.install":
          case "tools.update":
            throw new Error("disk full");
          default:
            throw new Error(`no ${method}`);
        }
      }) as LspServices["call"],
      subscribe: () => () => {},
    };
    return s;
  }

  for (const [lang, install, update] of [
    ["ko", "mini: 설치하지 못했다: rust-analyzer", "mini: rust-analyzer 를 업데이트하지 못했다"],
    ["en", "mini: Could not install: rust-analyzer", "mini: Could not update rust-analyzer"],
  ] as const) {
    it(`puts the machine name in front of the failure title (${lang})`, async () => {
      const s = failing();
      const titles: string[] = [];
      const win = createStatusWindow({
        ...base(),
        strings: () => toolsStrings(bundledTranslator(lang)),
        notify: (n) => void titles.push(n.title),
        services: s,
        projectId: "r1",
        machine: MINI,
        machineName: () => "mini",
      });
      win.track(doc(MINI, s));
      await settle();
      await win.install("rust-analyzer", undefined);
      await win.update("rust-analyzer", undefined);
      expect(titles).toEqual([install, update]);
      win.dispose();
    });
  }

  // 이 머신의 실패는 이름을 붙이지 않는다(위 시험이 이름을 늘 붙이는 쪽으로 깨지지 않게).
  it("leaves this machine's failure title as it is", async () => {
    const s = failing();
    const titles: string[] = [];
    const win = createStatusWindow({
      ...base(),
      notify: (n) => void titles.push(n.title),
      services: s,
      projectId: "p1",
    });
    win.track(doc("local", s));
    await settle();
    await win.install("rust-analyzer", undefined);
    expect(titles).toEqual(["설치하지 못했다: rust-analyzer"]);
    win.dispose();
  });
});
