// 키 트리의 화면(14-m3-plan M3-18): 모델(key-tree.ts)이 편 줄을 TanStack Virtual 로 보이는 것만 그린다. 그룹은 펼침 · 접기와 아래 키
// 수, 키는 타입과 마지막 조각(전체 이름은 툴팁). 마우스(10-ui.md 「DB」 의 Redis 행): 클릭 고르기, 더블클릭 값 보기, 우클릭
// 메뉴(값 보기 · TTL 수정 · 삭제 · 이름 바꾸기 · 이름 복사). 키와 여럿 고르기는 ui/tree 다. 여럿이면 이름 복사만 된다.
//
// 스캔 중에는 줄을 다시 펴는 것을 `RELAYOUT_MS` 에 한 번으로 묶는다 — 100만 키 그룹을 펼친 채 묶음마다 다시 펴면 스크롤이 끊긴다.

import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";

import { type KeyEntry, type KeyGroup, type KeyRows, type KeyTree } from "./key-tree";
import { useDbRedisStrings } from "./strings";
import { typeName } from "./value-view";
import { useAppStrings } from "../../i18n/app-strings";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../../ui/focus-ring";
import { NOTHING, type Picked } from "../../ui/tree/selection";
import { TreeArrow, treePadding, treeRowClass } from "../../ui/tree/tree-row";
import { type TreeLines, useTree } from "../../ui/tree/use-tree";
import { ContextMenu, MenuItem, MenuSeparator, useContextMenu } from "../../ui/context-menu";

export const ROW_HEIGHT = 22;
/** 스캔 중 줄을 다시 펴는 간격(머리 주석). */
export const RELAYOUT_MS = 200;

export interface KeyMenuActions {
  open(entry: KeyEntry): void;
  editTtl(entry: KeyEntry): void;
  remove(entry: KeyEntry): void;
  rename(entry: KeyEntry): void;
  /** 여럿이면 줄마다 하나씩. */
  copyNames(entries: readonly KeyEntry[]): void;
}

/**
 * 트리가 바뀐 것을 따라 다시 그릴 번호. 스캔 중에는 `RELAYOUT_MS` 에 한 번 — 앞 다시 펴기에서 그만큼 지났으면 곧바로(첫 묶음이
 * 기다리지 않고 첫 화면이 된다), 아니면 남은 시간 뒤에.
 */
function useTreeVersion(tree: KeyTree, loading: boolean): number {
  const [version, setVersion] = useState(tree.version);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = -Infinity;
    const apply = () => {
      timer = undefined;
      last = performance.now();
      setVersion(tree.version);
    };
    const update = () => {
      if (!loading) return setVersion(tree.version);
      if (timer !== undefined) return;
      const wait = last + RELAYOUT_MS - performance.now();
      if (wait <= 0) apply();
      else timer = setTimeout(apply, wait);
    };
    const off = tree.subscribe(update);
    setVersion(tree.version);
    return () => {
      off();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [tree, loading]);
  return version;
}

/** 키 줄의 열쇠는 `k<차례>`, 그룹은 `g<경로>` 다. 키는 뒤에 붙기만 해서 차례가 바뀌지 않는다. */
const keyOf = (item: number | KeyGroup) =>
  typeof item === "number" ? `k${item}` : `g${item.path}`;

/** 줄이 100만이 될 수 있어 줄마다 객체를 미리 만들지 않는다. 번호 찾기는 몇 번까지는 훑고, 많이 찾으면(여럿을 골랐다) 표를 만든다. */
function keyLines(rows: KeyRows, tree: KeyTree, expanded: ReadonlySet<string>): TreeLines {
  let at: Map<string, number> | undefined;
  let asked = 0;
  return {
    length: rows.items.length,
    item: (index) => {
      const item = rows.items[index];
      if (item === undefined) return undefined;
      const depth = rows.depths[index] ?? 0;
      return typeof item === "number"
        ? { key: keyOf(item), depth, label: tree.leafLabel(item) }
        : { key: keyOf(item), depth, label: item.name, open: expanded.has(item.path) };
    },
    indexOf: (key) => {
      asked += 1;
      if (asked > 16) at ??= new Map(rows.items.map((item, index) => [keyOf(item), index]));
      if (at) return at.get(key) ?? -1;
      if (key.startsWith("k")) return rows.items.indexOf(Number(key.slice(1)));
      const path = key.slice(1);
      return rows.items.findIndex((item) => typeof item !== "number" && item.path === path);
    },
  };
}

export function KeyTreeView({
  tree,
  loading,
  selected,
  onSelect,
  actions,
  readOnly,
}: {
  tree: KeyTree;
  loading: boolean;
  selected: KeyEntry | undefined;
  onSelect(entry: KeyEntry | undefined): void;
  actions: KeyMenuActions;
  readOnly: boolean;
}) {
  const T = useDbRedisStrings();
  const treeStrings = useAppStrings().tree;
  const version = useTreeVersion(tree, loading);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const rows: KeyRows = useMemo(
    () => tree.rows(expanded),
    // `version` 은 트리 안이 바뀐 것을 알린다.
    [tree, expanded, version],
  );
  const [picks, setPicked] = useState<Picked>(NOTHING);
  const [menuFor, setMenuFor] = useState<KeyEntry>();
  const { menu, open: openMenu } = useContextMenu();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => keyLines(rows, tree, expanded), [rows, tree, expanded]);
  // 고른 키 하나는 부르는 쪽이 갖는다. 밖에서 바꾸면(지우거나 다시 읽었다) 그것 하나를 고른 것이 된다.
  const outside = useMemo(() => {
    const index = selected ? tree.entries.indexOf(selected) : -1;
    return index < 0 ? undefined : keyOf(index);
  }, [selected, tree, version]);
  const leadIsKey = picks.lead?.startsWith("k");
  const picked = useMemo(
    (): Picked =>
      picks.lead !== undefined && (!leadIsKey || picks.lead === outside)
        ? picks
        : outside === undefined
          ? NOTHING
          : { selected: [outside], anchor: outside, lead: outside },
    [picks, leadIsKey, outside],
  );
  const entryOf = (key: string | undefined) =>
    key?.startsWith("k") ? tree.entries[Number(key.slice(1))] : undefined;
  const ui = useTree({
    items: lines,
    picked,
    onPick: (next) => {
      setPicked(next);
      const entry = entryOf(next.lead);
      if (entry) onSelect(entry);
    },
    scroller: scrollRef,
    rowHeight: ROW_HEIGHT,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: "auto" }),
    onToggle: (key, open) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (open) next.add(key.slice(1));
        else next.delete(key.slice(1));
        return next;
      }),
    onActivate: (key) => {
      const entry = entryOf(key);
      if (entry) actions.open(entry);
      else ui.toggle(lines.indexOf(key));
    },
    // 그룹에는 메뉴가 없다.
    onMenu: (e, row) => {
      const entry = entryOf(ui.picked.lead);
      if (!entry || !openMenu(e, row)) return false;
      setMenuFor(entry);
      return true;
    },
  });
  const virtualizer = useVirtualizer({
    count: rows.items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
    rangeExtractor: ui.keepLead,
    initialRect: { width: 300, height: 600 },
  });
  const many = ui.picked.selected.length > 1;
  const single = { disabled: many, disabledReason: many ? treeStrings.oneOnly : undefined };
  /** 고른 키(보이는 차례). 그룹은 이름이 키가 아니라 뺀다. */
  const pickedEntries = () =>
    ui.picked.selected
      .map((key) => lines.indexOf(key))
      .sort((a, b) => a - b)
      .flatMap((index) => entryOf(lines.item(index)?.key) ?? []);

  return (
    <>
      {/* 트리 밖에 둔다 — 트리 안의 글은 WebKit 이 트리를 generic 으로 내리게 한다(src/test-support/aria-tree.ts). */}
      <div className={`relative flex min-h-0 flex-1 flex-col ${FOCUS_FRAME}`}>
        {ui.searchBox}
        {rows.items.length === 0 && !loading && (
          <p className="p-2 text-ui-muted-foreground">{T.tree.empty}</p>
        )}
        <div
          ref={scrollRef}
          aria-label={T.tree.label}
          {...ui.treeProps}
          data-testid="redis-key-tree"
          className={`min-h-0 flex-1 overflow-auto ${FOCUS_FRAME_CHILD}`}
        >
          <div
            role="presentation"
            style={{ height: virtualizer.getTotalSize(), position: "relative" }}
          >
            {virtualizer.getVirtualItems().map((v) => {
              const item = rows.items[v.index]!;
              const depth = rows.depths[v.index] ?? 0;
              const style = {
                position: "absolute" as const,
                top: 0,
                left: 0,
                right: 0,
                height: ROW_HEIGHT,
                transform: `translateY(${v.start}px)`,
                paddingLeft: treePadding(depth, 4),
              };
              const look = treeRowClass({
                picked: ui.isPicked(lines.item(v.index)!.key),
                lead: v.index === ui.leadIndex,
              });
              if (typeof item !== "number") {
                const open = expanded.has(item.path);
                return (
                  <div
                    key={`g${item.path}`}
                    {...ui.rowProps(v.index)}
                    data-group={item.path}
                    style={style}
                    // 그룹에는 메뉴가 없다.
                    onContextMenu={(e) => e.preventDefault()}
                    className={`flex cursor-default items-center gap-1 whitespace-nowrap ${look}`}
                  >
                    <TreeArrow open={open} {...ui.toggleProps(v.index)} />
                    <span className="truncate">{item.name}</span>
                    <span className="text-ui-sm text-ui-muted-foreground">{item.count}</span>
                  </div>
                );
              }
              const entry = tree.entries[item]!;
              return (
                <div
                  key={`k${item}`}
                  {...ui.rowProps(v.index)}
                  data-key={entry.name}
                  title={entry.name}
                  style={style}
                  onContextMenu={(e) => {
                    ui.pickForMenu(v.index);
                    setMenuFor(entry);
                    openMenu(e);
                  }}
                  className={`flex cursor-default items-center gap-2 whitespace-nowrap ${look}`}
                >
                  <TreeArrow open={undefined} />
                  <span className="w-12 flex-none text-ui-sm text-ui-muted-foreground">
                    {typeName(entry.info.kind, T.type)}
                  </span>
                  <span className={`truncate ${typeof entry.key === "string" ? "" : "font-mono"}`}>
                    {tree.leafLabel(item)}
                  </span>
                  {typeof entry.key !== "string" && (
                    <span className="text-ui-sm text-ui-muted-foreground">{T.tree.bytesKey}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <ContextMenu {...menu} label={menuFor?.name ?? T.tree.label} fallbackFocusRef={scrollRef}>
        {menuFor && (
          <>
            <MenuItem {...single} onSelect={() => actions.open(menuFor)}>
              {T.key.open}
            </MenuItem>
            {!readOnly && (
              <>
                <MenuItem {...single} onSelect={() => actions.editTtl(menuFor)}>
                  {T.key.editTtl}
                </MenuItem>
                <MenuItem {...single} onSelect={() => actions.rename(menuFor)}>
                  {T.key.rename}
                </MenuItem>
                <MenuItem {...single} onSelect={() => actions.remove(menuFor)}>
                  {T.key.delete}
                </MenuItem>
              </>
            )}
            <MenuSeparator />
            <MenuItem onSelect={() => actions.copyNames(pickedEntries())}>
              {T.key.copyName}
            </MenuItem>
          </>
        )}
      </ContextMenu>
    </>
  );
}
