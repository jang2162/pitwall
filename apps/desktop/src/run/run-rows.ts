// 「실행」 툴 윈도우의 한 목록(run-list.tsx)에 놓는 끝난 실행의 줄. 두 곳에서 온다.
//
// - 기록(`run.history.list`): 활성 체크아웃 머신의 것만.
// - 이 창의 탭(run-tabs.ts): 콘솔이 남아 있는 것. 막 끝나 기록을 다시 읽기 전이거나, 기록을 저장하지 않거나, 다른 머신의 것은 여기에만 있다.
//
// 둘 다 있으면 한 줄이다 — 콘솔이 남아 있는 동안은 저장된 로그 대신 그 콘솔을 보인다.

import type { RunHistoryEntry, RunInfo } from "@pitwall/rpc-client";

import { isLive, runKey, type RunTab, unsure } from "./run-tabs";

export interface PastRun {
  /** 줄의 열쇠(`runKey`). */
  id: string;
  machine: string;
  entry: RunHistoryEntry;
  /** 이 창에 콘솔이 남아 있다. */
  tabKey?: string;
  /** 기록에 있다. 없으면 탭을 닫을 때 목록에서도 사라진다. */
  saved: boolean;
}

/** 탭의 실행을 기록의 꼴로. */
export function entryOf(run: RunInfo): RunHistoryEntry {
  const by = run.launchedBy;
  return {
    id: 0,
    runId: run.runId,
    config: run.config,
    name: run.name,
    kind: run.kind,
    configType: null,
    launchedBy: by.kind === "agent" ? "agent" : "person",
    client: by.kind === "agent" ? by.client : null,
    worktree: run.worktree,
    cwd: run.cwd,
    profile: run.profile,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    outcome: isLive(run) ? "running" : "exited",
    exit: run.exit,
    stopped: false,
    unexpectedExit: run.unexpectedExit === true,
    restartOf: run.restartOf,
    log: "kept",
    logBytes: 0,
  };
}

/** 끝난 실행, 늦게 시작한 것부터. `config` 가 빈 글이 아니면 그 구성의 것만. */
export function pastRuns(
  entries: readonly RunHistoryEntry[],
  machine: string,
  tabs: readonly RunTab[],
  config: string,
): PastRun[] {
  const open = new Map(tabs.map((t) => [runKey(t.machine, t.run.runId), t]));
  const rows = new Map<string, PastRun>();
  for (const entry of entries) {
    const id = runKey(machine, entry.runId);
    const tab = open.get(id);
    // 도는 것은 위의 묶음에 있다. 기록이 아직 도는 줄로 아는 끝난 실행은 아래에서 탭의 것으로 넣는다.
    if (entry.outcome === "running" || (tab && isLive(tab.run))) continue;
    rows.set(id, { id, machine, entry, tabKey: tab?.key, saved: true });
  }
  for (const [id, tab] of open) {
    if (isLive(tab.run) || rows.has(id) || (config !== "" && tab.run.config !== config)) continue;
    rows.set(id, {
      id,
      machine: tab.machine,
      entry: entryOf(tab.run),
      tabKey: tab.key,
      saved: false,
    });
  }
  return [...rows.values()].sort((a, b) => b.entry.startedAt - a.entry.startedAt);
}

/** 콘솔을 남겨 두는 끝난 실행의 수. */
export const KEPT_CONSOLES = 5;

/**
 * 닫아도 되는 끝난 탭의 열쇠: 저장된 로그가 있고, 보고 있지 않고, 늦게 시작한 `KEPT_CONSOLES` 개에 들지 않는 것. 줄은 기록이 남긴다 —
 * 끝난 실행을 사람이 하나씩 닫지 않아도 콘솔이 쌓이지 않게.
 */
export function spareTabs(
  entries: readonly RunHistoryEntry[],
  machine: string,
  tabs: readonly RunTab[],
  activeKey: string | undefined,
): string[] {
  const kept = new Set(
    entries
      .filter((e) => e.outcome !== "running" && e.log === "kept")
      .map((e) => runKey(machine, e.runId)),
  );
  return tabs
    .filter((t) => !isLive(t.run))
    .sort((a, b) => b.run.startedAt - a.run.startedAt)
    .slice(KEPT_CONSOLES)
    .filter((t) => t.key !== activeKey && kept.has(runKey(t.machine, t.run.runId)))
    .map((t) => t.key);
}

export type RunTone = "danger" | "warning" | "muted";

/** 끝난 결과의 무게. 잘 끝났으면 `undefined` — 줄에 적지 않는다. */
export function endTone(e: RunHistoryEntry): RunTone | undefined {
  if (e.outcome === "unknown" || unsure(e.exit)) return "warning";
  if (e.unexpectedExit) return "danger";
  if (e.stopped || e.exit?.remote?.reason === "stopped") return "muted";
  return e.exit?.code === 0 ? undefined : "danger";
}
