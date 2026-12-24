// @vitest-environment happy-dom
// 실행 · 터미널의 대상 체크아웃(18-m7-plan M7-14 — 웹뷰 시험, StrictMode 는 test-support/strict-mode.ts). 묶음 창(`?project=p1`)이
// 이 머신(p1)과 다른 머신 `MINI`(멤버 r1)를 안다. 가짜 Host 는 연결 대상마다 따로이고 **실제 범위 규칙대로** 받는다(M7-11 리뷰 B1):
// `remote.*` 는 Host 범위 연결만, `terminal.*` · `run.*` · `fs.*` 는 프로젝트(멤버) 연결만, 그 연결의 프로젝트 것만. 다른 머신의
// 셸은 그 머신(Relay)의 것이라 연결이 닫혀도 산다(신뢰한 프로젝트 — M7-09 ②), 미신뢰면 연결과 함께 끝나고 떼기 · 붙기를 거절한다.
// 두 머신의 셸 번호 · 실행 번호 · 경로가 같다 — 섞이면 엉뚱한 머신에 입력 · 중지 · 열기가 간다(공격자 입장의 시험: 사람이 엉뚱한
// 머신에 쓰거나 실행하는 길).

import type { DockviewApi } from "dockview-react";
import type { RemoteStatus, RunConfigList, RunConfirmRequired } from "@pitwall/rpc-client";
import { ActionRegistry } from "@pitwall/keymap";
import { act as reactAct } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { App } from "../App";
import { checkoutKey, qualify } from "../checkout/checkout";
import { windowDebug } from "../debug/debug-session";
import { windowBranch } from "../git/branch-state";
import { resetWindowFileTree } from "../file-tree/project-view";
import type { KeymapNative } from "../keymap/native";
import { activeWorktreeStore } from "../open-with/active-worktree";
import { projectOpenInbox } from "../project-open";
import { terminalTarget } from "../terminal/terminal-tool-window";
import { windowReattach } from "../terminal/reattach";
import { windowTerminals } from "../terminal/terminal-tabs";
import { act, endTest, it } from "../test-support/ended-test";
import { createThemeStore } from "../theme/theme-store";
import { ThemeStoreProvider } from "../theme/theme-switcher";
import { parseTheme } from "../theme/tokens";
import { bundledTranslator } from "../i18n/testing";
import { runTarget } from "./run-picker";
import { menuClosed } from "../test-support/menu";
import { resetWindowRunConfigs } from "./run-configs";
import { windowForwards } from "./port-forwards";
import { windowRuns } from "./run-tabs";
import { runStrings } from "./strings";
import { isCloseWorkRunning } from "../tabs/close-work";

const KO_RUN = runStrings(bundledTranslator("ko"));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const MINI = "SHA256:mini/fingerprint";

interface Shell {
  id: number;
  project: string;
  worktree: string | null;
  log: string;
  /** 붙은 스트림(연결 번호 · 스트림 번호). */
  stream?: { conn: number; streamId: number };
  exited?: boolean;
}

const fake = vi.hoisted(() => ({
  /** 셸을 끝내거나 떼라는 호출을 받을 때 닫기의 일로 표시돼 있었는가(tabs/close-work.ts). */
  closeWork: [] as boolean[],
  /** 머신 → 셸. 두 머신 모두 1번부터 센다. */
  shells: new Map<string, Map<number, Shell>>(),
  nextShell: new Map<string, number>(),
  /** 머신 → 받은 호출(메서드 · 인자). */
  calls: new Map<string, { method: string; params: Record<string, unknown> }[]>(),
  /** 머신 → 그 머신 프로젝트의 신뢰. */
  trusted: new Map<string, boolean>(),
  /** 연결 번호 → 보내기 · 머신. */
  conns: new Map<number, { machine: string; send(m: object): void; closed: boolean }>(),
  /** 열린 `remote.connect` 스트림. */
  links: [] as { send(m: object): void; streamId: number }[],
  /** 머신 → 실행. */
  runs: new Map<string, Record<string, unknown>[]>(),
  /** 머신 → 실행 출력(Host 의 버퍼)과 붙은 스트림. */
  runLogs: new Map<string, { log: string; stream?: { conn: number; streamId: number } }>(),
  /** `run.start` 가 처음에 첫 실행 확인(7001)을 낼 것인가. */
  confirm: undefined as unknown,
  /** 다시 실행이 사슬의 sql 단계 위험 확인(3001)을 낼 것인가. */
  sqlConfirm: false,
  /** 그 머신이 떼어 둘 수 있는 수(넘으면 conflict). */
  limit: 16,
  /** 지금 링크 상태(새 `remote.connect` 스트림의 첫 항목). */
  status: undefined as unknown,
  files: new Map<string, Set<string>>(),
  /** 머신 → 디버그가 어댑터를 못 찾는가(`adapterMissing` — M7-21 ③). */
  adapterMissing: new Map<string, boolean>(),
  /** 머신 → 저장된 브레이크포인트(`debug.breakpoints.list` 의 `files`). */
  breakpoints: new Map<string, unknown[]>(),
  /** 있으면 `debug.start` 의 답을 이것이 풀릴 때까지 붙잡는다(실행은 그 머신에 이미 생긴다 — M7-28 리뷰 F1). */
  holdDebugStart: undefined as Promise<void> | undefined,
  /** 머신 → 멈춘 프레임(`debug.stack`). */
  frames: new Map<string, unknown[]>(),
  /** 구독(연결 · 번호 · 토픽 · 프로젝트). */
  subs: [] as { conn: number; id: number; topics: string[]; projectId: string | undefined }[],
  /** 열린 `remote.forward.open` 스트림(18-m7-plan M7-22). */
  forwards: [] as {
    conn: number;
    streamId: number;
    params: Record<string, unknown>;
    cancelled: boolean;
  }[],
  /** 이 컴퓨터에서 이미 쓰이는 로컬 포트(`remote.forward.open` 이 `conflict` · `portInUse` 로 답한다). */
  inUse: new Set<number>(),
  /** 이 컴퓨터의 포워딩이 방금 놓아 아직 잡힌 포트(V1-32 — `recent: true`). */
  justUsed: new Set<number>(),
  /** `remote.forwards.list` 의 답(설정의 포워딩). */
  listed: [] as Record<string, unknown>[],
  /** 이 머신 Host 의 창 상태(`project.state.get` · `set` — 창을 다시 열 때 이어진다). */
  saved: undefined as unknown,
  /** 참이면 묶음에 MINI 가 없다(그 머신이 묶음에서 빠졌다). */
  miniLeft: false,
  /** 참이면 `bundle.list` 가 실패한다. */
  bundleFails: false,
  /** 머신 → 그 머신 프로젝트의 설정 모드(`project.get` · `run.config.list`). */
  modes: new Map<string, string>(),
  /** 있으면 `remote.hosts.list` 의 답을 여기에 붙잡아 둔다(부르면 답한다). */
  heldHosts: undefined as (() => void)[] | undefined,
  /** 답을 기다리는 `git.pull`(머신 · 요청 id · 답하기). */
  pulls: [] as { machine: string; id: number; reply(result: unknown): void }[],
  /** 답을 기다리는 `git.push` · `git.fetch`(V1-01). */
  remoteGits: [] as {
    method: string;
    machine: string;
    id: number;
    reply(result: unknown): void;
    fail(code: number, message: string, data?: unknown): void;
  }[],
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

vi.mock("../tauri-transport", async () => {
  const { createMemoryTransportPair: pair } = await import("@pitwall/rpc-client");
  const { DEFAULT_KEYMAP_TOML } = await import("../keymap/default-keymap");
  const { i18nState } = await import("../i18n/testing");
  const MINI_ID = "SHA256:mini/fingerprint";
  let connNo = 0;
  const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  return {
    connectHost: async (target: Record<string, unknown>) => {
      const machine = "member" in target ? (target.member as { host: string }).host : "local";
      // 연결의 범위: Host 범위(`hostId`) · 프로젝트(창 · 멤버). 프로젝트 연결의 프로젝트는 그 머신의 것.
      const hostScope = "hostId" in target;
      const project =
        "member" in target
          ? (target.member as { project: string }).project
          : "projectId" in target
            ? String(target.projectId)
            : undefined;
      const [client, server] = pair();
      const conn = ++connNo;
      let next = 1;
      const send = (m: object) => {
        if (!fake.conns.get(conn)?.closed) server.send(JSON.stringify({ jsonrpc: "2.0", ...m }));
      };
      fake.conns.set(conn, { machine, send, closed: false });
      const shells = () => fake.shells.get(machine)!;
      const remote = machine !== "local";
      const chunk = (streamId: number, data: object) =>
        send({ method: "stream.chunk", params: { streamId, data } });
      server.onClose?.(() => {
        fake.conns.get(conn)!.closed = true;
        // 연결이 닫히면: 다른 머신(Relay)의 신뢰한 프로젝트 셸은 떼어져 남고, 미신뢰 · 이 머신의 셸은 끝난다.
        for (const shell of shells().values()) {
          if (shell.stream?.conn !== conn) continue;
          shell.stream = undefined;
          if (!remote || !fake.trusted.get(machine)) shells().delete(shell.id);
        }
      });
      server.onMessage((text) => {
        const m = JSON.parse(text) as {
          id?: number;
          method: string;
          params?: Record<string, unknown>;
        };
        const params = m.params ?? {};
        const reply = (result: unknown) => send({ id: m.id, result });
        const fail = (code: number, message: string, data: unknown = null) =>
          send({ id: m.id, error: { code, message, data } });
        if (m.method !== "stream.credit")
          fake.calls.get(machine)!.push({ method: m.method, params });
        if (m.method.startsWith("remote.") && !hostScope)
          return fail(-32001, "remote.* takes only a host connection");
        if (/^(terminal|run|fs|debug|tools\.install)\b/.test(m.method) && hostScope)
          return fail(-32001, `${m.method} takes a project window connection`);
        const info = (s: Shell) => ({
          terminalId: s.id,
          worktree: s.worktree,
          cwd: "/work/demo",
          shell: ["/bin/zsh", "-l"],
          pid: 100 + s.id,
          attached: s.stream !== undefined,
          exited: s.exited === true,
          code: null,
        });
        const mine = (id: unknown) => {
          const s = shells().get(Number(id));
          return s && s.project === project ? s : undefined;
        };
        switch (m.method) {
          case "i18n.get":
            return reply(i18nState("ko"));
          case "config.get":
            return reply({ snapshot: { files: [], notices: [] }, error: null });
          case "keymap.get":
            return reply({
              id: "pitwall-default",
              extension: "dev.pitwall.keymap-default",
              kind: "base",
              content: DEFAULT_KEYMAP_TOML,
            });
          case "project.get":
            return reply({
              id: "p1",
              name: "demo",
              host: "local",
              roots: ["/work/demo"],
              favorite: false,
              tags: [],
              configMode: fake.modes.get(machine) ?? "repository",
              slug: "demo",
              createdAt: 1,
              openedAt: null,
            });
          case "project.resolve":
            return reply(null);
          case "project.trust":
            return reply({ projectId: project, ownerId: project, state: "trusted" });
          case "project.state.get":
            return reply({ state: fake.saved ?? null, problem: null });
          case "project.state.set":
            fake.saved = params.state;
            return reply(null);
          case "task.list":
            return reply([]);
          case "bundle.list":
            if (machine !== "local") break;
            if (fake.bundleFails) return fail(-32603, "bundle list failed");
            return reply([
              {
                id: "b-1",
                name: "demo",
                favorite: false,
                tags: [],
                openedAt: null,
                implicit: false,
                members: [
                  { machine: "local", projectId: "p1", lastTarget: null },
                  ...(fake.miniLeft
                    ? []
                    : [{ machine: MINI_ID, projectId: "r1", lastTarget: null }]),
                ],
              },
            ]);
          case "remote.hosts.list": {
            const answer = () =>
              reply({
                hosts: [
                  {
                    name: "mini",
                    host: "mini.lan",
                    user: null,
                    port: null,
                    source: "sshConfig",
                    machine: MINI_ID,
                    status: { state: "disconnected", byUser: false, error: null },
                    lastLink: null,
                  },
                ],
                warnings: [],
              });
            // 붙잡혀 있으면 시험이 답을 준다(창을 막 연 직후 — 머신 이름을 아직 모른다).
            if (fake.heldHosts) {
              fake.heldHosts.push(answer);
              return;
            }
            return answer();
          }
          case "remote.connect": {
            const streamId = next++;
            const link = { streamId, send: (data: object) => chunk(streamId, data) };
            fake.links.push(link);
            reply({ streamId });
            return link.send(fake.status as object);
          }
          case "remote.forward.open": {
            // 실제 Host 처럼: 원격 쪽은 늘 localhost, 로컬은 루프백, 쓰이는 로컬 포트는 덮지 않고 거절한다.
            const remotePort = Number(params.remotePort);
            const asked =
              params.localPort === null || params.localPort === undefined
                ? remotePort
                : Number(params.localPort);
            if (fake.inUse.has(asked))
              return fail(-32004, `local port ${asked} is already in use on this computer`, {
                reason: "portInUse",
                port: asked,
              });
            if (fake.justUsed.has(asked))
              return fail(-32004, `local port ${asked} was just used by a port forward`, {
                reason: "portInUse",
                port: asked,
                recent: true,
              });
            const streamId = next++;
            fake.forwards.push({ conn, streamId, params, cancelled: false });
            reply({ streamId });
            return chunk(streamId, {
              id: fake.forwards.length,
              name: params.name,
              origin: "run",
              localHost: "127.0.0.1",
              localPort: asked === 0 ? 49152 : asked,
              remoteHost: "localhost",
              remotePort,
              state: { state: "listening" },
              connections: 0,
              bytes: 0,
            });
          }
          case "remote.forwards.list":
            return reply(fake.listed);
          case "remote.forward.close":
            fake.listed = fake.listed.filter((f) => f.id !== params.id);
            return reply(null);
          case "stream.cancel": {
            const { streamId } = params as { streamId: number };
            for (const f of fake.forwards)
              if (f.conn === conn && f.streamId === streamId) f.cancelled = true;
            fake.links = fake.links.filter((l) => !(l.streamId === streamId));
            // 셸 스트림을 끊으면: 이 머신은 셸을 끝내고, 다른 머신은 떼어 둔다(신뢰한 프로젝트).
            for (const shell of shells().values())
              if (shell.stream?.conn === conn && shell.stream.streamId === streamId) {
                shell.stream = undefined;
                if (!remote || !fake.trusted.get(machine)) shells().delete(shell.id);
              }
            return;
          }
          case "stream.credit":
            return;
          case "events.subscribe": {
            const id = next++;
            fake.subs.push({
              conn,
              id,
              topics: (params.topics as string[] | undefined) ?? [],
              projectId: params.projectId as string | undefined,
            });
            return reply({ subscriptionId: id });
          }
          case "debug.breakpoints.list":
            return reply({ files: fake.breakpoints.get(machine) ?? [], problem: null });
          case "debug.start": {
            if (params.projectId !== project) return fail(-32001, "another project");
            if (fake.adapterMissing.get(machine))
              return fail(-32602, "no adapter", {
                reason: "adapterMissing",
                adapter: "debugpy",
                resolution: { kind: "notInstalled", mason: "debugpy" },
              });
            const run = {
              ...RUN(machine, project!, (params.worktree as string | null) ?? null),
              runId: "d1",
              kind: "debug",
            };
            fake.runs.get(machine)!.push(run);
            if (fake.holdDebugStart) {
              void fake.holdDebugStart.then(() => reply({ run, adapter: "debugpy" }));
              return;
            }
            return reply({ run, adapter: "debugpy" });
          }
          case "debug.threads":
            return reply({ threads: [{ id: 1, name: "main" }] });
          case "debug.stack":
            return reply({ frames: fake.frames.get(machine) ?? [], totalFrames: null });
          case "debug.scopes":
            return reply({ scopes: [] });
          case "tools.registry.get":
            break;
          case "tools.install":
            if (params.confirmed) return fail(4003, "install failed on purpose");
            return fail(4001, "confirm", {
              name: "debugpy",
              version: "1.8.0",
              licenses: ["MIT"],
              sourceDomains: ["pypi.org"],
              size: null,
              checksum: "pinned",
              note: null,
              rejected: null,
            });
          case "events.unsubscribe":
            return reply(null);
          case "lang.detect":
            return reply({ files: [] });
          case "fs.stat": {
            const path = String(params.path);
            if (!fake.files.get(machine)?.has(path)) break;
            return reply({
              path,
              kind: "file",
              target: null,
              size: 1,
              mtimeMs: 1,
              readonly: false,
              sizeClass: "editable",
            });
          }
          case "terminal.create": {
            if (params.projectId !== project) return fail(-32001, "another project");
            const id = fake.nextShell.get(machine)!;
            fake.nextShell.set(machine, id + 1);
            const streamId = next++;
            shells().set(id, {
              id,
              project: project!,
              worktree: (params.worktree as string | null) ?? null,
              log: "",
              stream: { conn, streamId },
            });
            reply({ streamId });
            return chunk(streamId, {
              kind: "started",
              terminalId: id,
              pid: 100 + id,
              shell: ["/bin/zsh", "-l"],
              cwd: "/work/demo",
            });
          }
          case "terminal.input":
          case "terminal.resize":
            if (!mine(params.terminalId)) return fail(-32602, "terminal is not running");
            return reply(null);
          case "terminal.close": {
            fake.closeWork.push(isCloseWorkRunning());
            const s = mine(params.terminalId);
            if (s) {
              if (s.stream) chunk(s.stream.streamId, { kind: "exited", code: null });
              shells().delete(s.id);
            }
            return reply(null);
          }
          case "terminal.list":
            if (!remote) return reply({ terminals: [] });
            return reply({
              terminals: [...shells().values()].filter((s) => s.project === project).map(info),
            });
          case "terminal.detach": {
            fake.closeWork.push(isCloseWorkRunning());
            if (!remote) return fail(-32602, "a local terminal is not detached");
            if (!fake.trusted.get(machine))
              return fail(-32001, "untrusted project", { reason: "untrusted" });
            const s = mine(params.terminalId);
            if (!s) return fail(-32602, "terminal is not running");
            const detached = [...shells().values()].filter((x) => !x.stream).length + 1;
            if (detached > fake.limit && !params.endOldest)
              return fail(-32004, "limit", { wouldEnd: [], otherProjects: 1, limit: fake.limit });
            s.stream = undefined;
            return reply({ ended: [] });
          }
          case "terminal.attach": {
            if (!remote) return fail(-32602, "terminal is not running");
            if (!fake.trusted.get(machine))
              return fail(-32001, "untrusted project", { reason: "untrusted" });
            const s = mine(params.terminalId);
            if (!s) return fail(-32602, "terminal is not running");
            const since = Number(params.since ?? 0);
            const streamId = next++;
            s.stream = { conn, streamId };
            reply({ streamId });
            chunk(streamId, { kind: "attached", terminal: info(s), from: since, dropped: 0 });
            if (s.log.length > since)
              chunk(streamId, { kind: "output", offset: since, data: b64(s.log.slice(since)) });
            return;
          }
          case "git.pull":
            // 답은 시험이 준다(원격의 git 이 도는 동안).
            fake.pulls.push({ machine, id: m.id!, reply });
            return;
          case "git.push":
          case "git.fetch":
            fake.remoteGits.push({ method: m.method, machine, id: m.id!, reply, fail });
            return;
          case "git.push.plan":
            return reply({
              workTree: "/work/demo",
              branch: "main",
              remote: "origin",
              remoteRef: "refs/heads/main",
              refspec: "refs/heads/main:refs/heads/main",
              target: "pushDefault",
              terminal: null,
              lease: null,
              refusal: null,
            });
          case "git.push.commits":
            return reply({ workTree: "/work/demo", commits: [], truncated: false });
          case "run.config.list":
            return reply({
              ...LIST_OF(machine),
              configMode: fake.modes.get(machine) ?? "repository",
            });
          case "run.list":
            return reply({ runs: fake.runs.get(machine)!.filter((r) => r.projectId === project) });
          case "run.start": {
            if (params.projectId !== project) return fail(-32001, "another project");
            if (fake.confirm && params.confirmed !== (fake.confirm as { hash: string }).hash)
              return fail(7001, "not seen", fake.confirm);
            const run = RUN(machine, project!, (params.worktree as string | null) ?? null);
            fake.runs.get(machine)!.push(run);
            return reply(run);
          }
          case "run.attach": {
            const run = fake.runs.get(machine)!.find((r) => r.runId === params.runId);
            if (!run || run.projectId !== project) return fail(-32602, "no such run");
            const streamId = next++;
            reply({ streamId });
            const since = Number(params.since ?? 0);
            const out = fake.runLogs.get(machine) ?? { log: "" };
            fake.runLogs.set(machine, out);
            out.stream = { conn, streamId };
            chunk(streamId, { kind: "attached", run, from: since, dropped: 0 });
            if (out.log.length > since)
              chunk(streamId, { kind: "output", offset: since, data: b64(out.log.slice(since)) });
            return;
          }
          case "run.restart": {
            const run = fake.runs.get(machine)!.find((r) => r.runId === params.runId);
            if (!run || run.projectId !== project) return fail(-32602, "no such run");
            if (fake.confirm && params.confirmed !== (fake.confirm as { hash: string }).hash)
              return fail(7001, "not seen", fake.confirm);
            if (fake.sqlConfirm && !params.sqlConfirmed)
              return fail(3001, "confirm", {
                config: "seed",
                request: {
                  grade: "write",
                  statements: [],
                  statementsHash: "s1",
                  effects: [],
                  nameRequired: false,
                  rejected: null,
                },
                connection: { id: "lite", name: "lite", production: false, readOnly: false },
                files: [],
                transaction: "all",
                sql: "UPDATE t SET v = 1;",
              });
            return reply({ ...run, runId: "run-2", restartOf: run.runId });
          }
          case "run.stop": {
            const run = fake.runs.get(machine)!.find((r) => r.runId === params.runId);
            if (!run || run.projectId !== project) return fail(-32602, "no such run");
            run.state = "exited";
            run.exit = { code: 0, signal: null };
            return reply(run);
          }
        }
        if (m.id !== undefined) fail(-32601, `no ${m.method} on ${machine}`);
      });
      return { transport: client, close: async () => client.close() };
    },
  };
});

// 두 머신이 같은 구성 id · 같은 실행 번호를 낸다 — 섞이면 엉뚱한 머신의 실행을 멈춘다.
function LIST_OF(machine: string): RunConfigList {
  return {
    configs: [
      {
        id: "dev",
        config: {
          name: machine === "local" ? "Dev (local)" : "Dev (mini)",
          type: "shell",
          command: "pnpm dev",
          cwd: null,
          env: {},
          envFile: [],
          profiles: {},
          debug: { adapter: "debugpy" },
        },
        layers: [{ origin: "shared", path: "/work/demo/.pitwall/run/dev.toml" }],
      },
    ],
    unusable: [],
    detected: [],
    detectProblems: [],
    taskLists: [],
    problem: null,
  };
}

function RUN(
  _machine: string,
  projectId: string,
  worktree: string | null,
): Record<string, unknown> {
  return {
    runId: "run-1",
    projectId,
    config: "dev",
    name: "Dev",
    kind: "process",
    launchedBy: { kind: "window", window: "main" },
    worktree,
    cwd: "/work/demo",
    profile: null,
    pid: 100,
    state: "running",
    exit: null,
    startedAt: 1,
    endedAt: null,
    restartOf: null,
    logStart: 0,
    logEnd: 0,
    ports: [{ port: 5173, allAddresses: false, addresses: ["127.0.0.1"] }],
  };
}

const CONFIRM: RunConfirmRequired = {
  hash: "sha256:" + "b".repeat(64),
  shown: {
    key: "dev",
    name: "Dev",
    kind: "shell",
    argv: ["/bin/zsh", "-l", "-c", "pnpm dev"],
    cwd: "app",
    profile: null,
    env: [],
    envFiles: [],
    definition: null,
    definitionSource: null,
    secretLooking: false,
    recordable: true,
  },
};

let closeGuard: ((beforeAsk?: () => Promise<void>) => Promise<boolean>) | undefined;
const native = {
  syncMenu: async () => {},
  onMenuAction: () => () => {},
  openSettings: async () => {},
  closeWindow: async () => {},
  guardClose: (guard: NonNullable<typeof closeGuard>) => {
    closeGuard = guard;
    return () => {
      if (closeGuard === guard) closeGuard = undefined;
    };
  },
} satisfies KeymapNative;

let root: Root | undefined;
let dock: DockviewApi | undefined;
let registries = new Set<ActionRegistry>();
const registry = () => [...registries].at(-1)!;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?window=project&project=p1");
  for (const machine of ["local", MINI]) {
    fake.shells.set(machine, new Map());
    fake.nextShell.set(machine, 1);
    fake.calls.set(machine, []);
    fake.runs.set(machine, []);
    fake.trusted.set(machine, true);
    fake.files.set(machine, new Set());
    fake.adapterMissing.set(machine, false);
    fake.frames.set(machine, []);
    fake.breakpoints.set(machine, []);
  }

  fake.subs = [];
  fake.holdDebugStart = undefined;
  fake.runLogs = new Map();
  fake.conns = new Map();
  fake.links = [];
  fake.confirm = undefined;
  fake.sqlConfirm = false;
  fake.limit = 16;
  fake.closeWork = [];
  fake.status = { state: "connected", machine: MINI };
  fake.forwards = [];
  fake.inUse = new Set();
  fake.justUsed = new Set();
  fake.listed = [];
  fake.saved = undefined;
  fake.pulls = [];
  fake.heldHosts = undefined;
  fake.remoteGits = [];
  fake.miniLeft = false;
  fake.bundleFails = false;
  fake.modes = new Map();
  activeWorktreeStore.setState({ top: undefined });
  terminalTarget().setState({ chosen: undefined });
  runTarget().setState({ chosen: undefined });
  resetWindowFileTree();
  resetWindowRunConfigs();
  localStorage.clear();
  sessionStorage.clear();
  const register = ActionRegistry.prototype.register;
  const seen = new Set<ActionRegistry>();
  registries = seen;
  vi.spyOn(ActionRegistry.prototype, "register").mockImplementation(function (
    this: ActionRegistry,
    action,
  ) {
    seen.add(this);
    return register.call(this, action);
  });
});

afterEach(async () => {
  await endTest();
  // 창별 디버그 세션(모듈 변수) — 끝나지 않은 세션이 다음 시험에 남지 않게.
  windowDebug().store.setState({ sessions: [], activeRunId: undefined, elsewhere: [] });
  windowDebug().current.setState({ frame: undefined });
  await reactAct(async () => root?.unmount());
  await reactAct(async () => windowTerminals().disposeAll());
  await reactAct(async () => windowRuns().disposeAll());
  await reactAct(async () => windowForwards().disposeAll());
  windowReattach().reset();
  root = undefined;
  dock = undefined;
  closeGuard = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function mount() {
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
        <App kind="project" native={native} onDockApi={(api) => (dock = api)} />
      </ThemeStoreProvider>,
    ),
  );
  await settle();
  await vi.waitFor(() => expect(byTestId("run-toolbar")).not.toBeNull());
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid=${id}]`);
const calls = (machine: string, method: string) =>
  fake.calls.get(machine)!.filter((c) => c.method === method);
const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
}

/** 링크 상태를 바꾼다(그 머신을 쓰는 창의 `remote.connect` 스트림 모두에). */
async function link(status: RemoteStatus) {
  fake.status = status;
  await act(async () => {
    for (const l of fake.links) l.send(status);
  });
  await settle();
}

/** 그 머신 셸의 출력 — 붙은 스트림에 보내고, 떼어져 있으면 그 머신의 버퍼에 쌓는다(Relay 의 링). */
async function shellOut(machine: string, id: number, text: string) {
  const shell = fake.shells.get(machine)!.get(id)!;
  const offset = shell.log.length;
  shell.log += text;
  if (shell.stream) {
    const conn = fake.conns.get(shell.stream.conn)!;
    await act(async () =>
      conn.send({
        method: "stream.chunk",
        params: {
          streamId: shell.stream!.streamId,
          data: {
            kind: "output",
            data: b64(text),
            offset: machine === "local" ? null : offset,
          },
        },
      }),
    );
  }
  await settle();
}

/** 그 머신 실행의 출력 — 붙은 콘솔 스트림에 보내고, 끊겼으면 Host 버퍼에만 쌓는다. */
async function runOut(machine: string, text: string) {
  const out = fake.runLogs.get(machine) ?? { log: "" };
  fake.runLogs.set(machine, out);
  const offset = out.log.length;
  out.log += text;
  const conn = out.stream && fake.conns.get(out.stream.conn);
  if (conn && !conn.closed)
    await act(async () =>
      conn.send({
        method: "stream.chunk",
        params: {
          streamId: out.stream!.streamId,
          data: { kind: "output", offset, data: b64(text) },
        },
      }),
    );
  await settle();
}

/** 고르기 단추로 대상 체크아웃을 고른다(`which` 는 `data-checkout` 의 값 — 활성 체크아웃 따라가기는 `active`). */
async function choose(testId: string, which: string) {
  await click(byTestId(testId));
  const menu = document.querySelector("[role=menu]");
  expect(menu).not.toBeNull();
  await click(menu!.querySelector(`[data-checkout="${which}"]`));
  await menuClosed();
}

async function showTerminal() {
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { code: "F12", key: "F12", altKey: true, bubbles: true }),
    );
  });
  await settle();
}

const terminalTabs = () => [
  ...document.querySelectorAll<HTMLElement>("[data-testid=terminal-tab]"),
];
const runTabs = () => [...document.querySelectorAll<HTMLElement>("[data-testid=run-tab]")];
const REMOTE_MAIN = checkoutKey({ machine: MINI })!;
const screenText = (id: number) => {
  const term = windowTerminals().instance(id)!.term;
  const lines: string[] = [];
  for (let y = 0; y < term.buffer.active.length; y++)
    lines.push(term.buffer.active.getLine(y)!.translateToString(true));
  return lines.join("\n");
};

/** 다른 머신 `MINI` 를 대상으로 셸을 연다. 돌려주는 것은 탭 id. */
async function openMiniShell(): Promise<number> {
  await showTerminal();
  await vi.waitFor(() => expect(byTestId("terminal-target")).not.toBeNull());
  await choose("terminal-target", REMOTE_MAIN);
  await click(byTestId("terminal-new-tab"));
  await vi.waitFor(() => expect(calls(MINI, "terminal.create")).toHaveLength(1));
  const id = windowTerminals().store.getState().activeId!;
  await vi.waitFor(() => expect(windowTerminals().instance(id)!.state.kind).toBe("running"));
  return id;
}

it("starts a terminal on the chosen checkout's machine and keeps it across an active checkout switch", async () => {
  await mount();
  const id = await openMiniShell();
  // 그 머신 연결 · 그 머신의 프로젝트로 — 이 머신에는 셸을 띄우지 않았다(⌥F12 가 연 첫 탭은 이 머신).
  expect(calls(MINI, "terminal.create")[0]!.params).toMatchObject({
    projectId: "r1",
    worktree: null,
  });
  expect(calls("local", "terminal.create")).toHaveLength(1);
  expect(calls("local", "terminal.create")[0]!.params).toMatchObject({ projectId: "p1" });
  // 탭 머리에 그 머신 이름이 글로 있다.
  const tab = terminalTabs().find((t) => t.dataset.machineTab === MINI)!;
  expect(tab.querySelector("[data-machine]")?.textContent).toBe("mini");
  expect(tab.textContent).not.toContain("로컬");

  // 입력은 그 머신 연결로, 그 머신의 셸 번호로 간다(두 머신 모두 1번이다).
  await act(async () => windowTerminals().instance(id)!.paste("ls\r"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "terminal.input")).toHaveLength(1));
  expect(calls(MINI, "terminal.input")[0]!.params).toMatchObject({ terminalId: 1 });
  expect(calls("local", "terminal.input")).toHaveLength(0);

  // 활성 체크아웃을 그 머신으로, 다시 이 머신으로 바꿔도 터미널 탭은 남는다(탭 묶음에 들지 않는다).
  const connects = calls("local", "remote.connect").length;
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  // 셸이 그 머신을 쥐고 있으니 활성이 오가도 링크는 닫혔다 다시 열리지 않는다(19-v1-plan V1-12).
  expect(calls("local", "remote.connect")).toHaveLength(connects);
  expect(windowTerminals().instance(id)).toBeDefined();
  expect(terminalTabs().some((t) => t.dataset.machineTab === MINI)).toBe(true);
  expect(windowTerminals().instance(id)!.state.kind).toBe("running");
});

it("keeps the remote shell stream while the link resumes and shows the tab read-only meanwhile", async () => {
  await mount();
  const id = await openMiniShell();
  await shellOut(MINI, 1, "before\r\n");
  await link({ state: "resuming", machine: MINI });
  // 읽기 전용 표시 — 글로. 입력은 버린다.
  await vi.waitFor(() => expect(byTestId("terminal-tab-read-only")?.textContent).toBe("읽기 전용"));
  await act(async () => windowTerminals().instance(id)!.paste("rm -rf x\r"));
  await settle();
  expect(calls(MINI, "terminal.input")).toHaveLength(0);
  // 이어 붙는 동안 그 머신 연결은 그대로라 스트림이 산다 — 출력이 그대로 온다(다시 붙기 · `terminal.attach` 없이).
  await shellOut(MINI, 1, "during\r\n");
  await link({ state: "connected", machine: MINI });
  await shellOut(MINI, 1, "after\r\n");
  expect(calls(MINI, "terminal.attach")).toHaveLength(0);
  expect(byTestId("terminal-tab-read-only")).toBeNull();
  const text = screenText(id);
  expect(text).toContain("before");
  expect(text).toContain("during");
  expect(text).toContain("after");
  await act(async () => windowTerminals().instance(id)!.paste("ok\r"));
  await vi.waitFor(() => expect(calls(MINI, "terminal.input")).toHaveLength(1));
});

it("marks a shell whose link really closed as disconnected and picks it up from where it was after reconnecting", async () => {
  await mount();
  const id = await openMiniShell();
  await shellOut(MINI, 1, "one\r\n");
  // 링크가 정말 닫혔다(이어 붙기 시한이 지남 — 새로 붙기를 기다림). 그 머신 연결이 닫혀 스트림이 끊긴다.
  await link({
    state: "reconnecting",
    attempt: 1,
    retryInMs: 1000,
    error: { stage: "handshake", kind: "link", message: "the link closed" },
  });
  await vi.waitFor(() => expect(windowTerminals().instance(id)!.state.kind).toBe("disconnected"));
  expect(byTestId("terminal-tab-disconnected")?.textContent).toBe("끊김");
  // 그동안 그 머신의 셸은 살아 있고 출력이 그 머신 버퍼에 쌓인다.
  await shellOut(MINI, 1, "two\r\n");
  await link({ state: "connected", machine: MINI });
  // 다시 붙으면 받은 끝부터 이어 받는다(같은 셸 번호 — 새 셸을 띄우지 않는다).
  await vi.waitFor(() => expect(calls(MINI, "terminal.attach")).toHaveLength(1));
  expect(calls(MINI, "terminal.attach")[0]!.params).toEqual({ terminalId: 1, since: 5 });
  expect(calls(MINI, "terminal.create")).toHaveLength(1);
  await vi.waitFor(() => expect(screenText(id)).toContain("two"));
  expect(screenText(id).match(/one/g)).toHaveLength(1);
  expect(windowTerminals().instance(id)!.state.kind).toBe("running");
  // 다시 연 셸 목록에는 이미 탭이 있는 셸이 다시 열리지 않는다.
  expect(terminalTabs().filter((t) => t.dataset.machineTab === MINI)).toHaveLength(1);
});

it("reopens the machine's detached shells per checkout once it connects, without taking the active tab", async () => {
  // 그 머신에 떼어진 셸 둘 — 한 워크트리 · 메인 체크아웃. 다른 프로젝트의 셸은 이 창의 연결에 보이지 않는다.
  fake.shells.get(MINI)!.set(4, { id: 4, project: "r1", worktree: "/srv/wt", log: "kept\r\n" });
  fake.shells.get(MINI)!.set(5, { id: 5, project: "r1", worktree: null, log: "" });
  fake.shells.get(MINI)!.set(6, { id: 6, project: "other", worktree: null, log: "" });
  await mount();
  await showTerminal();
  const localTab = windowTerminals().store.getState().activeId;
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() =>
    expect(
      windowTerminals()
        .store.getState()
        .tabs.filter((t) => t.machine === MINI),
    ).toHaveLength(2),
  );
  const reopened = windowTerminals()
    .store.getState()
    .tabs.filter((t) => t.machine === MINI)
    .map((t) => windowTerminals().instance(t.id)!);
  expect(reopened.map((i) => [i.terminalId, i.worktree])).toEqual([
    [4, "/srv/wt"],
    [5, undefined],
  ]);
  expect(windowTerminals().store.getState().activeId).toBe(localTab);
  // 보이게 하면 처음부터(`since: 0`) 이어 받는다 — 새로 띄우지 않는다.
  const id = windowTerminals()
    .store.getState()
    .tabs.find((t) => t.machine === MINI)!.id;
  await act(async () => windowTerminals().activate(id));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "terminal.attach")).toHaveLength(1));
  expect(calls(MINI, "terminal.attach")[0]!.params).toEqual({ terminalId: 4, since: 0 });
  expect(calls(MINI, "terminal.create")).toHaveLength(0);
  await vi.waitFor(() => expect(screenText(id)).toContain("kept"));
});

it("asks End / Keep / Cancel when closing a remote shell's tab, Cancel focused, and keeps it on that machine", async () => {
  await mount();
  const id = await openMiniShell();
  const closeButton = () =>
    terminalTabs()
      .find((t) => t.dataset.machineTab === MINI)!
      .querySelector<HTMLElement>("button[aria-label$='닫기']");
  await click(closeButton());
  const dialog = await vi.waitFor(() => {
    const d = byTestId("remote-close-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect([...dialog.querySelectorAll("[data-answer]")].map((b) => b.textContent)).toEqual([
    "끝내기",
    "두고 닫기",
    "취소",
  ]);
  expect(document.activeElement?.textContent).toBe("취소");
  expect(dialog.querySelector("[data-testid=target-machine]")?.textContent).toContain("mini");
  // [취소] — 아무것도 하지 않는다.
  await click(document.activeElement);
  expect(windowTerminals().instance(id)).toBeDefined();
  expect(calls(MINI, "terminal.detach")).toHaveLength(0);

  // [두고 닫기] — 상한에 걸리면 끝날 것을 묻고, 확인하면 `endOldest` 로 다시.
  fake.limit = 0;
  await click(closeButton());
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=keep]"));
  const limit = await vi.waitFor(() => {
    const d = byTestId("keep-limit-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(limit.textContent).toContain("다른 프로젝트 1개");
  expect(document.activeElement?.textContent).toBe("취소");
  await click(
    [...limit.querySelectorAll("button")].find((b) => b.textContent === "끝내고 두기") ?? null,
  );
  expect(calls(MINI, "terminal.detach").map((c) => c.params)).toEqual([
    { terminalId: 1, endOldest: false },
    { terminalId: 1, endOldest: true },
  ]);
  expect(calls(MINI, "terminal.close")).toHaveLength(0);
  expect(windowTerminals().instance(id)).toBeUndefined();
  // 셸은 그 머신에 남았다.
  expect(fake.shells.get(MINI)!.get(1)?.stream).toBeUndefined();
  expect(fake.shells.get(MINI)!.has(1)).toBe(true);
});

it("ends the remote shell on that machine with End, and refuses to keep an untrusted project's shell", async () => {
  await mount();
  const first = await openMiniShell();
  const closeMini = () =>
    terminalTabs()
      .find((t) => t.dataset.machineTab === MINI)!
      .querySelector<HTMLElement>("button[aria-label$='닫기']");
  await click(closeMini());
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=end]"));
  expect(calls(MINI, "terminal.close").map((c) => c.params)).toEqual([{ terminalId: 1 }]);
  expect(fake.shells.get(MINI)!.has(1)).toBe(false);
  expect(windowTerminals().instance(first)).toBeUndefined();

  // 미신뢰 프로젝트의 셸은 연결 수명이다 — 그 머신이 떼기를 거절하면 알리고 탭은 그대로 둔다.
  fake.trusted.set(MINI, false);
  await click(byTestId("terminal-new-tab"));
  await vi.waitFor(() => expect(calls(MINI, "terminal.create")).toHaveLength(2));
  const second = windowTerminals().store.getState().activeId!;
  await click(closeMini());
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=keep]"));
  expect(windowTerminals().instance(second)).toBeDefined();
  await vi.waitFor(() => expect(document.body.textContent).toContain("그 머신에 두지 못했다"));
});

it("asks before closing the window while shells and runs are left on another machine", async () => {
  await mount();
  await openMiniShell();
  expect(closeGuard).toBeDefined();
  let closing!: Promise<boolean>;
  // 숨은 탭이면 묻기 앞에 자기를 보인다.
  const show = vi.fn(async () => expect(byTestId("remote-close-dialog")).toBeNull());
  await act(async () => {
    closing = closeGuard!(show);
  });
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("remote-close-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(show).toHaveBeenCalledTimes(1);
  expect(dialog.textContent).toContain("터미널 1개");
  expect(document.activeElement?.textContent).toBe("취소");
  await click(document.activeElement);
  expect(await closing).toBe(false);

  await act(async () => {
    closing = closeGuard!();
  });
  await settle();
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=keep]"));
  expect(await closing).toBe(true);
  expect(calls(MINI, "terminal.detach")).toHaveLength(1);
  // 떼는 동안 다시 닫아도 멈춘 탭으로 읽히지 않는다.
  expect(fake.closeWork).toEqual([true]);
});

it("marks ending the shells chosen in the close question as work", async () => {
  await mount();
  await openMiniShell();
  let closing!: Promise<boolean>;
  await act(async () => {
    closing = closeGuard!();
  });
  await settle();
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=end]"));
  expect(await closing).toBe(true);
  expect(calls(MINI, "terminal.close")).toHaveLength(1);
  expect(fake.closeWork).toEqual([true]);
});

it("opens a path the remote shell printed on that machine, not this machine's same path", async () => {
  const FILE = "/work/demo/src/main.rs";
  fake.files.get(MINI)!.add(FILE);
  fake.files.get("local")!.add(FILE);
  await mount();
  const id = await openMiniShell();
  await shellOut(MINI, 1, `${FILE}:3\r\n`);
  const term = windowTerminals().instance(id)!;
  const links = await new Promise<{ text: string; activate(e: MouseEvent, t: string): void }[]>(
    (r) => term.view.links.provideLinks(1, (l) => r((l ?? []) as never)),
  );
  expect(links.map((l) => l.text)).toEqual([`${FILE}:3`]);
  // 링크를 고를 때 있는지 본 것도 그 머신이다.
  expect(calls(MINI, "fs.stat").length).toBeGreaterThan(0);
  expect(calls("local", "fs.stat")).toHaveLength(0);
  await act(async () =>
    links[0]!.activate(new MouseEvent("click", { metaKey: true }), links[0]!.text),
  );
  await settle();
  // 여는 쪽도 그 머신의 파일을 본다(열기 입구가 그 머신의 `fs.stat`).
  expect(calls("local", "fs.stat")).toHaveLength(0);
  await vi.waitFor(() =>
    expect(
      dock!.panels.some((p) =>
        (p.params as { path?: string }).path?.includes(encodeURIComponent(MINI)),
      ),
    ).toBe(true),
  );
});

it("runs the chosen checkout's configuration on that machine, names it in the first-run confirmation, and keeps its tab", async () => {
  fake.confirm = CONFIRM;
  await mount();
  await choose("run-target", REMOTE_MAIN);
  // 구성 목록은 그 머신에서 읽는다.
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  expect(byTestId("run-target")?.querySelector("[data-machine]")?.textContent).toBe("mini");
  await click(byTestId("run-start"));
  const dialog = await vi.waitFor(() => {
    const d = byTestId("run-confirm-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  // 첫 실행 확인(7001)의 문장에 대상 머신 이름.
  expect(dialog.querySelector("[data-testid=target-machine]")?.textContent).toContain("mini");
  await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "실행"));
  // 그 머신 연결 · 그 머신 프로젝트로 — 이 머신에는 보내지 않았다.
  expect(calls(MINI, "run.start").map((c) => c.params)).toEqual([
    expect.objectContaining({ projectId: "r1", configId: "dev", confirmed: null }),
    expect.objectContaining({ projectId: "r1", configId: "dev", confirmed: CONFIRM.hash }),
  ]);
  expect(calls("local", "run.start")).toHaveLength(0);
  await vi.waitFor(() => expect(runTabs()).toHaveLength(1));
  expect(runTabs()[0]!.querySelector("[data-machine]")?.textContent).toBe("mini");
  // 디버그는 활성 체크아웃에서만 — 대상이 다른 머신이면 꺼진다.
  expect((byTestId("run-debug") as HTMLButtonElement).disabled).toBe(true);

  // 활성 체크아웃을 바꿔도 실행 탭은 남고, 중지는 그 머신으로 간다(이 머신에도 같은 번호의 실행이 있다).
  fake.runs.get("local")!.push(RUN("local", "p1", null));
  const connects = calls("local", "remote.connect").length;
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  // 실행 탭이 그 머신을 쥐고 있으니 활성이 오가도 링크는 닫혔다 다시 열리지 않는다(19-v1-plan V1-12).
  expect(calls("local", "remote.connect")).toHaveLength(connects);
  const remoteTab = windowRuns()
    .store.getState()
    .tabs.find((t) => t.machine === MINI)!;
  expect(remoteTab).toBeDefined();
  await act(async () => windowRuns().stop(remoteTab.key));
  await settle();
  expect(calls(MINI, "run.stop").map((c) => c.params)).toEqual([{ runId: "run-1" }]);
  expect(calls("local", "run.stop")).toHaveLength(0);
});

it("shows a remote run's port as that machine's port and never opens it on this computer", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  await mount();
  const opened: string[] = [];
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  const chip = await vi.waitFor(() => {
    const c = document.querySelector<HTMLElement>("[data-testid=status-run-port]");
    expect(c).not.toBeNull();
    return c!;
  });
  expect(chip.dataset.machine).toBe(MINI);
  expect(chip.title).toContain("mini");
  expect(chip.tagName).toBe("SPAN");
  const spy = vi.spyOn(windowRuns(), "openUrl").mockImplementation((url) => void opened.push(url));
  await click(chip);
  expect(opened).toEqual([]);

  // 「로컬로 포워딩」(18-m7-plan M7-22): 창의 Host 범위 연결로 그 호스트 이름 · 그 포트를 청한다(원격 쪽 호스트는 싣지 않는다 —
  // Host 가 늘 localhost). 가짜 Host 는 `remote.*` 를 Host 범위 연결로만 받는다.
  const forward = await vi.waitFor(() => {
    const b = document.querySelector<HTMLButtonElement>("[data-testid=run-port-forward]");
    expect(b?.disabled).toBe(false);
    return b!;
  });
  await click(forward);
  expect(calls("local", "remote.forward.open").map((c) => c.params)).toEqual([
    { name: "mini", remotePort: 5173, localPort: null },
  ]);
  expect(calls(MINI, "remote.forward.open")).toHaveLength(0);
  // 포워딩한 칩은 이 컴퓨터의 루프백 주소를 연다.
  const forwarded = await vi.waitFor(() => {
    const b = document.querySelector<HTMLElement>("[data-testid=run-port-forwarded]");
    expect(b).not.toBeNull();
    return b!;
  });
  expect(forwarded.dataset.localPort).toBe("5173");
  // 실제로 묶은 주소를 연다 — `localhost` 는 다른 가족의 루프백(그 포트의 다른 서버)으로 갈 수 있다(실기 F-5).
  expect(forwarded.title).toContain("http://127.0.0.1:5173");
  await click(forwarded);
  expect(opened).toEqual(["http://127.0.0.1:5173"]);
  spy.mockRestore();
  // [멈추기] 는 스트림을 닫는다 — Host 가 포워딩을 닫는다.
  await click(document.querySelector("[data-testid=run-port-forward-stop]"));
  await vi.waitFor(() => expect(fake.forwards[0]!.cancelled).toBe(true));
  expect(document.querySelector("[data-testid=run-port-forwarded]")).toBeNull();
});

it("says a port a forward here just released is still held, not that another program uses it", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  fake.justUsed.add(5173);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  const forward = await vi.waitFor(() => {
    const b = document.querySelector<HTMLButtonElement>("[data-testid=run-port-forward]");
    expect(b?.disabled).toBe(false);
    return b!;
  });
  await click(forward);
  const held = await vi.waitFor(() => {
    const e = document.querySelector<HTMLElement>("[data-testid=run-port-forward-in-use]");
    expect(e).not.toBeNull();
    return e!;
  });
  expect(held.textContent).toBe(KO_RUN.port.forwardJustUsed(5173));
  expect(held.textContent).not.toBe(KO_RUN.port.forwardInUse(5173));
});

it("shows a local port in use, forwards on the port the human picks and stops when the run ends", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  fake.inUse.add(5173);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  const forward = await vi.waitFor(() => {
    const b = document.querySelector<HTMLButtonElement>("[data-testid=run-port-forward]");
    expect(b?.disabled).toBe(false);
    return b!;
  });
  await click(forward);
  // 덮지 않는다 — 그 사실과 그 번호를 보이고 다른 포트를 고르게 한다.
  const inUse = await vi.waitFor(() => {
    const e = document.querySelector<HTMLElement>("[data-testid=run-port-forward-in-use]");
    expect(e).not.toBeNull();
    return e!;
  });
  expect(inUse.textContent).toContain("5173");
  expect(fake.forwards).toHaveLength(0);
  const field = document.querySelector<HTMLInputElement>("[data-testid=run-port-forward-port]")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(field, "15173");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(document.querySelector("[data-testid=run-port-forward-other]"));
  expect(calls("local", "remote.forward.open").map((c) => c.params)).toEqual([
    { name: "mini", remotePort: 5173, localPort: null },
    { name: "mini", remotePort: 5173, localPort: 15173 },
  ]);
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLElement>("[data-testid=run-port-forwarded]")?.dataset.localPort,
    ).toBe("15173"),
  );
  // 그 실행이 끝나면 포워딩도 끝난다(그 실행이 사는 동안).
  const tab = windowRuns()
    .store.getState()
    .tabs.find((t) => t.machine === MINI)!;
  await act(async () => windowRuns().stop(tab.key));
  await settle();
  await vi.waitFor(() => expect(fake.forwards[0]!.cancelled).toBe(true));
});

it("shows the port forwards in the status bar and turns one off over the host connection", async () => {
  fake.listed = [
    {
      id: 7,
      name: "mini",
      origin: "settings",
      localHost: "127.0.0.1",
      localPort: 8080,
      remoteHost: "localhost",
      remotePort: 8080,
      state: { state: "listening" },
      connections: 0,
      bytes: 0,
    },
  ];
  await mount();
  const item = await vi.waitFor(() => {
    const b = byTestId("status-forwards");
    expect(b).not.toBeNull();
    return b!;
  });
  expect(item.textContent).toContain("1");
  await click(item);
  const row = document.querySelector<HTMLElement>("[data-testid=remote-forward]")!;
  expect(row.textContent).toContain("127.0.0.1:8080");
  await click(row.querySelector("[data-testid=remote-forward-off]"));
  // `remote.*` 는 Host 범위 연결로만 간다(가짜 Host 는 프로젝트 · 멤버 연결의 `remote.*` 를 거절한다).
  expect(calls("local", "remote.forward.close").map((c) => c.params)).toEqual([{ id: 7 }]);
  expect(calls(MINI, "remote.forward.close")).toHaveLength(0);
});

it("refuses the checkout actions without a checkout or with a machine this window does not know", async () => {
  await mount();
  await vi.waitFor(() => expect(registry().get("terminal.newTabIn")).toBeDefined());
  await vi.waitFor(() => expect(registry().get("run.chooseIn")).toBeDefined());
  // 인자 없이는 돌지 않는다 — 키 · 메뉴로 부를 수 없다.
  expect(registry().run("terminal.newTabIn")).toBe(false);
  expect(registry().run("run.chooseIn")).toBe(false);
  expect(registry().needsArgs("terminal.newTabIn")).toBe(true);
  expect(registry().needsArgs("run.chooseIn")).toBe(true);
  // 창이 모르는 머신은 열지 않는다(그 머신 연결을 잡지 않는다).
  await act(
    async () => void registry().run("terminal.newTabIn", { checkout: { machine: "SHA256:evil" } }),
  );
  await settle();
  expect(windowTerminals().store.getState().tabs).toHaveLength(0);
  // 그 체크아웃에서 열면 그 머신 연결로 띄운다.
  await act(
    async () =>
      void registry().run("terminal.newTabIn", {
        checkout: { machine: MINI, worktree: "/srv/wt" },
      }),
  );
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "terminal.create")).toHaveLength(1));
  expect(calls(MINI, "terminal.create")[0]!.params).toMatchObject({
    projectId: "r1",
    worktree: "/srv/wt",
  });
});

// 델타 리뷰 C1: 「거기서 실행」(`run.chooseIn`)은 그 팝업 한 번에만 그 체크아웃을 쓴다 — 기억된 대상(툴바)을 바꾸지 않는다. 팝업을
// 취소해도, 골라 실행해도, 다음 인자 없는 실행(⌃R)은 사람이 고른 원래 대상(여기서는 활성 체크아웃 — 이 머신)으로 간다.
it("uses the checkout of run.chooseIn for that one popup only and leaves the remembered target alone", async () => {
  await mount();
  await vi.waitFor(() => expect(registry().get("run.chooseIn")).toBeDefined());
  const popup = () => document.querySelector<HTMLElement>("[data-run-config=dev]");
  // 취소: 팝업에 그 머신의 목록이 뜨고, 닫으면 대상은 그대로다.
  await act(async () => void registry().run("run.chooseIn", { checkout: { machine: MINI } }));
  await settle();
  await vi.waitFor(() => expect(popup()?.textContent).toContain("Dev (mini)"));
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
    );
  });
  await settle();
  expect(popup()).toBeNull();
  expect(runTarget().getState().chosen).toBeUndefined();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
  await act(async () => void registry().run("run.current"));
  await settle();
  await vi.waitFor(() => expect(calls("local", "run.start")).toHaveLength(1));
  expect(calls(MINI, "run.start")).toHaveLength(0);

  // 골라 실행: 그 한 번은 그 머신에서 돌고, 다음 ⌃R 은 다시 이 머신이다.
  await act(async () => void registry().run("run.chooseIn", { checkout: { machine: MINI } }));
  await settle();
  await vi.waitFor(() => expect(popup()?.textContent).toContain("Dev (mini)"));
  await click(popup());
  await vi.waitFor(() => expect(calls(MINI, "run.start")).toHaveLength(1));
  expect(calls(MINI, "run.start")[0]!.params).toMatchObject({ projectId: "r1" });
  expect(runTarget().getState().chosen).toBeUndefined();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
  await act(async () => void registry().run("run.current"));
  await settle();
  await vi.waitFor(() => expect(calls("local", "run.start")).toHaveLength(2));
  expect(calls(MINI, "run.start")).toHaveLength(1);
});

// 델타 리뷰 D3: 다시 실행하는 사슬의 sql 단계 위험 확인(3001)도 그 탭의 머신 이름을 문장에 넣는다.
it("names the tab's machine in a restarted chain's sql confirmation", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  fake.sqlConfirm = true;
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  const key = windowRuns().store.getState().tabs[0]!.key;
  await act(async () => void windowRuns().restart(key));
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("db-risk-confirm");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(dialog.querySelector("[data-testid=target-machine]")?.textContent).toContain("mini");
});

// 델타 리뷰 D5: 그 머신의 링크가 멈춘 동안 새로 생긴 실행 탭(목록 · 이벤트로 온 것)의 콘솔도 읽기 전용이다.
it("makes a run console that appears while its link resumes read-only from the start", async () => {
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await link({ state: "resuming", machine: MINI });
  // 멈춘 동안 그 머신에서 실행이 생겼다(이벤트로 온다 — 그 머신 Host 에도 있다).
  const run = RUN(MINI, "r1", null);
  fake.runs.get(MINI)!.push(run);
  await act(async () => windowRuns().upsert(run as never, MINI));
  await settle();
  await act(async () => void registry().run("toolWindow.run"));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-tab-read-only")?.textContent).toBe("읽기 전용"));
  const key = windowRuns().store.getState().tabs[0]!.key;
  await vi.waitFor(() => expect(calls(MINI, "run.attach")).toHaveLength(1));
  await act(async () => windowRuns().console(key)!.term.input("x"));
  await settle();
  expect(calls(MINI, "run.input")).toHaveLength(0);
  // 대조: 멈춤이 풀리면 입력이 간다.
  await link({ state: "connected", machine: MINI });
  await act(async () => windowRuns().console(key)!.term.input("y"));
  await vi.waitFor(() => expect(calls(MINI, "run.input")).toHaveLength(1));
});

it("keeps a remote run's console through a resuming link and picks it up with `since` after the link really closed", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  await act(async () => void registry().run("toolWindow.run"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "run.attach")).toHaveLength(1));
  const key = windowRuns().store.getState().tabs[0]!.key;
  const text = () => {
    const term = windowRuns().console(key)!.term;
    const lines: string[] = [];
    for (let y = 0; y < term.buffer.active.length; y++)
      lines.push(term.buffer.active.getLine(y)!.translateToString(true));
    return lines.join("\n");
  };
  await runOut(MINI, "alpha\r\n");
  // 이어 붙는 동안은 같은 스트림이 산다 — 다시 붙지 않는다.
  await link({ state: "resuming", machine: MINI });
  await runOut(MINI, "beta\r\n");
  await link({ state: "connected", machine: MINI });
  expect(calls(MINI, "run.attach")).toHaveLength(1);
  await vi.waitFor(() => expect(text()).toContain("beta"));
  // 링크가 정말 닫히면 스트림이 끊기고, 다시 붙으면 받은 끝부터 잇는다(실패 줄 없이).
  await link({
    state: "reconnecting",
    attempt: 1,
    retryInMs: 1000,
    error: { stage: "handshake", kind: "link", message: "the link closed" },
  });
  await runOut(MINI, "gamma\r\n");
  await link({ state: "connected", machine: MINI });
  await vi.waitFor(() => expect(calls(MINI, "run.attach")).toHaveLength(2));
  expect(calls(MINI, "run.attach")[1]!.params).toEqual({ runId: "run-1", since: 13 });
  await vi.waitFor(() => expect(text()).toContain("gamma"));
  expect(text().match(/alpha/g)).toHaveLength(1);
  expect(text()).not.toContain("[");
});

// 리뷰 B1: 디버그는 활성 체크아웃 연결로 열린다 — 대상이 다른 머신이면 ⌃D · 메뉴 · 액션 찾기(`debug.current`) · 🐞 모두 시작하지
// 않고 까닭을 알린다(그 머신의 구성 id 로 이 머신에서 디버그로 돌지 않게). 대상이 활성 체크아웃이면 시작한다(대조).
it("never starts a debug session on this machine for another machine's configuration", async () => {
  await mount();
  await choose("run-target", REMOTE_MAIN);
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  expect((byTestId("run-debug") as HTMLButtonElement).disabled).toBe(true);
  await click(byTestId("run-debug"));
  await act(async () => void registry().run("debug.current"));
  await settle();
  expect(calls("local", "debug.start")).toHaveLength(0);
  expect(calls(MINI, "debug.start")).toHaveLength(0);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("디버그는 활성 체크아웃에서만"),
  );

  await choose("run-target", "active");
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
  expect((byTestId("run-debug") as HTMLButtonElement).disabled).toBe(false);
  await act(async () => void registry().run("debug.current"));
  await settle();
  await vi.waitFor(() => expect(calls("local", "debug.start")).toHaveLength(1));
});

// 리뷰 B2: 다시 실행의 첫 실행 확인(7001)은 그 탭의 실행이 도는 머신을 문장에 넣는다 — 실행 선택기의 대상(이 머신)이 아니라.
it("names the tab's machine in the first-run confirmation of a restart", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  const key = windowRuns().store.getState().tabs[0]!.key;
  fake.confirm = CONFIRM;
  let restarting!: Promise<void>;
  await act(async () => {
    restarting = windowRuns().restart(key);
  });
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("run-confirm-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(dialog.querySelector("[data-testid=target-machine]")?.textContent).toContain("mini");
  await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "실행"));
  await act(async () => restarting);
  expect(calls(MINI, "run.restart").map((c) => c.params.confirmed)).toEqual([null, CONFIRM.hash]);
  expect(calls("local", "run.restart")).toHaveLength(0);
});

// 리뷰 F1: 링크가 이어 붙는 동안 그 머신의 실행 콘솔도 읽기 전용이다(입력을 버린다, 탭 머리에 글로).
it("makes a remote run console read-only while its link resumes", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  await act(async () => void registry().run("toolWindow.run"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "run.attach")).toHaveLength(1));
  const key = windowRuns().store.getState().tabs[0]!.key;
  const term = windowRuns().console(key)!.term;
  await act(async () => term.input("x"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "run.input")).toHaveLength(1));
  await link({ state: "resuming", machine: MINI });
  await vi.waitFor(() => expect(byTestId("run-tab-read-only")?.textContent).toBe("읽기 전용"));
  await act(async () => term.input("y"));
  await settle();
  expect(calls(MINI, "run.input")).toHaveLength(1);
  await link({ state: "connected", machine: MINI });
  expect(byTestId("run-tab-read-only")).toBeNull();
  await act(async () => term.input("z"));
  await vi.waitFor(() => expect(calls(MINI, "run.input")).toHaveLength(2));
});

// 리뷰 F3: 끊긴 셸에 [끝내기] 를 고르면 그 머신이 다시 붙을 때 끝낸다 — 다시 연결돼도 탭으로 되살아나지 않는다.
it("ends a disconnected remote shell once its machine reconnects instead of reopening it", async () => {
  await mount();
  const id = await openMiniShell();
  await link({
    state: "reconnecting",
    attempt: 1,
    retryInMs: 1000,
    error: { stage: "handshake", kind: "link", message: "the link closed" },
  });
  await vi.waitFor(() => expect(windowTerminals().instance(id)!.state.kind).toBe("disconnected"));
  // 탭을 닫으면 그 머신을 놓는다 — 다른 쓰는 것(활성 체크아웃)이 그 머신을 쥐게 둔다.
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await click(
    terminalTabs()
      .find((t) => t.dataset.machineTab === MINI)!
      .querySelector<HTMLElement>("button[aria-label$='닫기']"),
  );
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=end]"));
  expect(windowTerminals().instance(id)).toBeUndefined();
  expect(fake.shells.get(MINI)!.has(1)).toBe(true);
  await link({ state: "connected", machine: MINI });
  await vi.waitFor(() =>
    expect(calls(MINI, "terminal.close").map((c) => c.params)).toEqual([{ terminalId: 1 }]),
  );
  await settle();
  expect(fake.shells.get(MINI)!.has(1)).toBe(false);
  expect(
    windowTerminals()
      .store.getState()
      .tabs.some((t) => t.machine === MINI),
  ).toBe(false);
});

// 리뷰 F4: 다른 머신에서 실행만 돌아도 창 닫기에 [두고 닫기] 가 있다 — 실행은 그 머신에서 그대로 돈다.
it("offers Keep and Close when only a remote run is left", async () => {
  fake.runs.get(MINI)!.push(RUN(MINI, "r1", null));
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(windowRuns().store.getState().tabs).toHaveLength(1));
  let closing!: Promise<boolean>;
  await act(async () => {
    closing = closeGuard!();
  });
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("remote-close-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(dialog.textContent).toContain("실행 1개");
  await click(dialog.querySelector("[data-answer=keep]"));
  expect(await closing).toBe(true);
  expect(calls(MINI, "run.stop")).toHaveLength(0);
});

/**
 * 창을 닫고 같은 창을 새로 연다(창 웹뷰의 모듈 값은 새것이다). 다른 머신의 셸 · 실행은 그 머신에 남는다(가짜 Host 의 연결이 닫혀도
 * 신뢰한 프로젝트의 셸은 떼어진다). 다시 연 창의 활성 체크아웃은 이 머신이다.
 */
async function reopen() {
  await reactAct(async () => root?.unmount());
  await reactAct(async () => windowTerminals().disposeAll());
  await reactAct(async () => windowRuns().disposeAll());
  windowReattach().reset();
  activeWorktreeStore.setState({ top: undefined });
  closeGuard = undefined;
  document.body.innerHTML = "";
  await mount();
}

/** 창 닫기 확인에서 그 답을 고른다. 닫혔는가. */
async function closeWindow(answer: "keep" | "end"): Promise<boolean> {
  let closing!: Promise<boolean>;
  await act(async () => {
    closing = closeGuard!();
  });
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("remote-close-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  await click(dialog.querySelector(`[data-answer=${answer}]`));
  return closing;
}

const miniTerminals = () =>
  windowTerminals()
    .store.getState()
    .tabs.filter((t) => t.machine === MINI);
const miniRuns = () =>
  windowRuns()
    .store.getState()
    .tabs.filter((t) => t.machine === MINI);

// 실기 3회차 O-11: 다른 머신에 셸 · 실행을 두고 닫은 창을 다시 열면 활성 체크아웃이 이 머신이어도 그 머신의 탭이 다시 붙는다.
it("reattaches the shells and runs it left on another machine when the window reopens with this computer active", async () => {
  fake.runs
    .get(MINI)!
    .push({ ...RUN(MINI, "r1", null), launchedBy: { kind: "agent", session: "s1", client: null } });
  await mount();
  await openMiniShell();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(miniRuns()).toHaveLength(1));
  // 활성을 이 머신으로 돌린 뒤 [두고 닫기].
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(await closeWindow("keep")).toBe(true);
  // 창 상태에는 머신 id 와 종류만 적는다(경로 · 명령 · 출력 없이).
  expect((fake.saved as { leftOn?: unknown }).leftOn).toEqual([
    { machine: MINI, kinds: ["terminals", "runs"] },
  ]);

  await reopen();
  expect(activeWorktreeStore.getState().top).toBeUndefined();
  // 활성을 바꾸지 않아도 그 머신의 셸(새로 띄우지 않고 같은 1번)과 실행이 탭으로 다시 붙는다.
  await vi.waitFor(() => expect(miniTerminals()).toHaveLength(1));
  await vi.waitFor(() => expect(miniRuns()).toHaveLength(1));
  expect(windowTerminals().instance(miniTerminals()[0]!.id)!.terminalId).toBe(1);
  expect(calls(MINI, "terminal.create")).toHaveLength(1);
  // 다시 붙었으니 기록을 지운다.
  await vi.waitFor(() => expect((fake.saved as { leftOn?: unknown }).leftOn).toBeUndefined());
  // 다시 붙은 탭이 머신 표지를 단다.
  await showTerminal();
  expect(
    terminalTabs()
      .find((t) => t.dataset.machineTab === MINI)
      ?.querySelector("[data-machine]")?.textContent,
  ).toBe("mini");
});

// 실기 3회차 O-12: 다시 붙었지만 아직 화면에 붙지 않은 원격 셸도 창 닫기 확인이 세고, [끝내기] 가 그 머신 연결로 끝낸다.
it("counts a reattached remote shell that is not on screen when closing the window and ends it with End", async () => {
  fake.shells.get(MINI)!.set(4, { id: 4, project: "r1", worktree: null, log: "kept\r\n" });
  await mount();
  await showTerminal();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(miniTerminals()).toHaveLength(1));
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  // 보던 탭(이 머신)을 빼앗지 않아 그 셸은 아직 붙지 않았다.
  expect(calls(MINI, "terminal.attach")).toHaveLength(0);
  let closing!: Promise<boolean>;
  await act(async () => {
    closing = closeGuard!();
  });
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("remote-close-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(dialog.textContent).toContain("터미널 1개");
  await click(dialog.querySelector("[data-answer=end]"));
  expect(await closing).toBe(true);
  expect(calls(MINI, "terminal.close").map((c) => c.params)).toEqual([{ terminalId: 4 }]);
  expect(fake.shells.get(MINI)!.has(4)).toBe(false);
});

// 실기 3회차 O-13: 다시 연 창은 두고 닫은 머신에 링크가 닫혀 있어도 그 머신을 쥐어 다시 붙는다. 못 붙으면 창 안 배너와 [다시 시도].
it("connects the machine it left things on when the window reopens, and shows a banner with Try Again when it cannot", async () => {
  fake.shells.get(MINI)!.set(4, { id: 4, project: "r1", worktree: null, log: "" });
  fake.saved = { version: 1, leftOn: [{ machine: MINI, kinds: ["terminals"] }] };
  fake.status = {
    state: "disconnected",
    byUser: false,
    error: { stage: "ssh", kind: "ssh", message: "connection refused" },
  };
  await mount();
  // 활성 체크아웃(이 머신)과 상관없이 그 머신 링크를 사람이 연 창과 같은 `remote.connect` 로 쥔다.
  await vi.waitFor(() => expect(calls("local", "remote.connect")).toHaveLength(1));
  expect(calls("local", "remote.connect")[0]!.params).toEqual({ name: "mini" });
  const banner = await vi.waitFor(() => {
    const b = byTestId("reattach-banner");
    expect(b).not.toBeNull();
    return b!;
  });
  expect(banner.textContent).toContain("mini 에 다시 붙지 못했다");
  // 못 붙으면 놓는다(링크를 쥐고 있지 않다). 기록은 남는다 — 다음에 다시 열면 또 붙는다.
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
  expect((fake.saved as { leftOn?: unknown }).leftOn).toEqual([
    { machine: MINI, kinds: ["terminals"] },
  ]);
  expect(miniTerminals()).toHaveLength(0);

  fake.status = { state: "connected", machine: MINI };
  await click(banner.querySelector("[data-action=retry]"));
  await vi.waitFor(() => expect(miniTerminals()).toHaveLength(1));
  expect(windowTerminals().instance(miniTerminals()[0]!.id)!.terminalId).toBe(4);
  expect(byTestId("reattach-banner")).toBeNull();
  await vi.waitFor(() => expect((fake.saved as { leftOn?: unknown }).leftOn).toBeUndefined());
  // 다시 붙은 탭이 열려 있는 동안 그 머신 링크를 쥐고, 마지막 탭을 닫으면 놓는다.
  await settle();
  expect(fake.links).toHaveLength(1);
  await showTerminal();
  await click(
    terminalTabs()
      .find((t) => t.dataset.machineTab === MINI)!
      .querySelector<HTMLElement>("button[aria-label$='닫기']"),
  );
  await click(byTestId("remote-close-dialog")!.querySelector("[data-answer=end]"));
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

// 리뷰 3: 붙는 중에 다시 붙기를 멈추면(그 머신이 묶음에서 빠져 다시 시작) 그 머신의 쥠을 놓는다 — 링크가 남지 않는다(D56).
it("lets go of the machine when reattaching stops before it connects", async () => {
  fake.saved = { version: 1, leftOn: [{ machine: MINI, kinds: ["terminals"] }] };
  fake.status = { state: "connecting", stage: "ssh" };
  await mount();
  await vi.waitFor(() => expect(fake.links).toHaveLength(1));
  fake.miniLeft = true;
  await emit("local", "project.changed", { kind: "bundle", projectId: "b-1" });
  await vi.waitFor(() =>
    expect(
      byTestId("reattach-banner")?.querySelector("[data-reason]")?.getAttribute("data-reason"),
    ).toBe("gone"),
  );
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

// 리뷰 권고: 묶음을 읽지 못하면 그 머신이 아직 멤버인지 모른다 — 붙지 않고 배너로 알리고 기록은 남긴다.
it("does not connect while the bundle cannot be read and keeps the record", async () => {
  fake.bundleFails = true;
  fake.saved = { version: 1, leftOn: [{ machine: MINI, kinds: ["terminals"] }] };
  await mount();
  const banner = await vi.waitFor(() => {
    const b = byTestId("reattach-banner");
    expect(b).not.toBeNull();
    return b!;
  });
  await click(banner.querySelector("[data-action=retry]"));
  await settle();
  expect(calls("local", "remote.connect")).toHaveLength(0);
  expect((fake.saved as { leftOn?: unknown }).leftOn).toEqual([
    { machine: MINI, kinds: ["terminals"] },
  ]);
});

it("does not connect a machine that is no longer in the bundle and says so in the banner", async () => {
  fake.saved = { version: 1, leftOn: [{ machine: "SHA256:old/id", kinds: ["runs"] }] };
  await mount();
  const banner = await vi.waitFor(() => {
    const b = byTestId("reattach-banner");
    expect(b).not.toBeNull();
    return b!;
  });
  expect(banner.querySelector("[data-reason]")?.getAttribute("data-reason")).toBe("gone");
  expect(banner.querySelector("[data-action=retry]")).toBeNull();
  expect(calls("local", "remote.connect")).toHaveLength(0);
  await vi.waitFor(() => expect((fake.saved as { leftOn?: unknown }).leftOn).toBeUndefined());
});

/** 그 머신에 보낸 `git.pull` 을 취소했는가(`request.cancel` 이 그 요청 id 로 그 머신 연결에 갔다). */
const pullCancelled = () =>
  calls(MINI, "request.cancel").some((c) => c.params.id === fake.pulls[0]!.id);

/** 활성 체크아웃(MINI)의 업데이트 다이얼로그를 열고 [업데이트] 를 눌러 그 머신에 `git.pull` 을 보낸다. */
async function updateOnMini() {
  await activateMini();
  await act(async () => registry().run("git.pull.open"));
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("git-pull-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "업데이트"));
  await vi.waitFor(() => expect(fake.pulls).toHaveLength(1));
  expect(fake.pulls[0]!.machine).toBe(MINI);
  return dialog;
}

/** 활성 체크아웃을 MINI 로 하고 그 브랜치 상태(upstream 있는 `main`)를 둔다. */
async function activateMini() {
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  windowBranch().set({
    operation: null,
    refs: {
      workTree: "/work/demo",
      head: null,
      branches: [
        {
          name: "main",
          refName: "refs/heads/main",
          commit: "a".repeat(40),
          head: true,
          upstream: { name: "origin/main", refName: "refs/remotes/origin/main", track: null },
        },
      ],
      remoteBranches: [
        {
          remote: "origin",
          name: "origin/main",
          refName: "refs/remotes/origin/main",
          commit: "b".repeat(40),
        },
      ],
      tags: [],
      unsupported: null,
      broken: [],
    },
  });
}

/** 그 머신에 보낸 `method`(`git.push` · `git.fetch`) 하나. */
const remoteGit = (method: string) => fake.remoteGits.find((g) => g.method === method);
/** 그 머신에 보낸 `method` 를 취소했는가(`request.cancel` 이 그 요청 id 로 그 머신 연결에 갔다). */
const remoteGitCancelled = (method: string) =>
  calls(MINI, "request.cancel").some((c) => c.params.id === remoteGit(method)!.id);

/** 활성 체크아웃(MINI)의 푸시 다이얼로그를 열고 [푸시] 를 눌러 그 머신에 `git.push` 를 보낸다. */
async function pushOnMini() {
  await activateMini();
  await act(async () => registry().run("git.push.open"));
  await settle();
  const dialog = await vi.waitFor(() => {
    const d = byTestId("git-push-dialog");
    expect(d).not.toBeNull();
    expect(d!.querySelector("[data-testid=git-push-target]")).not.toBeNull();
    return d!;
  });
  await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "푸시"));
  await vi.waitFor(() => expect(remoteGit("git.push")).toBeDefined());
  expect(remoteGit("git.push")!.machine).toBe(MINI);
  return dialog;
}

const PUSHED = {
  workTree: "/work/demo",
  branch: "main",
  remote: "origin",
  remoteRef: "refs/heads/main",
  refspec: "refs/heads/main:refs/heads/main",
  terminal: null,
  afterCancel: null,
};

// 실기 3회차 O-10: 다른 머신의 업데이트 다이얼로그에서 [취소] 는 그 호출을 취소해(`request.cancel` — Host 가 git 을 끝낸다) 그 머신의
// git 을 끝낸다. 이 머신과 같은 길이다.
it("cancels the pull on that machine with the update dialog's Cancel", async () => {
  await mount();
  const dialog = await updateOnMini();
  await click(dialog.querySelector("[data-answer=cancel]"));
  expect(byTestId("git-pull-dialog")).toBeNull();
  await vi.waitFor(() => expect(pullCancelled()).toBe(true));
});

// 실기 3회차 O-10: 업데이트하는 동안 활성 체크아웃을 이 머신으로 바꿔도 그 머신 연결을 쥐어 둔다 — 원격 업데이트가 끝나면
// 「업데이트했다」 알림이 뜬다.
it("keeps that machine's connection while a remote update runs and says Updated when it finishes", async () => {
  await mount();
  await updateOnMini();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(pullCancelled()).toBe(false);
  await act(async () =>
    fake.pulls[0]!.reply({ workTree: "/work/demo", operation: null, stopped: false }),
  );
  await settle();
  await vi.waitFor(() => expect(document.body.textContent).toContain("업데이트했다"));
});

// V1-01: 푸시하는 동안 활성 체크아웃을 이 머신으로 바꿔도 그 머신 연결을 쥐어 둔다 — 원격 푸시가 끝나면 「푸시함」 알림이 뜬다.
it("keeps that machine's connection while a remote push runs and says Pushed when it finishes", async () => {
  await mount();
  await pushOnMini();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(remoteGitCancelled("git.push")).toBe(false);
  expect(fake.links).toHaveLength(1);
  await act(async () => remoteGit("git.push")!.reply(PUSHED));
  await settle();
  await vi.waitFor(() => expect(document.body.textContent).toContain("푸시함"));
  // 끝나면 놓는다 — 활성이 이 머신이니 그 머신 링크가 닫힌다.
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

// V1-01: 푸시 다이얼로그의 [취소] 는 그 머신 연결로 그 호출을 취소하고(`request.cancel`) Host 의 답을 기다린다 — 팩을 보내기 전이면
// Host 가 git 을 끝내고 `CANCELLED` 로 답해 다이얼로그가 닫힌다.
it("cancels the push on that machine with the push dialog's Cancel and closes once it stopped", async () => {
  await mount();
  const dialog = await pushOnMini();
  await click(dialog.querySelector("[data-answer=cancel]"));
  await vi.waitFor(() => expect(remoteGitCancelled("git.push")).toBe(true));
  expect(dialog.querySelector("[data-answer=cancel]")!.textContent).toBe("취소하는 중…");
  expect(byTestId("git-push-dialog")).not.toBeNull();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(fake.links).toHaveLength(1);
  await act(async () => remoteGit("git.push")!.fail(-32002, "cancelled"));
  await settle();
  expect(byTestId("git-push-dialog")).toBeNull();
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

// 실기 V1 1회차 O-4: 팩을 보내기 시작해 그 머신의 push Task 가 「취소할 수 없음」 이 되면(`task.progress` 의 `cancellable: false`) [취소]
// 는 「취소하는 중…」 이 아니라 「취소할 수 없음 — 끝을 기다린다」 로 꺼진다. 같은 프로젝트의 다른 push Task 는 보지 않는다.
it("says the push can no longer be cancelled while it waits once that machine's push task passed the point", async () => {
  await mount();
  const dialog = await pushOnMini();
  const button = () => dialog.querySelector<HTMLButtonElement>("[data-answer=cancel]")!;
  const progress = (taskId: number, cancellable: boolean) =>
    emit(MINI, "task.progress", {
      taskId,
      title: "task-title-git-push",
      progress: { done: 1, total: null, message: null },
      cancellable,
    });
  // 다른 제목의 Task(색인 등)가 먼저 와도 push Task 로 잡지 않는다 — 잡으면 [취소] 가 누르기도 전에 꺼진다.
  await emit(MINI, "task.progress", {
    taskId: 5,
    title: "task-title-index",
    progress: { done: 1, total: null, message: null },
    cancellable: false,
  });
  await progress(7, true);
  expect(button().textContent).toBe("취소");
  await click(button());
  await vi.waitFor(() => expect(remoteGitCancelled("git.push")).toBe(true));
  expect(button().textContent).toBe("취소하는 중…");
  await progress(8, false);
  expect(button().textContent).toBe("취소하는 중…");
  await progress(7, false);
  expect(button().textContent).toBe("취소할 수 없음 — 끝을 기다린다");
  expect(button().disabled).toBe(true);
  await act(async () =>
    remoteGit("git.push")!.reply({
      ...PUSHED,
      afterCancel: { remoteCommit: "c".repeat(40), unread: null },
    }),
  );
  await settle();
  expect(byTestId("git-push-dialog")).toBeNull();
});

// V1-01 리뷰 F2: 팩을 보내기 시작한 뒤 취소한 push 가 실패하면(`2004` + `data.afterCancel`) git 의 원문과 함께 「취소할 수 없었다」
// 와 다시 읽은 원격을 다이얼로그에 보인다.
it("shows the remote read again when a push cancelled too late fails", async () => {
  await mount();
  const dialog = await pushOnMini();
  await click(dialog.querySelector("[data-answer=cancel]"));
  await vi.waitFor(() => expect(remoteGitCancelled("git.push")).toBe(true));
  await act(async () =>
    remoteGit("git.push")!.fail(2004, "git push failed", {
      command: "push",
      exitCode: 1,
      stderr: " ! [remote rejected] main -> main (pre-receive hook declined)",
      stdout: "",
      afterCancel: { remoteCommit: "d".repeat(40), unread: null },
    }),
  );
  await settle();
  const rejected = await vi.waitFor(() => {
    const r = byTestId("git-push-rejected");
    expect(r).not.toBeNull();
    return r!;
  });
  expect(rejected.textContent).toContain("pre-receive hook declined");
  expect(rejected.textContent).toContain("취소할 수 없었다 — 이미 보내기 시작했다");
  expect(rejected.textContent).toContain("원격의 refs/heads/main 는 지금 dddddddd 이다");
});

// V1-01 델타 리뷰 F1: Host 가 git 을 끈 사이에 팩 보내기가 시작됐으면 보냈는지 모른다(`2103` · `outcomeUnknown`). 창은 「취소됨」 이라
// 하지 않고 다이얼로그에 남아 그렇다고 보이며, 끈 직후의 원격은 「그 뒤 바뀔 수 있다」 와 함께 적고, [원격 다시 읽기] 가 그 머신에서
// 가져와 다시 센다.
it("says it is not sure whether it was pushed when the push was stopped as it started sending, and reads the remote again", async () => {
  await mount();
  const dialog = await pushOnMini();
  await click(dialog.querySelector("[data-answer=cancel]"));
  await vi.waitFor(() => expect(remoteGitCancelled("git.push")).toBe(true));
  await act(async () =>
    remoteGit("git.push")!.fail(2103, "unknown", {
      reason: "outcomeUnknown",
      afterCancel: { remoteCommit: "e".repeat(40), unread: null },
    }),
  );
  await settle();
  const unknown = await vi.waitFor(() => {
    const u = byTestId("git-push-unknown");
    expect(u).not.toBeNull();
    return u!;
  });
  expect(unknown.textContent).toContain("보냈는지 확실하지 않다");
  expect(unknown.textContent).toContain(
    "끈 직후 원격의 refs/heads/main 는 eeeeeeee 이었다 — 원격이 그 뒤에 바꿀 수 있다",
  );
  expect(byTestId("git-push-dialog")!.textContent).not.toContain("취소했다");
  await click(
    [...unknown.querySelectorAll("button")].find((b) => b.textContent === "원격 다시 읽기"),
  );
  await vi.waitFor(() => expect(remoteGit("git.fetch")).toBeDefined());
  expect(remoteGit("git.fetch")!.machine).toBe(MINI);
  await act(async () => remoteGit("git.fetch")!.reply({ workTree: "/work/demo" }));
  await settle();
  await vi.waitFor(() =>
    expect(byTestId("git-push-reread")?.textContent).toBe("원격에 refs/heads/main 가 없다"),
  );
});

// V1-01 리뷰 F2: 실패로 끝나도 그 머신을 놓는다.
it("lets go of that machine when a remote push fails", async () => {
  await mount();
  await pushOnMini();
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(fake.links).toHaveLength(1);
  await act(async () =>
    remoteGit("git.push")!.fail(2004, "git push failed", {
      command: "push",
      exitCode: 1,
      stderr: " ! [rejected] main -> main (fetch first)",
      stdout: "",
    }),
  );
  await settle();
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

// V1-01: 팩을 보내기 시작한 뒤의 취소는 push 를 멈추지 못한다 — Host 가 끝까지 보내 그 결과와 다시 읽은 원격 ref 로 답하고, 창은
// 「취소할 수 없었다」 와 그 원격을 알린다.
it("says the push could not be cancelled once it was sending, with the remote it read again", async () => {
  await mount();
  const dialog = await pushOnMini();
  await click(dialog.querySelector("[data-answer=cancel]"));
  await vi.waitFor(() => expect(remoteGitCancelled("git.push")).toBe(true));
  await act(async () =>
    remoteGit("git.push")!.reply({
      ...PUSHED,
      afterCancel: { remoteCommit: "c".repeat(40), unread: null },
    }),
  );
  await settle();
  expect(byTestId("git-push-dialog")).toBeNull();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("취소할 수 없었다 — 이미 보내기 시작했다"),
  );
  expect(document.body.textContent).toContain("원격의 refs/heads/main 는 지금 cccccccc 이다");
});

// V1-01: fetch 도 같다 — 가져오는 동안 그 머신을 쥐어 활성을 바꿔도 「가져왔다」 가 오고, 알림의 [취소] 는 그 머신 연결로 취소한다.
it("keeps that machine's connection while a remote fetch runs and says Fetched when it finishes", async () => {
  await mount();
  await activateMini();
  await act(async () => registry().run("git.fetch"));
  await settle();
  await vi.waitFor(() => expect(remoteGit("git.fetch")).toBeDefined());
  expect(remoteGit("git.fetch")!.machine).toBe(MINI);
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  expect(remoteGitCancelled("git.fetch")).toBe(false);
  expect(fake.links).toHaveLength(1);
  await act(async () => remoteGit("git.fetch")!.reply({ workTree: "/work/demo" }));
  await settle();
  await vi.waitFor(() => expect(document.body.textContent).toContain("원격을 모두 가져왔다"));
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

it("cancels the fetch on that machine with the notification's Cancel", async () => {
  await mount();
  await activateMini();
  await act(async () => registry().run("git.fetch"));
  await settle();
  await vi.waitFor(() => expect(remoteGit("git.fetch")).toBeDefined());
  const cancel = await vi.waitFor(() => {
    const button = [
      ...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button"),
    ].find((b) => b.textContent === "취소");
    expect(button).toBeDefined();
    return button!;
  });
  await click(cancel);
  await vi.waitFor(() => expect(remoteGitCancelled("git.fetch")).toBe(true));
  // 알림 기록의 진행 행이 「가져오기를 취소했다」 로 남는다(V1 e2e1-b 리뷰) — 토스트는 띄우지 않는다.
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll("li[data-level]")].map((li) => li.textContent),
    ).toContainEqual(expect.stringContaining("가져오기를 취소했다")),
  );
  expect(document.querySelector("li[data-progress]")).toBeNull();
  expect(toastTitled("가져오기를 취소했다")).toBeUndefined();
});

/** 떠 있는 토스트의 [취소]. */
const toastCancel = () =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button")].find(
    (b) => b.textContent === "취소",
  );
const remoteFetches = () => fake.remoteGits.filter((g) => g.method === "git.fetch");
const fetchCancelled = (n: number) =>
  calls(MINI, "request.cancel").some((c) => c.params.id === remoteFetches()[n]!.id);

/** 떠 있는(닫히는 중이 아닌) 토스트의 [취소]. */
const liveToastCancel = () =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      "[data-sonner-toast][data-removed=false] button",
    ),
  ].find((b) => b.textContent === "취소");
/** 제목이 `title` 인 sonner 토스트(`[data-sonner-toast]`). */
const toastTitled = (title: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].find((t) =>
    t.textContent?.includes(title),
  );

// 실기 V1 1회차 F-5: 토스트의 [취소] 로 fetch 를 끈 뒤 다시 가져오면, 새 토스트의 [취소] 가 그 머신 Host 의 취소까지 간다. sonner 는
// 단추로 닫은 토스트의 닫기를 늦게 — 상태 갱신을 다시 돌릴 때 한 번 더 — 보낸다(`removeToast` 의 updater 안 `ToastState.dismiss`).
// 진행 토스트가 제목에서 지은 같은 id 를 다시 쓰면 그 늦은 닫기가 새 토스트를 지운다: 창이 가려져 프레임이 멈춰 있다가 사람이 [취소]
// 를 누르려 창을 건드리는 순간 닿으면, 토스트만 닫히고 fetch 는 그대로다. 여기서는 그 늦은 닫기를 직접 보낸다.
it("cancels the next fetch with its toast's Cancel even when the previous toast's late dismissal lands", async () => {
  await mount();
  await activateMini();
  const { toast } = await import("sonner");
  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(1));
  const first = await vi.waitFor(() => liveToastCancel() ?? expect.fail("no Cancel on the toast"));
  // 앞 토스트의 id 는 자리(`at(-1)`)가 아니라 제목으로 고른다 — 앞 시험이 남긴 같은 id 의 토스트는 제자리에서 고쳐 쓰여 끝자리가
  // 이 토스트가 아니다(V1 e2e1-b 리뷰).
  const fetching = toast
    .getToasts()
    .filter((t) => "title" in t && t.title === "mini: 원격을 가져오는 중…");
  expect(fetching).toHaveLength(1);
  const firstId = fetching[0]!.id;
  await click(first);
  await vi.waitFor(() => expect(fetchCancelled(0)).toBe(true));
  // 앞 토스트가 화면에서 걷힐 때까지(다른 시험이 남긴 토스트는 보지 않는다 — sonner 의 목록은 모듈 전역이다).
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll("[data-sonner-toast]")].some((t) =>
        t.textContent?.includes("원격을 가져오는 중"),
      ),
    ).toBe(false),
  );

  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(2));
  await vi.waitFor(() => expect(liveToastCancel()).toBeDefined());
  // 앞 토스트의 늦은 닫기. 닫기가 닿았는지는 같은 길(`toast.dismiss`)로 바로 뒤에 닫은 표지 토스트가 걷힌 것으로 본다 — sonner 는
  // 닫기를 보낸 차례대로 처리한다. 프레임 수를 짐작하지 않는다.
  const marker = "앞 닫기가 닿았다는 표지";
  await act(async () => void toast(marker, { id: "late-dismissal-marker", duration: Infinity }));
  await vi.waitFor(() => expect(toastTitled(marker)?.getAttribute("data-removed")).toBe("false"));
  await act(async () => {
    toast.dismiss(firstId);
    toast.dismiss("late-dismissal-marker");
  });
  await vi.waitFor(() =>
    expect(toastTitled(marker)?.getAttribute("data-removed") ?? "gone").not.toBe("false"),
  );
  await settle();
  await click(liveToastCancel());
  await vi.waitFor(() => expect(fetchCancelled(1)).toBe(true));
});

// 실기 V1 1회차 O-5: 끝난 fetch 의 「가져오는 중」 토스트는 걷힌다.
it("takes the fetching toast away when the fetch ends", async () => {
  await mount();
  await activateMini();
  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(1));
  await vi.waitFor(() => expect(toastCancel()).toBeDefined());
  await act(async () => remoteFetches()[0]!.reply({ workTree: "/work/demo" }));
  await vi.waitFor(() => expect(document.body.textContent).toContain("원격을 모두 가져왔다"));
  await vi.waitFor(() => expect(document.body.textContent).not.toContain("원격을 가져오는 중"));
});

// 실기 V1 e2e1 4절: 다른 머신의 체크아웃에서 연 푸시 · 업데이트 다이얼로그의 제목과 그 진행 · 결과 알림은 그 머신 이름(Desktop 의 별명
// `mini`)을 앞에 단다. 보내는 동안 활성 체크아웃을 이 머신으로 바꿔도 결과 알림은 보낸 머신이다.
it("names that machine in the push and update dialogs and in their progress and result notifications", async () => {
  await mount();
  const push = await pushOnMini();
  expect(push.querySelector("h2")!.textContent).toBe("mini: 푸시");
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  await act(async () => remoteGit("git.push")!.reply(PUSHED));
  await settle();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("mini: main → origin : refs/heads/main 푸시함"),
  );

  const pull = await updateOnMini();
  expect(pull.querySelector("h2")!.textContent).toBe("mini: 프로젝트 업데이트");
  await act(async () =>
    fake.pulls[0]!.reply({ workTree: "/work/demo", operation: null, stopped: false }),
  );
  await settle();
  await vi.waitFor(() => expect(document.body.textContent).toContain("mini: 업데이트했다"));

  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(1));
  await vi.waitFor(() => expect(toastTitled("mini: 원격을 가져오는 중…")).toBeDefined());
  await act(async () => remoteFetches()[0]!.reply({ workTree: "/work/demo" }));
  await vi.waitFor(() => expect(document.body.textContent).toContain("mini: 원격을 모두 가져왔다"));
});

// v1-tail 리뷰 R5: 창을 막 연 직후라 머신 이름(`remote.hosts.list`)을 아직 모를 때 누른 fetch 도, 결과 알림은 그사이 읽힌 이름을
// 단다 — 누른 때의 이름(머신 id)을 굳혀 두지 않는다.
it("names that machine in a fetch's result even when its name arrived after the click", async () => {
  fake.heldHosts = [];
  await mount();
  await activateMini();
  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(1));
  await vi.waitFor(() => expect(fake.heldHosts!.length).toBeGreaterThan(0));
  // 누른 때는 이름을 몰라 진행 토스트에는 머신 id 가 붙었다.
  await vi.waitFor(() => expect(toastTitled(`${MINI}: 원격을 가져오는 중…`)).toBeDefined());
  await act(async () => {
    for (const answer of fake.heldHosts!.splice(0)) answer();
  });
  fake.heldHosts = undefined;
  await settle();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-machine]")?.textContent).toBe("mini"),
  );
  await act(async () => remoteFetches()[0]!.reply({ workTree: "/work/demo" }));
  await vi.waitFor(() => expect(document.body.textContent).toContain("mini: 원격을 모두 가져왔다"));
});

// 같은 까닭으로 끈 fetch 의 기록 행도 그 머신을 단다.
it("names that machine on a cancelled fetch's line", async () => {
  await mount();
  await activateMini();
  await act(async () => registry().run("git.fetch"));
  await vi.waitFor(() => expect(remoteFetches()).toHaveLength(1));
  await click(await vi.waitFor(() => liveToastCancel() ?? expect.fail("no Cancel on the toast")));
  await vi.waitFor(() => expect(fetchCancelled(0)).toBe(true));
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll("li[data-level]")].map((li) => li.textContent),
    ).toContainEqual(expect.stringContaining("mini: 가져오기를 취소했다")),
  );
});

// 실기 3회차 O-14: 다른 머신에서 에이전트가 띄운 실행의 탭은 그 세션의 클라이언트 이름을 보인다 — 에이전트가 정한 글이라 승인
// 다이얼로그와 같은 규칙(`agentLine`)으로 보이지 않는 글자를 표지로 바꾼다.
it("names the agent's client on another machine's run tab, with hidden characters marked", async () => {
  fake.runs.get(MINI)!.push({
    ...RUN(MINI, "r1", null),
    launchedBy: { kind: "agent", session: "s1", client: "e2e\u202Em7c 0.1" },
  });
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(runTabs()).toHaveLength(1));
  const title = runTabs()[0]!.getAttribute("title")!;
  expect(title).toContain("에이전트가 띄움(e2e⟨U+202E⟩m7c 0.1)");
  expect(title).not.toContain("\u202E");
});

// 결정 D87(실기 3회차 O-15): 그 머신에 이미 있던 프로젝트를 더한 멤버는 모드가 다를 수 있다 — 실행 선택기가 알린다. 같으면 없다.
it("says when another machine's checkout reads the repository's settings while this project is Personal only", async () => {
  fake.modes.set("local", "personal");
  await mount();
  await choose("run-target", REMOTE_MAIN);
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  await click(byTestId("run-picker"));
  const note = await vi.waitFor(() => {
    const n = byTestId("run-config-mode-differs");
    expect(n).not.toBeNull();
    return n!;
  });
  expect(note.textContent).toBe(
    "mini 의 이 체크아웃은 저장소 설정(.pitwall/)을 읽는다 — 이 컴퓨터의 프로젝트는 개인 전용이다.",
  );
});

it("says nothing about the settings mode when the machines agree", async () => {
  await mount();
  await choose("run-target", REMOTE_MAIN);
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  await click(byTestId("run-picker"));
  await settle();
  expect(byTestId("run-config-mode-differs")).toBeNull();
});

/** 그 머신 연결의 그 토픽 구독에 이벤트를 보낸다. */
async function emit(machine: string, topic: string, payload: unknown) {
  await act(async () => {
    for (const sub of fake.subs) {
      const conn = fake.conns.get(sub.conn);
      if (!conn || conn.closed || conn.machine !== machine || !sub.topics.includes(topic)) continue;
      conn.send({
        method: "events.event",
        params: { subscriptionId: sub.id, projectId: sub.projectId, topic, payload },
      });
    }
  });
  await settle();
}

// 18-m7-plan M7-21 ①(메인 판정 — 디버그는 활성 체크아웃 머신에서): 활성 체크아웃이 다른 머신이면 디버그 세션은 그 머신 연결 · 그 머신
// 프로젝트로 열리고, 멈춘 프레임은 **그 머신의 파일**로 연다(같은 경로의 이 머신 파일이 있어도) — 멈춘 줄도 그 머신 경로의 탭에만.
it("debugs the active remote checkout on that machine and opens its stopped frame there", async () => {
  const FILE = "/work/demo/src/app.py";
  fake.files.get(MINI)!.add(FILE);
  fake.files.get("local")!.add(FILE);
  fake.frames.set(MINI, [
    {
      id: 1,
      name: "main",
      path: FILE,
      sourceReference: null,
      line: 3,
      column: 1,
      presentationHint: null,
      token: null,
    },
  ]);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  // 브레이크포인트 저장은 그 머신의 것(그 머신 Relay 의 `$DATA/relay/projects/…`).
  await vi.waitFor(() =>
    expect(calls(MINI, "debug.breakpoints.list").map((c) => c.params.projectId)).toContain("r1"),
  );
  expect((byTestId("run-debug") as HTMLButtonElement).disabled).toBe(false);
  await act(async () => void registry().run("debug.current"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "debug.start")).toHaveLength(1));
  expect(calls(MINI, "debug.start")[0]!.params).toMatchObject({ projectId: "r1", configId: "dev" });
  expect(calls("local", "debug.start")).toHaveLength(0);

  const before = calls("local", "fs.stat").length;
  await emit(MINI, "debug.stopped", {
    projectId: "r1",
    runId: "d1",
    session: null,
    reason: "breakpoint",
    description: null,
    threadId: 1,
    text: null,
    allThreadsStopped: true,
    hitBreakpointIds: [],
  });
  await vi.waitFor(() => expect(calls(MINI, "debug.stack")).toHaveLength(1));
  // 멈춘 줄은 그 머신 경로(창 안의 꼴)에 — 이 머신의 같은 경로 탭에 칠하지 않는다.
  await vi.waitFor(() =>
    expect(windowDebug().current.getState().frame).toEqual({ path: qualify(MINI, FILE), line: 3 }),
  );
  // 프레임은 그 머신의 파일로 연다(열기 입구의 `fs.stat` 이 그 머신으로).
  await vi.waitFor(() => expect(calls(MINI, "fs.stat").map((c) => c.params.path)).toContain(FILE));
  expect(calls("local", "fs.stat").length).toBe(before);
  await vi.waitFor(() =>
    expect(
      dock!.panels.some((p) => (p.params as { path?: string }).path === qualify(MINI, FILE)),
    ).toBe(true),
  );
});

// M7-21 ③(결정 M7-D7 · 메인 판정): 어댑터가 없으면 그 머신의 설치기에 묻고, 확인 창에 **Desktop 이 아는 그 연결의 머신 별명**
// (`remote.hosts.list` 의 `mini`)을 싣는다. 받지 못하면 그 머신의 `[dap.<id>] path` 를 안내한다. 이 머신의 설치에는 머신 문장이 없다.
it("asks that machine's installer for a missing adapter and names the machine in the consent dialog", async () => {
  fake.adapterMissing.set(MINI, true);
  fake.adapterMissing.set("local", true);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  await act(async () => void registry().run("debug.current"));
  const dialog = await vi.waitFor(() => {
    const d = byTestId("tool-confirm-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(calls(MINI, "tools.install")).toHaveLength(1);
  expect(calls("local", "tools.install")).toHaveLength(0);
  const line = dialog.querySelector("[data-testid=tool-confirm-machine]");
  expect(line?.getAttribute("data-machine")).toBe(MINI);
  expect(line?.textContent).toContain("mini");
  // [설치] — 그 머신의 설치기가 받다가 실패한다 — 그 머신의 경로 설정 안내.
  await click(byTestId("tool-confirm-accept"));
  await vi.waitFor(() => expect(calls(MINI, "tools.install")).toHaveLength(2));
  expect(calls(MINI, "tools.install")[1]!.params.confirmed).toBeTruthy();
  await vi.waitFor(() => expect(document.body.textContent).toContain("[dap.debugpy] path"));
  expect(calls("local", "tools.install")).toHaveLength(0);

  // 이 머신 체크아웃이면 같은 확인 창에 머신 문장이 없다.
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
  await act(async () => void registry().run("debug.current"));
  const local = await vi.waitFor(() => {
    const d = byTestId("tool-confirm-dialog");
    expect(d).not.toBeNull();
    return d!;
  });
  expect(calls("local", "tools.install")).toHaveLength(1);
  expect(local.querySelector("[data-testid=tool-confirm-machine]")).toBeNull();
  await click(byTestId("tool-confirm-cancel"));
});

const STOPPED_ON_MINI = {
  projectId: "r1",
  runId: "d1",
  session: null,
  reason: "breakpoint",
  description: null,
  threadId: 1,
  text: null,
  allThreadsStopped: true,
  hitBreakpointIds: [],
};

/** MINI 를 활성으로 두고 디버그를 열어 멈춘다(프레임 하나 — `FILE` 3줄). */
async function stopOnMini(FILE: string) {
  fake.files.get(MINI)!.add(FILE);
  fake.files.get("local")!.add(FILE);
  fake.frames.set(MINI, [
    {
      id: 1,
      name: "main",
      path: FILE,
      sourceReference: null,
      line: 3,
      column: 1,
      presentationHint: null,
      token: null,
    },
  ]);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  await act(async () => void registry().run("debug.current"));
  await settle();
  await vi.waitFor(() => expect(calls(MINI, "debug.start")).toHaveLength(1));
  await emit(MINI, "debug.stopped", STOPPED_ON_MINI);
  await vi.waitFor(() =>
    expect(windowDebug().current.getState().frame).toEqual({ path: qualify(MINI, FILE), line: 3 }),
  );
}

// M7-21 리뷰 B1: 디버그 중에 활성 체크아웃을 이 머신으로 바꾸면 그 머신 세션은 이 창에서 걷힌다(그 머신 Host 에는 산다) — 남은
// 프레임을 눌러 이 머신의 같은 경로 파일을 여는 길이 없고, 그 세션의 `debug.*` 가 이 머신 연결로 가지 않는다. 그 머신을 다시 활성으로
// 두면 `run.list` 로 다시 보이고, 그 프레임은 그 머신의 파일로 연다.
it("drops another machine's debug session when the active checkout moves here, and picks it up there again", async () => {
  const FILE = "/work/demo/src/app.py";
  await stopOnMini(FILE);
  expect(document.querySelectorAll("[data-frame]").length).toBeGreaterThan(0);

  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
  const localStats = calls("local", "fs.stat").length;
  expect(
    windowDebug()
      .store.getState()
      .sessions.map((x) => x.runId),
  ).toEqual([]);
  expect(windowDebug().current.getState().frame).toBeUndefined();
  expect(document.querySelectorAll("[data-frame]")).toHaveLength(0);
  await settle();
  expect(calls("local", "fs.stat").length).toBe(localStats);
  // 이 머신 연결로 그 세션의 `debug.*`(스레드 · 스택)를 보내지 않았다.
  expect(calls("local", "debug.stack")).toHaveLength(0);
  expect(calls("local", "debug.threads")).toHaveLength(0);

  // 그 머신으로 돌아가면 세션이 다시 보이고, 다시 멈추면 그 머신의 파일을 연다.
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() =>
    expect(windowDebug().store.getState().sessions).toEqual([
      expect.objectContaining({ runId: "d1", machine: MINI }),
    ]),
  );
  const miniStats = calls(MINI, "fs.stat").length;
  await emit(MINI, "debug.stopped", STOPPED_ON_MINI);
  await vi.waitFor(() =>
    expect(windowDebug().current.getState().frame).toEqual({ path: qualify(MINI, FILE), line: 3 }),
  );
  await vi.waitFor(() => expect(calls(MINI, "fs.stat").length).toBeGreaterThan(miniStats));
  expect(calls("local", "fs.stat").length).toBe(localStats);
  // 그 머신이 다시 활성이면 「다른 머신에 있음」 표시는 걷힌다 — 패널의 세션과 겹쳐 보이지 않는다(M7-28 리뷰 F1).
  expect(windowDebug().store.getState().elsewhere).toEqual([]);
  expect(document.querySelectorAll("[data-elsewhere-debug]")).toHaveLength(0);
});

// 18-m7-plan M7-28: 활성 체크아웃을 이 머신으로 바꾸면 그 머신 세션은 창에서 걷히지만(M7-21 B1) 상태바 · 디버그 툴 윈도우에
// 「mini 에 디버그 세션 1」 과 [끝내기] 가 남는다. 수는 그 머신의 `run.list` 로 다시 읽은 것이고, [끝내기] 는 그 머신 연결로만
// `run.stop` 을 보낸다 — 이 머신 연결(지금 디버그 연결)의 `run.stop` 은 0. 끝내면 표시가 걷힌다.
const elsewhereRows = () => [
  ...document.querySelectorAll<HTMLElement>(`[data-elsewhere-debug="${MINI}"]`),
];
const statusRow = () =>
  document.querySelector<HTMLElement>(
    `[data-status-item=debugElsewhere] [data-elsewhere-debug="${MINI}"]`,
  );

async function moveHere() {
  await act(async () => projectOpenInbox.push({ mainCheckout: true }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (local)"));
}

it("keeps another machine's debug session in view after the active checkout moves and ends it over that machine's connection only", async () => {
  await stopOnMini("/work/demo/src/app.py");
  const lists = calls(MINI, "run.list").length;
  await moveHere();
  expect(windowDebug().store.getState().sessions).toEqual([]);
  // 상태바와 디버그 툴 윈도우(시작 때 열렸다) 둘 다에.
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 1"));
  expect(elsewhereRows()).toHaveLength(2);
  expect(
    document.querySelector(`[data-tool-window] [data-elsewhere-debug="${MINI}"]`),
  ).not.toBeNull();
  // 그 머신의 `run.list` 로 다시 읽었다.
  expect(calls(MINI, "run.list").length).toBeGreaterThan(lists);

  await click(statusRow()!.querySelector("[data-testid=elsewhere-debug-end]"));
  await vi.waitFor(() =>
    expect(calls(MINI, "run.stop").map((c) => c.params)).toEqual([{ runId: "d1" }]),
  );
  expect(calls("local", "run.stop")).toHaveLength(0);
  // 끝낸 뒤 그 머신의 `run.list` 에 디버그 세션이 없다 — 표시가 걷힌다.
  await vi.waitFor(() => expect(elsewhereRows()).toHaveLength(0));
  expect(windowDebug().store.getState().elsewhere).toEqual([]);
});

// V1-12(18 「M8 이월」 G10): 그 머신에 끝나지 않은 디버그 세션이 있으면 디버그 기능이 활성과 상관없이 그 머신을 쥔다 — 활성을 옮겨도
// 그 머신 링크가 닫혔다 다시 열리지 않는다(`remote.connect` 가 다시 불리지 않는다). 세션을 끝내면 놓아 링크가 닫힌다.
it("keeps the link of a machine with a live debug session open while the active checkout moves away", async () => {
  await stopOnMini("/work/demo/src/app.py");
  const connects = calls("local", "remote.connect").length;
  expect(connects).toBeGreaterThan(0);
  await moveHere();
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 1"));
  await settle();
  expect(calls("local", "remote.connect")).toHaveLength(connects);

  await click(statusRow()!.querySelector("[data-testid=elsewhere-debug-end]"));
  await vi.waitFor(() => expect(elsewhereRows()).toHaveLength(0));
  await vi.waitFor(() => expect(fake.links).toHaveLength(0));
});

it("shows nothing for another machine whose run.list has no debug session left", async () => {
  await stopOnMini("/work/demo/src/app.py");
  // 그 머신에서 세션이 이미 끝났다(창은 모른다 — 기억한 목록이 아니라 그 머신의 `run.list` 를 믿는다).
  for (const r of fake.runs.get(MINI)!) r.state = "exited";
  const lists = calls(MINI, "run.list").length;
  await moveHere();
  await vi.waitFor(() => expect(calls(MINI, "run.list").length).toBeGreaterThan(lists));
  await settle();
  expect(elsewhereRows()).toHaveLength(0);
  await vi.waitFor(() => expect(windowDebug().store.getState().elsewhere).toEqual([]));
});

it("turns End off while that machine's link is down and reads its sessions again once it reconnects", async () => {
  await stopOnMini("/work/demo/src/app.py");
  await moveHere();
  await vi.waitFor(() => expect(statusRow()?.dataset.link).toBe("connected"));
  await link({
    state: "reconnecting",
    attempt: 1,
    retryInMs: 1000,
    error: { stage: "handshake", kind: "link", message: "the link closed" },
  });
  await vi.waitFor(() => expect(statusRow()?.dataset.link).toBe("disconnected"));
  expect(statusRow()!.textContent).toContain("mini 에 디버그 세션 — 연결 끊김");
  const end = statusRow()!.querySelector<HTMLButtonElement>("[data-testid=elsewhere-debug-end]")!;
  expect(end.disabled).toBe(true);
  await click(end);
  expect(calls(MINI, "run.stop")).toHaveLength(0);
  expect(calls("local", "run.stop")).toHaveLength(0);

  // 끊긴 동안 그 머신에 디버그 세션이 하나 더 생겼다 — 다시 붙으면 그 머신에서 다시 읽어 둘이다.
  fake.runs.get(MINI)!.push({ ...fake.runs.get(MINI)![0]!, runId: "d2" });
  const lists = calls(MINI, "run.list").length;
  await link({ state: "connected", machine: MINI });
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 2"));
  expect(calls(MINI, "run.list").length).toBeGreaterThan(lists);
  const again = statusRow()!.querySelector<HTMLButtonElement>("[data-testid=elsewhere-debug-end]")!;
  expect(again.disabled).toBe(false);
  // [끝내기] 는 그 머신의 둘 다 끝낸다(M7-28 리뷰 F1).
  await click(again);
  await vi.waitFor(() =>
    expect(calls(MINI, "run.stop").map((c) => c.params)).toEqual([
      { runId: "d1" },
      { runId: "d2" },
    ]),
  );
  await vi.waitFor(() => expect(elsewhereRows()).toHaveLength(0));
});

// M7-28 리뷰 F1: 그 머신에서 디버그 실행이 스스로 끝나면(`run.exited`) 그 머신의 `run.list` 를 다시 읽어 표시를 걷는다.
it("drops the display when the session ends by itself on that machine", async () => {
  await stopOnMini("/work/demo/src/app.py");
  await moveHere();
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 1"));
  const run = fake.runs.get(MINI)!.find((r) => r.runId === "d1")!;
  run.state = "exited";
  await emit(MINI, "run.exited", run);
  await vi.waitFor(() => expect(elsewhereRows()).toHaveLength(0));
  expect(calls(MINI, "run.stop")).toHaveLength(0);
});

// M7-28 리뷰 F1: 그 머신의 디버그가 아닌 실행은 세지 않고 [끝내기] 도 그것을 멈추지 않는다.
it("counts and ends only the debug runs on that machine, not its other runs", async () => {
  fake.runs.get(MINI)!.push({ ...RUN(MINI, "r1", null), runId: "p1" });
  await stopOnMini("/work/demo/src/app.py");
  await moveHere();
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 1"));
  await click(statusRow()!.querySelector("[data-testid=elsewhere-debug-end]"));
  await vi.waitFor(() => expect(elsewhereRows()).toHaveLength(0));
  expect(calls(MINI, "run.stop").map((c) => c.params)).toEqual([{ runId: "d1" }]);
});

// M7-28 리뷰 F1(M7-21 리뷰 반영 2 D1): `debug.start` 의 답이 오기 전에 활성을 옮기면 그 세션은 창에 기록되지 않지만, 그 머신에
// 남은 세션으로는 보인다.
it("shows a session whose start answered after the active checkout moved away", async () => {
  let release!: () => void;
  fake.holdDebugStart = new Promise((r) => (release = r));
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() => expect(byTestId("run-picker")?.textContent).toContain("Dev (mini)"));
  await act(async () => void registry().run("debug.current"));
  await vi.waitFor(() => expect(calls(MINI, "debug.start")).toHaveLength(1));
  await moveHere();
  await act(async () => release());
  await settle();
  expect(windowDebug().store.getState().sessions).toEqual([]);
  await vi.waitFor(() => expect(statusRow()?.textContent).toContain("mini 에 디버그 세션 1"));
});

// M7-21 리뷰 F2: 원격 세션의 브레이크포인트 목록에서 연 항목(열린 문서가 아닌 줄 — 루트 + 상대 경로)은 그 머신의 파일로 연다.
it("opens a remote breakpoint from the list on that machine", async () => {
  const FILE = "/work/demo/src/lib.py";
  fake.files.get(MINI)!.add(FILE);
  fake.files.get("local")!.add(FILE);
  fake.breakpoints.set(MINI, [{ path: "src/lib.py", breakpoints: [{ line: 7 }] }]);
  await mount();
  await act(async () => projectOpenInbox.push({ worktree: REMOTE_MAIN }));
  await settle();
  await vi.waitFor(() =>
    expect(calls(MINI, "debug.breakpoints.list").map((c) => c.params.projectId)).toContain("r1"),
  );
  await act(async () => void registry().run("debug.viewBreakpoints"));
  await settle();
  const row = await vi.waitFor(() => {
    const r = document.querySelector("[data-breakpoint-row='src/lib.py:7'] button");
    expect(r).not.toBeNull();
    return r;
  });
  const localStats = calls("local", "fs.stat").length;
  await click(row);
  await vi.waitFor(() => expect(calls(MINI, "fs.stat").map((c) => c.params.path)).toContain(FILE));
  expect(calls("local", "fs.stat").length).toBe(localStats);
  await vi.waitFor(() =>
    expect(
      dock!.panels.some((p) => (p.params as { path?: string }).path === qualify(MINI, FILE)),
    ).toBe(true),
  );
});
