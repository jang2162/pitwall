// Search Everywhere(⇧⇧, 10-ui 「기본 단축키 (IntelliJ 기준)」, 결정 M1-D18): 화면 상단의 검색 팝업 하나에 탭(전체 · 파일 · 심볼 · 실행 · DB · 액션 · 프로젝트 · 브랜치)을 둔다. 액션 찾기
// (⌘⇧A) · 파일로 이동(⌘⇧O) · 프로젝트 스위처(⌘⇧P)는 이 팝업을 그 탭으로 연 것이고, 최근 파일(⌘E)은 탭 없이 최근 파일만 보이는 모드다.
// 창에 cmdk 팝업이 하나뿐이라 둘이 서로 포커스를 뺏지 않는다(KeymapProvider 가 연다).
//
// - 액션 탭은 모든 창에 있다. 파일 · 최근 파일 · 프로젝트는 그 창이 `SearchSource` 로 등록한다(프로젝트 창, src/search-everywhere/
//   project-search.tsx). 브랜치는 프로젝트 창의 git 기능이(src/git/branch-search.tsx, M2-13), DB 객체는 DB 기능이 등록한다
//   (src/db/search/db-object-search.tsx, M3-20), 심볼은 프로젝트 창의 심볼 검색이(src/search-everywhere/symbol-tab.tsx, M4-16 — 심볼로
//   이동 ⌘⌥O), 실행은 실행 선택기가(src/run/run-search.tsx), 저장한 쿼리는 흐름 기능이(src/flow/query-search.tsx — DB 탭에 함께 나온다),
//   설정은 프로젝트 창이(src/settings/setting-search.tsx — 탭이 없고 전체 탭에만 나온다) 등록한다. 클래스로 이동(⌘O)은 탭이 따로 없는
//   `classes` 모드다 — 심볼 탭을 켠 채 타입 종류만 보인다. 액션밖에 없는 창(웰컴 · 설정)에서는 탭 줄을 두지 않는다 — 예전 액션 찾기와 같다.
// - 전체 탭에서 아무것도 치지 않았으면 최근 파일 · 최근 실행 · 프로젝트만 보인다.
// - **실행은 고르면 바로 돈다.** 그래서 파일이 늘 실행보다 위이고, 저절로 고르는 일(첫 줄 고르기)은 그 검색어의 파일이 다 온 뒤에만 실행을
//   고른다 — 이름이 같은 파일이 조금 늦게 와도 Enter 가 실행이 되지 않게. 아무것도 치지 않았으면 사람이 옮겨 가기 전에는 고르지 않는다.
// - 목록의 거르기 · 순서는 cmdk 가 아니라 결과를 그리는 쪽이 정한다(`shouldFilter={false}`) — 파일 결과는 Host 가 이미 걸러
//   점수순으로 준다. 액션은 액션 찾기와 같은 비교(ui/search-popup.tsx `searchFilter`, 한글 자모 단위)로 거른다.
// - cmdk 는 질의가 바뀐 순간에만 첫 줄을 고른다. 그때는 옛 결과가 보이므로, 늦게 온 결과(파일)를 그리면 결과 쪽이 `onResults` 로
//   알리고 팝업이 그 목록의 첫 줄을 고른다 — 그러지 않으면 순서가 바뀐 새 결과에서 옛 첫 줄이 고른 채로 남아 Enter 가 1위가
//   아닌 파일을 연다.
// - 전체 탭은 그룹마다 `ALL_TAB_LIMIT` 개까지 보이고, 더 있으면 그 탭으로 가는 「더 보기」 줄을 둔다. Tab · ⇧Tab 이 탭을 돈다.
// - 조합을 확정하는 Enter 는 cmdk 가 고르지 않고, 조합을 취소하는 Esc 는 팝업을 닫지 않는다(ui/ime.ts). Tab 도 조합 중이면 탭을
//   돌지 않는다.

import { Command } from "cmdk";
import type { LucideIcon } from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";

import { type AppStrings, useAppStrings } from "../i18n/app-strings";
import { useI18n } from "../i18n/i18n-provider";
import { useKeymap, useRegistryVersion } from "../keymap/keymap-provider";
import { isComposingKey } from "../ui/ime";
import { GROUP_HEADING_CLASS, SEARCH_ITEM_CLASS, searchFilter } from "../ui/search-popup";
import { Popup, POPUP_INPUT, useChosen } from "../ui/popup";

/** 팝업의 탭. `recentFiles` 는 탭 줄 없이 최근 파일만 보인다(⌘E). */
export type SearchMode =
  | "all"
  | "files"
  | "symbols"
  | "classes"
  | "actions"
  | "projects"
  | "branches"
  | "dbObjects"
  | "runs"
  | "recentFiles";

/** 창이 등록하는 결과 묶음. 액션은 팝업이 직접 그린다. */
export type SearchSourceId =
  | "files"
  | "symbols"
  | "classes"
  | "projects"
  | "branches"
  | "dbObjects"
  | "runs"
  | "queries"
  | "settings"
  | "recentFiles";

/** 실행 결과의 `value` 는 이것으로 시작한다. 저절로 고르지 않는 때가 있다(맨 위 주석). */
export const RUN_VALUE = "run:";

/** 탭 줄의 차례. */
export const SEARCH_TABS = [
  "all",
  "files",
  "symbols",
  "runs",
  "dbObjects",
  "actions",
  "projects",
  "branches",
] as const;

/** 전체 탭에서 그룹마다 보이는 수. */
export const ALL_TAB_LIMIT = 6;

export interface SearchResultsProps {
  /** 입력 칸의 글자 그대로. */
  readonly query: string;
  /** 전체 탭이면 그룹의 상한. 없으면 그 탭 하나가 목록 전체다. */
  readonly limit?: number;
  /** 전체 탭의 그룹 제목. */
  readonly heading?: string;
  /** 「더 보기」 를 누르면 그 탭으로 간다(전체 탭에서만, 갈 탭이 있을 때). */
  readonly onMore?: () => void;
  /** 항목을 골랐다: 팝업을 닫고, 닫히며 포커스가 이전 자리로 돌아간 뒤에 `then` 을 부른다. */
  choose(then: () => void): void;
  /** 질의보다 늦게 온 결과를 그렸다(그린 뒤 layout effect 에서). 팝업이 목록의 첫 줄을 고른다. */
  onResults(): void;
  /** 이 질의로 더 올 것이 없다(맞는 것이 없거나 실패한 것도). `onResults` 보다 먼저 부른다. 파일만 부른다. */
  onSettled?(): void;
}

export interface SearchSource {
  readonly id: SearchSourceId;
  readonly Results: ComponentType<SearchResultsProps>;
  /**
   * 이 모드로 열 때 처음 고른 상태로 둘 항목의 값(최근 파일이 바로 전 파일을 고른다). 없으면 cmdk 가 첫 항목을 고른다. 처음
   * 그릴 때 정해야 한다 — 그린 뒤에 바꾸면 cmdk 의 첫 항목 고르기가 덮는다.
   */
  readonly initialValue?: () => string | undefined;
  /** 팝업이 열릴 때(어느 탭으로든). 지난번에 받은 결과를 버리는 데 쓴다 — 그사이 파일이 바뀌었을 수 있다. */
  readonly onOpen?: () => void;
}

/** 등록된 결과 묶음으로 열 수 있는 모드. 없는 탭으로 열면 전체 탭이다. */
export function availableMode(mode: SearchMode, sources: readonly SearchSource[]): SearchMode {
  if (mode === "all" || mode === "actions") return mode;
  return sources.some((s) => s.id === mode) ? mode : "all";
}

/** 탭 줄에 보일 탭. 액션 말고 탭이 없으면 빈 목록(탭 줄을 두지 않는다). */
export function visibleTabs(sources: readonly SearchSource[]): SearchMode[] {
  const tabs = SEARCH_TABS.filter(
    (t) => t === "all" || t === "actions" || sources.some((s) => s.id === t),
  );
  return tabs.length > 2 ? tabs : [];
}

export function SearchEverywhere({
  mode,
  onModeChange,
  sources,
}: {
  /** 열린 모드. `undefined` 면 닫혔다. */
  mode: SearchMode | undefined;
  onModeChange(mode: SearchMode | undefined): void;
  sources: readonly SearchSource[];
}) {
  const T = useAppStrings();
  const { choose, onAfterClose } = useChosen();
  if (mode === undefined) return null;
  return (
    <Popup
      width="lg"
      label={modeLabel(T, mode, visibleTabs(sources))}
      onClose={() => onModeChange(undefined)}
      onAfterClose={onAfterClose}
    >
      <SearchContent onChoose={choose} mode={mode} onModeChange={onModeChange} sources={sources} />
    </Popup>
  );
}

function modeLabel(T: AppStrings, mode: SearchMode, tabs: readonly SearchMode[]): string {
  if (mode === "recentFiles") return T.search.recentFiles;
  if (mode === "classes") return T.search.classes;
  if (mode === "actions" || tabs.length === 0) return T.findAction.label;
  return T.search.label;
}

/** 탭 줄에서 켜 둘 탭: 클래스로 이동은 심볼 탭이다. */
function tabOf(mode: SearchMode): SearchMode {
  return mode === "classes" ? "symbols" : mode;
}

function placeholder(T: AppStrings, mode: SearchMode, tabs: readonly SearchMode[]): string {
  if (mode === "actions" || tabs.length === 0) return T.findAction.placeholder;
  return T.search.placeholder[mode];
}

function SearchContent({
  mode,
  onModeChange,
  sources,
  onChoose,
}: {
  mode: SearchMode;
  /** 팝업이 사라진 뒤에 할 일을 맡긴다. */
  onChoose(then: () => void): void;
  onModeChange(mode: SearchMode | undefined): void;
  sources: readonly SearchSource[];
}) {
  const T = useAppStrings();
  const [query, setQuery] = useState("");
  // 고른 항목. 늦게 온 결과에서 첫 줄을 고르려고 cmdk 밖에 둔다(`selectFirst`). 고르기가 바뀌어도 결과는 다시 그리지 않는다(`results`).
  const [selected, setSelected] = useState(
    () =>
      (mode === "all" || mode === "actions"
        ? undefined
        : sources.find((s) => s.id === mode)?.initialValue?.()) ?? "",
  );
  const body = useRef<HTMLDivElement>(null);
  // 사람이 키나 포인터로 줄을 옮겼다. 검색어가 바뀌면 다시 저절로 고른다.
  const moved = useRef(false);
  const pointer = useRef<string>(undefined);
  // 파일이 다 온 검색어.
  const settled = useRef<string>(undefined);
  const skipped = useRef(0);
  // 아래의 콜백은 바뀌지 않는다 — 결과 묶음은 `onResults` 가 바뀌면 결과가 온 줄 안다.
  const now = useRef({ query, waits: false });
  now.current = { query, waits: mode === "all" && sources.some((s) => s.id === "files") };
  const select = useCallback((value: string) => {
    const { query, waits } = now.current;
    const ready = query.trim() !== "" && (!waits || settled.current === query);
    if (!value.startsWith(RUN_VALUE) || moved.current || ready) return setSelected(value);
    // 아무 줄도 고르지 않는다. cmdk 는 준 값이 바뀌어야 제가 고른 줄을 놓으므로 매번 다른 값이다.
    setSelected(`none:${++skipped.current}`);
  }, []);
  const selectFirst = useCallback(() => {
    const rows = [...(body.current?.querySelectorAll("[cmdk-item]") ?? [])];
    if (moved.current && rows.some((r) => r.getAttribute("aria-selected") === "true")) return;
    moved.current = false;
    const first = rows.find((r) => r.getAttribute("aria-disabled") !== "true");
    select(first?.getAttribute("data-value") ?? "");
  }, [select]);
  const onSettled = useCallback(() => void (settled.current = now.current.query), []);
  const tabs = useMemo(() => visibleTabs(sources), [sources]);
  const label = modeLabel(T, mode, tabs);
  const opened = useRef(false);
  if (!opened.current) {
    // 결과를 그리기 전에 버려야 한다 — effect 에서 하면 첫 그림이 지난 결과를 쓴다.
    opened.current = true;
    for (const s of sources) s.onOpen?.();
  }
  const choose = useCallback(
    (then: () => void) => {
      onChoose(then);
      onModeChange(undefined);
    },
    [onChoose, onModeChange],
  );

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "Tab" || tabs.length === 0 || isComposingKey(e.nativeEvent)) return;
    e.preventDefault();
    const at = tabs.indexOf(tabOf(mode));
    onModeChange(tabs[(at + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]);
  };

  const onKeyDownCapture = (e: ReactKeyboardEvent) => {
    if (/^(Arrow(Up|Down)|Home|End)$/.test(e.key) || (e.ctrlKey && /^[njpk]$/.test(e.key)))
      moved.current = true;
  };
  // 목록이 바뀌면 브라우저는 가만히 있는 포인터에도 이동을 보낸다. 자리가 그대로면 그 아래의 줄을 고르지 않는다.
  const onPointerMoveCapture = (e: ReactPointerEvent) => {
    const at = `${e.screenX},${e.screenY}`;
    if (pointer.current === undefined || pointer.current === at) e.stopPropagation();
    else moved.current = true;
    pointer.current = at;
  };

  // 같은 요소를 돌려주면 React 가 결과를 다시 그리지 않는다 — 화살표로 고르기만 바뀔 때.
  const results = useMemo(() => {
    const common = { query, choose, onResults: selectFirst, onSettled };
    const source = (id: SearchSourceId) => sources.find((s) => s.id === id);
    if (mode === "all" && tabs.length > 0) {
      /** `more` 는 「더 보기」 가 가는 탭이다. 탭이 없는 묶음은 `undefined` 다. */
      const group = (
        id: SearchSourceId,
        heading: string,
        more: SearchMode | undefined = id === "queries" || id === "settings" ? undefined : id,
      ) => {
        const s = source(id);
        return (
          s && (
            <s.Results
              key={id}
              {...common}
              limit={ALL_TAB_LIMIT}
              heading={heading}
              onMore={more && (() => onModeChange(more))}
            />
          )
        );
      };
      if (query.trim() === "")
        return (
          <>
            {group("files", T.search.recentFiles)}
            {group("runs", T.search.recentRuns)}
            {group("projects", T.search.tabs.projects)}
          </>
        );
      return (
        <>
          {group("files", T.search.tabs.files)}
          {group("symbols", T.search.tabs.symbols)}
          {group("runs", T.search.tabs.runs)}
          {group("queries", T.search.queries, "dbObjects")}
          {group("dbObjects", T.search.dbObjects)}
          {group("settings", T.search.settings, undefined)}
          <ActionResults
            {...common}
            limit={ALL_TAB_LIMIT}
            heading={T.search.tabs.actions}
            onMore={() => onModeChange("actions")}
          />
          {group("projects", T.search.tabs.projects)}
          {group("branches", T.search.tabs.branches)}
        </>
      );
    }
    if (mode === "all" || mode === "actions") return <ActionResults {...common} />;
    const s = source(mode);
    if (mode !== "dbObjects") return s && <s.Results {...common} />;
    // DB 탭에는 저장한 쿼리도 있다.
    const queries = source("queries");
    return (
      <>
        {queries && <queries.Results {...common} heading={T.search.queries} />}
        {s && <s.Results {...common} heading={queries && T.search.dbObjects} />}
      </>
    );
  }, [T, choose, mode, onModeChange, onSettled, query, selectFirst, sources, tabs]);

  return (
    <div
      ref={body}
      data-search-everywhere={mode}
      onKeyDown={onKeyDown}
      onKeyDownCapture={onKeyDownCapture}
      onPointerMoveCapture={onPointerMoveCapture}
    >
      <Command label={label} shouldFilter={false} loop value={selected} onValueChange={select}>
        {mode === "recentFiles" && (
          <div className="truncate border-b border-ui-border px-3 py-1 text-center text-ui-sm text-ui-muted-foreground">
            {label}
          </div>
        )}
        {tabs.length > 0 && mode !== "recentFiles" && (
          <div role="tablist" className="flex gap-1 border-b border-ui-border px-2 pt-1">
            {tabs.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={tab === tabOf(mode)}
                tabIndex={-1}
                // 입력 칸의 포커스를 뺏지 않는다.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onModeChange(tab)}
                className="rounded-t-sm px-2 py-0.5 text-ui-sm text-ui-muted-foreground aria-selected:bg-ui-active aria-selected:text-ui-foreground"
              >
                {T.search.tabs[tab as (typeof SEARCH_TABS)[number]]}
              </button>
            ))}
          </div>
        )}
        <Command.Input
          autoFocus
          value={query}
          onValueChange={(text) => {
            moved.current = false;
            setQuery(text);
          }}
          placeholder={placeholder(T, mode, tabs)}
          className={POPUP_INPUT}
        />
        <Command.List className="max-h-[360px] overflow-y-auto py-1">
          <Command.Empty className="px-3 py-2 text-ui-muted-foreground">
            {mode === "actions" || tabs.length === 0 ? T.findAction.empty : T.search.empty}
          </Command.Empty>
          {results}
        </Command.List>
      </Command>
    </div>
  );
}

/** 전체 탭의 「더 보기」 줄. */
export function MoreItem({ id, onMore }: { id: string; onMore(): void }) {
  const T = useAppStrings().search;
  return (
    <Command.Item value={`more:${id}`} onSelect={onMore} className={SEARCH_ITEM_CLASS}>
      <span className="text-ui-muted-foreground">{T.more}</span>
    </Command.Item>
  );
}

/** 아이콘 · 이름 · 흐린 설명 · 오른쪽 끝의 글로 된 결과 한 줄. */
export function SearchLine({
  value,
  icon: Icon,
  name,
  detail,
  end,
  onSelect,
}: {
  value: string;
  icon: LucideIcon;
  name: string;
  detail?: string;
  end?: string;
  onSelect(): void;
}) {
  return (
    <Command.Item value={value} onSelect={onSelect} className={SEARCH_ITEM_CLASS}>
      <Icon size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="max-w-full flex-none truncate">{name}</span>
        {detail && (
          <span className="min-w-0 truncate text-ui-sm text-ui-muted-foreground">{detail}</span>
        )}
      </span>
      {end && <span className="flex-none text-ui-sm text-ui-muted-foreground">{end}</span>}
    </Command.Item>
  );
}

/** 결과 묶음. 제목이 없으면(그 탭 하나) 줄만. 줄이 없으면 아무것도 그리지 않는다. */
export function SearchGroup({
  heading,
  more,
  children,
}: {
  heading: string | undefined;
  more?: ReactNode;
  children: readonly ReactNode[];
}) {
  if (children.length === 0) return null;
  if (heading === undefined) return <>{children}</>;
  return (
    <Command.Group heading={heading} className={GROUP_HEADING_CLASS}>
      {children}
      {more}
    </Command.Group>
  );
}

/** 액션 탭: 이 창에서 지금 실행할 수 있는 액션(액션 찾기 자신은 뺀다). */
function ActionResults({ query, limit, heading, onMore, choose }: SearchResultsProps) {
  const { registry, shortcuts, runnable } = useKeymap();
  const T = useAppStrings().findAction;
  const { locales } = useI18n();
  useRegistryVersion(registry);
  const scored = registry
    .list()
    .filter((a) => runnable(a.id) && a.id !== "action.find" && a.id !== "search.everywhere")
    .map((action) => ({
      action,
      score: searchFilter(action.id, query, [action.label, ...(action.keywords ?? [])]),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.action.label.localeCompare(b.action.label, locales[0]));
  const shown = limit === undefined ? scored : scored.slice(0, limit);
  if (shown.length === 0) return null;
  const items = shown.map(({ action }) => {
    const keys = shortcuts(action.id);
    return (
      <Command.Item
        key={action.id}
        value={`action:${action.id}`}
        onSelect={() => choose(() => registry.run(action.id))}
        className={SEARCH_ITEM_CLASS}
      >
        <span className="flex-1 truncate">{action.label}</span>
        {keys.map((k) => (
          <kbd
            key={k.text}
            title={k.reserved ? T.reserved(T.reservedKeys[k.reserved]) : undefined}
            className={`font-sans text-ui-xs text-ui-muted-foreground ${k.reserved ? "line-through" : ""}`}
          >
            {k.text}
          </kbd>
        ))}
      </Command.Item>
    );
  });
  if (heading === undefined) return <>{items}</>;
  return (
    <Command.Group heading={heading} className={GROUP_HEADING_CLASS}>
      {items}
      {onMore && scored.length > shown.length && <MoreItem id="actions" onMore={onMore} />}
    </Command.Group>
  );
}
