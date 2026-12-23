// 창 맨 위의 프로젝트 탭 줄(docs/design/20-project-tabs.md 「탭 줄」). 탭 웹뷰마다 같은 줄을 그린다 — 목록은 Rust 가 보내고, 조작은 Rust
// 명령으로 넘긴다(native.ts).
//
// - 화면에는 `TabStrip` 을 한 줄로 끼운다(키맵 · 지역화 제공자 안). 목록 듣기 · 액션 등록 · 그리기를 모두 한다. 키맵이 없는 화면(죽은 탭의
//   오류 페이지는 Host 에 연결하지 않는다)은 `useTabList` 와 `TabStripBar` 를 쓴다 — 지역화 제공자만 있으면 된다.
// - 빈자리만 창을 끄는 손잡이다. 탭 · 단추는 `data-tauri-drag-region` 을 달지 않는다 — Tauri 의 drag.js 는 `role="tab"` · 단추에서 창 끌기를
//   멈춘다. 탭이 넘쳐도 오른쪽 끝에 손잡이가 남는다.
// - 키보드(WAI-ARIA tablist): Tab 으로 한 번 들어와(보이는 탭) ← / → · Home / End 로 옮기고 Enter · Space 로 고른다. 옮기기만 해서는
//   고르지 않는다 — 고르면 다른 웹뷰가 보이며 포커스가 이 줄을 떠난다(이 웹뷰의 포커스는
//   줄에 들어오기 전 자리로 돌려놓는다). Delete 는 그 탭을 닫는다.
// - 마우스로 눌러도 포커스는 옮기지 않는다 — 에디터에서 치던 자리를 지킨다.
// - ✕ 는 Tab 멈춤이 아니다(Delete 가 같은 일을 한다).

import type { Platform } from "@pitwall/keymap";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ChevronRight, Plus, TriangleAlert, X } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  useFirstShortcut,
  useKeymap,
  useKeymapPopup,
  useRegisterActions,
} from "../keymap/keymap-provider";
import { keymapPlatform } from "../keymap/platform";
import { Button } from "../ui/button";
import { FOCUS_RING_INSET } from "../ui/focus-ring";
import { Tooltip } from "../ui/tooltip";
import type { TabList, TabMoveTarget } from "./contract";
import { type TabsNative, tauriTabsNative } from "./native";
import { type TabStrings, useTabStrings } from "./strings";
import { tabActions, type TabCommands, tabCommands, type TabFailure } from "./tab-actions";
import {
  abandonTabDrag,
  cancelTabDrag,
  shiftOf,
  startTabDrag,
  type TabDrag,
  takeSuppressedClick,
} from "./tab-drag";
import { folders, moveId, type NamedTab, nameTabs } from "./tab-model";

/** 이 창의 탭 목록. 처음 받기 전에는 없다. */
export function useTabList(native: TabsNative): TabList | undefined {
  const [list, setList] = useState<TabList>();
  useEffect(() => native.watch(setList), [native]);
  return list;
}

/** 이 페이지가 화면에 보이는가. 숨은 탭 · 최소화한 창 · 다른 앱에 완전히 가려진 창의 웹뷰는 `hidden` 이다. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    () => document.visibilityState !== "hidden",
  );
}

/** 이 창이 화면에 보이는지를 보이는 탭이 알린다. 이 탭이 보이게 되거나 다른 창으로 옮겨진 뒤에도 다시 알린다 — 그 전에 알린 것은 버려진다. */
function useReportVisible(native: TabsNative, list: TabList | undefined) {
  const visible = usePageVisible();
  const shownIn = list && list.active === native.self() ? list.window : undefined;
  useEffect(() => {
    if (shownIn === undefined) return;
    native
      .setVisible(visible)
      .catch((e: unknown) => console.warn("[tabs] could not report visibility", e));
  }, [native, shownIn, visible]);
}

/** 탭 줄이 그려졌음을 한 번 알린다. */
function useReportRendered(native: TabsNative, drawn: boolean) {
  useEffect(() => {
    if (!drawn) return;
    native.rendered().catch((e: unknown) => console.warn("[tabs] could not report rendering", e));
  }, [native, drawn]);
}

/** 탭 줄의 명령과, 마지막 명령이 실패했으면 그 까닭. */
function useTabCommands(
  native: TabsNative,
  reveal: (path: string) => Promise<void>,
  list: TabList | undefined,
) {
  const listRef = useRef(list);
  listRef.current = list;
  const [failure, setFailure] = useState<TabFailure>();
  const now = useCallback(() => listRef.current, []);
  const commands = useMemo(
    () => tabCommands(native, reveal, now, setFailure),
    [native, reveal, now],
  );
  useEffect(() => native.onFailure(setFailure), [native]);
  return { native, list, now, commands, failure, dismiss: () => setFailure(undefined) };
}

export interface TabStripProps {
  native?: TabsNative;
  /** 파일 관리자에서 그 경로를 보인다. */
  reveal?: (path: string) => Promise<void>;
}

/** 탭 줄과 그 액션. 창의 맨 위에 끼운다. */
export function TabStrip({ native = tauriTabsNative, reveal = revealItemInDir }: TabStripProps) {
  const strings = useTabStrings();
  const { platform } = useKeymap();
  const list = useTabList(native);
  const state = useTabCommands(native, reveal, list);
  const { commands, now } = state;
  useReportVisible(native, list);
  useReportRendered(native, list !== undefined);
  const actions = useMemo(
    () => tabActions({ strings, platform, commands, list: now }),
    [strings, platform, commands, now],
  );
  useRegisterActions(actions);
  const [menuOpen, setMenuOpen] = useState(false);
  useKeymapPopup(menuOpen);
  return <StripView {...state} onMenuOpenChange={setMenuOpen} />;
}

const MENU =
  "min-w-[180px] rounded-md border border-ui-border bg-ui-panel py-1 text-ui-foreground shadow-lg";
const MENU_ITEM =
  "flex h-[24px] cursor-default items-center gap-3 px-3 outline-none data-[disabled]:text-ui-muted-foreground data-[highlighted]:bg-ui-active data-[state=open]:bg-ui-active";

/** 탭 줄의 그리기와 조작. 키맵 제공자가 없어도 된다(단축키 글만 빠진다). */
export function TabStripBar({
  native,
  reveal = revealItemInDir,
  list,
}: Required<Pick<TabStripProps, "native">> &
  Pick<TabStripProps, "reveal"> & { list: TabList | undefined }) {
  return <StripView {...useTabCommands(native, reveal, list)} />;
}

function StripView({
  native,
  list,
  commands,
  failure,
  dismiss,
  onMenuOpenChange,
}: Omit<ReturnType<typeof useTabCommands>, "now"> & {
  onMenuOpenChange?(open: boolean): void;
}) {
  const T = useTabStrings();
  const newTabKey = useFirstShortcut("tabs.new");
  const closeKey = useFirstShortcut("tabs.close");

  // 놓은 차례를 Rust 의 목록이 올 때까지 먼저 보인다 — 옛 차례로 한 번 튀지 않게. 목록의 차례(탭의 수 포함)가 바뀌면, 또는 거절되면 버린다.
  // 표지 · 이름만 바뀐 목록은 놓은 차례로 그린다.
  const listed = (list?.tabs ?? []).map((t) => t.id).join("\n");
  const [dropped, setDropped] = useState<{ on: string; order: string[] }>();
  useEffect(() => setDropped(undefined), [listed]);
  const tabs = useMemo(() => {
    const named = nameTabs(list?.tabs ?? [], T.newTab);
    return dropped?.on === listed
      ? dropped.order.flatMap((id) => named.find((t) => t.id === id) ?? [])
      : named;
  }, [list, listed, dropped, T]);
  const drop = (id: string, index: number) => {
    const now = {
      on: listed,
      order: moveId(
        tabs.map((t) => t.id),
        id,
        index,
      ),
    };
    setDropped(now);
    void commands.reorder(id, index).then((moved) => {
      if (!moved) setDropped((d) => (d === now ? undefined : d));
    });
  };

  const strip = useRef<HTMLDivElement>(null);
  const tabElement = (id: string | undefined) =>
    id === undefined
      ? null
      : (strip.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`) ?? null);

  const [drag, setDrag] = useState<TabDrag>();
  const ids = tabs.map((t) => t.id).join("\n");
  const active = list?.active;
  const dead = tabs.flatMap((t) => (t.dead ? [t.id] : [])).join("\n");
  useEffect(() => cancelTabDrag, [ids, active, dead]);
  useEffect(() => abandonTabDrag, []);

  // 다른 창에서 끌어온 탭이 들어갈 자리(줄의 왼쪽 끝에서 px).
  const [landing, setLanding] = useState<number>();
  /** 탭들의 자리를 알린다. 끌어온 탭이 줄 위에 있을 때만 부른다. */
  const tellSlots = useCallback(() => {
    const centers = [...strip.current!.querySelectorAll("[data-tab-id]")].map((el) => {
      const box = el.getBoundingClientRect();
      return box.left + box.width / 2;
    });
    native.dragSlots(centers).catch((e: unknown) => console.warn("[tabs] drag slots failed", e));
  }, [native]);
  useEffect(
    () =>
      native.onDragOver((over) => {
        if (over === null) return setLanding(undefined);
        if (over.index === null) return tellSlots();
        const all = strip.current!.querySelectorAll<HTMLElement>("[data-tab-id]");
        const next = all[over.index];
        const last = all[all.length - 1];
        // 끝에서는 줄이 넘쳐도 보이게 마지막 탭 안쪽에 둔다.
        setLanding(next ? next.offsetLeft : last ? last.offsetLeft + last.offsetWidth - 2 : 0);
      }),
    [native, tellSlots],
  );
  const landingHere = landing !== undefined;
  useEffect(() => {
    if (landingHere) tellSlots();
  }, [landingHere, ids, tellSlots]);

  // 보이는 탭을 화면에 들게 굴린다: 보이는 탭 · 탭의 수와 이름 · 줄의 폭이 바뀔 때만. 표지가 바뀔 때는 하지 않는다 — 사람이 굴려 둔 자리를
  // 빼앗지 않게.
  const widths = tabs.map((t) => `${t.id} ${t.name} ${t.tail}`).join("\n");
  useLayoutEffect(() => {
    const box = strip.current;
    if (!box) return;
    const show = () => {
      const el = tabElement(active);
      if (!el) return;
      const right = el.offsetLeft + el.offsetWidth;
      if (el.offsetLeft < box.scrollLeft) box.scrollLeft = el.offsetLeft;
      else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(box);
    return () => resized.disconnect();
  }, [active, widths]);

  // Tab 멈춤 하나: 포커스가 줄 안에 있으면 그 탭, 아니면 보이는 탭.
  const [cursor, setCursor] = useState<string>();
  const stop = tabs.some((t) => t.id === cursor) ? cursor : active;
  // Delete 로 닫은 탭이 사라지면 그 자리의 탭에 포커스를 둔다.
  const deleted = useRef<{ id: string; index: number }>(undefined);
  useEffect(() => {
    const was = deleted.current;
    if (!was || tabs.some((t) => t.id === was.id)) return;
    deleted.current = undefined;
    if (document.activeElement !== document.body) return;
    const next = tabs[Math.min(was.index, tabs.length - 1)];
    tabElement(next?.id)?.querySelector<HTMLElement>("[role=tab]")?.focus();
  }, [tabs]);

  // 줄에 들어오기 전에 포커스가 있던 곳. 탭을 고르면 이 웹뷰가 숨는다 — 돌아왔을 때 친 글이 에디터로 가게, 고르기 전에 돌려놓는다.
  const header = useRef<HTMLElement>(null);
  const cameFrom = useRef<HTMLElement>(undefined);
  const leave = () => {
    const inside = () => header.current?.contains(document.activeElement);
    if (!inside()) return;
    cameFrom.current?.focus();
    if (inside()) (document.activeElement as HTMLElement).blur();
  };
  /** 줄과 줄 밖 사이의 포커스 이동에서 줄 밖의 요소. 메뉴(포털)의 사건 · 창이 포커스를 잃고 얻는 것에는 없다. */
  const outside = (e: FocusEvent<HTMLElement>) =>
    e.currentTarget.contains(e.target) &&
    e.relatedTarget instanceof HTMLElement &&
    !e.currentTarget.contains(e.relatedTarget)
      ? e.relatedTarget
      : undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const at = tabs.findIndex((t) => t.id === cursor);
    if (at < 0) return;
    if (e.key === "Delete") {
      deleted.current = { id: tabs[at]!.id, index: at };
      commands.close(tabs[at]!.id);
    } else {
      const to = {
        ArrowLeft: (at - 1 + tabs.length) % tabs.length,
        ArrowRight: (at + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (to === undefined) return;
      tabElement(tabs[to]!.id)?.querySelector<HTMLElement>("[role=tab]")?.focus();
    }
    e.preventDefault();
  };

  const [menuTab, setMenuTab] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [targets, setTargets] = useState<TabMoveTarget[]>([]);
  const onContextMenu = (e: MouseEvent) => {
    const id = (e.target as Element).closest<HTMLElement>("[data-tab-id]")?.dataset.tabId;
    if (id === undefined) {
      e.preventDefault();
      return;
    }
    abandonTabDrag();
    setMenuTab(id);
    setTargets([]);
    native.moveTargets().then(setTargets, (e: unknown) => console.warn("[tabs] windows failed", e));
  };
  const menuTarget = tabs.find((t) => t.id === menuTab);
  // 메뉴를 연 탭이 사라지면 메뉴도 닫는다 — 빈 메뉴가 남아 창 단축키를 막지 않게.
  const open = menuOpen && menuTarget !== undefined;
  useEffect(() => {
    if (!open) setMenuOpen(false);
    onMenuOpenChange?.(open);
  }, [open, onMenuOpenChange]);

  return (
    <>
      <header
        ref={header}
        className="tab-strip bg-ui-toolbar text-ui-sm"
        data-tauri-drag-region
        data-tab-strip
        onFocus={(e) => {
          cameFrom.current = outside(e) ?? cameFrom.current;
        }}
        onBlur={(e) => {
          if (outside(e)) cameFrom.current = undefined;
        }}
      >
        <ContextMenu.Root open={open} onOpenChange={setMenuOpen}>
          <ContextMenu.Trigger asChild>
            <div
              ref={strip}
              role="tablist"
              aria-label={T.label}
              className="relative flex h-full min-w-0 scrollbar-none overflow-x-auto overflow-y-hidden"
              onContextMenu={onContextMenu}
              onKeyDown={onKeyDown}
              onScroll={landingHere ? tellSlots : undefined}
              onWheel={(e) => {
                // 세로 바퀴만 있는 마우스로도 굴린다.
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
              }}
              onBlur={(e) => {
                if (e.currentTarget.contains(e.relatedTarget)) return;
                setCursor(undefined);
                // 창이 아니라 이 페이지 안에서 포커스가 떠났다 — 닫기가 거절됐다. 나중에 그 탭이 닫힐 때 포커스를 가져가지 않는다.
                if (document.hasFocus()) deleted.current = undefined;
              }}
            >
              {tabs.map((tab, index) => (
                <TabItem
                  key={tab.id}
                  tab={tab}
                  T={T}
                  active={tab.id === active}
                  tabStop={tab.id === stop}
                  closeKey={closeKey}
                  commands={commands}
                  dragging={drag?.id === tab.id}
                  out={drag?.id === tab.id && drag.out}
                  offset={drag && (drag.id === tab.id ? drag.dx : shiftOf(drag, index))}
                  onFocus={() => setCursor(tab.id)}
                  onPick={() => {
                    leave();
                    commands.show(tab.id);
                  }}
                  onPress={(e) =>
                    strip.current &&
                    startTabDrag(e, {
                      id: tab.id,
                      strip: strip.current,
                      target: e.currentTarget,
                      onChange: setDrag,
                      onDrop: (to) => drop(tab.id, to),
                      outside: {
                        move: (at) => native.dragMove(tab.id, tab.name, at),
                        leave: () => native.dragEnd(),
                        drop: (at) => commands.drop(tab.id, at),
                      },
                    })
                  }
                />
              ))}
              {landingHere && (
                <div
                  data-tab-landing
                  role="presentation"
                  className="pointer-events-none absolute top-0 z-20 h-full w-0.5 bg-ui-accent"
                  style={{ left: landing }}
                />
              )}
            </div>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className={MENU}>
              {menuTarget && (
                <TabMenu
                  tab={menuTarget}
                  only={tabs.length < 2}
                  targets={targets}
                  T={T}
                  platform={keymapPlatform(navigator.userAgent)}
                  commands={commands}
                />
              )}
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
        <Button
          variant="ghost"
          size="icon"
          aria-label={T.newTab}
          shortcut={newTabKey}
          className="mx-1 flex-none text-ui-muted-foreground"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (e.button !== 0) return;
            leave();
            commands.newTab();
          }}
        >
          <Plus size={14} aria-hidden />
        </Button>
        <div data-tauri-drag-region className="h-full min-w-10 flex-1" />
      </header>
      {failure && (
        <div
          role="alert"
          className="flex flex-none items-center gap-1 border-y border-ui-danger bg-ui-panel px-2 py-0.5 text-ui-sm text-ui-danger"
        >
          <span className="min-w-0 flex-1 break-words">
            {T.failed(failure.command, errorText(failure.error))}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label={T.dismiss} onClick={dismiss}>
            <X size={12} aria-hidden />
          </Button>
        </div>
      )}
    </>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function TabItem({
  tab,
  T,
  active,
  tabStop,
  closeKey,
  commands,
  dragging,
  out,
  offset,
  onFocus,
  onPick,
  onPress,
}: {
  tab: NamedTab;
  T: TabStrings;
  active: boolean;
  tabStop: boolean;
  closeKey: string | undefined;
  commands: TabCommands;
  dragging: boolean;
  /** 줄 밖에서 끌고 있다. */
  out: boolean;
  /** 끄는 동안 제자리에서 비킨 거리. 끌기가 없으면 `undefined`. */
  offset: number | undefined;
  onFocus(): void;
  /** 누르기 · Enter · Space. */
  onPick(): void;
  onPress(e: React.PointerEvent): void;
}) {
  const { unsaved, approvals, machine } = tab.marks;
  // 폴더 이름이 프로젝트 이름과 다르면 경로만으로는 잘린 이름을 알 수 없다.
  const named = tab.root === null || folders(tab.root).folder !== tab.name;
  const closeOnMiddle = (e: MouseEvent) => {
    if (e.button === 1) commands.close(tab.id);
  };
  const tip = [named && tab.name, tab.root, machine && T.machine(machine), tab.dead && T.dead];
  return (
    <div
      role="presentation"
      data-tab-id={tab.id}
      data-dragging={dragging ? "" : undefined}
      // 가운데 클릭: 누를 때 막지 않으면 Windows 웹뷰가 자동 스크롤을 켠다.
      onMouseDown={(e) => e.preventDefault()}
      onAuxClick={closeOnMiddle}
      // macOS 15.1 까지의 WebKit 은 가운데 단추도 `auxclick` 이 아니라 `click` 으로 보낸다.
      onClick={closeOnMiddle}
      style={offset === undefined ? undefined : { transform: `translateX(${offset}px)` }}
      className={`group relative flex h-full max-w-[220px] items-center border-r border-ui-border ${
        // 머신 · 꼬리가 붙은 탭은 줄어들어도 이름이 몇 글자 남게 최소 폭이 넓다.
        machine || tab.tail ? "min-w-[156px]" : "min-w-[112px]"
      } ${
        active
          ? "bg-tab-active text-tab-active-foreground inset-shadow-[0_-2px_var(--pw-ui-accent)]"
          : `bg-tab-inactive text-tab-inactive-foreground ${dragging ? "" : "hover:bg-ui-hover"}`
      } ${out ? "opacity-50" : dragging ? "z-10 shadow-md" : offset === undefined ? "" : "transition-transform"}`}
    >
      <Tooltip label={tip.filter(Boolean).join("\n")}>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          tabIndex={tabStop ? 0 : -1}
          draggable={false}
          onFocus={onFocus}
          onPointerDown={onPress}
          onClick={(e) => {
            if (e.button === 0 && !takeSuppressedClick(tab.id)) onPick();
          }}
          className={`${FOCUS_RING_INSET} flex h-full min-w-0 flex-1 touch-none items-center gap-1 pr-6 pl-2.5 text-left`}
        >
          {tab.dead && (
            <TriangleAlert
              size={12}
              role="img"
              aria-label={T.dead}
              className="flex-none text-ui-warning"
            />
          )}
          {unsaved && (
            <span role="img" aria-label={T.unsaved} className="flex-none">
              ●
            </span>
          )}
          <span className="min-w-6 truncate">{tab.name}</span>
          {tab.tail && (
            <span
              data-tab-tail
              className="max-w-[80px] flex-none truncate text-ui-muted-foreground"
            >
              {tab.tail}
            </span>
          )}
          {machine && (
            <span
              data-machine
              className="max-w-[80px] min-w-6 truncate rounded-sm border border-ui-border px-1 text-ui-xs text-ui-muted-foreground"
            >
              {machine}
            </span>
          )}
          {approvals > 0 && (
            <span
              data-badge
              role="img"
              aria-label={T.approvals(approvals)}
              className="min-w-3.5 flex-none rounded-full bg-[var(--pw-diagnostic-error)] px-1 text-center text-ui-xs leading-3.5 text-ui-background"
            >
              {approvals > 99 ? "99+" : approvals}
            </span>
          )}
        </button>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon-sm"
        tabIndex={-1}
        aria-label={T.close(tab.name)}
        // 단축키는 보이는 탭을 닫는다.
        shortcut={active ? closeKey : undefined}
        className={`absolute right-1 ${active ? "" : "opacity-0 group-hover:opacity-100"}`}
        onClick={(e) => {
          if (e.button === 0) commands.close(tab.id);
        }}
      >
        <X size={12} aria-hidden />
      </Button>
    </div>
  );
}

function MenuItem({
  children,
  disabled,
  onSelect,
}: {
  children: ReactNode;
  disabled?: boolean;
  onSelect(): void;
}) {
  return (
    <ContextMenu.Item disabled={disabled} onSelect={onSelect} className={MENU_ITEM}>
      {children}
    </ContextMenu.Item>
  );
}

function TabMenu({
  tab,
  only,
  targets,
  T,
  platform,
  commands,
}: {
  tab: NamedTab;
  /** 창에 이 탭뿐이다. */
  only: boolean;
  targets: readonly TabMoveTarget[];
  T: TabStrings;
  platform: Platform;
  commands: TabCommands;
}) {
  return (
    <>
      <MenuItem onSelect={() => commands.close(tab.id)}>{T.menu.close}</MenuItem>
      <MenuItem disabled={only} onSelect={() => commands.closeOthers(tab.id)}>
        {T.menu.closeOthers}
      </MenuItem>
      <ContextMenu.Separator className="my-1 h-px bg-ui-border" />
      <MenuItem disabled={only} onSelect={() => commands.move(tab.id, null)}>
        {T.menu.moveToNewWindow}
      </MenuItem>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger disabled={targets.length === 0} className={MENU_ITEM}>
          <span className="flex-1">{T.menu.moveToWindow}</span>
          <ChevronRight size={12} aria-hidden />
        </ContextMenu.SubTrigger>
        <ContextMenu.Portal>
          <ContextMenu.SubContent className={MENU}>
            {targets.map((t) => (
              <MenuItem key={t.window} onSelect={() => commands.move(tab.id, t.window)}>
                {t.title ?? T.newTab}
                {t.tail !== null && <span className="text-ui-muted-foreground">{t.tail}</span>}
              </MenuItem>
            ))}
          </ContextMenu.SubContent>
        </ContextMenu.Portal>
      </ContextMenu.Sub>
      {tab.root !== null && (
        <>
          <ContextMenu.Separator className="my-1 h-px bg-ui-border" />
          <MenuItem onSelect={() => commands.reveal(tab.id)}>{T.menu.reveal(platform)}</MenuItem>
        </>
      )}
    </>
  );
}
