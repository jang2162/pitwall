// 앱 안 원격 체크아웃 측정 시나리오(release 번들 + cargo feature `perf-remote`, `crates/pw-perf` 의 `pw-perf-m7` — CONTRIBUTING.md
// 「성능 기준선」 의 「M7 측정」). perf-scenario.ts 가 측정 모드 프로젝트 창에서 첫 프레임 뒤에 부른다. 18-m7-plan M7-26 의 ③ · ④ 를
// 잰다 — **같은 창 · 같은 방법으로 로컬 체크아웃을 먼저, 그다음 원격 체크아웃을** 재어 견준다.
//
// 측정하는 쪽이 맞춰 두는 것: 로컬 프로젝트(미신뢰로 등록 — 묻기는 답한 채)는 원격 체크아웃과 같은 저장소(`remote-typing` ·
// `remote-git-graph` 는 `synth_history --perf-fixture` 의 10만 커밋 저장소, `remote-fuzzy` 는 10만 파일 저장소)이고, 전역 설정에 원격
// 호스트 하나(`HOST_NAME`)가 있으며, 시나리오 인자(`env.arg`)는 그 원격 머신의 체크아웃 절대 경로다(그 머신 Relay 의 `roots` 안).
//
// 차례(셋 다 같다):
//
// 1. 로컬 체크아웃에서 그 시나리오의 측정 — `local_typing` · `local_git_graph` · `local_fuzzy`.
// 2. `remote_connected`: 따로 연 이 머신 Host 범위 연결로 `remote.connect`(웰컴 · 체크아웃 추가 화면이 여는 것과 같은 스트림)를 열어
//    둔 채 `connected` 를 기다린다 — 처음이면 설치(개발 Relay 를 원격에 올림) · SSH 페어링이 든다. 지나간 단계를 싣는다.
// 3. `remote_member_added`: `bundle.addMember`(체크아웃 추가 화면이 부르는 것)로 그 경로를 창의 묶음에 더한다.
// 4. `checkout_switched`: 브랜치 팝업의 「체크아웃 바꾸기」 와 같은 열기 요청(`switchCheckout`)으로 활성 체크아웃을 원격으로 바꾸고,
//    프로젝트 트리에 원격 경로(`pitwall-remote://…`)의 행이 보일 때까지. 원격 신뢰 묻기(M7-12)가 뜨면 「신뢰하지 않음」 을 누른다.
// 5. 원격 체크아웃에서 1 과 같은 측정 — `remote_typing` · `remote_git_graph` · `remote_fuzzy`.
//
// 측정 방법: 타이핑은 git 시나리오의 6(`typingStats` — 키마다 dispatch 시간과 메인 스레드 막힘), git 그래프는 1(`openGitLog` — ⌘9 부터
// 첫 짧은 해시를 그린 다음 프레임까지)에 행 수가 1초 그대로일 때까지(`allRowsMs`), 퍼지 검색은 ⌘⇧O 팝업에 질의 하나를 통째로 넣은
// 때부터 그 질의의 파일이 첫 결과로 목록에 든 때(`commit`)와 그 프레임(`frame`)까지를 `FUZZY_QUERIES` 마다(첫 질의는 따로 — 원격은 그
// 머신의 색인을 처음 읽는다).
//
// 끝나면 `scenario_done`, 단계가 실패하면 `scenario_error { step, message }` 하나를 남기고 멈춘다.

import { RpcClient } from "@pitwall/rpc-client";
import type { RemoteStatus } from "@pitwall/rpc-client";
import type { EditorView } from "@codemirror/view";

import { LOCAL_MACHINE } from "./checkout/checkout";
import { switchCheckout } from "./git/git-branch-feature";
import { activeWorktreeStore } from "./open-with/active-worktree";
import {
  hideGitLog,
  openGitLog,
  type ScenarioEnv,
  settledRows,
  TRUST_DIALOG,
  treeRow,
  TYPING_PATH,
  typingStats,
  typingView,
  until,
} from "./perf-scenario";
import { poll } from "./perf-scenario-run";
import { connectHost } from "./tauri-transport";

export type RemoteScenario = "remote-typing" | "remote-git-graph" | "remote-fuzzy";

/** 측정하는 쪽이 전역 설정에 적는 원격 호스트의 별명(crates/pw-perf `pw-perf-m7` 의 `HOST_NAME`). */
export const HOST_NAME = "perf-remote";
/** 원격 경로의 창 안 접두(checkout/checkout.ts `qualify`). */
const REMOTE_PREFIX = "pitwall-remote://";
/** 처음 붙기(설치 · 페어링 포함)를 기다리는 시간. */
export const CONNECT_MS = 300_000;
/** 원격 10만 행 · 10만 파일 색인을 기다리는 시간. */
export const REMOTE_WAIT_MS = 300_000;

/** 10만 파일 저장소(`perf-m7` 의 `filesFixture` — `dir<i>/file_<j>.txt`, i < 100, j < 1000)의 질의. 파일 이름 통째라 첫 결과가 하나로 정해진다. */
export const FUZZY_QUERIES = [
  "dir7/file_123.txt",
  "dir42/file_900.txt",
  "dir99/file_001.txt",
  "dir13/file_456.txt",
  "dir58/file_777.txt",
  "dir3/file_314.txt",
  "dir64/file_271.txt",
  "dir80/file_808.txt",
  "dir21/file_555.txt",
  "dir36/file_042.txt",
];

const ms = (x: number) => Math.round(x * 10) / 10;

class StepError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
  }
}

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof StepError) throw e;
    throw new StepError(name, e instanceof Error ? e.message : String(e));
  }
}

/** 붙기 스트림의 받는 쪽 — 지금 상태와 지나간 단계. 시험은 가짜 스트림을 넘긴다. */
export interface HeldLink {
  /** `connected` 가 되면 머신 id, 붙기가 실패해 끝났거나(`disconnected` + 오류) 다른 머신이면 오류. */
  machine(env: Pick<ScenarioEnv, "now" | "sleep">, timeoutMs?: number): Promise<string>;
  stages: string[];
  release(): void;
}

/** `remote.connect` 스트림(`open`)을 열어 둔다. 놓으면(`release`) 스트림을 닫는다. */
export function holdLink(open: (signal: AbortSignal) => AsyncIterable<RemoteStatus>): HeldLink {
  const abort = new AbortController();
  const stages: string[] = [];
  let status: RemoteStatus | undefined;
  let ended: string | undefined;
  void (async () => {
    try {
      for await (const s of open(abort.signal)) {
        status = s;
        if (s.state === "connecting" && stages.at(-1) !== s.stage) stages.push(s.stage);
      }
      ended = "the remote.connect stream ended";
    } catch (e) {
      if (!abort.signal.aborted) ended = `remote.connect failed: ${String(e)}`;
    }
  })();
  return {
    stages,
    release: () => abort.abort(),
    machine: (env, timeoutMs = CONNECT_MS) =>
      poll(
        env,
        "the remote link",
        () => {
          const s = status;
          if (s?.state === "connected") return s.machine;
          if (s?.state === "disconnected" && s.error)
            throw new Error(`the link failed: ${JSON.stringify(s.error)}`);
          if (s?.state === "machineChanged")
            throw new Error(`another machine answered (${s.found}, expected ${s.expected})`);
          if (ended) throw new Error(ended);
          return undefined;
        },
        timeoutMs,
      ),
  };
}

/** 원격 신뢰 묻기가 떠 있으면 「신뢰하지 않음」(첫 버튼 — src/trust/trust.tsx)을 누른다. 눌렀으면 참. */
export function declineTrust(doc: Document): boolean {
  const dialog = doc.querySelector(TRUST_DIALOG);
  const button = dialog?.querySelector<HTMLButtonElement>("button");
  if (!button || button.disabled) return false;
  button.click();
  return true;
}

/**
 * 원격 체크아웃으로 바뀌었는가 — 그 체크아웃의 트리 행(`perf` 또는 `dir0`)이 보이고 **신뢰 묻기가 DOM 에서 사라졌을 때**의 그 행.
 * 묻기는 「신뢰하지 않음」 을 누른 뒤에도 그 답을 저장하는 동안(첫 버튼이 비활성인 채) 남아 있고, 그동안 키맵은 창 단위 키를 받지
 * 않는다. 행만 보고 끝내면 뒤 단계가 보낸 ⌘⇧O 가 버려져 첫 회만 실패했다(V1 재측정 「원격 신뢰를 거절한 회」, 2026-12-15 — 키를 보낼 때 묻기가 DOM 에
 * 있었고 키맵이 받지 않았다, 닫힌 뒤의 두 번째 키는 팝업을 열었다).
 */
export function remoteCheckoutShown(doc: Document, root?: string): HTMLElement | null {
  if (doc.querySelector(TRUST_DIALOG)) return null;
  return remoteTreeRow(doc, "perf", root) ?? remoteTreeRow(doc, "dir0", root);
}

/**
 * ⌘⇧O 팝업이 열리지 않았을 때 그 자리에 무엇이 있었는지 — 신뢰 묻기가 DOM 에 남았는지(첫 버튼이 눌린 채 비활성인지), 다른 대화상자,
 * 초점. 시간 초과 오류 뒤에 붙여 하네스 탓(키를 너무 일찍 보냄)과 제품 탓(거절 뒤에도 묻기가 남음)을 가른다(V1 재측정 「원격 신뢰를 거절한 회」).
 */
export function popupBlockers(doc: Document): string {
  const trust = doc.querySelector(TRUST_DIALOG);
  const button = trust?.querySelector<HTMLButtonElement>("button");
  const dialogs = [...doc.querySelectorAll("[role=dialog], [role=alertdialog], [aria-modal=true]")];
  const focus = doc.activeElement;
  return [
    `trust dialog ${trust ? `in the DOM (first button ${button ? (button.disabled ? "disabled" : "enabled") : "missing"})` : "absent"}`,
    `dialogs ${dialogs.length}${dialogs.length ? ` ${JSON.stringify(dialogs.map((d) => (d.getAttribute("data-testid") ?? d.getAttribute("aria-label") ?? d.tagName.toLowerCase()).slice(0, 60)))}` : ""}`,
    `focus ${focus ? focus.tagName.toLowerCase() : "none"}`,
  ].join(", ");
}

/**
 * 프로젝트 트리에서 원격 체크아웃의 `path`(체크아웃 기준 `/` 경로) 행. 트리의 `data-path` 는 활성 체크아웃 연결이 돌려준 그 머신의
 * 경로 그대로이거나(`root` — 원격 체크아웃의 절대 경로, 시나리오 인자) 창 안 꼴(`pitwall-remote://<머신>/…`)이다. 로컬 체크아웃의
 * 같은 이름 행은 고르지 않는다 — 그 머신 경로 꼴은 트리의 머신 표지(`data-machine`, file-tree.tsx)가 이 머신이 아닐 때만 고른다.
 */
export function remoteTreeRow(doc: Document, path: string, root?: string): HTMLElement | null {
  for (const row of doc.querySelectorAll<HTMLElement>("[data-tool-window=project] [data-path]")) {
    const at = (row.getAttribute("data-path") ?? "").replaceAll("\\", "/");
    if (at.startsWith(REMOTE_PREFIX) && at.endsWith(`/${path}`)) return row;
    // 그 머신 경로 그대로인 행은 로컬 체크아웃의 같은 절대 경로와 겹칠 수 있다 — 트리의 머신(`data-machine`)이 다른 머신일 때만.
    const machine = row.closest("[data-machine]")?.getAttribute("data-machine");
    if (machine === LOCAL_MACHINE || machine == null) continue;
    if (root !== undefined && at === `${root.replace(/\/+$/, "")}/${path}`) return row;
  }
  return null;
}

function dblclick(el: Element) {
  el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
}

/** 트리에서 `TYPING_PATH` 를 열고 그 에디터를 돌려준다. `remote` 면 원격 체크아웃의 행만 본다. */
async function openTypingFile(env: ScenarioEnv, remote: boolean): Promise<EditorView> {
  const { doc } = env;
  const row = (path: string) => (remote ? remoteTreeRow(doc, path, env.arg) : treeRow(doc, path));
  const wait = remote ? REMOTE_WAIT_MS : 30_000;
  if (!row(TYPING_PATH)) dblclick(await until(env, "the perf folder", () => row("perf"), wait));
  dblclick(await until(env, `${TYPING_PATH} in the project tree`, () => row(TYPING_PATH), wait));
  const view = await until(env, `the editor of ${TYPING_PATH}`, () => typingView(doc), wait);
  // 첫 렌더 · 구문 강조가 가라앉도록(git 시나리오의 거터 단계가 하는 기다림과 비슷하게).
  await env.sleep(1000);
  return view;
}

async function gitGraph(env: ScenarioEnv, remote: boolean) {
  const wait = remote ? REMOTE_WAIT_MS : 30_000;
  const { list, started, data } = await openGitLog(env, wait);
  const { rows, at } = await settledRows(env, list, env.settleMs ?? 1000, wait);
  await hideGitLog(env, list);
  return { ...data, rows, allRowsMs: ms(at - started) };
}

const input = (doc: Document) =>
  doc.querySelector<HTMLInputElement>("[data-search-everywhere] [cmdk-input]");
const firstValue = (doc: Document) =>
  doc.querySelector("[data-search-everywhere] [cmdk-item]")?.getAttribute("data-value") ??
  undefined;

function setQuery(doc: Document, value: string) {
  const field = input(doc)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 값들의 요약(중앙값 · 최대). */
export function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return { n: 0, p50: null, max: null };
  return {
    n: sorted.length,
    p50: ms(sorted[Math.floor((sorted.length - 1) / 2)]!),
    max: ms(sorted.at(-1)!),
  };
}

/** ⌘⇧O 팝업에 `FUZZY_QUERIES` 를 하나씩 넣어 그 파일이 첫 결과가 될 때까지를 잰다. 끝나면 팝업을 닫는다. */
async function fuzzy(env: ScenarioEnv, remote: boolean) {
  const { doc } = env;
  const wait = remote ? REMOTE_WAIT_MS : 60_000;
  if (doc.activeElement instanceof HTMLElement) doc.activeElement.blur();
  // 키맵이 받았으면(preventDefault) 참 — 팝업이 열리지 않을 때 키가 버려졌는지 받아 놓고 못 연 것인지를 가른다(V1 재측정 「원격 신뢰를 거절한 회」).
  const goToFile = () =>
    !doc.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyO",
        key: "O",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  const atKey = popupBlockers(doc);
  const handled = goToFile();
  await until(env, "the go-to-file popup", () => input(doc), 10_000).catch(async (e: unknown) => {
    const atTimeout = popupBlockers(doc);
    const again = goToFile();
    const opened = await until(env, "the go-to-file popup", () => input(doc), 5_000).then(
      () => true,
      () => false,
    );
    // 두 번째 키로 열려도 이 회는 실패로 남긴다 — 진단만 싣는다.
    throw new Error(
      `${e instanceof Error ? e.message : String(e)} (at the key: ${atKey}, key handled ${handled}; at the timeout: ${atTimeout}; a second key handled ${again}, popup ${opened ? "opened" : "did not open"})`,
    );
  });
  const runs: { query: string; commitMs: number; frameMs: number }[] = [];
  for (const query of FUZZY_QUERIES) {
    setQuery(doc, "");
    await until(env, "an empty result list", () => firstValue(doc) === undefined, 10_000);
    await env.work.frame();
    const started = env.now();
    setQuery(doc, query);
    const committed = await until(
      env,
      `${query} as the first result`,
      () => (firstValue(doc)?.endsWith(`/${query}`) ? env.now() : undefined),
      runs.length === 0 ? wait : 30_000,
    );
    await env.work.frame();
    runs.push({ query, commitMs: ms(committed - started), frameMs: ms(env.now() - started) });
  }
  input(doc)?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  const warm = runs.slice(1);
  return {
    queries: runs.length,
    first: runs[0],
    warm: {
      commit: summary(warm.map((r) => r.commitMs)),
      frame: summary(warm.map((r) => r.frameMs)),
    },
    runs,
  };
}

/** 창의 묶음(이 창 로컬 프로젝트의 것) id. 묶음 창이 아니라 그 로컬 프로젝트 하나가 든 묶음이다. */
async function windowBundleId(client: RpcClient): Promise<string> {
  const bundles = await client.call("bundle.list", null);
  const mine = bundles.filter((b) => b.members.some((m) => m.machine === "local"));
  if (mine.length !== 1)
    throw new Error(`expected one bundle with the local project, found ${mine.length}`);
  return mine[0]!.id;
}

async function toRemote(env: ScenarioEnv, client: RpcClient): Promise<() => void> {
  const path = env.arg;
  if (!path?.startsWith("/")) throw new StepError("remote_connected", "no remote path (perfArg)");
  const started = env.now();
  const link = holdLink((signal) =>
    client.stream("remote.connect", { name: HOST_NAME }, { signal }),
  );
  try {
    const machine = await step("remote_connected", () =>
      link.machine(env).catch(async (e: unknown) => {
        // 연결 로그(ssh stderr 의 끝 — askpass 답은 없다, M7-08 ④)의 마지막 몇 줄을 싣는다: 「ssh could not connect」 만으로는 까닭이 안 보인다.
        const log = await client.call("remote.log", { name: HOST_NAME }).catch(() => []);
        const tail = log
          .slice(-4)
          .map((l) => `${l.stage ?? "-"}: ${l.text}`)
          .join(" | ")
          .slice(-1500);
        throw new Error(`${e instanceof Error ? e.message : String(e)}; log: ${tail}`);
      }),
    );
    await env.report("remote_connected", { ms: ms(env.now() - started), stages: link.stages });
    await step("remote_member_added", async () => {
      const t = env.now();
      const outcome = await client.call("bundle.addMember", {
        bundleId: await windowBundleId(client),
        machine,
        path,
        allowLarge: true,
      });
      if (outcome.kind !== "added") throw new Error(`not added: ${JSON.stringify(outcome)}`);
      await env.report("remote_member_added", {
        ms: ms(env.now() - t),
        bundleId: outcome.bundle.id,
        members: outcome.bundle.members.length,
      });
    });
    await step("checkout_switched", async () => {
      const t = env.now();
      // 창이 묶음 목록을 다시 읽어 그 머신의 멤버를 알 때까지 기다리지 않는다 — 열기 요청은 그 뒤에 그 머신 연결을 연다.
      switchCheckout(machine);
      let declined = 0;
      const seen = () => {
        const paths = [...env.doc.querySelectorAll("[data-tool-window=project] [data-path]")]
          .slice(0, 3)
          .map((r) => r.getAttribute("data-path"));
        return `active checkout ${JSON.stringify(activeWorktreeStore.getState().top)}, tree rows ${JSON.stringify(paths)}, trust declined ${declined}`;
      };
      await poll(
        env,
        "the remote checkout in the project tree",
        () => {
          if (declineTrust(env.doc)) declined++;
          return remoteCheckoutShown(env.doc, path);
        },
        REMOTE_WAIT_MS,
      ).catch((e: unknown) => {
        throw new Error(`${e instanceof Error ? e.message : String(e)} (${seen()})`);
      });
      await env.report("checkout_switched", { ms: ms(env.now() - t), trustDeclined: declined });
    });
    return () => link.release();
  } catch (e) {
    link.release();
    throw e;
  }
}

export async function runRemoteScenario(env: ScenarioEnv, scenario: RemoteScenario): Promise<void> {
  let close: (() => void) | undefined;
  try {
    await step("project window", async () => {
      await until(env, "the project window", () =>
        env.doc.querySelector("[data-tool-window=project]"),
      );
      await env.sleep(300);
      if (env.doc.querySelector(TRUST_DIALOG))
        throw new Error(
          "the trust prompt is open — the project was registered without answering it",
        );
    });
    if (scenario === "remote-typing") {
      const local = await step("local_typing", async () =>
        typingStats(env, await openTypingFile(env, false)),
      );
      await env.report("local_typing", local);
    } else if (scenario === "remote-git-graph") {
      await step("local_git_graph", async () => {
        await until(env, "the status bar branch", () =>
          env.doc.querySelector("[data-testid=status-branch-name]"),
        );
        await env.report("local_git_graph", await gitGraph(env, false));
      });
    } else {
      await env.report("local_fuzzy", await step("local_fuzzy", () => fuzzy(env, false)));
    }
    const conn = await step("remote_connected", () => connectHost({ hostId: "local" }));
    const client = new RpcClient(conn.transport);
    const release = await toRemote(env, client);
    close = () => {
      release();
      client.close();
      void conn.close();
    };
    if (scenario === "remote-typing") {
      const remote = await step("remote_typing", async () =>
        typingStats(env, await openTypingFile(env, true)),
      );
      await env.report("remote_typing", remote);
    } else if (scenario === "remote-git-graph") {
      const graph = await step("remote_git_graph", () => gitGraph(env, true));
      await env.report("remote_git_graph", graph);
    } else {
      await env.report("remote_fuzzy", await step("remote_fuzzy", () => fuzzy(env, true)));
    }
    await env.report("scenario_done", {});
  } catch (e) {
    const err = e instanceof StepError ? e : new StepError("?", String(e));
    await env.report("scenario_error", { step: err.step, message: err.message });
  } finally {
    close?.();
  }
}
