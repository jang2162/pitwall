// 구조 툴 윈도우(15-m4-plan M4-10, 10-ui 「S4. 프로젝트 창 (메인)」 의 「구조(아웃라인)」): 활성 탭의 심볼 트리(종류 표지 · 이름 · 세부). 트리는 창의
// 아웃라인(outline-service.ts)을 그대로 보이고, 줄은 가상화한다(TanStack Virtual — 1만 심볼에서도 보이는 줄만 그린다).
//
// - 머리 줄: 출처(LSP · 서버 / 인덱스)를 흐리게, 커서 따라가기 · 이름 순 정렬 토글(`aria-pressed`). 토글은 창이 살아 있는 동안만
//   기억한다(프로젝트 상태에 남기지 않는다).
// - 커서 따라가기: 켜져 있으면 탭의 커서를 담은 가장 안쪽 심볼을 고르고 그 조상을 펼쳐 보이게 스크롤한다. 고르기만 하고 포커스는
//   옮기지 않는다.
// - 고르기: 클릭 · `Enter` 는 그 심볼의 이름 자리로 위치로 가기(`navigateTo` — 기록에 넣는다, M4-09). 키: `↑` `↓` 이동, `→` 펼침 ·
//   첫 자식, `←` 접음 · 부모, `Home` · `End`.
// - 이름 · 세부는 서버가 준 글이다 — React 의 글자 노드로만 그린다(HTML 로 해석하지 않는다). 종류는 글자 표지(색만이 아니다)와
//   줄의 접근성 이름(「이름, 종류」)으로 보인다.

import { useVirtualizer } from "@tanstack/react-virtual";
import type { DockviewApi, IDockviewPanelProps } from "dockview-react";
import { ArrowDownAZ, Crosshair } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";

import { useEditorWorkspace } from "../editor/editor-workspace";
import { usePanelVisible } from "../notifications/notifications";
import { NOTHING, type Picked } from "../ui/tree/selection";
import { TreeArrow, treePadding, treeRowClass } from "../ui/tree/tree-row";
import { type TreeItem, useTree } from "../ui/tree/use-tree";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../ui/focus-ring";
import {
  ancestors,
  innermostAt,
  type Outline,
  type OutlineSort,
  type OutlineSymbol,
  symbolKeys,
  visibleRows,
} from "./outline";
import { outlineService, type OutlineService } from "./outline-service";
import { goToSymbol, SourceLabel, SymbolLabel } from "./symbol-row";
import { emptyText, useStructureStrings } from "./strings";
import { Button } from "../ui/button";

export const ROW_HEIGHT = 22;

/** 창이 살아 있는 동안의 토글(툴 윈도우를 닫았다 열어도 남는다). */
const toggles = createStore<{ follow: boolean; sort: OutlineSort }>(() => ({
  follow: true,
  sort: "position",
}));

/** 아웃라인을 본다. `active` 가 거짓이면(툴 윈도우가 숨겨짐) 읽지 않는다. */
export function useOutline(service: OutlineService, active = true, api?: DockviewApi) {
  useEffect(() => (active ? service.retain(api) : undefined), [service, active, api]);
  return useSyncExternalStore(service.store.subscribe, service.store.getState);
}

export function StructureToolWindow(props: IDockviewPanelProps) {
  const { containerApi } = props;
  const T = useStructureStrings();
  const workspace = useEditorWorkspace();
  const service = outlineService(workspace);
  // 숨긴 툴 윈도우도 도킹 영역에 마운트돼 있다(레이아웃 복원 · 칸 접기) — 보이는 동안만 읽는다.
  const state = useOutline(service, usePanelVisible(props.api), containerApi);
  const follow = useStore(toggles, (s) => s.follow);
  const sort = useStore(toggles, (s) => s.sort);
  const outline = state.status === "ready" ? state.outline : undefined;
  return (
    <div className="flex h-full flex-col bg-ui-panel text-ui-foreground">
      <div className="flex h-[26px] flex-none items-center gap-1 border-b border-ui-border px-2 text-ui-sm">
        <span className="min-w-0 flex-1 truncate">
          {outline && <SourceLabel outline={outline} strings={T} />}
        </span>
        <ToggleButton
          pressed={follow}
          label={T.followCursor}
          onClick={() => toggles.setState({ follow: !follow })}
        >
          <Crosshair size={13} aria-hidden />
        </ToggleButton>
        <ToggleButton
          pressed={sort === "name"}
          label={T.sortByName}
          onClick={() => toggles.setState({ sort: sort === "name" ? "position" : "name" })}
        >
          <ArrowDownAZ size={13} aria-hidden />
        </ToggleButton>
      </div>
      {outline && outline.symbols.length > 0 ? (
        <StructureTree
          key={`${state.panelId}:${state.path}`}
          outline={outline}
          cursor={state.cursor}
          follow={follow}
          sort={sort}
          onGo={(symbol) => void goToSymbol(workspace, state, symbol)}
        />
      ) : (
        <p className="p-2 text-ui-sm text-ui-muted-foreground" data-structure-empty="">
          {emptyText(T, state.status)}
        </p>
      )}
      {outline && state.serverFailed && (
        <p
          className="flex-none border-t border-ui-border px-2 py-1 text-ui-sm text-ui-muted-foreground"
          data-structure-notice=""
        >
          {T.serverFailed}
        </p>
      )}
      {outline?.truncated && (
        <p className="flex-none border-t border-ui-border px-2 py-1 text-ui-sm text-ui-muted-foreground">
          {T.truncated}
        </p>
      )}
    </div>
  );
}

function ToggleButton({
  pressed,
  label,
  onClick,
  children,
}: {
  pressed: boolean;
  label: string;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      muted
      aria-pressed={pressed}
      aria-label={label}
      onClick={onClick}
      className="flex-none"
    >
      {children}
    </Button>
  );
}

function StructureTree({
  outline,
  cursor,
  follow,
  sort,
  onGo,
}: {
  outline: Outline;
  cursor: number | undefined;
  follow: boolean;
  sort: OutlineSort;
  onGo(symbol: OutlineSymbol): void;
}) {
  const T = useStructureStrings();
  // 접힘 · 고름은 색인이 아니라 심볼 열쇠(`symbolKeys` — 조상 경로)로 둔다: 편집 뒤 다시 읽은 트리에서 위쪽에 심볼이 생겨 색인이
  // 밀려도 같은 심볼이 접혀 있고 골라져 있다.
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<number>>(new Set());
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const scrollRef = useRef<HTMLDivElement>(null);
  const keys = symbolKeys(outline);
  const collapsed = useMemo(() => {
    const ids = new Set<number>();
    if (collapsedKeys.size > 0)
      keys.forEach((key, id) => {
        if (collapsedKeys.has(key)) ids.add(id);
      });
    return ids;
  }, [keys, collapsedKeys]);
  const rows = useMemo(() => visibleRows(outline, sort, collapsed), [outline, sort, collapsed]);
  const items = useMemo(
    () =>
      rows.map((r): TreeItem => {
        const symbol = outline.symbols[r.id]!;
        return {
          key: String(keys[r.id]),
          depth: r.depth,
          label: symbol.name,
          open: symbol.children.length > 0 ? !collapsed.has(r.id) : undefined,
        };
      }),
    [rows, outline, keys, collapsed],
  );
  const ui = useTree({
    items,
    picked,
    onPick: (next, by) => {
      setPicked(next);
      const only = next.selected.length === 1 && next.selected[0] === next.lead;
      if (by === "click" && only) go(next.lead!);
    },
    scroller: scrollRef,
    rowHeight: ROW_HEIGHT,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
    onToggle: (key, open) =>
      setCollapsedKeys((prev) => {
        const next = new Set(prev);
        if (open) next.delete(Number(key));
        else next.add(Number(key));
        return next;
      }),
    onActivate: (key) => go(key),
    idPrefix: "structure-row",
  });
  const go = (key: string) => {
    const symbol = outline.symbols[keys.indexOf(Number(key))];
    if (symbol) onGo(symbol);
  };
  const selected = ui.leadIndex;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.id ?? index,
    overscan: 12,
    rangeExtractor: ui.keepLead,
  });
  const [scrollPending, setScrollPending] = useState(0);
  useLayoutEffect(() => {
    if (scrollPending > 0 && selected >= 0) virtualizer.scrollToIndex(selected, { align: "auto" });
  }, [scrollPending, selected, virtualizer]);

  // 커서 따라가기: 커서를 담은 가장 안쪽 심볼을 고르고, 접힌 조상은 펼친다.
  useEffect(() => {
    if (!follow || cursor === undefined) return;
    const id = innermostAt(outline, cursor);
    if (id === undefined) return;
    const keys = symbolKeys(outline);
    const up = ancestors(outline, id).map((a) => keys[a]!);
    setCollapsedKeys((prev) =>
      up.some((a) => prev.has(a)) ? new Set([...prev].filter((c) => !up.includes(c))) : prev,
    );
    const key = String(keys[id]);
    setPicked({ selected: [key], anchor: key, lead: key });
    setScrollPending((n) => n + 1);
  }, [follow, cursor, outline]);

  return (
    <div className={`relative flex min-h-0 flex-1 flex-col ${FOCUS_FRAME}`}>
      {ui.searchBox}
      <div
        ref={scrollRef}
        aria-label={T.tree}
        {...ui.treeProps}
        data-keymap-context="structure"
        className={`min-h-0 flex-1 overflow-auto text-ui-sm ${FOCUS_FRAME_CHILD}`}
      >
        <div
          role="presentation"
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            const symbol = outline.symbols[row.id]!;
            return (
              <div
                {...ui.rowProps(item.index)}
                key={item.key}
                aria-label={T.row(symbol.name, T.kinds[symbol.kind])}
                data-structure-row={row.id}
                style={{
                  transform: `translateY(${item.start}px)`,
                  height: ROW_HEIGHT,
                  paddingLeft: treePadding(row.depth, 4),
                }}
                className={`absolute top-0 left-0 flex w-full cursor-default items-center gap-1 pr-2 ${treeRowClass(
                  {
                    picked: ui.isPicked(items[item.index]!.key),
                    lead: item.index === ui.leadIndex,
                  },
                )}`}
              >
                <TreeArrow open={items[item.index]!.open} {...ui.toggleProps(item.index)} />
                <SymbolLabel symbol={symbol} strings={T} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
