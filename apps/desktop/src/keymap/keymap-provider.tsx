// 창 하나의 키맵: 액션 레지스트리, 병합된 바인딩, 키 이벤트 → 엔진, 네이티브 메뉴 동기화, Search Everywhere 팝업(액션 찾기는 그
// 액션 탭이다, src/search-everywhere/search-everywhere.tsx).

import {
  type Action,
  ActionRegistry,
  type Binding,
  formatSequence,
  KeymapEngine,
  keysByAction,
  type LayoutMap,
  menuAccelerators,
  type Platform,
  reachableBindings,
  type ReservedKey,
  reservedReason,
} from "@pitwall/keymap";
import type { UiLogger } from "@pitwall/logger";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useAppStrings } from "../i18n/app-strings";
import { useRpcQuery } from "../rpc/host";
import { terminalAdmits } from "../terminal/terminal-keys";
import { contextLayers } from "./context";
import { chooseDefaultKeymap, DEFAULT_KEYMAP_ID, registryKeymapProblem } from "./default-keymap";
import {
  availableMode,
  SearchEverywhere,
  type SearchMode,
  type SearchSource,
} from "../search-everywhere/search-everywhere";
import type { KeymapNative } from "./native";
import { keymapPlatform } from "./platform";
import { type LastGoodKeymap, type PreviousKeymap, resolveKeymap } from "./resolve";
import { leaveF6ToTerminal } from "./terminal-f6";
import {
  currentDocument,
  focusedElement,
  listenEverywhere,
  pageDocument,
  windowOf,
} from "../window/app-windows";

/**
 * 창이 띄운 팝업(`useKeymapPopup`)이 열려 있어도 네이티브 메뉴에서 고르면 도는 액션. 다른 창을 열 뿐 팝업 뒤의 창 내용을 바꾸지
 * 않는 것만 둔다. 앱 종료 같은 OS 기본 메뉴 항목은 키맵 액션이 아니라 이 규칙과 무관하게 돈다. 「닫기」(`window.close`)는 키맵
 * 액션이라 팝업이 열린 동안에는 메뉴로 와도 돌지 않는다.
 */
export const MENU_ACTIONS_OVER_POPUPS: ReadonlySet<string> = new Set(["settings.open"]);

/** 키로 실행한 액션이 같은 눌림의 메뉴 accelerator 로 또 오는 것을 버리는 시간 창. */
export const MENU_DUPLICATE_MS = 300;

// 앱 전체(같은 origin 의 창들)가 함께 쓰는 마지막으로 읽힌 사용자 키맵(resolve.ts 머리 주석). 저장소가 막혀도 동작한다.
const LAST_GOOD_KEY = "pitwall.keymap.lastGood";

function readLastGood(): LastGoodKeymap | undefined {
  try {
    const raw = localStorage.getItem(LAST_GOOD_KEY);
    return raw === null ? undefined : (JSON.parse(raw) as LastGoodKeymap);
  } catch {
    return undefined;
  }
}

function writeLastGood(good: LastGoodKeymap) {
  try {
    localStorage.setItem(LAST_GOOD_KEY, JSON.stringify(good));
  } catch {
    // 못 남겨도 이 창은 자기 직전 키맵(`previous`)으로 버틴다.
  }
}

export interface ShortcutLabel {
  readonly text: string;
  /** OS 가 가져가 앱에 오지 않는 키면 그 이유(10-ui 「키맵 엔진 설계 (`packages/keymap`)」 의 「OS 예약 키」). */
  readonly reserved?: ReservedKey;
}

export interface KeymapContextValue {
  readonly registry: ActionRegistry;
  readonly bindings: readonly Binding[];
  readonly platform: Platform;
  /** 사용자 키맵 파일의 오류. 있으면 `bindings` 는 마지막으로 읽힌 키맵이다. */
  readonly error?: string;
  /** 사용자 키맵 파일의 경고(그 OS 에 없는 키 등). */
  readonly warnings: readonly string[];
  /** 액션의 단축키 라벨(병합 순서). */
  shortcuts(action: string): readonly ShortcutLabel[];
  /** 창이 띄운 팝업 상태로 보아 지금 실행할 수 있는가 — 키와 같은 기준(액션 찾기 목록이 쓴다). */
  runnable(action: string): boolean;
  /**
   * 이 keydown 을 창의 키맵이 가져가는가(실행하지 않고 본다). 키를 먼저 받는 요소(터미널)가 창 단축키에 양보할지 정한다 —
   * 참이면 그 요소는 키를 처리하지 않고 창으로 흘려보낸다(src/terminal/terminal-keys.ts).
   */
  takesKey(e: KeyboardEvent): boolean;
  openFindAction(): void;
  /** Search Everywhere 를 그 탭(모드)으로 연다. 그 창에 없는 탭이면 전체 탭이다. */
  openSearch(mode: SearchMode): void;
  /** Search Everywhere 에 결과 묶음(파일 · 프로젝트 · 최근 파일)을 더한다. 해제 함수를 돌려준다. */
  registerSearchSource(source: SearchSource): () => void;
  /** 팝업이 열렸다고 알린다(`useKeymapPopup`). 닫는 함수를 돌려준다. */
  enterPopup(): () => void;
  /**
   * 창이 띄운 팝업(Search Everywhere · `useKeymapPopup`)이 떠 있다. 키맵을 거치지 않는 창 단위 입력(마우스 뒤로 · 앞으로 버튼,
   * src/editor/navigation-ui.tsx)이 키와 같이 쉬려고 읽는다.
   */
  popupOpen(): boolean;
}

const NO_SHORTCUTS: readonly ShortcutLabel[] = [];

const KeymapContext = createContext<KeymapContextValue | undefined>(undefined);

export function useKeymap(): KeymapContextValue {
  const value = useContext(KeymapContext);
  if (!value) throw new Error("KeymapProvider 밖에서 useKeymap 을 불렀다");
  return value;
}

/** 액션의 첫 단축키 글(툴팁에 붙인다, ui/tooltip-dom.ts). 키맵 제공자 밖(키맵 없이 그리는 시험)에서는 없다. */
export function useFirstShortcut(action: string): string | undefined {
  return useContext(KeymapContext)?.shortcuts(action)[0]?.text;
}

/** 액션을 이 창의 레지스트리에 등록한다. `actions` 는 메모해서 넘긴다 — 바뀔 때마다 다시 등록한다. */
export function useRegisterActions(actions: readonly Action[]) {
  const { registry } = useKeymap();
  useEffect(() => {
    const offs = actions.map((a) => registry.register(a));
    return () => offs.forEach((off) => off());
  }, [registry, actions]);
}

/**
 * 창이 띄운 팝업(시트 · 대화상자 · 우클릭 메뉴)이 열려 있는 동안 키를 팝업 액션(`Action.popup`)에만 준다 — 액션 찾기와 같다.
 * 팝업을 그리는 컴포넌트가 자기 `open` 으로 부른다. 키맵이 없는 곳(탭 줄 · 도킹만의 시험)에서는 쉴 키도 없어 아무것도 하지 않는다.
 */
export function useKeymapPopup(open: boolean) {
  const enterPopup = useContext(KeymapContext)?.enterPopup;
  useEffect(() => (open ? enterPopup?.() : undefined), [open, enterPopup]);
}

/** Search Everywhere 에 결과 묶음을 더한다. `source` 는 메모해서 넘긴다. */
export function useSearchSource(source: SearchSource | undefined) {
  const { registerSearchSource } = useKeymap();
  useEffect(
    () => (source ? registerSearchSource(source) : undefined),
    [registerSearchSource, source],
  );
}

/** 레지스트리가 바뀌면 다시 그린다. */
export function useRegistryVersion(registry: ActionRegistry): number {
  return useSyncExternalStore(registry.subscribe, registry.getVersion);
}

/** WebKit 에는 `navigator.keyboard` 가 없다(packages/keymap keys.ts `LayoutMap`). 있으면 그 배열로 라벨을 그린다. */
function useLayoutMap(): LayoutMap | undefined {
  const [layout, setLayout] = useState<LayoutMap>();
  useEffect(() => {
    const keyboard = (navigator as { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } })
      .keyboard;
    keyboard
      ?.getLayoutMap?.()
      .then(setLayout)
      .catch(() => {});
  }, []);
  return layout;
}

/** 사람이 쓰는 창의 문서인가. 사라진 창의 것은 본 창으로 옮겨 온다(window/overlay-window.tsx). */
const isCurrent = (doc: Document) =>
  (windowOf(doc)?.document ?? pageDocument) === currentDocument();

const CONTROLS =
  "button, a[href], input:is([type=checkbox], [type=radio]), [role=button], [role=tab], [role=radio], [role=switch]";
const MODIFIERS: ReadonlySet<string> = new Set(["Meta", "Control", "Alt", "Shift"]);

/**
 * 엔진이 부품보다 먼저 볼 키인가. 부품이 쓰고 전파를 끊으면 창에서 듣는 엔진에 닿지 않는다(오류 없이 단축키만 죽는다).
 *
 * - 단추 · 탭 · 체크박스에 포커스가 있을 때 수정 키와 함께 누른 키: react-aria 는 ⌘ 이 눌린 Enter 도 그 단추의 누름으로, ⌃⌥⇧ 가 눌린
 *   화살표도 탭 이동으로 쓴다. 글을 치는 칸 · 에디터 · 트리는 차례를 바꾸지 않는다 — 그쪽이 먼저 쓰고 남긴 키를 엔진이 받는 것이 규칙이다.
 * - F6: 토스트 영역이 landmark 로 등록되면 react-aria 가 토스트로 가는 키로 쓴다(terminal-f6.ts). ⇧F6 은 이름 바꾸기다.
 */
function seesFirst(e: KeyboardEvent): boolean {
  if (e.key === "F6") return true;
  if (!(e.metaKey || e.ctrlKey || e.altKey) || MODIFIERS.has(e.key)) return false;
  return e.target instanceof Element && e.target.matches(CONTROLS);
}

export function KeymapProvider({
  native,
  log,
  children,
}: {
  native: KeymapNative;
  log?: Pick<UiLogger, "info" | "warn" | "debug">;
  children: ReactNode;
}) {
  const [registry] = useState(() => new ActionRegistry());
  const platform = useMemo(() => keymapPlatform(navigator.userAgent), []);
  // 기본 키맵은 확장 레지스트리에서 받고, 받기 전 · 실패하면 번들 것을 쓴다(default-keymap.ts).
  // 레지스트리는 앱이 시작할 때 한 번 읽으므로 다시 부를 일이 없다. 창 포커스 · 재연결 때마다 다시 부르지 않고, 실패도
  // 다시 부르지 않는다(실패는 번들 키맵으로 이미 덮여 있다).
  const registryKeymap = useRpcQuery(
    "keymap.get",
    { id: DEFAULT_KEYMAP_ID },
    { staleTime: Infinity, retry: false },
  );
  const defaultKeymap = useMemo(
    () => chooseDefaultKeymap(registryKeymap.data, platform),
    [registryKeymap.data, platform],
  );
  const base = defaultKeymap.bindings;
  const registryProblem = registryKeymapProblem(registryKeymap, defaultKeymap);
  const registryExtension =
    defaultKeymap.source.kind === "registry" ? defaultKeymap.source.extension : undefined;
  useEffect(() => {
    if (registryProblem) {
      log?.warn(
        `keymap ${DEFAULT_KEYMAP_ID} not loaded from the extension registry, using the bundled copy: ${registryProblem}`,
        "keymap",
      );
    } else if (registryExtension) {
      log?.info(
        `keymap ${DEFAULT_KEYMAP_ID} applied from extension ${registryExtension}`,
        "keymap",
      );
    }
  }, [registryProblem, registryExtension, log]);
  const config = useRpcQuery("config.get", {});
  const previous = useRef<PreviousKeymap>(undefined);
  const resolved = useMemo(
    () => resolveKeymap(base, config.data, previous.current, platform, readLastGood()),
    [base, config.data, platform],
  );
  useEffect(() => {
    previous.current = { base, bindings: resolved.bindings };
    if (resolved.good) writeLastGood(resolved.good);
  }, [base, resolved]);
  useEffect(() => {
    if (!resolved.error) return;
    console.warn("[keymap] 사용자 키맵을 읽지 못해 이전 키맵을 쓴다", resolved.error);
    log?.warn(`keymap.toml ignored, keeping the previous keymap: ${resolved.error}`, "keymap");
  }, [resolved.error, log]);
  const warnings = resolved.warnings.join("; ");
  useEffect(() => {
    if (!warnings) return;
    console.warn("[keymap]", warnings);
    log?.warn(`keymap.toml: ${warnings}`, "keymap");
  }, [warnings, log]);

  const [search, setSearch] = useState<SearchMode>();
  const [sources, setSources] = useState<readonly SearchSource[]>([]);
  const registerSearchSource = useCallback((source: SearchSource) => {
    setSources((list) => [...list.filter((s) => s.id !== source.id), source]);
    return () => setSources((list) => list.filter((s) => s !== source));
  }, []);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const openSearch = useCallback((mode: SearchMode) => {
    if (!searchOpenRef.current) searchDocument.current = currentDocument();
    setSearch(availableMode(mode, sourcesRef.current));
  }, []);
  // Search Everywhere 말고 창이 띄운 팝업의 수(`useKeymapPopup`). 렌더가 아니라 키 처리에서만 읽으므로 ref 다.
  // 팝업은 그것이 뜬 창의 키만 쉬게 한다 — 에디터 탭의 새 창에 뜬 대화상자가 본 창의 단축키를 죽이지 않게.
  const otherPopups = useRef(new Set<{ doc: Document }>());
  const hasOtherPopup = useCallback(
    () => [...otherPopups.current].some((p) => isCurrent(p.doc)),
    [],
  );
  const searchOpenRef = useRef(false);
  searchOpenRef.current = search !== undefined;
  const searchDocument = useRef(pageDocument);
  const isPopupOpen = useCallback(
    () => (searchOpenRef.current && isCurrent(searchDocument.current)) || hasOtherPopup(),
    [hasOtherPopup],
  );
  // 창이 띄운 팝업이 열려 있으면 팝업 액션만, 아니면 팝업 아닌 액션만 돈다. 키 · 메뉴 · 액션 찾기 목록이 같은 기준을 쓴다.
  const windowGate = useCallback(
    (action: string) => hasOtherPopup() === registry.isPopup(action),
    [registry, hasOtherPopup],
  );
  const enterPopup = useCallback(() => {
    const popup = { doc: currentDocument() };
    otherPopups.current.add(popup);
    return () => void otherPopups.current.delete(popup);
  }, []);

  const nativeRef = useRef(native);
  nativeRef.current = native;
  // 키로 실행한 마지막 액션. 같은 눌림이 메뉴 accelerator 로도 와서 두 번 실행되는 것을 막는다(아래 onMenuAction).
  const lastKeyRun = useRef<{ action: string; at: number }>(undefined);
  const [engine] = useState(
    () =>
      new KeymapEngine({
        run: (action) => {
          const forward = action === "tabs.next";
          const stepTab =
            forward || action === "tabs.previous" ? nativeRef.current.stepTab : undefined;
          const ran = stepTab ? registry.isEnabled(action) : registry.run(action);
          if (stepTab && ran) {
            stepTab(forward).catch((e: unknown) => console.warn("[keymap] tab step failed", e));
          }
          if (ran) {
            lastKeyRun.current = { action, at: performance.now() };
            log?.debug(`ran ${action} from a key`, "keymap");
          }
          return ran;
        },
        allowsRepeat: (action) => registry.allowsRepeat(action),
        yieldsToHandled: (action) => registry.yieldsToHandled(action),
        // 팝업이 열려 있는 동안 단축키는 팝업이 받는다 — 뒤의 창에서 액션이 돌지 않게. 팝업 액션은 팝업이 열려 있을 때만 돈다.
        isEnabled: (action) =>
          isPopupOpen() === registry.isPopup(action) && registry.isEnabled(action),
        context: () => contextLayers(focusedElement(), { popupOpen: isPopupOpen(), platform }),
        admits: terminalAdmits,
      }),
  );
  useEffect(() => engine.setBindings(resolved.bindings), [engine, resolved.bindings]);
  const bindingsRef = useRef(resolved.bindings);
  bindingsRef.current = resolved.bindings;

  useEffect(() => {
    /** 부품보다 먼저 엔진에 준 눌림. 버블 단계에서 다시 주지 않는다. */
    const early = new WeakSet<KeyboardEvent>();
    const onEarlyDown = (e: KeyboardEvent) => {
      if (!seesFirst(e)) return;
      early.add(e);
      if (!engine.keydown(e).handled) {
        leaveF6ToTerminal(e);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = (e: KeyboardEvent) => {
      if (early.has(e)) return;
      if (engine.keydown(e).handled) e.preventDefault();
    };
    const onUp = (e: KeyboardEvent) => {
      if (engine.keyup(e).handled) e.preventDefault();
    };
    // 창이 포커스를 잃으면 수정 키의 뗌이 오지 않을 수 있다 — 더블 탭 · 연속 키의 기다림을 버린다(엔진 `reset`).
    const onBlur = () => engine.reset();
    const offs = [
      listenEverywhere("keydown", onEarlyDown, true),
      listenEverywhere("keydown", onDown),
      listenEverywhere("keyup", onUp),
      listenEverywhere("blur", onBlur),
    ];
    return () => offs.forEach((off) => off());
  }, [engine]);

  // 메뉴 accelerator 는 병합 결과에서 만든다(packages/keymap keymap-file.ts 머리 주석). 가려진 키는 빼고 보낸다
  // (`reachableBindings`). 어떤 액션이 메뉴에 있는지는
  // 네이티브만 알므로, 아는 액션 전부를 보내고 메뉴에 없는 것은 네이티브가 버린다. 키가 모두 지워진 액션도 `null` 로
  // 보내야 메뉴의 옛 단축키가 지워진다 — 그래서 바인딩이 아니라 기본 키맵 · 레지스트리의 액션 목록에서 고른다.
  const version = useRegistryVersion(registry);
  useEffect(() => {
    const ids = [...new Set([...base.map((b) => b.action), ...registry.list().map((a) => a.id)])];
    native
      .syncMenu(menuAccelerators(resolved.bindings, ids, platform))
      .catch((e: unknown) => console.warn("[keymap] menu sync failed", e));
  }, [native, base, registry, resolved.bindings, version, platform]);

  // 한 번의 키 눌림이 웹뷰 keydown 과 메뉴 accelerator 둘 다로 오는가:
  // - macOS: 페이지가 먼저 받고, 처리(preventDefault)하지 않은 것만 메뉴로 간다(실기 — 처리한 키에는 메뉴 이벤트가 없었다). 자식 웹뷰도
  //   그렇게 되도록 고쳐 둔다(src-tauri/src/tab_keys.rs).
  // - Windows: 페이지에 포커스가 있으면 키는 WebView2 의 프로세스로 가고 메뉴의 `TranslateAcceleratorW` 는 앱 스레드의 메시지만 본다. Linux:
  //   GTK 창이 `AccelGroup` 을 포커스된 위젯보다 먼저 본다 — 메뉴에 걸린 키는 페이지에 오지 않는다. 둘 다 소스로만 보았다.
  // ⚠ 뒤의 둘을 재지 않았으므로 가드를 둔다. 키로 실행한 직후(`MENU_DUPLICATE_MS` 안) 같은 액션이 메뉴로 오면 버린다. 다른 액션이어도 그 키를 함께 쓰면(`sharesKey` —
  // 터미널 포커스의 ⌘W 는 `terminal.closeTab`, 메뉴 「닫기」 는 `window.close`) 같은 눌림으로 보고 버린다. 이 가드가 있어도 **메뉴에 넣는 액션은 두 번
  // 실행돼도 결과가 같아야 한다**(열기 · 보이기) — 가드의 시간 창 밖에서 늦게 온 메뉴 이벤트는 걸러지지 않는다. 토글
  // 액션을 메뉴에 넣으려면 먼저 그 경로가 정말 한 번만 오는지 실측하거나 더 단단한 중복 제거를 둔다(src-tauri/src/menu.rs).
  useEffect(
    () =>
      native.onMenuAction((action) => {
        const last = lastKeyRun.current;
        if (
          last &&
          performance.now() - last.at < MENU_DUPLICATE_MS &&
          (last.action === action || sharesKey(bindingsRef.current, last.action, action))
        ) {
          log?.debug(
            `dropped ${action} from the menu: the key already ran ${last.action}`,
            "keymap",
          );
          return;
        }
        // Search Everywhere(액션 찾기)가 열린 채 메뉴에서 고르면 팝업을 닫고 실행한다. 메뉴 이벤트로는 마우스로 고른 것인지 키인지 알 수 없는데,
        // 마우스로 메뉴를 고른 것을 조용히 무시하면 고장으로 보인다. 창이 띄운 팝업(`useKeymapPopup`)은 그 팝업이 닫는다.
        if (!windowGate(action) && !MENU_ACTIONS_OVER_POPUPS.has(action)) {
          log?.debug(`dropped ${action} from the menu: a popup is open`, "keymap");
          return;
        }
        const run = () => {
          if (registry.run(action)) log?.debug(`ran ${action} from the menu`, "keymap");
          else console.warn("[keymap] menu action not available here", action);
        };
        if (searchOpenRef.current) {
          setSearch(undefined);
          setTimeout(run, 0);
        } else run();
      }),
    [native, registry, log, windowGate],
  );

  const layout = useLayoutMap();
  // 액션마다 보일 단축키. 단추마다 렌더할 때 읽으므로 한 번에 만들어 둔다 — 가려진 키를 가리는 셈(`reachableBindings`)이 바인딩을 모두
  // 서로 견준다. 글은 바인딩 · OS · 키보드 배열로만 정해진다(등록된 액션과 UI 언어는 들지 않는다). 그 밖의 것을 읽게 하면 아래 deps
  // 에 넣는다 — 빠지면 옛 단축키가 오류 없이 남는다.
  const labels = useMemo(() => {
    const out = new Map<string, readonly ShortcutLabel[]>();
    for (const [action, keys] of keysByAction(reachableBindings(resolved.bindings)))
      out.set(
        action,
        keys.map((b) => ({
          text: formatSequence(b.sequence, platform, layout),
          reserved: reservedReason(b.sequence, platform),
        })),
      );
    return out;
  }, [resolved.bindings, platform, layout]);
  const value = useMemo<KeymapContextValue>(
    () => ({
      registry,
      bindings: resolved.bindings,
      platform,
      error: resolved.error,
      warnings: resolved.warnings,
      shortcuts: (action) => labels.get(action) ?? NO_SHORTCUTS,
      openFindAction: () => openSearch("actions"),
      openSearch,
      registerSearchSource,
      enterPopup,
      popupOpen: isPopupOpen,
      runnable: (action) => windowGate(action) && registry.isEnabled(action),
      takesKey: (e) => engine.peek(e),
    }),
    [
      registry,
      resolved,
      platform,
      labels,
      enterPopup,
      isPopupOpen,
      windowGate,
      engine,
      openSearch,
      registerSearchSource,
    ],
  );

  return (
    <KeymapContext value={value}>
      {children}
      <SearchEverywhere mode={search} onModeChange={setSearch} sources={sources} />
    </KeymapContext>
  );
}

/** 두 액션이 같은 키를 하나라도 함께 쓰는가(`when` 은 보지 않는다). */
export function sharesKey(bindings: readonly Binding[], a: string, b: string): boolean {
  const keysOf = (action: string) =>
    new Set(bindings.filter((x) => x.action === action).map((x) => JSON.stringify(x.sequence)));
  const ofA = keysOf(a);
  return [...keysOf(b)].some((k) => ofA.has(k));
}

/** 키맵 파일 오류 · 경고를 창 아래에 띄운다(10-ui 「키맵 커스텀」 의 「오류는 알림으로」 — 알림 기능이 생기기 전의 최소 표시). */
export function KeymapErrorBar() {
  const { error, warnings } = useKeymap();
  const T = useAppStrings().keymap;
  const text = error
    ? T.error(error)
    : warnings.length > 0
      ? T.warning(warnings.join("; "))
      : undefined;
  if (!text) return null;
  return (
    <div
      role="alert"
      className={`flex-none truncate border-t bg-ui-panel px-2 py-0.5 text-ui-sm ${error ? "border-ui-danger text-ui-danger" : "border-ui-warning text-ui-warning"}`}
      title={text}
    >
      {text}
    </div>
  );
}
