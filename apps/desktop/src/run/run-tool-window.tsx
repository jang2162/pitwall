// 「실행」 툴 윈도우(⌘4, 17-m6-plan M6-06 ① ③, 10-ui.md 「5.7 실행 · 터미널」): 왼쪽은 도는 실행과 지난 실행의 한 목록(run-list.tsx),
// 오른쪽은 고른 실행이다 — 콘솔이 있으면 콘솔, 없으면 저장된 로그(run-history.tsx). 탭 · 콘솔은 창별 객체(run-tabs.ts)가 쥐고 Host 에
// 붙이는 것은 run-feature.tsx 다 — 이 컴포넌트는 그리기만 한다.
//
// - 도는 실행이 끝나면 줄이 아래 묶음으로 내려가고 보던 콘솔은 그대로다. 콘솔은 늦게 시작한 몇 개만 남기고, 로그가 저장된 나머지는
//   놓는다(run-rows.ts `spareTabs`).
// - 콘솔은 터미널과 같은 xterm 부품이다(terminal/xterm-view.ts — 테마 · 키 경계 · `파일:줄` 링크). 키 경계도 같다: 콘솔에 포커스가
//   있으면 `terminalFocus` 컨텍스트라 Ctrl+C 등은 실행 중인 프로그램으로 간다.
// - 「지우기」 는 화면만 지운다 — Host 의 버퍼는 그대로라 창을 다시 불러오면 다시 보인다.
// - 시각은 UI 언어로 쓴다(07 「UI 언어 (i18n)」 — `useI18n().locales[0]`).

import { TextInput } from "@develma/ui";
import type { RunHistoryEntry } from "@pitwall/rpc-client";
import "@xterm/xterm/css/xterm.css";
import type { IDockviewPanelProps } from "dockview-react";
import {
  ArrowDown,
  ArrowUp,
  Eraser,
  Lock,
  RotateCw,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import { useMachineName } from "../checkout/machine-mark";
import { useI18n } from "../i18n/i18n-provider";
import { useKeymap } from "../keymap/keymap-provider";
import { useProjectStrings } from "../layout/strings";
import { useNotify, usePanelVisible } from "../notifications/notifications";
import { useConsoleMenu } from "../terminal/console-menu";
import { TERMINAL_FOCUS } from "../terminal/terminal-keys";
import { Button } from "../ui/button";
import { useSinglePress } from "../ui/single-press";
import { Split } from "../ui/split";
import { rovingToolbarRef } from "../ui/toolbar-keys";
import { RunWaiting } from "./run-chain";
import {
  historyTime,
  historyTook,
  RunFacts,
  RunHead,
  RunResult,
  SavedRun,
  useRunHistory,
} from "./run-history";
import { RunList, type RunPick } from "./run-list";
import { RunTabPorts } from "./run-ports";
import { entryOf, type PastRun, pastRuns, spareTabs } from "./run-rows";
import { isLive, type RunConsole, runKey, type RunTabs, windowRuns } from "./run-tabs";
import { useRunStrings } from "./strings";

type RunToolWindowProps = IDockviewPanelProps & { tabs?: RunTabs };

/** 툴 윈도우의 자리. 콘솔은 처음 보일 때 올리고 그 뒤로는 숨겨도 내리지 않는다(터미널과 같다). */
export function RunToolWindow(props: RunToolWindowProps) {
  const visible = usePanelVisible(props.api);
  const [shown, setShown] = useState(visible);
  useEffect(() => {
    if (visible) setShown(true);
  }, [visible]);
  return (
    <div className="flex h-full flex-col bg-ui-panel text-ui-sm">
      {shown && <RunPanel {...props} />}
    </div>
  );
}

/** 이보다 좁으면 목록을 콘솔의 위에 둔다(옆에 붙인 툴 윈도우). */
const SIDE_BY_SIDE = 480;

/** 나눌 자리가 옆으로 나란히 둘 만큼 넓은가. */
function useWide(el: HTMLElement | null): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      // 감춘 창은 0 이다.
      if (el.clientWidth > 0) setWide(el.clientWidth >= SIDE_BY_SIDE);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return wide;
}

function RunPanel({ tabs = windowRuns(), ...props }: RunToolWindowProps) {
  const T = useRunStrings();
  // Host 에 붙기 전에는 기록을 읽을 곳도 없다.
  if (useStore(tabs.store, (s) => s.connected)) return <Runs {...props} tabs={tabs} />;
  return (
    <div className="flex h-full items-center justify-center text-ui-muted-foreground">
      {T.noHost}
    </div>
  );
}

function Runs({ api, tabs }: RunToolWindowProps & { tabs: RunTabs }) {
  const T = useRunStrings();
  const P = useProjectStrings().panes;
  const state = useStore(tabs.store);
  const history = useRunHistory(tabs);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const wide = useWide(root);
  /** 콘솔이 없는 지난 실행을 보는 중. 없으면 `activeKey` 의 콘솔을 본다. */
  const [picked, setPicked] = useState<PastRun>();

  const { machine } = history;
  const entries = history.list?.entries ?? NONE;
  const live = state.tabs.filter((t) => isLive(t.run));
  const past = useMemo(
    () => pastRuns(entries, machine, state.tabs, history.config),
    [entries, machine, state.tabs, history.config],
  );
  const active = state.tabs.find((t) => t.key === state.activeKey);
  // 볼 콘솔이 없으면 가장 늦은 지난 실행을 보인다.
  const saved = picked ?? (active ? undefined : past.find((p) => p.tabKey === undefined));
  const savedRef = useRef(saved);
  savedRef.current = saved;

  // 다른 머신 · 프로젝트로 가면 앞 자리의 것을 놓는다.
  useEffect(() => setPicked(undefined), [history.client, history.projectId]);

  // 보이고 있는 지난 실행을 붙든다 — 에이전트가 띄운 것이 첫 탭이 되어도 읽던 로그를 빼앗지 않는다. 실행 목록을 받기 전에는 곧 올 도는
  // 실행이 먼저다.
  const [listed, setListed] = useState(false);
  useEffect(() => {
    setListed(false);
    let here = true;
    void tabs.whenListed(machine).then(() => here && setListed(true));
    return () => {
      here = false;
    };
  }, [tabs, machine, history.client]);
  useEffect(() => {
    if (listed && saved && !picked) setPicked(saved);
  }, [listed, saved, picked]);

  // 툴 윈도우가 활성이 되면 활성 콘솔에 포커스를 준다.
  useEffect(() => {
    const onActive = () => {
      if (api.isActive && !savedRef.current) requestAnimationFrame(() => tabs.active()?.focus());
    };
    const sub = api.onDidActiveChange(onActive);
    return () => sub.dispose();
  }, [api, tabs]);

  // 사람이 띄운 새 실행이 앞에 왔으면 그리로 간다. 탭을 닫아 옆 탭이 앞에 왔거나 에이전트가 띄운 것은 아니다 — 읽던 것을 빼앗지 않는다.
  const count = state.tabs.length;
  const byPerson = active?.run.launchedBy.kind === "window";
  const seen = useRef({ count, activeKey: state.activeKey });
  useEffect(() => {
    const opened = count > seen.current.count && state.activeKey !== seen.current.activeKey;
    if (opened && byPerson) setPicked(undefined);
    seen.current = { count, activeKey: state.activeKey };
  }, [count, state.activeKey, byPerson]);

  // 로그가 저장된 오래된 콘솔을 놓는다.
  useEffect(() => {
    for (const key of spareTabs(entries, machine, state.tabs, state.activeKey)) tabs.close(key);
  }, [entries, machine, state.tabs, state.activeKey, tabs]);

  const nothing = live.length === 0 && past.length === 0 && history.config === "";
  if (nothing && history.failure === undefined) {
    const off = history.list?.enabled === false;
    return (
      <div
        data-testid="run-history-empty"
        className="flex h-full flex-col items-center justify-center gap-2 text-ui-muted-foreground"
      >
        {(history.list || history.projectId === undefined) && <span>{T.empty}</span>}
        {off && <HistoryOff />}
      </div>
    );
  }

  const pick = (to: RunPick, by: "pointer" | "keys") => {
    if (to.kind === "past") return setPicked(to.past);
    setPicked(undefined);
    tabs.activate(to.key);
    if (by === "pointer") requestAnimationFrame(() => tabs.console(to.key)?.focus());
  };
  return (
    <div ref={setRoot} className="flex min-h-0 flex-1">
      <Split
        key={wide ? "row" : "column"}
        direction={wide ? "row" : "column"}
        panes={[
          {
            key: "list",
            min: wide ? 160 : 74,
            sized: wide
              ? { id: "run.history", label: P.runList, initial: { px: 270 } }
              : { id: "run.list.rows", label: P.runListRows, initial: { px: 150 } },
            children: (
              <RunList
                live={live}
                past={past}
                selected={saved?.id ?? (active && runKey(active.machine, active.run.runId))}
                history={history}
                onCleared={() => setPicked(undefined)}
                onPick={pick}
                onEnter={() => !savedRef.current && tabs.active()?.focus()}
              />
            ),
          },
          {
            key: "log",
            min: wide ? 200 : 80,
            children: (
              <>
                {saved && <SavedRun key={saved.id} past={saved} tabs={tabs} />}
                <div className={saved ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
                  <Consoles
                    tabs={tabs}
                    saved={active && past.find((p) => p.tabKey === active.key)}
                  />
                </div>
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

const NONE: readonly RunHistoryEntry[] = [];

/** 기록을 저장하지 않는 설정이다. 끝난 실행은 이 창에 콘솔이 남은 것만 보인다. */
function HistoryOff() {
  const H = useRunStrings().history;
  const { registry } = useKeymap();
  return (
    <>
      <span>{H.off}</span>
      <Button onClick={() => void registry.run("settings.open")}>
        <Settings size={12} aria-hidden />
        {H.openSettings}
      </Button>
    </>
  );
}

/** 콘솔이 있는 실행: 활성 탭의 머리와 콘솔. 숨은 콘솔도 내리지 않는다. */
function Consoles({
  tabs,
  saved,
}: {
  tabs: RunTabs;
  /** 활성 탭이 끝난 실행이면 그 줄. 기록이 아는 것(멈춘 것인가)이 더 자세하다. */
  saved: PastRun | undefined;
}) {
  const T = useRunStrings();
  const terminalT = useProjectStrings().terminal;
  const machineName = useMachineName();
  const locale = useI18n().locales[0];
  const notify = useNotify();
  const state = useStore(tabs.store);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = state.tabs.find((t) => t.key === state.activeKey);
  const fail = (title: string) => (e: unknown) =>
    notify({ level: "error", title, body: e instanceof Error ? e.message : String(e) });
  const rerun = async (key: string) => {
    setBusy(true);
    await tabs.restart(key).catch(fail(T.rerunFailed));
    setBusy(false);
  };
  const again = useSinglePress(() => active && void rerun(active.key));
  const run = active?.run;
  const running = run !== undefined && isLive(run);
  const ended = run && !running ? (saved?.entry ?? entryOf(run)) : undefined;
  return (
    <>
      {active && run && (
        <RunHead
          name={run.name}
          machine={active.machine}
          result={
            <>
              {active.readOnly && running && (
                <span
                  data-testid="run-tab-read-only"
                  title={terminalT.readOnlyHint(machineName(active.machine))}
                  className="flex-none text-ui-muted-foreground"
                >
                  {terminalT.readOnly}
                </span>
              )}
              {running && run.phase && (
                <span data-testid="run-tab-phase" className="flex-none text-ui-muted-foreground">
                  {T.phase(run.phase.kind)}
                </span>
              )}
              {running && run.ready && run.ready.state !== "ready" && (
                <span
                  data-testid="run-tab-ready"
                  className={`flex-none ${run.ready.state === "timedOut" ? "text-ui-warning" : "text-ui-muted-foreground"}`}
                >
                  {run.ready.state === "timedOut" ? T.ready.timedOut : T.ready.waiting}
                </span>
              )}
              {ended && <RunResult entry={ended} />}
              <RunTabPorts run={run} machine={active.machine} />
            </>
          }
          facts={
            <RunFacts
              parts={[
                ended && historyTook(ended, T.history),
                run.launchedBy.kind === "agent"
                  ? T.launchedByAgent(run.launchedBy.client)
                  : undefined,
                T.startedAt(historyTime(run.startedAt, new Date(), locale, T)),
                run.cwd,
              ]}
            />
          }
        >
          <div
            // ← / → 로 단추 사이를 옮긴다(ui/toolbar-keys.ts).
            ref={rovingToolbarRef}
            role="toolbar"
            aria-label={T.toolbar.label}
            className="flex items-center gap-0.5"
          >
            <ToolButton label={T.toolbar.rerun} disabled={busy} onClick={again}>
              <RotateCw size={13} aria-hidden />
            </ToolButton>
            <ToolButton
              label={T.toolbar.stop}
              disabled={!running}
              onClick={() => void tabs.stop(active.key).catch(fail(T.stopFailed))}
            >
              <Square size={12} aria-hidden />
            </ToolButton>
            <ToolButton
              label={T.toolbar.scrollLock}
              pressed={active.scrollLock}
              onClick={() => tabs.setScrollLock(active.key, !active.scrollLock)}
            >
              <Lock size={12} aria-hidden />
            </ToolButton>
            <ToolButton label={T.toolbar.clear} onClick={() => tabs.console(active.key)?.clear()}>
              <Eraser size={13} aria-hidden />
            </ToolButton>
            <ToolButton
              label={T.toolbar.search}
              pressed={searching}
              onClick={() => setSearching((s) => !s)}
            >
              <Search size={13} aria-hidden />
            </ToolButton>
            {/* 기록에 없는 끝난 실행은 여기서만 목록에서 뺄 수 있다. */}
            {ended && !saved?.saved && (
              <ToolButton label={T.closeTab(run.name)} onClick={() => tabs.close(active.key)}>
                <X size={13} aria-hidden />
              </ToolButton>
            )}
          </div>
        </RunHead>
      )}
      <RunWaiting tabs={tabs} />
      {searching && active && (
        <SearchBar
          console={tabs.console(active.key)}
          onClose={() => {
            setSearching(false);
            tabs.console(active.key)?.focus();
          }}
        />
      )}
      <div className="relative min-h-0 flex-1">
        {state.tabs.map((tab) => {
          const runConsole = tabs.console(tab.key);
          return runConsole ? (
            <RunView key={tab.key} runConsole={runConsole} visible={tab.key === state.activeKey} />
          ) : null;
        })}
      </div>
    </>
  );
}

function ToolButton({
  label,
  disabled,
  pressed,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      muted
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** 콘솔의 찾기(xterm search addon). Enter 다음 · ⇧Enter 이전 · Esc 닫기. */
function SearchBar({
  console: runConsole,
  onClose,
}: {
  console: RunConsole | undefined;
  onClose(): void;
}) {
  const T = useRunStrings().search;
  const [text, setText] = useState("");
  const next = () => text !== "" && runConsole?.search.findNext(text);
  const previous = () => text !== "" && runConsole?.search.findPrevious(text);
  return (
    <div className="flex flex-none items-center gap-1 border-b border-ui-border px-1 py-0.5">
      <TextInput
        size="sm"
        aria-label={T.input}
        placeholder={T.input}
        autoFocus
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) previous();
            else next();
          } else if (e.key === "Escape") {
            e.preventDefault();
            runConsole?.search.clearDecorations();
            onClose();
          }
        }}
        className="w-48"
      />
      <ToolButton label={T.previous} onClick={previous}>
        <ArrowUp size={12} aria-hidden />
      </ToolButton>
      <ToolButton label={T.next} onClick={next}>
        <ArrowDown size={12} aria-hidden />
      </ToolButton>
      <ToolButton label={T.close} onClick={onClose}>
        <X size={12} aria-hidden />
      </ToolButton>
    </div>
  );
}

/** 탭 하나의 xterm 자리. 숨은 탭도 내려가지 않고 가려진다 — 화면 버퍼와 스크롤 위치가 남는다. */
function RunView({ runConsole, visible }: { runConsole: RunConsole; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container || !visible) return;
    runConsole.attach(container);
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => runConsole.fitNow());
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [runConsole, visible]);
  const menu = useConsoleMenu(runConsole.view);
  return (
    <>
      <div
        ref={ref}
        data-keymap-context={TERMINAL_FOCUS}
        data-testid="run-view"
        onContextMenu={menu.onContextMenu}
        className="absolute inset-0 bg-(--pw-terminal-background) pt-0.5 pl-1"
        style={{ display: visible ? undefined : "none" }}
      />
      {menu.element}
    </>
  );
}
