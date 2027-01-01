// 「실행」 툴 윈도우의 왼쪽: 도는 실행과 지난 실행을 한 목록으로. 위가 도는 것(이 창이 아는 모든 머신), 아래가 끝난 것이다.
//
// - 줄은 24 px 한 줄이다: 상태 점 · 이름 · (에이전트) · (머신) · (포트) · 시각. 실패한 것은 결과를 적고, 잘 끝난 것은 적지 않는다 — 걸린 시간과
//   「종료 코드 0」 은 고른 실행의 로그 위에 있다.
// - ↑ / ↓ · Home · End 가 두 묶음을 이어서 오간다. 옮긴 줄이 바로 보이고 포커스는 목록에 남는다. Enter 는 그 콘솔로 간다.
// - 멈추는 단추는 여기에 없다(로그 위에 있다). 여기의 휴지통은 기록을 모두 지우는 것뿐이고, 묻고 나서 지운다.

import { NativeSelect } from "@develma/ui";
import type { RunHistoryEntry, RunInfo } from "@pitwall/rpc-client";
import { Bot, Trash2 } from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { MachineMark } from "../checkout/machine-mark";
import { useI18n } from "../i18n/i18n-provider";
import { useNotify } from "../notifications/notifications";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { FOCUS_RING_THIN } from "../ui/focus-ring";
import { StatusDot, type StatusTone } from "../ui/status-dot";
import { errorText } from "./run-configs";
import {
  historyDay,
  historyResult,
  historyTime,
  historyTook,
  type RunHistoryView,
  RunRowResult,
} from "./run-history";
import { endTone, type PastRun } from "./run-rows";
import { runKey, type RunTab } from "./run-tabs";
import { type RunStrings, useRunStrings } from "./strings";

const GROUP =
  "flex h-[26px] flex-none items-center gap-1.5 px-2 font-semibold text-ui-muted-foreground";
const ROW = "flex h-[24px] cursor-default items-center gap-1.5 px-2";
const END = "ml-auto flex-none text-ui-muted-foreground tabular-nums";
/** 줄에 적는 포트의 수. 나머지는 수로 적는다 — 모두는 로그 위에 있다. */
const PORTS = 2;

export type RunPick = { kind: "tab"; key: string } | { kind: "past"; past: PastRun };

/** 줄 하나. `id` 는 두 묶음을 통틀어 하나다. */
interface Row {
  id: string;
  pick: RunPick;
}

/** 도는 줄의 풍선 도움말: 상태 · 누가 띄웠는지 · 시작 시각 · 작업 폴더. */
export function runTabTitle(run: RunInfo, T: RunStrings, locale: string | undefined): string {
  const by =
    run.launchedBy.kind === "agent" ? T.launchedByAgent(run.launchedBy.client) : T.launchedByWindow;
  return [run.name, T.state(run.state), by, T.startedAt(startedAt(run, locale)), run.cwd]
    .filter(Boolean)
    .join("\n");
}

export function startedAt(run: RunInfo, locale: string | undefined): string {
  return new Date(run.startedAt).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function RunList({
  live,
  past,
  selected,
  history,
  onCleared,
  onPick,
  onEnter,
}: {
  live: readonly RunTab[];
  past: readonly PastRun[];
  /** 고른 줄의 열쇠(`runKey`). */
  selected: string | undefined;
  history: RunHistoryView;
  /** 기록을 모두 지웠다. */
  onCleared(): void;
  /** `by` 가 `pointer` 면 사람이 눌렀다 — 콘솔로 포커스를 옮겨도 된다. */
  onPick(pick: RunPick, by: "pointer" | "keys"): void;
  onEnter(): void;
}) {
  const T = useRunStrings();
  const H = T.history;
  const notify = useNotify();
  const locale = useI18n().locales[0];
  const base = useId();
  const liveList = useRef<HTMLUListElement>(null);
  const pastList = useRef<HTMLUListElement>(null);
  const [clearing, setClearing] = useState(false);
  const { machine, failure, names, config } = history;

  const idOf = (t: RunTab) => runKey(t.machine, t.run.runId);
  const rows: Row[] = [
    ...live.map((t) => ({ id: idOf(t), pick: { kind: "tab" as const, key: t.key } })),
    ...past.map((p) => ({
      id: p.id,
      pick:
        p.tabKey !== undefined
          ? { kind: "tab" as const, key: p.tabKey }
          : { kind: "past" as const, past: p },
    })),
  ];
  const at = rows.findIndex((r) => r.id === selected);
  const domId = (id: string) => `${base}-${id}`;
  const inLive = at >= 0 && at < live.length;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      return onEnter();
    }
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = Math.min(rows.length - 1, Math.max(0, to));
    const row = rows[next];
    if (!row) return;
    onPick(row.pick, "keys");
    const list = (next < live.length ? liveList : pastList).current;
    list?.focus();
    list
      ?.querySelector(`[id="${CSS.escape(domId(row.id))}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const clear = async () => {
    try {
      await history.clear();
      onCleared();
    } catch (e) {
      notify({ level: "error", title: H.clearFailed, body: errorText(e) });
    }
  };

  /** Tab 은 고른 줄이 있는 묶음으로 들어간다. */
  const list = (own: boolean, label: string) => ({
    role: "listbox",
    "aria-labelledby": label,
    tabIndex: own ? 0 : -1,
    "aria-activedescendant": own && at >= 0 ? domId(rows[at]!.id) : undefined,
    onKeyDown,
    className: `flex-none ${FOCUS_RING_THIN} focus-visible:ring-inset`,
  });
  const look = (on: boolean) =>
    `${ROW} ${on ? "bg-ui-active text-ui-foreground" : "hover:bg-ui-hover"}`;

  return (
    <div data-testid="run-list" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {live.length > 0 && (
        <>
          <h3 id={`${base}-live`} className={GROUP}>
            {H.live} <span className="font-normal tabular-nums">{live.length}</span>
          </h3>
          <ul ref={liveList} {...list(inLive || past.length === 0, `${base}-live`)}>
            {live.map((t) => {
              const on = idOf(t) === selected;
              const { run } = t;
              return (
                <li
                  key={t.key}
                  id={domId(idOf(t))}
                  role="option"
                  aria-selected={on}
                  data-testid="run-tab"
                  data-run-id={run.runId}
                  data-machine-tab={t.machine}
                  data-read-only={t.readOnly || undefined}
                  data-state={run.state}
                  data-launched-by={run.launchedBy.kind}
                  title={runTabTitle(run, T, locale)}
                  onClick={() => onPick({ kind: "tab", key: t.key }, "pointer")}
                  className={look(on)}
                >
                  <LiveDot run={run} />
                  <span className="truncate">{run.name}</span>
                  {run.launchedBy.kind === "agent" && <ByAgent client={run.launchedBy.client} />}
                  {t.machine !== LOCAL_MACHINE && <MachineMark machine={t.machine} />}
                  {run.ports.length > 0 && (
                    <span className="flex-none font-mono text-ui-xs text-ui-muted-foreground">
                      {run.ports
                        .slice(0, PORTS)
                        .map((p) => T.port.label(p.port))
                        .join(" ")}
                      {run.ports.length > PORTS && ` +${run.ports.length - PORTS}`}
                    </span>
                  )}
                  <span className={END}>
                    <LiveEnd run={run} />
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {(past.length > 0 || config !== "" || failure !== undefined) && (
        <div className={`${GROUP} sticky top-0 bg-ui-panel pr-1`}>
          <h3 id={`${base}-past`} className="flex-1 truncate">
            {H.past}
          </h3>
          {/* 구성이 하나뿐이면 거를 것이 없다. */}
          {(names.length > 1 || config !== "") && (
            <NativeSelect
              size="sm"
              aria-label={H.filter}
              value={config}
              onChange={(e) => history.setConfig(e.target.value)}
              className="max-w-[160px] min-w-0"
            >
              <option value="">{H.all}</option>
              {names.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          )}
          {machine !== LOCAL_MACHINE && <MachineMark machine={machine} />}
          <Button
            variant="ghost"
            size="icon"
            muted
            aria-label={H.clear}
            title={H.clear}
            onClick={() => setClearing(true)}
          >
            <Trash2 size={13} aria-hidden />
          </Button>
        </div>
      )}
      {failure !== undefined && (
        <p role="alert" className="flex-none px-2 py-1 text-ui-danger">
          {H.listFailed(failure)}
        </p>
      )}
      {past.length > 0 && (
        <ul ref={pastList} {...list(!inLive, `${base}-past`)}>
          {past.map((p) => {
            const { entry } = p;
            const on = p.id === selected;
            const time = historyDay(entry.startedAt, new Date(), locale, T);
            return (
              <li
                key={p.id}
                id={domId(p.id)}
                role="option"
                aria-selected={on}
                data-testid={p.tabKey !== undefined ? "run-tab" : undefined}
                data-run-id={entry.runId}
                data-history-row={entry.runId}
                data-machine-tab={p.machine}
                data-launched-by={entry.launchedBy}
                data-state="exited"
                title={pastTitle(entry, T, locale)}
                onClick={() =>
                  onPick(
                    p.tabKey !== undefined
                      ? { kind: "tab", key: p.tabKey }
                      : { kind: "past", past: p },
                    "pointer",
                  )
                }
                className={look(on)}
              >
                <StatusDot
                  tone={PAST_TONE[endTone(entry) ?? "muted"]}
                  label={historyResult(entry, T)}
                />
                <span className="truncate">{entry.name}</span>
                {entry.launchedBy === "agent" && <ByAgent client={entry.client} />}
                {p.machine !== LOCAL_MACHINE && p.machine !== machine && (
                  <MachineMark machine={p.machine} />
                )}
                <span className={`${END} flex items-center gap-2`}>
                  <RunRowResult entry={entry} />
                  {time}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {history.list?.more && (
        <Button
          variant="ghost"
          className="m-1 flex-none self-start"
          onClick={() => void history.more()}
        >
          {H.more}
        </Button>
      )}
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

/** 도는 실행이 지금 무엇을 기다리는가. 그냥 돌고 있으면 `undefined`. */
function waitingFor(run: RunInfo, T: RunStrings): { text: string; tone: StatusTone } | undefined {
  if (run.state === "stopping") return { text: T.state("stopping"), tone: "busy" };
  if (run.phase) return { text: T.phase(run.phase.kind), tone: "busy" };
  if (run.ready?.state === "waiting") return { text: T.ready.waiting, tone: "busy" };
  if (run.ready?.state === "timedOut") return { text: T.ready.timedOut, tone: "warning" };
  return undefined;
}

function LiveDot({ run }: { run: RunInfo }) {
  const T = useRunStrings();
  const waiting = waitingFor(run, T);
  return <StatusDot tone={waiting?.tone ?? "on"} label={waiting?.text ?? T.state(run.state)} />;
}

/** 줄의 끝: 기다리는 것이 있으면 그것, 없으면 시작한 시각. */
function LiveEnd({ run }: { run: RunInfo }) {
  const T = useRunStrings();
  const locale = useI18n().locales[0];
  return waitingFor(run, T)?.text ?? historyDay(run.startedAt, new Date(), locale, T);
}

function ByAgent({ client }: { client: string | null }) {
  const T = useRunStrings();
  return (
    <Bot
      size={11}
      aria-label={T.launchedByAgent(client)}
      className="flex-none text-ui-muted-foreground"
    />
  );
}

/** 줄에 다 적지 못한 것. */
function pastTitle(e: RunHistoryEntry, T: RunStrings, locale: string | undefined): string {
  return [
    e.name,
    historyResult(e, T),
    historyTook(e, T.history),
    e.launchedBy === "agent" ? T.launchedByAgent(e.client) : undefined,
    T.startedAt(historyTime(e.startedAt, new Date(), locale, T)),
    e.cwd,
  ]
    .filter(Boolean)
    .join("\n");
}

const PAST_TONE = { danger: "danger", warning: "warning", muted: "off" } as const satisfies Record<
  string,
  StatusTone
>;
