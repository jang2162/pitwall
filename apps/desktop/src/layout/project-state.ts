// 프로젝트 창의 상태(결정 M1-D19): 레이아웃(project-layout.ts)과 워크트리별 탭 묶음(worktree-session.ts)을 Host 의
// `$DATA/projects/<id>/state.json` 에 둔다(`project.state.get` · `set`, crates/pw-core/src/registry/state.rs). Host 는 내용을 보지
// 않는다 — 형식은 여기서 정한다.
//
// - 창이 열릴 때 한 번 읽고(`load`), 그 뒤로는 메모리의 값을 고치고 모아 쓴다(`WRITE_DELAY_MS`). 창을 닫기 전(창의 닫기 확인,
//   project-window.tsx)에 `flush` 로 기다리던 쓰기를 끝낸다 — 닫기는 `CLOSE_FLUSH_LIMIT_MS` 까지만 기다린다(Host 가 답하지 않아도
//   창 닫기 · 종료 · 업데이트 재시작이 멈추지 않게).
// - 읽지 못했으면(Host 오류 · 메서드 없음 · `LOAD_LIMIT_MS` 안에 답이 없음 · Host 에 닿지 못함 `giveUp`) 기본값으로 열고 **이 창은
//   쓰지 않는다** — 일시적인 오류로 저장본을 기본값으로 덮지 않게. 늦게 온 답은 버린다.
//   파일이 깨졌으면(Host 가 `state: null` 과 `problem` 을 준다) 기본값으로 열고 다음 쓰기가 덮는다.
// - 레이아웃은 `LayoutStorage`(project-layout.ts 의 동기 저장소 꼴)로 내놓는다 — 레이아웃 코드는 저장소가 무엇인지 모른다.
// - 옛 저장본: 예전에는 웹뷰 localStorage 한 키(`LAYOUT_STORAGE_KEY`)를 모든 프로젝트 창이 함께 썼다. 이 프로젝트에 저장된 레이아웃이
//   없으면 처음 연 창이 그것을 옮기고, 쓰기가 끝나면 지운다 — 대개 한 번만 옮겨진다(다음 프로젝트는 기본 레이아웃). 두 창이
//   동시에 처음 열리면(첫 쓰기 전에 둘 다 읽으면) 둘 다 옮긴다 — 서로 덮지는 않는다.
// - 워크트리 묶음은 최근에 쓴 `MAX_WORKTREES` 개만 남긴다(메인 체크아웃은 늘 남는다) — 지운 워크트리의 묶음이 쌓이지 않게.
// - 커밋 메시지 히스토리(13-m2-plan.md M2-08)는 최근 `MAX_COMMIT_MESSAGES` 개다. `MAX_COMMIT_MESSAGE_BYTES` 를 넘는 메시지는
//   자르지 않고 담지 않는다 — 히스토리가 `state.json` 의 상한(1 MiB, crates/pw-core/src/registry/state.rs)을 차지하지 않게.

import type { JsonValue, RpcClient } from "@pitwall/rpc-client";

import { type DbDocumentSpec, dbDocumentKey, isDbDocumentSpec } from "../db/documents/spec";
import type { Cursor } from "../editor/editor-workspace";
import { createPaneSizes } from "../ui/pane-sizes";
import { createViewStates, type ViewState } from "../ui/view-state";
import { type EditorSplit, isEditorSplit } from "./editor-split";
import { LAYOUT_STORAGE_KEY, type LayoutStorage } from "./project-layout";

/** 형식이 호환되지 않게 바뀌면 올린다. 다른 버전의 저장본은 버리고 기본값으로 연다. */
export const STATE_VERSION = 1;
export const WRITE_DELAY_MS = 300;
export const MAX_WORKTREES = 20;
/** 커밋 메시지 히스토리의 개수(머리 주석). */
export const MAX_COMMIT_MESSAGES = 20;
/** 히스토리에 담는 메시지 하나의 상한(UTF-8 바이트). 넘으면 담지 않는다. */
export const MAX_COMMIT_MESSAGE_BYTES = 4096;
/** 화면 상태 하나에 적는 이름의 수. 접은 브랜치 폴더가 끝없이 쌓여 `state.json` 의 상한에 닿지 않게. */
export const MAX_VIEW_NAMES = 500;
/** 저장본 읽기를 기다리는 시간. 넘으면 기본값으로 연다(머리 주석). */
export const LOAD_LIMIT_MS = 2000;
/** 창을 닫을 때 마지막 쓰기를 기다리는 시간. */
export const CLOSE_FLUSH_LIMIT_MS = 1500;

/** 탭 하나. 경로는 정규화한 실제 경로(탭의 키, editor-tabs.ts) — DB 문서 탭이면 문서 키(`db:…`). */
export interface TabState {
  path: string;
  /** DB 문서 탭(src/db/documents/spec.ts). 있으면 파일이 아니다 — 파일이 있는지 보지 않고 연결하지 않은 채 다시 연다. */
  db?: DbDocumentSpec;
  /** 탭 이름(DB 문서 탭만 — 파일 탭은 경로에서 다시 만든다). */
  title?: string;
  /**
   * 탭을 연 워크트리가 묶음의 워크트리와 다를 때만(⌘E · Search Everywhere 로 다른 워크트리의 파일을 연 탭): 그 워크트리 꼭대기,
   * 메인 체크아웃이면 `null`. 없으면 묶음의 워크트리다(옛 저장본도 그렇게 읽는다).
   */
  worktree?: string | null;
  preview?: boolean;
  pinned?: boolean;
  cursor?: Cursor;
  /** 화면 맨 위 줄(1부터). */
  top?: number;
  /** 탭이 든 에디터 그룹(`WorktreeState.split` 의 번호). 그룹이 하나면 없다. */
  group?: number;
  /** 그 그룹에서 앞에 보이는 탭. 그룹이 하나면 없다(`WorktreeState.active` 가 그것이다). */
  shown?: boolean;
}

/** 워크트리 하나의 탭 묶음(04-features.md 「워크트리 경로 처리 (F2-5)」 의 「워크트리별 상태」). */
export interface WorktreeState {
  tabs: TabState[];
  /** 활성 탭의 `tabs` 위치. */
  active?: number;
  /** 에디터 그룹의 나눔. 그룹이 하나면 없다. */
  split?: EditorSplit;
  /** 파일 트리의 펼침. `root` 가 그때의 트리 루트다 — 루트가 같을 때만 되살린다. */
  tree?: { root: string; expanded: string[] };
  /** 마지막으로 이 묶음을 쓴 시각(ms). 오래된 묶음부터 버린다. */
  usedAt: number;
}

export interface ProjectStateFile {
  version: typeof STATE_VERSION;
  /** project-layout.ts 의 저장본(`{ version, layout, hidden }`). */
  layout?: unknown;
  /** 메인 체크아웃의 묶음. */
  main?: WorktreeState;
  /** 워크트리 꼭대기 경로(`ActiveWorktree.top`) → 묶음. */
  worktrees?: Record<string, WorktreeState>;
  /** 이 창에서 최근에 본 파일(⌘E, search-everywhere/recent-files.ts), 앞이 최근. 워크트리를 가리지 않는 창 하나의 목록이다. */
  recentFiles?: RecentFileState[];
  /** 이 창에서 커밋한 메시지(커밋 툴 윈도우의 히스토리), 앞이 최근. 워크트리를 가리지 않는다. */
  commitMessages?: string[];
  /** 브랜치 팝업의 즐겨찾기(F5-5) — ref 전체 이름(`refs/heads/…` · `refs/remotes/…`). 지운 브랜치의 이름이 남아도 팝업이 건너뛴다. */
  favoriteBranches?: string[];
  /** 창 안을 나눈 칸의 크기(ui/split.tsx) — 사람이 바꾼 칸만. */
  panes?: Record<string, number>;
  /** 트리의 접힘과 목록을 묶는 방법(ui/view-state.tsx) — 사람이 바꾼 것만. */
  views?: Record<string, ViewState>;
  /**
   * [두고 닫기] 로 셸 · 실행을 남겨 둔 다른 머신(terminal/reattach.tsx) — 다시 연 창이 그 머신에만 다시 붙는다. 머신 id 와 남긴
   * 종류뿐이다(경로 · 명령 · 출력은 적지 않는다).
   */
  leftOn?: LeftOn[];
  /**
   * 마지막 활성 체크아웃의 열쇠(`ActiveWorktree.top` — 다른 머신이면 머신이 붙은 꼴, checkout/checkout.ts). 이 머신의 메인
   * 체크아웃이면 없다. 다시 연 창이 이것을 활성으로 연다(V1 실기 1회차 O-6, layout/worktree-session.ts 의 `resume`). 이 파일은 이 기기의
   * `$DATA` 에 있어 다른 기기와 동기화되지 않는다(19-v1-plan V1-28).
   */
  active?: string;
}

/** 남긴 것의 종류. */
export type LeftKind = "terminals" | "runs";

/** 셸 · 실행을 남겨 둔 머신 하나. `machine` 은 머신 id(별명이 아니다). */
export interface LeftOn {
  machine: string;
  kinds: LeftKind[];
}

const LEFT_KINDS: readonly LeftKind[] = ["terminals", "runs"];

/** 두 목록을 머신마다 합친다(종류는 합집합, 앞 목록의 차례). */
export function mergeLeftOn(a: readonly LeftOn[], b: readonly LeftOn[]): LeftOn[] {
  const out = new Map<string, Set<LeftKind>>();
  for (const left of [...a, ...b]) {
    const kinds = out.get(left.machine) ?? new Set<LeftKind>();
    for (const kind of left.kinds) kinds.add(kind);
    out.set(left.machine, kinds);
  }
  return [...out].map(([machine, kinds]) => ({
    machine,
    kinds: LEFT_KINDS.filter((k) => kinds.has(k)),
  }));
}

/** 최근 파일 하나(search-everywhere/recent-files.ts 의 `RecentFile` 과 같은 꼴). */
export interface RecentFileState {
  path: string;
  worktree?: string;
}

/** 히스토리에 담을 수 있는 메시지인가: 공백만이 아니고 `MAX_COMMIT_MESSAGE_BYTES` 이하. */
function keepsCommitMessage(message: unknown): message is string {
  return (
    typeof message === "string" &&
    message.trim() !== "" &&
    new TextEncoder().encode(message).length <= MAX_COMMIT_MESSAGE_BYTES
  );
}

/**
 * 히스토리 `messages` 의 맨 앞에 `message` 를 더한 새 목록. 같은 메시지가 있으면 앞으로 옮기고, `MAX_COMMIT_MESSAGES` 개만 남긴다.
 * 담을 수 없는 메시지(`keepsCommitMessage`)면 `messages` 를 그대로 돌려준다.
 */
export function withCommitMessage(messages: readonly string[], message: string): readonly string[] {
  if (!keepsCommitMessage(message)) return messages;
  return [message, ...messages.filter((m) => m !== message)].slice(0, MAX_COMMIT_MESSAGES);
}

/** 묶음의 열쇠: 워크트리 꼭대기, 메인 체크아웃이면 `undefined`. */
export type WorktreeKey = string | undefined;

export type StateLoad = "loaded" | "empty" | "broken" | "unavailable";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 저장본의 묶음 하나를 읽는다. 틀린 탭은 그 탭만 버린다. */
function readWorktree(value: unknown): WorktreeState | undefined {
  if (!isObject(value) || !Array.isArray(value.tabs)) return undefined;
  const tabs: TabState[] = [];
  // `active` 는 저장본의 위치다. 버린 탭이 있으면 위치가 밀리므로 남은 탭의 위치로 옮긴다.
  let active: number | undefined;
  for (const [i, tab] of (value.tabs as unknown[]).entries()) {
    if (!isObject(tab) || typeof tab.path !== "string" || tab.path === "") continue;
    const cursor = tab.cursor;
    // DB 문서 탭은 꼴이 맞을 때만 — 깨진 `db` 칸을 파일 경로로 읽지 않는다.
    if (tab.db !== undefined && !isDbDocumentSpec(tab.db)) continue;
    const db = tab.db as DbDocumentSpec | undefined;
    if (i === value.active) active = tabs.length;
    tabs.push({
      // DB 문서 탭의 키는 저장본의 `path` 를 믿지 않고 문서에서 다시 만든다 — 파일 경로를 키로 가진 DB 탭이 되살아나면 그 파일을
      // 열 때 `openTab` 이 그 탭을 앞으로 가져오고 파일은 열리지 않는다.
      path: db ? dbDocumentKey(db) : tab.path,
      ...(db !== undefined && { db }),
      ...(typeof tab.title === "string" && tab.db !== undefined && { title: tab.title }),
      ...((typeof tab.worktree === "string" || tab.worktree === null) && {
        worktree: tab.worktree,
      }),
      ...(tab.preview === true && { preview: true }),
      ...(tab.pinned === true && { pinned: true }),
      ...(isObject(cursor) &&
        Number.isInteger(cursor.line) &&
        Number.isInteger(cursor.column) && {
          cursor: { line: cursor.line as number, column: cursor.column as number },
        }),
      ...(Number.isInteger(tab.top) && { top: tab.top as number }),
      ...(Number.isInteger(tab.group) && { group: tab.group as number }),
      ...(tab.shown === true && { shown: true }),
    });
  }
  const tree = value.tree;
  return {
    tabs,
    ...(active !== undefined && { active }),
    ...(isEditorSplit(value.split) && { split: value.split }),
    ...(isObject(tree) &&
      typeof tree.root === "string" &&
      Array.isArray(tree.expanded) && {
        tree: {
          root: tree.root,
          expanded: (tree.expanded as unknown[]).filter((p): p is string => typeof p === "string"),
        },
      }),
    usedAt: typeof value.usedAt === "number" ? value.usedAt : 0,
  };
}

/** Host 가 준 값을 이 창이 쓸 수 있는 꼴로 읽는다. 버전이 다르거나 객체가 아니면 `undefined`(기본값으로 연다). */
export function readStateFile(value: unknown): ProjectStateFile | undefined {
  if (!isObject(value) || value.version !== STATE_VERSION) return undefined;
  const worktrees: Record<string, WorktreeState> = {};
  if (isObject(value.worktrees))
    for (const [top, bundle] of Object.entries(value.worktrees)) {
      const read = readWorktree(bundle);
      if (read) worktrees[top] = read;
    }
  const main = readWorktree(value.main);
  const recentFiles = Array.isArray(value.recentFiles)
    ? (value.recentFiles as unknown[]).flatMap((f): RecentFileState[] =>
        isObject(f) && typeof f.path === "string" && f.path !== ""
          ? [{ path: f.path, ...(typeof f.worktree === "string" && { worktree: f.worktree }) }]
          : [],
      )
    : undefined;
  const commitMessages = Array.isArray(value.commitMessages)
    ? (value.commitMessages as unknown[])
        .filter(keepsCommitMessage)
        .reduceRight<readonly string[]>(withCommitMessage, [])
    : undefined;
  const favoriteBranches = Array.isArray(value.favoriteBranches)
    ? [
        ...new Set(
          (value.favoriteBranches as unknown[]).filter(
            (r): r is string => typeof r === "string" && r !== "",
          ),
        ),
      ]
    : undefined;
  const panes = isObject(value.panes)
    ? Object.fromEntries(
        Object.entries(value.panes).filter(
          (e): e is [string, number] =>
            typeof e[1] === "number" && Number.isFinite(e[1]) && e[1] > 0,
        ),
      )
    : undefined;
  const views = isObject(value.views)
    ? Object.fromEntries(
        Object.entries(value.views).flatMap(([id, view]): [string, ViewState][] => {
          if (typeof view === "boolean") return [[id, view]];
          if (!Array.isArray(view)) return [];
          const names = (view as unknown[]).filter((v): v is string => typeof v === "string");
          return [[id, names.slice(0, MAX_VIEW_NAMES)]];
        }),
      )
    : undefined;
  const leftOn = Array.isArray(value.leftOn)
    ? mergeLeftOn(
        [],
        (value.leftOn as unknown[]).flatMap((l): LeftOn[] =>
          isObject(l) && typeof l.machine === "string" && l.machine !== "" && Array.isArray(l.kinds)
            ? [
                {
                  machine: l.machine,
                  kinds: LEFT_KINDS.filter((k) => (l.kinds as unknown[]).includes(k)),
                },
              ]
            : [],
        ),
      )
    : undefined;
  return {
    version: STATE_VERSION,
    ...(value.layout !== undefined && { layout: value.layout }),
    ...(main && { main }),
    worktrees,
    ...(recentFiles && { recentFiles }),
    ...(commitMessages && { commitMessages: [...commitMessages] }),
    ...(favoriteBranches && { favoriteBranches }),
    ...(panes && Object.keys(panes).length > 0 && { panes }),
    ...(views && Object.keys(views).length > 0 && { views }),
    ...(leftOn && leftOn.length > 0 && { leftOn }),
    ...(typeof value.active === "string" && value.active !== "" && { active: value.active }),
  };
}

/** 저장할 것. 멈춘 쓰기 · 시험용 메모리 저장도 이 꼴이다. */
export interface StateBackend {
  get(): Promise<{ state: unknown; problem: string | null }>;
  set(state: ProjectStateFile): Promise<void>;
}

export function hostStateBackend(client: () => RpcClient, projectId: string): StateBackend {
  return {
    get: () => client().call("project.state.get", { projectId }),
    set: async (state) => {
      await client().call("project.state.set", {
        projectId,
        state: state as unknown as JsonValue,
      });
    },
  };
}

/**
 * 창 하나의 프로젝트 상태. `legacy` 는 옛 레이아웃이 있던 웹뷰 저장소(머리 주석)다.
 */
export function createProjectState({
  backend,
  legacy,
  delayMs = WRITE_DELAY_MS,
  loadLimitMs = LOAD_LIMIT_MS,
  now = Date.now,
  log = (message) => console.warn("[state]", message),
}: {
  /** 없으면 메모리에만 둔다(프로젝트가 없는 창 · 시험). */
  backend?: StateBackend;
  legacy?: LayoutStorage;
  delayMs?: number;
  loadLimitMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}) {
  let state: ProjectStateFile = { version: STATE_VERSION, worktrees: {} };
  let writable = false;
  /** `stop` 뒤 — 읽기가 늦게 끝나도 쓰기를 열지 않는다. */
  let stopped = false;
  /** 마지막 쓰기 뒤로 바뀐 것이 있다. */
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  /** 쓰기가 끝나면 지울 옛 레이아웃. */
  let migrated = false;
  let loading: Promise<StateLoad> | undefined;

  function prune() {
    const entries = Object.entries(state.worktrees ?? {});
    if (entries.length <= MAX_WORKTREES) return;
    entries.sort(([, a], [, b]) => b.usedAt - a.usedAt);
    state.worktrees = Object.fromEntries(entries.slice(0, MAX_WORKTREES));
  }

  function write(): Promise<void> {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!backend || !writable || !dirty) return writing;
    dirty = false;
    const snapshot = structuredClone(state);
    const clearLegacy = migrated;
    writing = writing
      .then(() => backend.set(snapshot))
      .then(() => {
        if (!clearLegacy) return;
        migrated = false;
        try {
          legacy?.removeItem(LAYOUT_STORAGE_KEY);
        } catch {
          // 지우지 못하면 다음 창이 다시 옮길 뿐이다 — 그 프로젝트에 저장본이 없을 때만.
        }
      })
      .catch((e: unknown) => {
        // 다음 쓰기(다음 변경 · 창을 닫을 때)에서 다시 쓴다.
        dirty = true;
        log(`could not save the project state: ${String(e)}`);
      });
    return writing;
  }

  function schedule() {
    dirty = true;
    timer ??= setTimeout(() => void write(), delayMs);
  }

  async function load(): Promise<StateLoad> {
    if (!backend) return "empty";
    let got: { state: unknown; problem: string | null } | "late";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      got = await Promise.race([
        backend.get(),
        new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), loadLimitMs))),
      ]);
    } catch (e) {
      log(`could not read the project state, not saving it from this window: ${String(e)}`);
      return "unavailable";
    } finally {
      clearTimeout(timer);
    }
    if (got === "late") {
      log(`the project state did not arrive in ${loadLimitMs} ms, not saving it from this window`);
      return "unavailable";
    }
    writable = !stopped;
    let result: StateLoad = "empty";
    if (got.problem) log(`the saved project state is unreadable: ${got.problem}`);
    if (got.state !== null && got.state !== undefined) {
      const read = readStateFile(got.state);
      if (read) {
        state = read;
        result = "loaded";
      } else log("the saved project state has another version or shape, starting over");
    }
    if (got.problem || (got.state != null && result !== "loaded")) result = "broken";
    if (state.layout === undefined && legacy) {
      let raw: string | null = null;
      try {
        raw = legacy.getItem(LAYOUT_STORAGE_KEY);
      } catch {
        raw = null;
      }
      if (raw !== null) {
        try {
          state.layout = JSON.parse(raw) as unknown;
          migrated = true;
          schedule();
        } catch {
          // 읽을 수 없는 옛 저장본은 옮기지 않는다 — 레이아웃 복원이 기본 레이아웃으로 연다.
        }
      }
    }
    return result;
  }

  function bundleOf(key: WorktreeKey): WorktreeState | undefined {
    return key === undefined ? state.main : state.worktrees?.[key];
  }

  return {
    /** 저장본을 읽는다. 두 번째부터는 첫 결과를 돌려준다(StrictMode 의 effect 다시 걸기). */
    load(): Promise<StateLoad> {
      loading ??= load();
      return loading;
    },

    /** Host 에 닿지 못해 읽기를 포기한다(머리 주석). 이미 읽기를 시작했으면 그 결과를 돌려준다. */
    giveUp(): Promise<StateLoad> {
      loading ??= Promise.resolve("unavailable");
      return loading;
    },

    /** 레이아웃 저장소(project-layout.ts 의 `restoreLayout` · `persistLayout`). */
    layout: {
      getItem: (key: string) =>
        key === LAYOUT_STORAGE_KEY && state.layout !== undefined
          ? JSON.stringify(state.layout)
          : null,
      setItem(key: string, value: string) {
        if (key !== LAYOUT_STORAGE_KEY) return;
        state.layout = JSON.parse(value) as unknown;
        schedule();
      },
      removeItem(key: string) {
        if (key !== LAYOUT_STORAGE_KEY) return;
        delete state.layout;
        schedule();
      },
    } satisfies LayoutStorage,

    bundle: (key: WorktreeKey): WorktreeState | undefined => bundleOf(key),

    /** 워크트리의 묶음을 바꾼다. */
    setBundle(key: WorktreeKey, bundle: Omit<WorktreeState, "usedAt">) {
      const next: WorktreeState = { ...bundle, usedAt: now() };
      if (key === undefined) state.main = next;
      else {
        state.worktrees = { ...state.worktrees, [key]: next };
        prune();
      }
      schedule();
    },

    /** 최근 파일(⌘E). */
    recentFiles: (): readonly RecentFileState[] => state.recentFiles ?? [],
    setRecentFiles(files: readonly RecentFileState[]) {
      state.recentFiles = files.map((f) => ({
        path: f.path,
        ...(f.worktree !== undefined && { worktree: f.worktree }),
      }));
      schedule();
    },

    /** 커밋 메시지 히스토리(앞이 최근). */
    commitMessages: (): readonly string[] => state.commitMessages ?? [],
    /** 커밋한 메시지를 히스토리 맨 앞에 더한다(`withCommitMessage`). 바뀐 것이 없으면 쓰지 않는다. */
    addCommitMessage(message: string) {
      const before = state.commitMessages ?? [];
      const next = withCommitMessage(before, message);
      if (
        next === before ||
        (next.length === before.length && next.every((m, i) => m === before[i]))
      )
        return;
      state.commitMessages = [...next];
      schedule();
    },

    /** 브랜치 즐겨찾기(ref 전체 이름). */
    favoriteBranches: (): readonly string[] => state.favoriteBranches ?? [],
    setFavoriteBranches(refs: readonly string[]) {
      state.favoriteBranches = [...new Set(refs)];
      schedule();
    },

    /** 창 안을 나눈 칸의 크기(ui/split.tsx). 도킹 영역은 저장본을 읽은 뒤에 그리므로 읽기가 끝났다고 알리지 않는다. */
    panes: createPaneSizes(() => (state.panes ??= {}), schedule),
    /** 화면의 작은 상태(ui/view-state.tsx). */
    views: createViewStates(() => (state.views ??= {}), schedule),

    /** [두고 닫기] 로 셸 · 실행을 남겨 둔 머신(`LeftOn`). */
    leftOn: (): readonly LeftOn[] => state.leftOn ?? [],
    setLeftOn(left: readonly LeftOn[]) {
      const next = mergeLeftOn([], left).filter((l) => l.kinds.length > 0);
      if (JSON.stringify(next) === JSON.stringify(state.leftOn ?? [])) return;
      if (next.length === 0) delete state.leftOn;
      else state.leftOn = next;
      schedule();
    },

    /** 마지막 활성 체크아웃(`ProjectStateFile.active`). 이 머신의 메인 체크아웃이면 없다. */
    lastActive: (): string | undefined => state.active,
    setLastActive(top: string | undefined) {
      if (top === state.active) return;
      if (top === undefined) delete state.active;
      else state.active = top;
      schedule();
    },

    /** 기다리던 쓰기를 지금 하고 끝날 때까지 기다린다. `limitMs` 를 주면 그만큼만 기다린다(쓰기는 뒤에서 마저 돈다). */
    flush(limitMs?: number): Promise<void> {
      const done = write();
      if (limitMs === undefined) return done;
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          log(`the project state did not finish saving in ${limitMs} ms, going on`);
          resolve();
        }, limitMs);
        void done.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },

    /**
     * 이 창이 더는 상태를 쓰지 않는다 — 기다리던 쓰기도 버린다. 묶음 창의 묶음이 바뀌어 창 연결이 옛 범위로 엉뚱한 자리를 겨눌 때
     * (src/layout/bundle-change.tsx, 19-v1-plan V1-06). 메모리의 상태는 그대로 두고 바꾸기도 받는다 — 다시 열 때 넘긴다.
     */
    stop() {
      stopped = true;
      writable = false;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },

    /** 지금 메모리의 상태(다시 열 때 넘길 것 · 시험 · 진단). */
    snapshot: (): ProjectStateFile => structuredClone(state),
  };
}

export type ProjectState = ReturnType<typeof createProjectState>;
