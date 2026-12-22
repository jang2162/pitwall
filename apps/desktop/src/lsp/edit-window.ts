// 창 하나의 편집 문맥(15-m4-plan M4-12): 일괄 편집 적용기(workspace-edit.ts) · 이 창이 언어 서버에 동기화한 문서 표 · 서버 명령의
// 흐름(`lsp.command.execute` 와 그 처리 중에 서버가 거는 편집 — 결정 M4-D15) · 결과 알림. 창(edit-ui.tsx)이 하나 만들고, 에디터 쪽
// (LSP 기능 `edit` — edit-feature.ts, rename · 코드 액션)은 문서의 `services` 로 찾는다(`editWindowOf`) — 기능 모듈이 창의 것을
// import 하지 않는다.
//
// 서버가 거는 편집: Host 는 사람이 고른 명령이 그 서버에서 도는 동안에만 이 창에 이벤트 `lsp.applyEdit`(흐름 id 실림)를 보낸다
// (crates/pw-lsp/src/edit.rs). 창은 자기가 연 흐름의 것만 적용기에 넘기고(미리 확인 · 미리보기 · 되돌리기 그대로) 답한다
// (`lsp.applyEdit.answer`). 모르는 흐름의 이벤트는 적용하지도 답하지도 않는다 — Host 가 시한 뒤 `applied: false` 로 끝낸다.
// 적용기의 기준(요청 뒤의 `fs.changed` · 동기화한 문서의 버전)은 명령 RPC 를 **보내기 전에** 연다(`execute` — 서버가 편집을 계산하는
// 동안 바뀐 파일도 「요청 뒤」 로 센다). 미리보기를 보는 사이 명령이 끝났거나 답 시한이 지났으면 쓰지 않는다(Host 는 이미 서버에
// `applied: false` 를 줬다). 일부 파일을 못 썼으면 `applied: false`(알린 `failureHandling: abort` — 한 것은 남는다).
//
// 다른 머신 문서(19-v1-plan V1-05): 창 하나가 머신마다 길(`Lane` — 적용기 · 동기화한 문서 표 · 명령 흐름 · 그 머신 연결의 이벤트)을
// 둔다. 문서의 편집은 **그 문서의 머신 길로만** 간다 — 파일마다 그 머신 연결의 `fs.*`, 열린 문서는 창의 문서 모델(열쇠는 머신을 붙인
// 경로 — checkout.ts `qualify`)이다. 흐름을 여는 때(사람이 편집을 고른 때) 그 머신의 연결을 잡고(`LspServices.pin`) 끝까지 그것으로
// 쓴다 — 그사이 활성 체크아웃 · 그 머신의 연결이 바뀌면 새 연결 · 다른 머신으로 보내지 않고 실패한다(M7-21 D1 과 같은 원칙). 한
// 편집이 두 머신에 걸치거나(머신을 붙인 다른 머신 경로) 다른 머신 편집의 파일이 그 문서의 체크아웃(워크트리) 밖이면 아무것도 쓰지
// 않고 까닭을 보인다(부분 적용 없음).

import type { EventMessage, LspFileChange, LspWorkspaceEdit } from "@pitwall/rpc-client";
import { ERROR_CODE, RpcCallError } from "@pitwall/rpc-client";

import { isRemotePath, LOCAL_MACHINE, qualify, unqualify } from "../checkout/checkout";
import type { FsChangedEvent } from "../editor/documents";
import type { NotificationHandle, NotificationInput } from "../notifications/notifications";
import type { LspEditStrings } from "./edit-strings";
import type { LspAt, LspDocument, LspServices } from "./lsp-sessions";
import {
  EditApplier,
  type EditApplierDeps,
  type EditFlow,
  type EditFs,
  type EditOutcome,
  type EditWorkspace,
  type UndoRecord,
} from "./workspace-edit";

/** 서버가 거는 편집의 토픽(crates/pw-lsp/src/edit.rs 의 `TOPIC_APPLY_EDIT`). */
export const LSP_APPLY_EDIT_TOPIC = "lsp.applyEdit";
/** 그 이벤트의 내용(crates/pw-lsp/src/edit.rs 의 `LspApplyEditEvent` — 이벤트 꼴은 RPC 생성물에 들지 않아 여기 같은 꼴을 둔다). */
export interface LspApplyEditEvent {
  flowId: string;
  requestId: number;
  server: string;
  label: string | null;
  edit: LspWorkspaceEdit;
}
/** `fs.changed` 토픽(crates/pw-fs/src/watch/mod.rs). */
const FS_CHANGED = "fs.changed";
/** 창이 서버의 편집에 답하는 시한(crates/pw-lsp/src/edit.rs 의 `ANSWER_TIMEOUT`). 넘기면 Host 가 `applied: false` 로 끝낸다. */
export const ANSWER_TIMEOUT_MS = 300_000;

export interface EditWindowDeps extends Omit<EditApplierDeps, "synced"> {
  services: LspServices;
  strings(): LspEditStrings;
  notify(input: NotificationInput): NotificationHandle;
  /** 설정 `[lsp] lightbulb`(기본 켬). */
  lightbulb(): boolean;
  /** 코드 액션 목록(`lsp.codeActions`)의 첫 단축키 글 — 전구의 툴팁에 붙는다. */
  codeActionsKey?(): string | undefined;
  /**
   * 다른 머신의 언어 서버 길(`LspSessions.route`). 다른 머신 문서의 기능(전구 · 빠른 수정 · 완성 명령)이 그 문서의 `services` 로 이
   * 창을 찾을 때 쓴다(`editWindowOf`). 없으면 그 길로는 찾지 못한다(창 액션 `⇧F6` · `⌥↩` 은 창이 넘긴다).
   */
  route?(machine: string): { services: LspServices } | undefined;
}

/** 파일 RPC(접근 범위 = 부를 때의 `worktree()`, `pin()` 은 지금 것에 묶은 것) — `services` 는 그 머신의 연결이다. */
export function editFs(
  services: Pick<LspServices, "call">,
  projectId: string,
  worktree: () => string | undefined,
): EditFs {
  const scope = () => ({ projectId, worktree: worktree() ?? null });
  return {
    stat: (path) => services.call("fs.stat", { ...scope(), path }),
    read: (path) => services.call("fs.read", { ...scope(), path }),
    write: (path, content, bom, expectedVersion) =>
      services.call("fs.write", { ...scope(), path, content, bom, expectedVersion }),
    create: (path) => services.call("fs.create", { ...scope(), path, kind: "file" }),
    rename: (from, to) => services.call("fs.rename", { ...scope(), from, to }),
    trash: (path) => services.call("fs.trash", { ...scope(), paths: [path] }),
    pin: () => {
      const fixed = worktree();
      return editFs(services, projectId, () => fixed);
    },
  };
}

/** 명령을 보내는 RPC 하나(흐름 id 를 실어 부른다). 기본은 `lsp.command.execute` — 완성 항목의 명령은 같은 Host 길을 부르는 감싸개
 *  `lsp.completion.execute`(그 답으로 내준 · 서버가 알린 명령만 — M4-11)로 보낸다. */
export type CommandSender = (at: LspAt, flowId: string, signal: AbortSignal) => Promise<unknown>;

export interface EditWindow {
  /** 이 머신 길의 적용기. */
  readonly applier: EditApplier;
  /** 마지막 일괄 편집의 기록(어느 머신 길이든 — 창마다 마지막 하나). 없으면 `undefined`. */
  readonly last: UndoRecord | undefined;
  strings(): LspEditStrings;
  notify(input: NotificationInput): NotificationHandle;
  lightbulb(): boolean;
  codeActionsKey?(): string | undefined;
  /** 이 창이 동기화한 문서(탭이 보이는 동안 — 기능 칸이 단다). 해제 함수를 돌려준다. */
  register(doc: LspDocument): () => void;
  /**
   * 이 문서의 편집 흐름을 연다(요청을 보내기 전에) — 그 문서의 머신 길, 그 머신의 지금 연결(`pin`). 다른 머신 문서면 파일 범위는
   * 그 문서의 체크아웃이다.
   */
  begin(doc: LspDocument): EditFlow;
  /** 적용 결과를 알린다. */
  report(outcome: EditOutcome, failed?: (message: string) => string): void;
  /**
   * 서버 `server`(그 명령을 준 서버 — 목록 · resolve 의 답)의 명령을 돌린다. 그동안 그 서버가 건 편집을 적용기에 넘긴다. `flow` 를
   * 주면 그 기준으로(코드 액션 목록 때 연 것), 없으면 명령을 보내기 직전에 연다. `send` 를 주면 그 RPC 로 보낸다(완성 항목 — M4-11).
   */
  execute(
    doc: LspDocument,
    command: unknown,
    server: string,
    flow?: EditFlow,
    send?: CommandSender,
  ): Promise<void>;
  /** 마지막 일괄 편집을 되돌리고 알린다. */
  undoLast(): Promise<void>;
  dispose(): void;
}

const windows = new WeakMap<LspServices, EditWindow>();
/** 살아 있는 창과 그 다른 머신 길(`editWindowOf` 가 다른 머신 문서의 `services` 로 찾는다). */
const live = new Map<EditWindow, EditWindowDeps["route"]>();

/** 문서의 창의 편집 문맥(`doc.services` — 다른 머신 문서면 그 머신 길을 가진 창). 창이 붙지 않았으면(시험 · 파일 창) 없다. */
export function editWindowOf(
  doc: Pick<LspDocument, "services" | "machine">,
): EditWindow | undefined {
  const known = windows.get(doc.services);
  if (known) return known;
  const machine = doc.machine;
  if (machine === undefined || machine === LOCAL_MACHINE) return undefined;
  for (const [win, route] of live) if (route?.(machine)?.services === doc.services) return win;
  return undefined;
}

const baseName = (path: string) => path.replace(/^.*[/\\]/, "");
const names = (paths: readonly string[]) => paths.map(baseName).join(", ");

/** 편집 하나가 건드리는 경로. */
function changePaths(change: LspFileChange): string[] {
  return change.kind === "rename" ? [change.from, change.to] : [change.path];
}

/** 편집 하나가 옮기거나 지우는 있는 항목 — 폴더면 그 안의 것이 함께 간다. */
function changeSources(change: LspFileChange): string[] {
  return change.kind === "rename" ? [change.from] : change.kind === "delete" ? [change.path] : [];
}

/** 경로의 머신(머신을 붙인 경로면 그 머신, 아니면 그 길의 머신)과 그 머신의 경로. */
function machinePath(path: string, machine: string): { machine: string; path: string } {
  return isRemotePath(path) ? unqualify(path) : { machine, path };
}

/** `path` 가 `root` 아래인가(`..` 마디는 밖으로 본다 — 구분자는 `/` · `\\` 둘 다, Windows 드라이브 글자는 대소문자를 가리지 않는다:
 *  언어 서버가 `file:///c%3A/…` 처럼 소문자 드라이브로 보내도 루트 `C:\…` 안이다). */
export function insideCheckout(root: string, path: string): boolean {
  const norm = (p: string) =>
    p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive: string) => `${drive.toLowerCase()}:`);
  const r = norm(root).replace(/\/+$/, "");
  const p = norm(path);
  if (p.split("/").includes("..")) return false;
  return p === r || p.startsWith(`${r}/`);
}

/**
 * 한 체크아웃의 범위: 꼭대기(`root`) 아래이되 그 안에 든 다른 체크아웃(`others` — 메인 체크아웃 안의 연결 워크트리)은 밖이다.
 * 편집 길의 `fs.*` 는 Host 에서도 이 범위로 판정된다(범위를 밝히지 않은 쓰기 — crates/pw-fs `WriteRoots::checkout`, 19-v1-plan
 * V1-38). 여기서 먼저 보는 것은 쓰기 전에 편집 전체를 거절하려는 것이다 — Host 는 파일마다 거절하므로 앞 파일이 쓰인 채 남는다.
 */
export interface CheckoutScope {
  readonly root: string;
  readonly others: readonly string[];
}

/** `path` 가 그 체크아웃 안인가. `moved` 면(옮기거나 지우는 있는 항목) 그 안에 다른 체크아웃도 없어야 한다 — `<메인>/.worktrees` 를
 *  옮기거나 지우면 그 안의 연결 워크트리가 함께 간다(Host 의 `WriteRoots::may_change` 와 같은 판정, V1-38 리뷰 B1). */
export function inCheckout(scope: CheckoutScope, path: string, moved = false): boolean {
  return (
    insideCheckout(scope.root, path) &&
    !scope.others.some((o) => insideCheckout(o, path) || (moved && insideCheckout(path, o)))
  );
}

/** 문서의 체크아웃(그 문서 머신의 연결로 묻는다 — 흐름마다 한 번). 워크트리 문서면 그 꼭대기, 메인 체크아웃이면 프로젝트의 주
 *  루트에서 그 아래 연결 워크트리를 뺀 것. 알 수 없으면 거절한다(실패한 약속). */
function checkoutOf(
  services: Pick<LspServices, "call">,
  projectId: string,
  worktree: string | undefined,
): () => Promise<CheckoutScope> {
  let known: Promise<CheckoutScope> | undefined;
  const ask = async (): Promise<CheckoutScope> => {
    if (worktree !== undefined) return { root: worktree, others: [] };
    const project = await services.call("project.get", { id: projectId });
    const root = project.roots[0];
    if (root === undefined) throw new Error("the project has no root");
    const trees = await services.call("git.worktrees", { projectId, worktree: null });
    const others = trees.worktrees
      .filter((t) => !t.main && insideCheckout(root, t.path))
      .map((t) => t.path);
    return { root, others };
  };
  return () => (known ??= ask());
}

/** 체크아웃 밖 경로를 부르지 않는 파일 RPC(다른 머신 문서의 흐름 — `fs.stat` 이 준 실제 경로도 여기서 다시 본다. 부모 폴더의
 *  `fs.stat` 이 체크아웃 안 심볼릭 링크 폴더 아래 새 파일 · 이름 바꾸기 대상을 막는 자리다). */
function checkoutFs(fs: EditFs, scope: () => Promise<CheckoutScope>): EditFs {
  const guard = async (moved: readonly string[], ...paths: string[]) => {
    const at = await scope();
    const out = [...moved, ...paths].find((p) => !inCheckout(at, p, moved.includes(p)));
    if (out !== undefined)
      throw new RpcCallError({
        code: ERROR_CODE.PERMISSION_DENIED,
        message: `${out} is outside the checkout ${at.root}`,
      });
  };
  return {
    stat: async (path) => {
      await guard([], path);
      const s = await fs.stat(path);
      await guard([], s.path);
      return s;
    },
    read: async (path) => (await guard([], path), fs.read(path)),
    write: async (path, content, bom, expected) => (
      await guard([], path),
      fs.write(path, content, bom, expected)
    ),
    create: async (path) => (await guard([], path), fs.create(path)),
    rename: async (from, to) => (await guard([from], to), fs.rename(from, to)),
    trash: async (path) => (await guard([path]), fs.trash(path)),
    pin: () => checkoutFs(fs.pin?.() ?? fs, scope),
  };
}

const refusedBy = (
  reason: "machines" | "checkout",
  message: string,
  files: readonly string[],
): EditOutcome => ({
  kind: "refused",
  message,
  reason,
  files,
  written: [],
  editorOnly: [],
  notWritten: [],
});

/** 한 머신의 길: 그 머신 연결의 적용기 · 동기화한 문서 · 명령 흐름. */
interface Lane {
  readonly machine: string;
  readonly services: LspServices;
  readonly applier: EditApplier;
  readonly docs: Map<string, Set<LspDocument>>;
  /** 이 길의 연결에서 돌리는 명령의 흐름: id → 흐름(명령을 보내기 전에 연 것). */
  readonly flows: Map<string, { flow: EditFlow }>;
  /** 흐름의 파일 범위로 흐름을 연다(같은 명령의 다음 편집이 이어받는다). */
  resume(flow: EditFlow): EditFlow;
  dispose(): void;
}

export function createEditWindow(deps: EditWindowDeps): EditWindow {
  const lanes = new Map<LspServices, Lane>();
  /** 마지막 일괄 편집을 기록한 길. */
  let recorded: Lane | undefined;
  let seq = 0;
  let lastNotice: NotificationHandle | undefined;

  /** 그 길의 편집 흐름: 두 머신에 걸치거나 체크아웃 밖이면 쓰기 전에(아무것도 읽지 않고) 거절한다. */
  const guarded = (
    lane: Lane,
    inner: EditFlow,
    scope: (() => Promise<CheckoutScope>) | undefined,
    /** 고른 때의 연결이 아직 그 머신의 연결인가(다른 머신 길). 없으면 늘 참. */
    current?: () => boolean,
  ): EditFlow => {
    const flow: EditFlow = {
      fs: inner.fs,
      apply: async (edit, options) => {
        const machines = new Set<string>();
        const changes = edit.changes.map((change): LspFileChange => {
          const local = (path: string) => {
            const here = machinePath(path, lane.machine);
            machines.add(here.machine);
            return here.path;
          };
          return change.kind === "rename"
            ? { ...change, from: local(change.from), to: local(change.to) }
            : { ...change, path: local(change.path) };
        });
        const others = [...machines].filter((m) => m !== lane.machine);
        if (others.length > 0)
          return refusedBy(
            "machines",
            `the edit spans more than one machine (${[lane.machine, ...others].join(", ")})`,
            edit.changes.flatMap(changePaths),
          );
        if (scope) {
          let at: CheckoutScope;
          try {
            at = await scope();
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            return refusedBy("checkout", `cannot tell that document's checkout: ${message}`, []);
          }
          const outside = changes.flatMap((change) =>
            changePaths(change).filter(
              (p) => !inCheckout(at, p, changeSources(change).includes(p)),
            ),
          );
          if (outside.length > 0)
            return refusedBy(
              "checkout",
              `outside the checkout ${at.root}: ${outside.join(", ")}`,
              outside,
            );
        }
        if (!current) return inner.apply({ ...edit, changes }, options);
        // 미리보기를 보는 사이 그 머신의 연결이 바뀌었으면 쓰기 직전에 그만둔다 — 열린 문서(문서 모델의 저장)는 고른 연결을 지나지
        // 않으므로, 여기서 멈추지 않으면 열린 문서만 쓰이고 닫힌 파일은 거절되는 반쪽 적용이 남는다.
        const outcome = await inner.apply(
          { ...edit, changes },
          { ...options, wanted: () => current() && (options?.wanted?.() ?? true) },
        );
        if (outcome.kind === "cancelled" && outcome.reason === "ended" && !current()) {
          const { reason: _ended, ...rest } = outcome;
          return {
            ...rest,
            kind: "refused",
            message: "the connection to that machine changed after the edit was chosen",
          };
        }
        return outcome;
      },
    };
    scopes.set(flow, { scope, current });
    return flow;
  };
  /** 흐름 → 그 흐름의 체크아웃(다른 머신 길) — 이어 여는 흐름이 같은 판정을 잇는다. */
  const scopes = new WeakMap<
    EditFlow,
    { scope: (() => Promise<CheckoutScope>) | undefined; current: (() => boolean) | undefined }
  >();

  /** 머신마다 가장 나중에 만든 길. */
  const newest = new Map<string, Lane>();
  /**
   * 같은 머신의 새 길에 밀린 옛 길 중 문서도 명령 흐름도 남지 않은 것을 걷는다(19-v1-plan V1-38 — V1-05 리뷰 R6). 머신이 묶음에서
   * 빠졌다 다시 들어오면 그 머신 길의 `services` 가 새로 생겨 새 길이 생기는데, 옛 길의 구독(`lsp.applyEdit` · `fs.changed`)이 창이
   * 닫힐 때까지 남았다. 문서가 남은 옛 길은 그 문서가 닫힐 때, 흐름이 남은 것은 명령이 끝날 때 다시 본다.
   */
  const sweep = (machine: string) => {
    for (const [services, lane] of lanes) {
      if (services === deps.services || lane.machine !== machine || newest.get(machine) === lane)
        continue;
      if (lane.docs.size > 0 || lane.flows.size > 0) continue;
      lane.dispose();
      lanes.delete(services);
      if (windows.get(services) === win) windows.delete(services);
    }
  };

  const laneOf = (doc: Pick<LspDocument, "services" | "machine">): Lane => {
    const services = doc.services === deps.services ? deps.services : doc.services;
    const known = lanes.get(services);
    if (known) return known;
    const machine = services === deps.services ? LOCAL_MACHINE : (doc.machine ?? LOCAL_MACHINE);
    const lane = createLane(machine, services);
    lanes.set(services, lane);
    windows.set(services, win);
    if (services !== deps.services) {
      newest.set(machine, lane);
      sweep(machine);
    }
    return lane;
  };

  function createLane(machine: string, services: LspServices): Lane {
    const here = services === deps.services;
    const docs = new Map<string, Set<LspDocument>>();
    const synced = () => {
      const out = new Map<string, number>();
      for (const [path, set] of docs) {
        const doc = set.values().next().value;
        if (doc) out.set(path, doc.version);
      }
      return out;
    };
    // 다른 머신 길: 적용기는 그 머신의 경로로 일한다 — 창의 문서 모델 · 탭에는 머신을 붙여 넘긴다.
    const q = (path: string) => qualify(machine, path);
    const workspace: EditWorkspace = here
      ? deps.workspace
      : {
          documents: {
            get: (path) => deps.workspace.documents.get(q(path)),
            save: (path, options) => deps.workspace.documents.save(q(path), options),
            changed: (event) =>
              deps.workspace.documents.changed({ ...event, paths: event.paths.map(q) }),
          },
          moved: (from, to) => deps.workspace.moved(q(from), q(to)),
          deleted: (path) => deps.workspace.deleted(q(path)),
        };
    const applier = new EditApplier({
      // 다른 머신 길은 흐름마다 그 문서의 범위를 준다(`begin`) — 이것은 쓰이지 않는다.
      fs: here ? deps.fs : refusingFs,
      workspace,
      synced,
      preview: here
        ? deps.preview
        : (files, label) =>
            deps.preview(
              files.map((f) => ({ ...f, machine })),
              label,
            ),
    });
    const flows = new Map<string, { flow: EditFlow }>();
    const lane: Lane = {
      machine,
      services,
      applier,
      docs,
      flows,
      resume: (flow) =>
        guarded(lane, applier.begin(flow.fs), scopes.get(flow)?.scope, scopes.get(flow)?.current),
      dispose: () => {
        unsubscribe();
        unrecord();
      },
    };
    const unrecord = applier.onRecord(() => {
      if (applier.last) {
        recorded = lane;
        return;
      }
      if (recorded !== lane) return;
      lastNotice?.retire();
      lastNotice = undefined;
    });
    // 서버가 거는 편집 · 파일 바뀜(길이 사는 동안 하나씩) — 그 머신 연결의 이벤트다.
    const unsubscribe = services.subscribe(
      [LSP_APPLY_EDIT_TOPIC, FS_CHANGED],
      (event: EventMessage) => {
        if (event.topic === FS_CHANGED) {
          applier.changed(event.payload as unknown as FsChangedEvent);
          return;
        }
        const request = event.payload as unknown as LspApplyEditEvent;
        const running = flows.get(request.flowId);
        if (!running) return;
        const received = Date.now();
        void (async () => {
          const outcome = await running.flow.apply(request.edit, {
            ...(request.label != null && { label: request.label }),
            // 미리보기를 보는 사이 명령이 끝났거나(흐름이 빠짐) 답 시한이 지났으면 쓰지 않는다.
            wanted: () =>
              flows.get(request.flowId) === running && Date.now() - received < ANSWER_TIMEOUT_MS,
          });
          // 같은 명령이 편집을 더 걸면 이 편집 뒤의 동기화 문서 버전이 기준이다(이 편집이 올린 버전을 「요청 뒤의 바뀜」 으로 세지
          // 않게). 파일 범위는 처음 흐름의 것을 잇는다. 닫힌 파일은 이 편집이 쓴 것의 `fs.changed` 가 늦게 와 다음 편집이 `stale`
          // 이 될 수 있다(안전한 쪽 — 계획 M4-12 행 이월).
          if (outcome.kind === "applied" && flows.get(request.flowId) === running)
            running.flow = lane.resume(running.flow);
          report(outcome);
          const applied =
            (outcome.kind === "applied" && outcome.notWritten.length === 0) ||
            outcome.kind === "nothing";
          const failureReason =
            outcome.kind === "applied"
              ? `not written: ${outcome.notWritten.map((n) => n.path).join(", ")}`
              : (outcome.message ?? outcome.kind);
          await services
            .call("lsp.applyEdit.answer", {
              flowId: request.flowId,
              requestId: request.requestId,
              applied,
              failureReason: applied ? null : failureReason,
            })
            .catch(() => {});
        })();
      },
    );
    return lane;
  }

  const report: EditWindow["report"] = (outcome, failed) => {
    const T = deps.strings();
    switch (outcome.kind) {
      case "nothing":
        return;
      case "cancelled":
        if (outcome.reason === "ended") deps.notify({ level: "info", title: T.ended });
        return;
      case "stale":
        if (outcome.reason === "foreign") {
          deps.notify({ level: "warning", title: T.foreign(names(outcome.files ?? [])) });
          return;
        }
        deps.notify({
          level: "warning",
          title: T.stale,
          ...(outcome.files && outcome.files.length > 0 && { body: names(outcome.files) }),
        });
        return;
      case "refused":
        if (outcome.reason === "machines") {
          deps.notify({ level: "error", title: T.machines, body: names(outcome.files ?? []) });
          return;
        }
        if (outcome.reason === "checkout") {
          deps.notify({
            level: "error",
            title: T.outsideCheckout,
            body:
              outcome.files && outcome.files.length > 0
                ? outcome.files.join("\n")
                : (outcome.message ?? ""),
          });
          return;
        }
        deps.notify({ level: "error", title: T.refused(outcome.message ?? "") });
        return;
      case "failed":
        if (outcome.written.length === 0 && outcome.editorOnly.length === 0) {
          deps.notify({ level: "error", title: (failed ?? T.failed)(outcome.message ?? "") });
          return;
        }
    }
    const body = [
      outcome.editorOnly.length > 0 && T.editorOnly(names(outcome.editorOnly)),
      outcome.notWritten.length > 0 && T.notWritten(names(outcome.notWritten.map((n) => n.path))),
      outcome.kind === "failed" && (failed ?? T.failed)(outcome.message ?? ""),
    ]
      .filter(Boolean)
      .join("\n");
    lastNotice?.retire();
    lastNotice = deps.notify({
      level: outcome.notWritten.length > 0 || outcome.kind === "failed" ? "warning" : "info",
      title: T.applied(outcome.written.length + outcome.editorOnly.length),
      ...(body !== "" && { body }),
      ...(win.last && { action: { label: T.undo, run: () => void win.undoLast() } }),
    });
  };

  const win: EditWindow = {
    get applier() {
      return local.applier;
    },
    get last() {
      return recorded?.applier.last;
    },
    strings: deps.strings,
    notify: deps.notify,
    lightbulb: deps.lightbulb,
    ...(deps.codeActionsKey && { codeActionsKey: deps.codeActionsKey }),
    register(doc) {
      const lane = laneOf(doc);
      const { docs } = lane;
      let set = docs.get(doc.path);
      if (!set) docs.set(doc.path, (set = new Set()));
      set.add(doc);
      return () => {
        set.delete(doc);
        if (set.size === 0 && docs.get(doc.path) === set) docs.delete(doc.path);
        sweep(lane.machine);
      };
    },
    begin(doc) {
      const lane = laneOf(doc);
      if (lane === local) {
        // 이 머신 문서도 같은 사전 판정을 지난다(19-v1-plan V1-38): 대상 하나라도 그 문서의 체크아웃 밖이면 아무것도 쓰지 않는다.
        const scope = checkoutOf(deps.services, doc.projectId, doc.worktree);
        return guarded(lane, lane.applier.begin(checkoutFs(deps.fs, scope).pin!()), scope);
      }
      // 고른 때의 그 머신 연결 · 그 문서의 프로젝트 · 체크아웃에 묶는다.
      const services = doc.services.pin?.() ?? doc.services;
      const fs = editFs(services, doc.projectId, () => doc.worktree);
      // 그 문서의 체크아웃(워크트리면 그 꼭대기, 메인 체크아웃이면 주 루트 − 그 아래 워크트리)에 묶는다 — Host 의 루트만으로
      // 지키지 않는다(워크트리 문서에도 메인 체크아웃을, 메인 체크아웃 문서에도 그 아래 워크트리를 받는다).
      const scope = checkoutOf(services, doc.projectId, doc.worktree);
      const current = services.current;
      return guarded(
        lane,
        lane.applier.begin(checkoutFs(fs, scope).pin!()),
        scope,
        current && (() => current()),
      );
    },
    report,
    async execute(doc, command, server, flow, send) {
      const lane = laneOf(doc);
      const flowId = `flow-${Date.now().toString(36)}-${++seq}`;
      // 기준은 명령을 보내기 전에 연다 — 서버가 편집을 계산하는 동안의 바뀜도 「요청 뒤」 다.
      lane.flows.set(flowId, { flow: flow ?? win.begin(doc) });
      try {
        await doc.request(`command-${flowId}`, (at, signal) =>
          send
            ? send(at, flowId, signal)
            : lane.services.call(
                "lsp.command.execute",
                { docId: at.docId, flowId, server, command: command as never },
                { signal },
              ),
        );
      } finally {
        lane.flows.delete(flowId);
        sweep(lane.machine);
      }
    },
    async undoLast() {
      const T = deps.strings();
      const lane = recorded;
      if (!lane?.applier.last) {
        deps.notify({ level: "info", title: T.nothingToUndo });
        return;
      }
      const undone = await lane.applier.undoLast();
      deps.notify({
        level: undone.skipped.length > 0 ? "warning" : "info",
        title: T.reverted(undone.reverted.length),
        ...(undone.skipped.length > 0 && {
          body: T.notReverted(names(undone.skipped.map((s) => s.path))),
        }),
      });
    },
    dispose() {
      for (const [services, lane] of lanes) {
        lane.dispose();
        if (windows.get(services) === win) windows.delete(services);
      }
      lanes.clear();
      newest.clear();
      live.delete(win);
    },
  };
  const local = laneOf({ services: deps.services, machine: LOCAL_MACHINE });
  live.set(win, deps.route);
  return win;
}

/** 쓰이지 않는 자리의 파일 RPC(다른 머신 길의 적용기 기본값 — 흐름은 늘 범위를 받는다). */
const refused = async (): Promise<never> => {
  throw new RpcCallError({
    code: ERROR_CODE.PERMISSION_DENIED,
    message: "an edit of another machine needs that document's checkout",
  });
};
const refusingFs: EditFs = {
  stat: refused,
  read: refused,
  write: refused,
  create: refused,
  rename: refused,
  trash: refused,
};
