// 탭 줄이 네이티브(Tauri)와 주고받는 것. 시험 · 브라우저에서는 이 인터페이스로 갈아 끼운다. 명령마다의 뜻은
// src-tauri/src/tabs/contract.rs 머리 주석.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createContext } from "react";

import { isCloseWorkRunning } from "./close-work";
import {
  TAB_CLOSE_REQUESTED_EVENT,
  TAB_DRAG_OVER_EVENT,
  type TabCloseReason,
  type TabCloseRequested,
  type TabCommandFailed,
  type TabDragAt,
  type TabDragOver,
  type TabList,
  type TabMarks,
  type TabMoveTarget,
  type TabOpenHere,
  TABS_CHANGED_EVENT,
  TABS_FAILED_EVENT,
  TABS_OVERVIEW_EVENT,
} from "./contract";
import { MODAL } from "../ui/modal-selector";
import { allWindows } from "../window/app-windows";

/** 닫기 확인의 질문을 띄우기 앞에 할 일: 숨은 탭이면 자기를 보인다. 창이 웹뷰 하나인 창에는 없다. */
export type BeforeAsk = () => Promise<void>;

export interface TabsNative {
  /** 이 웹뷰의 탭 id. */
  self(): string;
  /**
   * 이 창의 탭 목록을 듣는다. 듣기를 건 뒤 지금 목록을 한 번 읽어 넘기고, 그 뒤로 바뀔 때마다 넘긴다. 앞서 넘긴 것보다 낡은 목록은
   * 넘기지 않는다. 해제 함수를 돌려준다.
   */
  watch(listener: (list: TabList) => void): () => void;
  show(tab: string): Promise<void>;
  /** 차례로 닫는다. 한 탭이 닫기를 거절하면 거기서 멈춘다. 확인을 기다리지 않고 돌아온다. */
  close(tabs: string[]): Promise<void>;
  /** 그 탭을 빼낸 뒤의 줄에서 `index` 번째 자리로 옮긴다. */
  reorder(tab: string, index: number): Promise<void>;
  /** 이 창 끝에 새 탭 화면을 열고 보인다. */
  newTab(): Promise<void>;
  /** 새 탭 화면 하나로 새 창을 연다. */
  newWindow(): Promise<void>;
  /** 새 탭 화면의 현황을 보인다. 이미 있으면 그 탭으로 간다. */
  overview(): Promise<void>;
  /** 이 새 탭 화면에: 현황을 보여라(다른 탭의 `overview` · 알림을 눌렀을 때). 해제 함수를 돌려준다. */
  onOverview(listener: () => void): () => void;
  /** 이 새 탭 화면의 자리를 그 프로젝트로 바꾼다. 이미 열려 있으면 그 탭으로 간다. */
  openHere(open: TabOpenHere): Promise<void>;
  /** 다른 창으로 옮긴다. `null` 이면 새 창. */
  move(tab: string, window: string | null): Promise<void>;
  moveTargets(): Promise<TabMoveTarget[]>;
  /**
   * 끄는 탭이 줄 밖의 `at` 에 있다. `name` 을 단 표지가 포인터를 따라간다. 거짓이면 제 줄 안으로 친다(`TabDragAt.near`). 뒤의 움직임이
   * 갈음했거나 실패하면 `undefined`.
   */
  dragMove(tab: string, name: string, at: TabDragAt): Promise<boolean | undefined>;
  /** 끌기를 거뒀거나 줄 안으로 돌아왔다. */
  dragEnd(): void;
  /** 줄 밖에 놓았다: 다른 창의 탭 줄 위면 그 차례에 들고, 아니면 그 자리의 새 창이 된다. 거짓이면 제 줄 안에 놓은 것이다. */
  drop(tab: string, at: TabDragAt): Promise<boolean>;
  /** 다른 창에서 끌어온 탭이 이 줄 위에 있다. 떠나면 `null`. 해제 함수를 돌려준다. */
  onDragOver(listener: (over: TabDragOver | null) => void): () => void;
  /** 이 줄의 탭마다의 가운데 x(이 웹뷰 기준) — `onDragOver` 의 차례를 정하는 자다. */
  dragSlots(centers: number[]): Promise<void>;
  /**
   * 이 탭을 닫으려 할 때(✕ · 창 닫기 · 앱 종료) `shouldClose` 를 묻는다. `false` 면 탭이 남고 남은 닫기도 멈춘다. 걸지 않은 탭은 묻지
   * 않고 닫힌다. 해제 함수를 돌려준다.
   */
  guardClose(shouldClose: (reason: TabCloseReason) => Promise<boolean>): () => void;
  /** 이 탭의 이름. */
  setTitle(title: string): Promise<void>;
  /** 이 탭의 표지. */
  setMarks(marks: TabMarks): Promise<void>;
  /** 이 페이지가 탭 줄까지 그렸다. 처음 고른 탭은 이때까지 앞 탭이 대신 보인다. */
  rendered(): Promise<void>;
  /** 이 탭이 화면에 보이는가. 다른 앱에 완전히 가려지거나 최소화한 창은 보이지 않는다. */
  setVisible(visible: boolean): Promise<void>;
  /** 메뉴로 시킨 명령의 실패(이 웹뷰가 부른 것은 거절로 온다). 해제 함수를 돌려준다. */
  onFailure(listener: (failed: TabCommandFailed) => void): () => void;
  /** 죽은 탭의 오류 페이지: 프로젝트를 다시 읽는다. */
  reload(): Promise<void>;
}

const warn = (what: string) => (e: unknown) => console.warn(`[tabs] ${what} failed`, e);

/** 이 웹뷰를 대상으로 보낸 것만 듣는다 — `@tauri-apps/api/event` 의 `listen` 은 다른 웹뷰의 것도 받는다. Tauri 밖(시험)이면 거절된다. */
async function listen<T>(event: string, listener: (payload: T) => void): Promise<() => void> {
  return getCurrentWebviewWindow().listen<T>(event, (e) => listener(e.payload));
}

/** [`listen`] 을 곧바로 풀 수 있는 꼴로. */
export function subscribe<T>(event: string, listener: (payload: T) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  listen<T>(event, listener)
    .then((off) => (disposed ? off() : (unlisten = off)))
    .catch(warn(`listening to ${event}`));
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/**
 * 지금 이 탭의 확인. 듣기와 `tabs_guard_close` 는 한 번 켜면 페이지가 사는 동안 끄지 않고 이 자리만 바꾼다 — effect 가 다시 돌며
 * 끄고 켜는 사이(둘 다 비동기다)에 온 닫기 요청이 묻지 않고 탭을 닫지 않게. 비었으면(확인할 화면이 없다) 닫아도 된다고 답한다.
 */
let guard: ((reason: TabCloseReason) => Promise<boolean>) | undefined;
let armed = false;

interface Check {
  /** 답할 요청. 도는 동안 또 온 요청은 새로 묻지 않고 이 확인의 답을 받는다. */
  request: number;
  reason: TabCloseReason;
}

/** 지금 도는 확인. */
let checking: Check | undefined;

/** 다시 온 요청에 받았다고 할 수 있는지 보는 간격. */
const TURN_POLL_MS = 100;

/** 사람의 차례이거나(질문이 떠 있다) 사람이 고른 일을 하는 중이다(저장 등). */
const isBusyForPerson = () =>
  allWindows().some((w) => w.document.querySelector(MODAL) !== null) || isCloseWorkRunning();

/**
 * 확인이 도는데 닫기가 또 왔다: 사람이 다시 요청했다. 질문이 떠 있거나 저장하는 중이면 받았다고 한다. 아직 아니면 그렇게 될 때 한다 — 질문이
 * 곧 그려질 수 있다. 끝내 그렇게 되지 않으면 확인이 Host 의 답 등에 걸려 있는 것이라, 받음이 없어 Rust 가 멈춘 탭으로 보고 네이티브로 묻는다.
 */
async function askedAgain(now: Check, request: number, reason: TabCloseReason) {
  now.request = request;
  now.reason = reason;
  while (checking === now && now.request === request) {
    if (isBusyForPerson()) {
      await invoke("tabs_ack_close", { request });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, TURN_POLL_MS));
  }
}

async function answerClose(request: number, reason: TabCloseReason) {
  if (checking) return askedAgain(checking, request, reason);
  const now = { request, reason };
  checking = now;
  // 답을 보내고 돌아오는 사이 Rust 가 그 답으로 닫기를 거두고 새로 물었을 수 있다 — 답한 것보다 새 요청이면 처음부터 한다.
  let done: number;
  do {
    done = await check(now).catch((e: unknown) => {
      warn("close answer")(e);
      return now.request;
    });
  } while (now.request !== done);
  checking = undefined;
}

/** 확인 하나를 끝까지 한다. 답한(또는 거둔 것으로 드러난) 요청의 번호를 돌려준다. */
async function check(now: Check): Promise<number> {
  // 받았다고 먼저 알린다 — 알리지 않으면 Rust 는 이 탭이 멈춘 것으로 본다. 그사이 거둔 요청이면 묻지 않는다. 거둔 뒤 새 요청이 와 있으면
  // 그것으로 처음부터 한다.
  for (;;) {
    const { request } = now;
    if (await invoke<boolean>("tabs_ack_close", { request })) break;
    if (now.request === request) return request;
  }
  let close = true;
  try {
    if (guard) close = await guard(now.reason);
  } catch (e) {
    // 확인이 던지면 닫지 않는다 — 미저장 편집을 잃는 쪽으로 기울지 않게.
    warn("close check")(e);
    close = false;
  }
  const { request } = now;
  await invoke("tabs_answer_close", { request, close });
  return request;
}

function armGuard() {
  if (armed) return;
  armed = true;
  listen<TabCloseRequested>(TAB_CLOSE_REQUESTED_EVENT, ({ request, reason }) => {
    void answerClose(request, reason).catch(warn("close answer"));
  })
    // 듣기를 건 뒤에 켠다 — 먼저 켜면 그사이의 요청이 답 없이 남는다.
    .then(() => invoke("tabs_guard_close"))
    .catch((e: unknown) => {
      armed = false;
      warn("close guard")(e);
    });
}

/** 아직 보내지 않은 보임 값. */
let nextVisible: { visible: boolean } | undefined;
/** 보내는 중인 것. */
let sendingVisible: Promise<void> | undefined;

/** 보임을 알린다. 명령은 저마다 따로 돌아 차례가 뒤바뀔 수 있으므로 하나씩 보내고, 기다리는 사이 바뀐 것은 마지막 값만 보낸다. */
function sendVisible(visible: boolean): Promise<void> {
  nextVisible = { visible };
  sendingVisible ??= (async () => {
    try {
      while (nextVisible) {
        const { visible } = nextVisible;
        nextVisible = undefined;
        await invoke("tabs_set_visible", { visible }).catch(warn("visibility"));
      }
    } finally {
      sendingVisible = undefined;
    }
  })();
  return sendingVisible;
}

/** 끌기의 명령을 하나씩 보낸다 — 저마다 따로 돌아 차례가 뒤바뀌면 끝난 뒤에 표지가 남는다. */
let dragging: Promise<unknown> = Promise.resolve();
/** 아직 보내지 않은 움직임. 보내기 전에 또 움직이면 갈음한다. */
let nextMove: object | undefined;

function sendMove(tab: string, name: string, at: TabDragAt): Promise<boolean | undefined> {
  const move = { tab, name, at };
  nextMove = move;
  const sent = dragging.then(async () => {
    if (nextMove !== move) return undefined;
    nextMove = undefined;
    try {
      return await invoke<boolean>("tabs_drag_move", move);
    } catch (e) {
      warn("drag")(e);
      return undefined;
    }
  });
  dragging = sent;
  return sent;
}

/** 끌기를 끝내는 명령. 아직 보내지 않은 움직임은 버린다. */
function finishDrag<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  nextMove = undefined;
  const done = dragging.then(() => invoke<T>(command, args));
  dragging = done.catch(() => {});
  return done;
}

export const tauriTabsNative: TabsNative = {
  self: () => getCurrentWebviewWindow().label,
  watch(listener) {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let last = -1;
    const deliver = (list: TabList) => {
      if (disposed || list.revision <= last) return;
      last = list.revision;
      listener(list);
    };
    listen<TabList>(TABS_CHANGED_EVENT, deliver)
      .then((off) => {
        if (disposed) return off();
        unlisten = off;
        return invoke<TabList>("tabs_list").then(deliver);
      })
      .catch(warn("tab list"));
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
  show: (tab) => invoke("tabs_show", { tab }),
  close: (tabs) => invoke("tabs_close", { tabs }),
  reorder: (tab, index) => invoke("tabs_reorder", { tab, index }),
  newTab: () => invoke("tabs_new"),
  newWindow: () => invoke("tabs_new_window"),
  overview: () => invoke("tabs_overview"),
  onOverview: (listener) => subscribe<unknown>(TABS_OVERVIEW_EVENT, () => listener()),
  openHere: (open) => invoke("tabs_open_here", { ...open }),
  move: (tab, window) => invoke("tabs_move", { tab, window }),
  moveTargets: () => invoke("tabs_move_targets"),
  dragMove: sendMove,
  dragEnd: () => void finishDrag("tabs_drag_end").catch(warn("drag end")),
  drop: (tab, at) => finishDrag("tabs_drop", { tab, at }),
  onDragOver: (listener) => subscribe<TabDragOver | null>(TAB_DRAG_OVER_EVENT, listener),
  dragSlots: (centers) => invoke("tabs_drag_slots", { centers }),
  guardClose(shouldClose) {
    guard = shouldClose;
    armGuard();
    return () => {
      if (guard === shouldClose) guard = undefined;
    };
  },
  setTitle: (title) => invoke("tabs_set_title", { title }),
  setMarks: (marks) => invoke("tabs_set_marks", { marks }),
  rendered: () => invoke("tabs_rendered"),
  setVisible: sendVisible,
  onFailure: (listener) => subscribe<TabCommandFailed>(TABS_FAILED_EVENT, listener),
  reload: () => invoke("tabs_reload"),
};

/** 이 창의 것. `App` 이 준다 — 시험은 `App` 의 `tabsNative` 로 갈아 끼운다. */
export const TabsNativeContext = createContext<TabsNative>(tauriTabsNative);
