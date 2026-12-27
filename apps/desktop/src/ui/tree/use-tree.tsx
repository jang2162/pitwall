// 트리의 키보드 · 마우스 · 여럿 고르기 · 이름 쳐서 찾기(10-ui.md 「트리」). 앱의 모든 트리가 이것을 쓴다. 줄을 그리는 것은 부르는 쪽이고,
// 보이는 줄(`items`)과 고른 것(`picked`)도 부르는 쪽이 갖는다.
//
// - ↑↓ · Home · End · PageUp · PageDown 이동(⇧ 면 늘리기). → 펼치기, 펼쳐져 있으면 첫 자식으로. ← 접기, 접혀 있거나 잎이면 부모로.
//   Enter · 더블클릭 열기. ⌘A(Win/Linux Ctrl+A) 보이는 것 모두. ⌘클릭 하나씩, ⇧클릭 사이 모두. 메뉴 키 · ⇧F10(macOS)은 `onMenu`.
// - 글자를 치면 찾기 칸이 뜨고 보이는 줄 중 이름에 든 것으로 간다. ↑↓ 는 앞뒤 일치, Enter 는 그 줄을 열고, Esc 는 닫는다.
// - 폴더를 고르면 동작이 그 안의 것 모두에 닿는다. 그래서 ⇧ 로 고른 범위에 낀 펼친 폴더는 그 안의 줄이 다 범위에 들 때만 고르고, 고른 줄을
//   ⌘클릭으로 빼면 그 위의 폴더도 뺀다(`exact`) — 고르지 않은 파일에 지우기 · 되돌리기가 닿지 않게.
// - 접어서 가려진 것은 고른 것에서 빠진다(selection.ts `collapseInto`).
// - 포커스는 트리 하나가 받고 지금 줄은 `aria-activedescendant` 다. 가상 목록이 지금 줄을 그리지 않으면 화면 낭독기가 그 줄을 찾지
//   못하므로 `keepLead` 를 가상 목록의 `rangeExtractor` 로 준다.
// - 여기서 받지 않는 키(Space 등)는 `onKey` 로 부르는 쪽이 먼저 받는다. ⌘ · ⌃ · ⌥ 와 함께 누른 키는 ⌘A 말고는 키맵의 것이다.

import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { useAppStrings } from "../../i18n/app-strings";
import { keymapPlatform } from "../../keymap/platform";
import { isComposingKey } from "../ime";
import {
  collapseInto,
  keep,
  move,
  moveOf,
  pick,
  pickAll,
  type Picked,
  pickMode,
  stepTo,
} from "./selection";

/** 보이는 줄 하나. */
export interface TreeItem {
  readonly key: string;
  /** 0 부터. */
  readonly depth: number;
  /** 펼쳤는가. 없으면 펼칠 수 없는 줄이다. */
  readonly open?: boolean | undefined;
  /** 이름 쳐서 찾기가 보는 글. */
  readonly label: string;
}

/** 줄이 아주 많은 트리(Redis 키 100만 개)는 배열 대신 이것을 준다 — 그릴 때 줄마다 객체를 만들지 않는다. */
export interface TreeLines {
  readonly length: number;
  item(index: number): TreeItem | undefined;
  /** 없으면 -1. */
  indexOf(key: string): number;
}

function linesOf(items: readonly TreeItem[]): TreeLines {
  let at: Map<string, number> | undefined;
  return {
    length: items.length,
    item: (index) => items[index],
    indexOf: (key) => {
      at ??= new Map(items.map((item, index) => [item.key, index]));
      return at.get(key) ?? -1;
    },
  };
}

function* each(lines: TreeLines) {
  for (let i = 0; i < lines.length; i++) yield lines.item(i)!;
}

/** 무엇으로 골랐는가. */
export type PickedBy = "key" | "click" | "menu" | "all" | "toggle";

export interface TreeOptions {
  items: readonly TreeItem[] | TreeLines;
  picked: Picked;
  onPick(next: Picked, by: PickedBy): void;
  scroller: RefObject<HTMLElement | null>;
  /** 줄 높이(px). PageUp · PageDown 의 거리다. */
  rowHeight: number;
  scrollTo(index: number): void;
  onToggle?(key: string, open: boolean): void;
  /** Enter · 더블클릭. 없으면 펼치고 접는다. */
  onActivate?(key: string): void;
  /** 메뉴를 여는 사건이면 열고 `true`. `row` 는 지금 줄이다(키로 열 때 그 옆에 띄운다). */
  onMenu?(event: KeyboardEvent, row: Element | null): boolean;
  /** 이 트리만의 키. 받았으면 `true`. */
  onKey?(event: KeyboardEvent): boolean;
  /** 줄의 DOM id 앞글. */
  idPrefix?: string;
}

/** 이름 안에 `query` 가 든 곳(대소문자 무시). 없으면 -1. */
export function matchAt(name: string, query: string): number {
  return name.toLowerCase().indexOf(query.toLowerCase());
}

/** `next` 에서 고르지 않은 줄에까지 닿는 폴더를 뺀다(머리 주석). `now` 는 바꾸기 앞의 것이다. */
function exact(
  lines: TreeLines,
  now: Picked,
  next: Picked,
  mode: "single" | "toggle" | "range",
): Picked {
  if (mode === "single" || next.selected.length === 0) return next;
  const chosen = new Set(next.selected);
  const drop = new Set<string>();
  if (mode === "toggle") {
    const key = next.lead;
    if (key === undefined || chosen.has(key) || !now.selected.includes(key)) return next;
    let index = lines.indexOf(key);
    for (let depth = lines.item(index)?.depth ?? 0; index >= 0 && depth > 0; index--) {
      const item = lines.item(index)!;
      if (item.depth >= depth) continue;
      depth = item.depth;
      drop.add(item.key);
    }
  } else if (next.selected.length > 1) {
    // 펼친 폴더들의 열린 길. 고르지 않은 줄을 만나면 그 줄을 품은 폴더를 모두 뺀다.
    const path: TreeItem[] = [];
    for (const item of each(lines)) {
      while (path.length > 0 && path.at(-1)!.depth >= item.depth) path.pop();
      if (!chosen.has(item.key)) for (const folder of path) drop.add(folder.key);
      if (item.open) path.push(item);
    }
  }
  if (!next.selected.some((k) => drop.has(k))) return next;
  return { ...next, selected: next.selected.filter((k) => !drop.has(k)) };
}

export function useTree(options: TreeOptions) {
  const { items, picked: asked, scroller, idPrefix } = options;
  const auto = useId();
  const prefix = idPrefix ?? auto;
  const [query, setQuery] = useState<string>();
  const searching = useRef<HTMLInputElement>(null);
  const mac = keymapPlatform(navigator.userAgent) === "mac";
  const lines = useMemo(() => ("item" in items ? items : linesOf(items)), [items]);
  // 열쇠의 목록은 범위로 고를 때만 만든다.
  const keysOf = useMemo(() => {
    let keys: string[] | undefined;
    return () => (keys ??= Array.from(each(lines), (item) => item.key));
  }, [lines]);
  // 보이지 않게 된 것은 고른 것이 아니다.
  const picked = useMemo(() => keep(asked, (key) => lines.indexOf(key) >= 0), [asked, lines]);
  const chosen = useMemo(() => new Set(picked.selected), [picked]);
  const leadIndex = picked.lead === undefined ? -1 : lines.indexOf(picked.lead);
  const rowId = (index: number) => `${prefix}-${index}`;
  const rowElement = (index: number) =>
    scroller.current?.ownerDocument.getElementById(rowId(index)) ?? null;

  const go = (next: Picked | undefined, by: PickedBy) => {
    if (!next) return;
    options.onPick(next, by);
    const index = next.lead === undefined ? -1 : lines.indexOf(next.lead);
    if (index >= 0) options.scrollTo(index);
  };
  const goTo = (index: number) => {
    const key = lines.item(index)?.key;
    if (key !== undefined) go(pick([], picked, key, "single"), "key");
  };

  const toggle = (index: number, open?: boolean) => {
    const item = lines.item(index);
    if (item?.open === undefined) return;
    const next = open ?? !item.open;
    if (next === item.open) return;
    if (!next) {
      const hidden = new Set<string>();
      for (let i = index + 1; (lines.item(i)?.depth ?? 0) > item.depth; i++)
        hidden.add(lines.item(i)!.key);
      const left = collapseInto(picked, item.key, hidden);
      if (left !== picked) options.onPick(left, "toggle");
    }
    options.onToggle?.(item.key, next);
  };

  const activate = (index: number) => {
    const item = lines.item(index);
    if (!item) return;
    if (options.onActivate) options.onActivate(item.key);
    else toggle(index);
  };

  const parentOf = (index: number) => {
    const depth = lines.item(index)?.depth ?? 0;
    for (let i = index - 1; i >= 0; i--) if (lines.item(i)!.depth < depth) return i;
    return -1;
  };

  const matching = (text: string) => {
    const out: number[] = [];
    if (text !== "")
      for (let i = 0; i < lines.length; i++)
        if (matchAt(lines.item(i)!.label, text) >= 0) out.push(i);
    return out;
  };
  const matches = useMemo(
    () => matching(query ?? ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `matching` 은 `lines` 만 읽는다.
    [lines, query],
  );
  const jump = (from: number, step: 1 | -1, among = matches) => {
    const ordered = step > 0 ? among : [...among].reverse();
    const next = ordered.find((i) => (step > 0 ? i >= from : i <= from)) ?? ordered[0];
    if (next !== undefined) goTo(next);
  };
  const search = (text: string) => {
    setQuery(text);
    jump(Math.max(0, leadIndex), 1, matching(text));
  };
  const closeSearch = (focus: boolean) => {
    setQuery(undefined);
    if (focus) scroller.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // 줄 안의 단추 · 체크가 받은 키는 그것의 것이다.
    if (e.target !== e.currentTarget || isComposingKey(e.nativeEvent)) return;
    const handled = (): boolean => {
      if (options.onMenu?.(e, rowElement(leadIndex))) return true;
      if (options.onKey?.(e)) return true;
      const to = moveOf(e);
      if (to) {
        const height = scroller.current?.clientHeight ?? 0;
        const page = Math.max(1, Math.floor(height / options.rowHeight) - 1);
        if (!e.shiftKey) goTo(stepTo(lines.length, leadIndex, to, page));
        else {
          const next = move(keysOf(), picked, to, true, page);
          go(next && exact(lines, picked, next, "range"), "key");
        }
        return true;
      }
      if (e.altKey) return false;
      if (e.metaKey || e.ctrlKey) {
        const all = (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.shiftKey;
        if (!all || e.key.toLowerCase() !== "a") return false;
        options.onPick(pickAll(keysOf(), picked), "all");
        return true;
      }
      const item = lines.item(leadIndex);
      switch (e.key) {
        case "ArrowRight":
          if (item?.open === false) toggle(leadIndex, true);
          else if (item?.open && (lines.item(leadIndex + 1)?.depth ?? 0) > item.depth)
            goTo(leadIndex + 1);
          return true;
        case "ArrowLeft":
          if (item?.open) toggle(leadIndex, false);
          else if (item) goTo(parentOf(leadIndex));
          return true;
        case "Enter":
          if (item) activate(leadIndex);
          return true;
        default:
          if (e.key.length !== 1 || e.key === " ") return false;
          search(e.key);
          return true;
      }
    };
    if (!handled()) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onSearchKey = (e: KeyboardEvent) => {
    if (isComposingKey(e.nativeEvent)) return;
    if (e.key === "ArrowDown") jump(leadIndex + 1, 1);
    else if (e.key === "ArrowUp") jump(leadIndex - 1, -1);
    else if (e.key === "Escape") closeSearch(true);
    else if (e.key === "Enter") {
      closeSearch(true);
      activate(leadIndex);
    } else if (e.key === "Backspace" && (query ?? "").length <= 1) closeSearch(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return {
    /** 보이는 것 중 고른 것. */
    picked,
    isPicked: (key: string) => chosen.has(key),
    leadIndex,
    /** 찾는 글. 줄이 일치한 곳을 칠할 때 쓴다. */
    query,
    /** 포커스를 받는 `role="tree"` 요소에 편다. */
    treeProps: {
      role: "tree",
      tabIndex: 0,
      "aria-multiselectable": true,
      "aria-activedescendant": leadIndex >= 0 ? rowId(leadIndex) : undefined,
      onKeyDown,
    } as const,
    /** `role="treeitem"` 줄에 편다. */
    rowProps(index: number) {
      const item = lines.item(index)!;
      return {
        id: rowId(index),
        role: "treeitem",
        "aria-level": item.depth + 1,
        "aria-expanded": item.open,
        "aria-selected": chosen.has(item.key),
        "data-tree-lead": index === leadIndex ? "" : undefined,
        onClick: (e: MouseEvent) => {
          const mode = pickMode(e, mac);
          const next = pick(mode === "range" ? keysOf() : [], picked, item.key, mode);
          options.onPick(exact(lines, picked, next, mode), "click");
        },
        onDoubleClick: (e: MouseEvent) => {
          if (pickMode(e, mac) === "single") activate(index);
        },
      } as const;
    },
    /** 펼침 표시를 누를 때. 고른 것은 그대로다. */
    toggleProps(index: number) {
      return {
        onClick: (e: MouseEvent) => {
          if (lines.item(index)?.open === undefined) return;
          e.stopPropagation();
          toggle(index);
        },
        onDoubleClick: (e: MouseEvent) => {
          if (lines.item(index)?.open !== undefined) e.stopPropagation();
        },
      };
    },
    toggle,
    /** 우클릭한 줄의 메뉴가 닿을 것: 고른 것 위면 고른 것 전부, 밖이면 그 줄만(그리고 그것을 고른다). */
    pickForMenu(index: number): Picked {
      const { key } = lines.item(index)!;
      if (chosen.has(key)) return picked;
      const next = pick([], picked, key, "single");
      options.onPick(next, "menu");
      return next;
    },
    pickEverything: () => options.onPick(pickAll(keysOf(), picked), "all"),
    /** 가상 목록이 지금 줄을 늘 그리게 한다(머리 주석). */
    keepLead: useKeepLead(leadIndex),
    /** 찾기 칸. 트리를 감싼 `relative` 요소 안, 트리의 앞에 둔다. */
    searchBox: query !== undefined && (
      <TreeSearch
        inputRef={searching}
        query={query}
        none={query !== "" && matches.length === 0}
        onChange={search}
        onKeyDown={onSearchKey}
        onBlur={() => closeSearch(false)}
      />
    ),
  };
}

function useKeepLead(lead: number) {
  return useCallback(
    (range: Range) => {
      const shown = defaultRangeExtractor(range);
      if (lead < 0 || lead >= range.count || shown.includes(lead)) return shown;
      return [...shown, lead].sort((a, b) => a - b);
    },
    [lead],
  );
}

function TreeSearch({
  inputRef,
  query,
  none,
  onChange,
  onKeyDown,
  onBlur,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  none: boolean;
  onChange(text: string): void;
  onKeyDown(e: KeyboardEvent): void;
  onBlur(): void;
}): ReactNode {
  const T = useAppStrings().tree;
  return (
    <div className="absolute top-0 right-2 left-2 z-20 flex items-center gap-1 rounded-sm border border-ui-border bg-ui-panel px-1 text-ui-foreground shadow has-[>input:focus]:border-ui-accent">
      <input
        ref={(el) => {
          inputRef.current = el;
          // 처음 뜰 때 한 번 포커스를 준다. 두 번째 글자부터 이 칸이 받는다.
          if (el && el.ownerDocument.activeElement !== el) el.focus();
        }}
        aria-label={T.search}
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        className={`min-w-0 flex-1 bg-transparent text-ui-sm outline-none ${none ? "text-ui-danger" : ""}`}
      />
      {none && <span className="text-ui-sm text-ui-muted-foreground">{T.searchNone}</span>}
    </div>
  );
}
