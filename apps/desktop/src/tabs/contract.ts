// 탭 계층(Rust)과의 계약의 타입. 명령 · 이벤트의 표와 뜻은 src-tauri/src/tabs/contract.rs 머리 주석이 정본이다. 두 쪽의 꼴은
// contract.fixture.json 으로 맞춘다(contract.test.ts 와 그 Rust 파일의 시험이 함께 읽는다).

/** 이 창의 탭 목록이 바뀌었다(payload `TabList`). */
export const TABS_CHANGED_EVENT = "tabs://changed";
/** 이 탭을 닫아도 되는가(payload `TabCloseRequested`). */
export const TAB_CLOSE_REQUESTED_EVENT = "tabs://close-requested";
/** 메뉴로 시킨 탭 명령이 실패했다(payload `TabCommandFailed`). */
export const TABS_FAILED_EVENT = "tabs://failed";
/** 다른 창에서 끌어온 탭이 이 탭 줄 위에 있다(payload `TabDragOver`, 떠났으면 `null`). */
export const TAB_DRAG_OVER_EVENT = "tabs://drag-over";
/** 이 새 탭 화면의 현황을 보여라(payload 없음). */
export const TABS_OVERVIEW_EVENT = "tabs://overview";
/** 이 웹뷰가 든 창의 테마가 바뀌었다(payload `"light"` · `"dark"`). */
export const WINDOW_THEME_CHANGED_EVENT = "window://theme-changed";
/** 이 웹뷰가 든 창이 전체 화면에 들어갔거나 나오기 시작했다. payload 는 전체 화면인가(`boolean`). */
export const WINDOW_FULL_SCREEN_CHANGED_EVENT = "window://full-screen-changed";
/** 에디터 탭의 새 창을 사람이 닫는다(payload 는 그 창의 label). */
export const TAB_WINDOW_CLOSING_EVENT = "tab-window://closing";

export type TabKind = "project" | "newTab";

/** 탭이 스스로 알리는 표지. */
export interface TabMarks {
  unsaved: boolean;
  /** 답을 기다리는 MCP 승인 요청 수. */
  approvals: number;
  /** 활성 체크아웃이 다른 머신이면 그 머신의 이름. */
  machine: string | null;
}

export interface Tab {
  /** 탭 id — 그 탭의 웹뷰 label. */
  id: string;
  kind: TabKind;
  /** 프로젝트 이름. 새 탭 화면은 `null` — 「새 탭」 은 UI 언어로 여기(웹뷰)서 쓴다. */
  title: string | null;
  /** 이 머신 체크아웃의 루트. 없으면 `null`. */
  root: string | null;
  /** 웹뷰가 떠 있다. 되살린 탭은 처음 고를 때 뜬다. */
  loaded: boolean;
  /** 웹뷰의 프로세스가 죽었고 아직 다시 읽지 않았다. */
  dead: boolean;
  marks: TabMarks;
}

export interface TabList {
  /** 바뀔 때마다 커진다. */
  revision: number;
  /** OS 창의 label. */
  window: string;
  /** 보이는 탭의 id. */
  active: string;
  /** 앱이 한 번만 물을 것(원격 호스트의 ssh 암호)을 묻는 창이다: 앞에 있는 탭 창, 없으면 보이는 창 가운데 마지막으로 앞에 있던 것. */
  front: boolean;
  tabs: Tab[];
}

export type TabCloseReason = "tab" | "window" | "quit";

export interface TabCloseRequested {
  request: number;
  reason: TabCloseReason;
}

export interface TabCommandFailed {
  command: "move";
  error: string;
}

/** 줄 밖으로 끄는 탭의 자리. 이 웹뷰 기준(px)이고 웹뷰 밖이면 음수이거나 크기를 넘는다. */
export interface TabDragAt {
  x: number;
  y: number;
  /** 새 창에서 포인터가 놓일 자리(그 창 기준) — 첫 탭의 잡은 곳. */
  grabX: number;
  grabY: number;
  /** 웹뷰 바로 밖의 여유 안이다: 다른 창의 탭 줄 위가 아니면 제 줄 안으로 친다. */
  near: boolean;
}

export interface TabDragOver {
  /** 놓으면 들어갈 차례. 탭들의 자리(`TabsNative.dragSlots`)를 알리기 전에는 `null`. */
  index: number | null;
}

export interface TabMoveTarget {
  window: string;
  /** 그 창의 보이는 탭 이름. 새 탭 화면이면 `null`. */
  title: string | null;
  /** 이름이 같은 창이 또 있으면 가를 글(부모 폴더 이름이나 차례). */
  tail: string | null;
}

export interface TabOpenHere {
  projectId: string;
  worktree?: string;
  file?: string;
  line?: number;
  col?: number;
}
