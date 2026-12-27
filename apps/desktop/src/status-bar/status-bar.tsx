// 프로젝트 창의 상태바(docs/design/10-ui.md 「S4. 프로젝트 창 (메인)」 의 「상태바」 행): 왼쪽 · 오른쪽 두 줄의 항목 슬롯. 상태바는 항목을 모를 뿐
// 자리와 순서만 정한다 — 항목은 그 기능의 코드가 등록한다.
//
// 항목을 더하는 법:
//   1. 항목 컴포넌트를 모듈 수준 함수로 만든다. props 는 없다 — 보일 값은 그 컴포넌트가 hook 으로 직접 읽는다(RPC 쿼리,
//      기능의 store). 그릴 것이 없으면 `null` 을 돌려준다 — 그때는 자리도 차지하지 않는다.
//   2. 자리는 아래 `STATUS_SLOTS` 에 한 줄로 정한다(쪽 · 순서). 한곳에 모아 두어 항목끼리의 순서를 한눈에 본다.
//   3. 프로젝트 창 안(`StatusBarProvider` 아래)에서 `useStatusBarItem` 을 부른다. 부른 컴포넌트가 마운트돼 있는 동안 보인다.
//      id 는 한 곳에서만 등록한다 — 같은 id 를 두 곳에서 등록하면 나중 것이 앞의 것을 지우고, 나중 것이 빠질 때 앞의 것도
//      되살아나지 않는다. 개발 빌드는 그때 경고를 남긴다.
//
//      function TrustStatus() { ... return trusted ? null : <span>…</span>; }
//      useStatusBarItem({ id: "trust", ...STATUS_SLOTS.trust, component: TrustStatus });
//
// 항목 컴포넌트는 상태바 자리에서 그려지므로 창의 context(Host 연결 · 키맵 · 언어 · 테마)를 쓸 수 있다. 다른 툴 윈도우를
// 여는 등 창의 동작은 키맵 액션으로 부른다(`useKeymap().registry.run(id)`) — 항목이 도킹 api 를 따로 받지 않는다.

import {
  type ComponentType,
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useState,
} from "react";
import { createStore, type StoreApi, useStore } from "zustand";

export type StatusBarSide = "left" | "right";

export interface StatusBarSlot {
  side: StatusBarSide;
  /** 같은 쪽 안의 순서. 작은 것이 왼쪽이다. 같으면 등록한 순서. */
  order: number;
}

/**
 * 항목 자리. 10-ui 「S4. 프로젝트 창 (메인)」 의 상태바 그림 순서를 따른다 — 왼쪽은 프로젝트 · 연결 상태, 오른쪽은 작업 · 에디터 정보. 상태만 둔다 — 설정
 * (테마 · 외관 — 설정 창과 `theme.*` 액션)과 툴바 몫(외부 도구로 열기)은 두지 않는다(19-v1-plan V1-40).
 * 값 사이를 띄워 두어 새 항목이 기존 값을 바꾸지 않고 끼어든다. 아직 없는 항목의 자리도 미리 둔다(M1 계획의 행).
 */
export const STATUS_SLOTS = {
  /** 브랜치 · ahead/behind · 진행 중 작업(M2-13, src/git/branch-status.tsx). 왼쪽 맨 앞. */
  branch: { side: "left", order: 0 },
  /** 단일 파일 창의 「단일 파일」 · 「프로젝트로 열기」(M1-24). 그 창에는 Host 항목이 없다. */
  fileWindow: { side: "left", order: 50 },
  /** 「원격 연결」 `🖧 local` — 활성 체크아웃이 붙은 Host(이 머신이면 `local`, 다른 머신이면 그 머신 표지 — 상태바의 머신 표지를 겸한다,
   * V1-D6), id · 버전은 툴팁(V1-40, layout/project-window.tsx). */
  host: { side: "left", order: 100 },
  /** 이 프로젝트에 붙은 MCP 세션 수 「MCP 2」 — 0 이면 없다(M5-10, src/mcp/mcp-status.tsx). 10-ui 「S4. 프로젝트 창 (메인)」 그림의 Host 다음. */
  mcp: { side: "left", order: 150 },
  /** 모든 프로젝트에서 승인을 기다리는 요청 수 「승인 대기 2」 — 0 이면 없다. 누르면 현황(23-overview-plan, src/mcp/waiting.tsx). */
  waiting: { side: "left", order: 160 },
  /** 프로젝트 신뢰 · 「런타임 환경 미적용」(M1-05). */
  trust: { side: "left", order: 200 },
  /** 파일 감시가 OS 한도를 넘어 폴링으로 봄(M1-06). */
  fileWatch: { side: "left", order: 250 },
  /** 런타임 제공자 상태 · 경고(M1-16). */
  runtime: { side: "left", order: 300 },
  /** 지금 탭의 DB 세션 — 연결 표지 · 커밋 방식 · 트랜잭션 시간 · `failed`(M3-19, src/db/safety/db-status.tsx). */
  db: { side: "left", order: 400 },
  /** 진단 수 `⚠ n ⛔ n` — 누르면 문제 툴 윈도우(M4-06, src/lsp/problems.tsx). */
  problems: { side: "right", order: 50 },
  /** 활성 탭 문서의 언어 서버 이름 · 상태(M4-17, src/lsp/lsp-status.tsx). 10-ui 「S4. 프로젝트 창 (메인)」 그림의 「Kotlin LSP ✓」 — 문제 수 다음, 작업 앞. */
  lsp: { side: "right", order: 75 },
  /** 이 프로젝트에서 도는 실행 수 「▶ 실행 2」 — 0 이면 없다. 누르면 「실행」 툴 윈도우(17-m6-plan M6-06 ⑦, src/run/run-feature.tsx).
   * 포트(M6-08)는 이 항목 안에 그린다(src/run/run-ports.tsx). 백그라운드 작업 앞. */
  run: { side: "right", order: 90 },
  /** 창에서 걷힌 다른 머신의 디버그 세션 「<머신> 에 디버그 세션 n」 · [끝내기](18-m7-plan M7-28, src/debug/elsewhere-sessions.tsx). */
  debugElsewhere: { side: "right", order: 91 },
  /** 포트 포워딩 수 「포워딩 2」 — 0 이면 없다. 누르면 목록 · [끄기](18-m7-plan M7-22 ⑤, src/run/forward-list.tsx). */
  forwards: { side: "right", order: 92 },
  /** 커밋 보내기 · 가져오기의 진행(18-m7-plan M7-17, src/git/send/send-feature.tsx). 백그라운드 작업 앞. */
  gitSend: { side: "right", order: 95 },
  /** 백그라운드 작업(F11-5). */
  tasks: { side: "right", order: 100 },
  /** 커서 줄:열 · 선택 길이(M1-18). */
  cursor: { side: "right", order: 200 },
  /** 줄바꿈(M1-18). */
  lineEnding: { side: "right", order: 300 },
  /** 인코딩(M1-18). */
  encoding: { side: "right", order: 400 },
  /** 언어(M1-18). */
  language: { side: "right", order: 500 },
} as const satisfies Record<string, StatusBarSlot>;

export interface StatusBarItem extends StatusBarSlot {
  /** 같은 id 를 다시 등록하면 앞의 것을 바꾼다. 화면의 `data-status-item` 이 된다. */
  id: string;
  /** 모듈 수준 함수로 넘긴다. 렌더마다 새 함수를 주면 렌더마다 다시 등록되고 항목의 상태가 사라진다. */
  component: ComponentType;
}

interface StatusBarState {
  items: readonly StatusBarItem[];
  /** 항목을 더한다. 돌려준 함수로 뺀다 — 그사이 같은 id 로 바뀐 항목은 빼지 않는다. */
  register(item: StatusBarItem): () => void;
}

export type StatusBarStore = StoreApi<StatusBarState>;

export function createStatusBarStore(): StatusBarStore {
  return createStore<StatusBarState>()((set, get) => ({
    items: [],
    register(item) {
      if (import.meta.env.DEV && get().items.some((i) => i.id === item.id))
        console.warn(
          `[status-bar] item "${item.id}" registered twice — register an id in one place`,
        );
      set((s) => ({ items: [...s.items.filter((i) => i.id !== item.id), item] }));
      return () => set((s) => ({ items: s.items.filter((i) => i !== item) }));
    },
  }));
}

const StatusBarContext = createContext<StatusBarStore | undefined>(undefined);

function useStatusBarStore(): StatusBarStore {
  const store = useContext(StatusBarContext);
  if (!store) throw new Error("StatusBarProvider 밖에서 상태바를 썼다");
  return store;
}

/** 창 하나의 상태바 항목 표. 항목을 등록하는 컴포넌트와 `StatusBar` 를 모두 감싼다. */
export function StatusBarProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createStatusBarStore);
  return <StatusBarContext value={store}>{children}</StatusBarContext>;
}

/** 이 컴포넌트가 마운트돼 있는 동안 상태바에 항목을 둔다. 사용법은 머리 주석. */
export function useStatusBarItem({ id, side, order, component }: StatusBarItem) {
  const store = useStatusBarStore();
  useEffect(
    () => store.getState().register({ id, side, order, component }),
    [store, id, side, order, component],
  );
}

/** 한 쪽의 항목. 순서가 같으면 등록한 순서다(`Array.prototype.sort` 는 안정 정렬이다). */
export function itemsOn(items: readonly StatusBarItem[], side: StatusBarSide): StatusBarItem[] {
  return items.filter((i) => i.side === side).sort((a, b) => a.order - b.order);
}

function Items({ items }: { items: readonly StatusBarItem[] }) {
  return items.map(({ id, component: Item }) => (
    <div key={id} data-status-item={id} className="flex items-center empty:hidden">
      <Item />
    </div>
  ));
}

const BAR =
  "flex h-[var(--app-size-status-bar)] items-center gap-3 border-t-(length:--app-window-line-width) border-[var(--app-window-line)] bg-ui-statusbar px-2 text-ui-sm text-ui-statusbar-foreground";

/** 새 창의 상태바에 두는 항목: 파일에 딸린 것과 브랜치. 작업 · 연결 상태는 프로젝트 창에만 있다. */
const IN_TAB_WINDOW: ReadonlySet<string> = new Set([
  "branch",
  "cursor",
  "lineEnding",
  "encoding",
  "language",
] satisfies (keyof typeof STATUS_SLOTS)[]);

/** 에디터 탭의 새 창의 상태바. 창의 아래에 붙고, 좁으면 브랜치 이름, 커서 자리의 차례로 줄어든다. */
export function TabWindowStatusBar({ label, ref }: { label: string; ref?: Ref<HTMLElement> }) {
  const items = useStore(useStatusBarStore(), (s) => s.items).filter((i) =>
    IN_TAB_WINDOW.has(i.id),
  );
  return (
    <footer
      ref={ref}
      aria-label={label}
      className={`fixed inset-x-0 bottom-0 overflow-hidden whitespace-nowrap [&_[data-status-item=cursor]]:min-w-0 [&_[data-status-item=cursor]>*]:max-w-full [&_[data-status-item=cursor]>*]:truncate ${BAR}`}
    >
      <div className="flex min-w-0 flex-1 items-center overflow-hidden *:min-w-0">
        <Items items={itemsOn(items, "left")} />
      </div>
      <Items items={itemsOn(items, "right")} />
    </footer>
  );
}

export function StatusBar({ label }: { label: string }) {
  const items = useStore(useStatusBarStore(), (s) => s.items);
  return (
    <footer aria-label={label} className={`flex-none ${BAR}`}>
      <Items items={itemsOn(items, "left")} />
      <span className="flex-1" />
      <Items items={itemsOn(items, "right")} />
    </footer>
  );
}
