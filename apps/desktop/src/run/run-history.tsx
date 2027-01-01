// 실행 기록(docs/design/22-run-history-plan.md 「화면」): 지난 실행을 읽는 훅과, 고른 실행의 저장된 로그. 목록은 run-list.tsx 가 도는 실행과
// 함께 그린다.
//
// - 자료는 활성 체크아웃 머신의 `run.history.*` 다 — 원격 체크아웃의 기록은 그 머신에 있다. 비밀 값은 Host 가 저장할 때 가렸다.
// - 목록은 실행 탭(run-tabs.ts)이 시작 · 끝을 알 때마다 다시 읽는다.
// - 로그는 콘솔과 같은 xterm 화면에 읽기 전용으로 그린다(레벨 강조 · `파일:줄` 링크). 화면 하나를 줄마다 다시 쓴다 — 줄마다 만들면 ↑ / ↓ 로
//   훑을 때 WebGL 컨텍스트가 쌓인다.
// - 「다시 실행」 은 지금의 구성을 다시 띄운다(첫 실행 확인을 지난다). 그 구성이 없으면 꺼진다. 디버그 세션이었던 줄에는 없다 — 여기서
//   띄우면 디버그가 아니라 실행이 된다.

import type { RunHistoryEntry, RunHistoryList } from "@pitwall/rpc-client";
import { RotateCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHost } from "../checkout/checkout-hosts";
import { MachineMark } from "../checkout/machine-mark";
import { useI18n } from "../i18n/i18n-provider";
import { useNotify } from "../notifications/notifications";
import { useActiveMachine } from "../open-with/active-worktree";
import { useRpcQueryOn } from "../rpc/host";
import { useConsoleMenu } from "../terminal/console-menu";
import { terminalTheme } from "../terminal/terminal-theme";
import { XtermView } from "../terminal/xterm-view";
import { useTheme } from "../theme/theme-switcher";
import { Button } from "../ui/button";
import { useSinglePress } from "../ui/single-press";
import { errorText } from "./run-configs";
import { LevelHighlighter } from "./run-levels";
import { endTone, type PastRun, type RunTone } from "./run-rows";
import { isLive, runBases, type RunTabs } from "./run-tabs";
import { type RunStrings, useRunStrings } from "./strings";

/** 한 번에 읽는 줄 수. 다시 읽을 때는 보이던 만큼(Host 의 상한 200까지) 읽는다. */
const PAGE = 50;
const MAX_PAGE = 200;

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

/** 목록의 시각: 오늘이면 시각만, 그 앞은 날짜만. 자세한 것은 로그 위의 줄이 말한다. */
export function historyDay(at: number, now: Date, locale: string | undefined, T: RunStrings) {
  const full = historyTime(at, now, locale, T);
  const time = new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return full === time || full.startsWith(T.history.yesterday)
    ? full
    : new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** 활성 체크아웃 머신의 지난 실행. */
export function useRunHistory(tabs: RunTabs) {
  const machine = useActiveMachine();
  const { client, projectId } = useCheckoutHost(machine);
  const [list, setList] = useState<RunHistoryList>();
  const [failure, setFailure] = useState<string>();
  const [names, setNames] = useState<readonly (readonly [string, string])[]>([]);
  const [config, setConfig] = useState("");
  const [round, setRound] = useState(0);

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

  /** 이 프로젝트의 기록을 모두 지운다. 이 창에 남은 끝난 실행의 콘솔도 닫는다 — 지운 것이 목록에 남지 않게. */
  const clear = async () => {
    if (!client || projectId === undefined) return;
    await client.call("run.history.clear", { projectId });
    for (const t of tabs.store.getState().tabs)
      if (t.machine === machine && !isLive(t.run)) tabs.close(t.key);
    setList((l) => l && { ...l, entries: [], more: false });
    setConfig("");
    setRound((n) => n + 1);
  };

  return { machine, client, projectId, list, failure, names, config, setConfig, more, clear };
}

export type RunHistoryView = ReturnType<typeof useRunHistory>;

/** 콘솔이 없는 지난 실행: 무엇이 언제 어떻게 끝났는지와 저장된 로그. */
export function SavedRun({ past, tabs }: { past: PastRun; tabs: RunTabs }) {
  const T = useRunStrings();
  const H = T.history;
  const locale = useI18n().locales[0];
  const notify = useNotify();
  const { entry, machine } = past;
  const { client, projectId, key } = useCheckoutHost(machine);
  const [busy, setBusy] = useState(false);
  // 그 구성이 지금 없으면 다시 실행할 수 없다.
  const configs = useRpcQueryOn(
    { client: projectId !== undefined ? client : undefined, key },
    "run.config.list",
    { projectId: projectId ?? "", worktree: entry.worktree },
    { retry: false },
  ).data?.configs;
  const known = configs?.some((c) => c.id === entry.config) ?? false;
  const rerun = async () => {
    setBusy(true);
    try {
      await tabs.startAgain(entry, machine);
    } catch (error) {
      notify({ level: "error", title: T.rerunFailed, body: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  const again = useSinglePress(() => void rerun());
  return (
    <div data-testid="run-history" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <RunHead
        name={entry.name}
        machine={machine}
        facts={
          <RunFacts
            parts={[
              historyTook(entry, H),
              entry.launchedBy === "agent" ? T.launchedByAgent(entry.client) : undefined,
              T.startedAt(historyTime(entry.startedAt, new Date(), locale, T)),
              entry.cwd,
            ]}
          />
        }
        result={<RunResult entry={entry} />}
      >
        {entry.kind !== "debug" && (
          <Button
            data-testid="run-history-rerun"
            disabled={!known || busy}
            title={configs && !known ? H.configGone : undefined}
            onClick={again}
          >
            <RotateCw size={12} aria-hidden />
            {T.toolbar.rerun}
          </Button>
        )}
      </RunHead>
      {entry.log === "kept" ? (
        <SavedLog entry={entry} machine={machine} tabs={tabs} />
      ) : (
        <NoLog text={H.noLog(entry.log)} />
      )}
    </div>
  );
}

const TONES: Readonly<Record<RunTone, string>> = {
  danger: "text-ui-danger",
  warning: "text-ui-warning",
  muted: "text-ui-muted-foreground",
};

/** 로그 위의 결과. 잘 끝난 것도 종료 코드를 적는다. */
export function RunResult({ entry }: { entry: RunHistoryEntry }) {
  const T = useRunStrings();
  const text = historyResult(entry, T);
  return (
    <span data-testid="run-tab-exit" className={`flex-none ${TONES[endTone(entry) ?? "muted"]}`}>
      {entry.unexpectedExit && entry.exit ? `${text} · ${T.exit(entry.exit)}` : text}
    </span>
  );
}

/** 목록의 줄에 적는 결과. 잘 끝났으면 없다. */
export function RunRowResult({ entry }: { entry: RunHistoryEntry }) {
  const T = useRunStrings();
  const tone = endTone(entry);
  return tone && <span className={`flex-none ${TONES[tone]}`}>{historyResult(entry, T)}</span>;
}

export function RunFacts({ parts }: { parts: readonly (string | null | undefined)[] }) {
  const text = parts.filter(Boolean).join(" · ");
  // 60 px 도 남지 않으면 반쪽 글자 대신 아무것도 보이지 않는다: 글이 다음 줄로 넘어가 가려진다.
  return (
    <span className="flex h-[1lh] min-w-0 flex-1 flex-wrap overflow-hidden text-ui-muted-foreground">
      <span aria-hidden className="h-[1lh] w-0" />
      <span className="min-w-0 flex-[1_1_60px] truncate" title={text}>
        {text}
      </span>
    </span>
  );
}

/** 오른쪽 칸의 머리: 이름 · 상태 · 사실, 그리고 오른쪽 끝의 단추. */
export function RunHead({
  name,
  machine,
  result,
  facts,
  children,
}: {
  name: string;
  machine: string;
  result?: ReactNode;
  facts: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-[26px] flex-none items-center gap-2 border-b border-ui-border px-2 py-0.5">
      <span className="max-w-[40%] flex-none truncate font-medium">{name}</span>
      {machine !== LOCAL_MACHINE && <MachineMark machine={machine} />}
      {result}
      {facts}
      <div className="ml-auto flex flex-none items-center gap-0.5">{children}</div>
    </div>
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
