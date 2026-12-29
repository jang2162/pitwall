// 실행 기록(docs/design/22-run-history-plan.md 「화면」): 지난 실행의 목록과, 고른 실행의 저장된 로그. 「실행」 툴 윈도우의 「기록」 탭이 그린다.
//
// - 자료는 활성 체크아웃 머신의 `run.history.*` 다 — 원격 체크아웃의 기록은 그 머신에 있다. 비밀 값은 Host 가 저장할 때 가렸다.
// - 목록은 실행 탭(run-tabs.ts)이 시작 · 끝을 알 때마다 다시 읽는다. 처음에 고른 줄은 새 실행이 생겨도 그대로다 — 읽던 로그가 바뀌지 않게.
// - 로그는 콘솔과 같은 xterm 화면에 읽기 전용으로 그린다(레벨 강조 · `파일:줄` 링크). 화면 하나를 줄마다 다시 쓴다 — 줄마다 만들면 ↑ / ↓ 로
//   훑을 때 WebGL 컨텍스트가 쌓인다.
// - 「다시 실행」 은 지금의 구성을 다시 띄운다(첫 실행 확인을 지난다). 그 구성이 없으면 꺼진다. 디버그 세션이었던 줄에는 없다 — 여기서
//   띄우면 디버그가 아니라 실행이 된다.

import { NativeSelect } from "@develma/ui";
import type { RunHistoryEntry, RunHistoryList } from "@pitwall/rpc-client";
import { Bot, RotateCw, Settings, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHost } from "../checkout/checkout-hosts";
import { MachineMark } from "../checkout/machine-mark";
import { useI18n } from "../i18n/i18n-provider";
import { useKeymap } from "../keymap/keymap-provider";
import { useNotify } from "../notifications/notifications";
import { useActiveMachine } from "../open-with/active-worktree";
import { useRpcQueryOn } from "../rpc/host";
import { terminalTheme } from "../terminal/terminal-theme";
import { useConsoleMenu } from "../terminal/console-menu";
import { XtermView } from "../terminal/xterm-view";
import { useTheme } from "../theme/theme-switcher";
import { Button } from "../ui/button";
import { useProjectStrings } from "../layout/strings";
import { FOCUS_RING_THIN } from "../ui/focus-ring";
import { Split } from "../ui/split";
import { ConfirmDialog } from "../ui/dialog";
import { errorText } from "./run-configs";
import { LevelHighlighter } from "./run-levels";
import { runBases, type RunTabs, unsure } from "./run-tabs";
import { type RunStrings, useRunStrings } from "./strings";

/** 한 번에 읽는 줄 수. 다시 읽을 때는 보이던 만큼(Host 의 상한 200까지) 읽는다. */
const PAGE = 50;
const MAX_PAGE = 200;

/** 상태 점의 색. 결과를 모르는 것은 실패로 보이지 않게 경고색이다. */
function dotClass(e: RunHistoryEntry): string {
  if (e.outcome === "running") return "bg-git-added";
  if (e.outcome === "unknown" || unsure(e.exit)) return "bg-[var(--pw-diagnostic-warning)]";
  return e.exit?.code === 0 || (e.stopped && !e.unexpectedExit)
    ? "bg-ui-muted-foreground"
    : "bg-[var(--pw-diagnostic-error)]";
}

/** 결과의 글. */
export function historyResult(e: RunHistoryEntry, T: RunStrings): string {
  if (e.outcome === "running") return T.state("running");
  if (e.outcome === "unknown") return T.history.unknown;
  if (e.unexpectedExit) return T.ready.unexpected;
  if (e.exit?.remote) return T.exit(e.exit);
  if (e.stopped) return T.history.stopped;
  return T.exit(e.exit ?? { code: null, signal: null });
}

/** 시작 시각: 오늘이면 시각만, 어제면 「어제」, 그 앞은 날짜. */
export function historyTime(at: number, now: Date, locale: string | undefined, T: RunStrings) {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (day(date) === day(now)) return time;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day(date) === yesterday.getTime()) return `${T.history.yesterday} ${time}`;
  return `${date.toLocaleDateString(locale, { month: "short", day: "numeric" })} ${time}`;
}

/** 걸린 시간. 끝을 모르면 `undefined`. */
export function historyTook(e: RunHistoryEntry, T: RunStrings["history"]): string | undefined {
  if (e.endedAt === null) return undefined;
  const s = Math.max(1, Math.round((e.endedAt - e.startedAt) / 1000));
  if (s < 60) return T.seconds(s);
  if (s < 3600) return T.minutes(Math.floor(s / 60), s % 60);
  return T.hours(Math.floor(s / 3600), Math.floor((s % 3600) / 60));
}

export function RunHistory({ tabs }: { tabs: RunTabs }) {
  const T = useRunStrings();
  const P = useProjectStrings().panes;
  const H = T.history;
  const locale = useI18n().locales[0];
  const notify = useNotify();
  const { registry } = useKeymap();
  const machine = useActiveMachine();
  const connection = useCheckoutHost(machine);
  const { client, projectId } = connection;
  const [list, setList] = useState<RunHistoryList>();
  const [failure, setFailure] = useState<string>();
  const [names, setNames] = useState<readonly (readonly [string, string])[]>([]);
  const [config, setConfig] = useState("");
  const [picked, setPicked] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const rowId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  // 그 머신에서 실행이 시작하거나 끝나면 다시 읽는다.
  const changes = useStore(tabs.store, (s) =>
    s.tabs
      .filter((t) => t.machine === machine)
      .map((t) => `${t.run.runId}:${t.run.state}`)
      .join(" "),
  );
  // 앞 요청의 늦은 답이 새 목록을 덮지 않게.
  const asked = useRef(0);
  const shown = useRef(0);
  shown.current = list?.entries.length ?? 0;
  // 다른 머신 · 프로젝트의 줄을 새 자리의 것으로 보이지 않게 비운다.
  useEffect(() => {
    setList(undefined);
    setNames([]);
    setConfig("");
    setPicked(undefined);
  }, [client, projectId]);
  useEffect(() => {
    if (!client || projectId === undefined) return;
    const mine = ++asked.current;
    client
      .call("run.history.list", {
        projectId,
        config: config === "" ? null : config,
        limit: Math.min(MAX_PAGE, Math.max(PAGE, shown.current)),
      })
      .then((next) => {
        if (mine !== asked.current) return;
        setList(next);
        setFailure(undefined);
        setPicked((p) => p ?? next.entries[0]?.runId);
        if (config === "")
          setNames([...new Map(next.entries.map((e) => [e.config, e.name] as const))]);
      })
      .catch((e: unknown) => mine === asked.current && setFailure(errorText(e)));
  }, [client, projectId, config, changes, round]);

  const more = async () => {
    const last = list?.entries.at(-1);
    if (!client || projectId === undefined || !last) return;
    const mine = ++asked.current;
    try {
      const next = await client.call("run.history.list", {
        projectId,
        config: config === "" ? null : config,
        before: last.id,
        limit: PAGE,
      });
      if (mine !== asked.current) return;
      setList((l) => l && { ...next, entries: [...l.entries, ...next.entries] });
    } catch (e) {
      if (mine === asked.current) setFailure(errorText(e));
    }
  };

  const entries = list?.entries ?? [];
  const at = Math.max(
    0,
    entries.findIndex((e) => e.runId === picked),
  );
  const active = entries[at];
  // 그 구성이 아직 있는가 — 줄의 워크트리에서 읽는다.
  const configs = useRpcQueryOn(
    { client: active && projectId !== undefined ? client : undefined, key: connection.key },
    "run.config.list",
    { projectId: projectId ?? "", worktree: active?.worktree ?? null },
    { retry: false },
  ).data?.configs;
  const known = configs?.some((c) => c.id === active?.config) ?? false;

  const move = (e: KeyboardEvent) => {
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[e.key];
    if (to === undefined || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    const next = entries[Math.min(entries.length - 1, Math.max(0, to))];
    if (!next) return;
    setPicked(next.runId);
    listRef.current
      ?.querySelector(`[data-history-row="${CSS.escape(next.runId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const rerun = async (e: RunHistoryEntry) => {
    setBusy(true);
    try {
      await tabs.startAgain(e, machine);
    } catch (error) {
      notify({ level: "error", title: T.rerunFailed, body: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    if (!client || projectId === undefined) return;
    try {
      await client.call("run.history.clear", { projectId });
      setPicked(undefined);
      setConfig("");
      setRound((n) => n + 1);
    } catch (e) {
      notify({ level: "error", title: H.clearFailed, body: errorText(e) });
    }
  };

  if (!list)
    return (
      <div className="flex flex-1 items-center justify-center text-ui-muted-foreground">
        {failure !== undefined && (
          <span role="alert" className="text-ui-danger">
            {H.listFailed(failure)}
          </span>
        )}
      </div>
    );
  if (entries.length === 0 && config === "")
    return (
      <div
        data-testid="run-history-empty"
        className="flex flex-1 flex-col items-center justify-center gap-2 text-ui-muted-foreground"
      >
        <span>{list.enabled ? H.empty : H.off}</span>
        {!list.enabled && (
          <Button onClick={() => void registry.run("settings.open")}>
            <Settings size={12} aria-hidden />
            {H.openSettings}
          </Button>
        )}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1" data-testid="run-history">
      <Split
        direction="row"
        panes={[
          {
            key: "list",
            min: 160,
            sized: { id: "run.history", label: P.runHistory, initial: { px: 320 } },
            children: (
              <>
                <div className="flex flex-none items-center gap-1 border-b border-ui-border px-1 py-0.5">
                  <NativeSelect
                    size="sm"
                    aria-label={H.filter}
                    value={config}
                    onChange={(e) => setConfig(e.target.value)}
                  >
                    <option value="">{H.all}</option>
                    {names.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </NativeSelect>
                  {machine !== LOCAL_MACHINE && <MachineMark machine={machine} />}
                  <Button
                    variant="ghost"
                    size="icon"
                    muted
                    className="ml-auto"
                    aria-label={H.clear}
                    onClick={() => setClearing(true)}
                  >
                    <Trash2 size={13} aria-hidden />
                  </Button>
                </div>
                {failure !== undefined && (
                  <p role="alert" className="flex-none px-2 py-1 text-ui-danger">
                    {H.listFailed(failure)}
                  </p>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <ul
                    ref={listRef}
                    role="listbox"
                    tabIndex={0}
                    aria-label={H.title}
                    aria-activedescendant={active ? `${rowId}-${active.runId}` : undefined}
                    onKeyDown={move}
                    className={`${FOCUS_RING_THIN} focus-visible:ring-inset`}
                  >
                    {entries.map((e) => (
                      <HistoryRow
                        key={e.runId}
                        id={`${rowId}-${e.runId}`}
                        entry={e}
                        selected={e === active}
                        locale={locale}
                        onSelect={() => setPicked(e.runId)}
                      />
                    ))}
                  </ul>
                  {list.more && (
                    <Button variant="ghost" className="m-1" onClick={() => void more()}>
                      {H.more}
                    </Button>
                  )}
                </div>
              </>
            ),
          },
          {
            key: "log",
            min: 200,
            children: active && (
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex flex-none items-center gap-2 border-b border-ui-border px-2 py-0.5">
                  <span className="flex-none font-medium">{active.name}</span>
                  <span className="truncate text-ui-muted-foreground">
                    {[
                      active.launchedBy === "agent" ? T.launchedByAgent(active.client) : undefined,
                      T.startedAt(historyTime(active.startedAt, new Date(), locale, T)),
                      active.cwd,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {active.outcome !== "running" && active.kind !== "debug" && (
                    <Button
                      className="ml-auto flex-none"
                      data-testid="run-history-rerun"
                      disabled={!known || busy}
                      title={configs && !known ? H.configGone : undefined}
                      onClick={() => void rerun(active)}
                    >
                      <RotateCw size={12} aria-hidden />
                      {T.toolbar.rerun}
                    </Button>
                  )}
                </div>
                {active.log === "kept" ? (
                  <SavedLog entry={active} machine={machine} tabs={tabs} />
                ) : (
                  <NoLog text={H.noLog(active.log)} />
                )}
              </div>
            ),
          },
        ]}
      />
      {clearing && (
        <ConfirmDialog
          danger
          testId="run-history-clear"
          title={H.clearTitle}
          description={H.clearBody}
          confirmLabel={H.clearConfirm}
          cancelLabel={T.close.cancel}
          onAnswer={(ok) => {
            setClearing(false);
            if (ok) void clear();
          }}
        />
      )}
    </div>
  );
}

function HistoryRow({
  id,
  entry: e,
  selected,
  locale,
  onSelect,
}: {
  id: string;
  entry: RunHistoryEntry;
  selected: boolean;
  locale: string | undefined;
  onSelect(): void;
}) {
  const T = useRunStrings();
  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      data-history-row={e.runId}
      onClick={onSelect}
      className={`flex cursor-default flex-col gap-0.5 px-2 py-1 ${selected ? "bg-ui-active text-ui-foreground" : "hover:bg-ui-hover"}`}
    >
      <span className="flex items-center gap-1.5">
        <span aria-hidden className={`size-1.5 flex-none rounded-full ${dotClass(e)}`} />
        <span className="truncate">{e.name}</span>
        <span className="ml-auto flex-none text-ui-muted-foreground">{historyResult(e, T)}</span>
      </span>
      <span className="flex items-center gap-1 pl-3 text-ui-muted-foreground">
        {e.launchedBy === "agent" && <Bot size={11} aria-label={T.launchedByAgent(e.client)} />}
        {[historyTime(e.startedAt, new Date(), locale, T), historyTook(e, T.history)]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </li>
  );
}

function NoLog({ text }: { text: string }) {
  return (
    <div className="flex flex-1 items-center justify-center text-ui-muted-foreground">{text}</div>
  );
}

/** 저장된 로그. */
function SavedLog({
  entry,
  machine,
  tabs,
}: {
  entry: RunHistoryEntry;
  machine: string;
  tabs: RunTabs;
}) {
  const H = useRunStrings().history;
  const { client, projectId } = useCheckoutHost(machine);
  const theme = useTheme((s) => s.theme);
  const appearance = useTheme((s) => s.appearance);
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ entry, machine });
  latest.current = { entry, machine };
  const [screen, setScreen] = useState<{ view: XtermView; levels: LevelHighlighter }>();
  const [failure, setFailure] = useState<string>();
  const menu = useConsoleMenu(screen?.view);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const view = new XtermView(
      () => tabs.linkDeps(latest.current.machine),
      {},
      {
        bases: async () => runBases(latest.current.entry),
        worktree: () => latest.current.entry.worktree ?? undefined,
      },
      { cursorBlink: false, allowProposedApi: true },
    );
    view.term.options.disableStdin = true;
    const levels = new LevelHighlighter(view.term);
    view.attach(container);
    view.fitNow();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => view.fitNow());
    });
    observer.observe(container);
    setScreen({ view, levels });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      levels.reset();
      view.dispose();
    };
  }, [tabs]);

  useEffect(() => {
    const values = theme.variants[appearance];
    if (!screen || !values) return;
    screen.view.setTheme(terminalTheme(values));
    screen.levels.setTheme(terminalTheme(values));
  }, [screen, theme, appearance]);

  const { runId } = entry;
  useEffect(() => {
    if (!screen || !client || projectId === undefined) return;
    let live = true;
    screen.levels.reset();
    screen.view.term.reset();
    setFailure(undefined);
    client
      .call("run.history.log", { projectId, runId })
      .then(({ entry: now, data }) => {
        if (!live) return;
        // 목록을 읽은 뒤에 기한이 지나 지워졌다.
        if (data === null) return setFailure(H.noLog(now.log === "kept" ? "failed" : now.log));
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        screen.view.term.write(bytes, () => {
          if (!live) return;
          screen.levels.scan();
          screen.levels.flush();
        });
      })
      .catch((e: unknown) => live && setFailure(H.logFailed(errorText(e))));
    return () => {
      live = false;
    };
  }, [screen, client, projectId, runId, H]);

  return (
    <div className="relative flex min-h-0 flex-1 bg-(--pw-terminal-background)">
      <div
        ref={ref}
        data-testid="run-history-log"
        data-run-id={runId}
        onContextMenu={menu.onContextMenu}
        className={`absolute inset-0 pt-0.5 pl-1 ${failure === undefined ? "" : "invisible"}`}
      />
      {menu.element}
      {failure !== undefined && <NoLog text={failure} />}
    </div>
  );
}
