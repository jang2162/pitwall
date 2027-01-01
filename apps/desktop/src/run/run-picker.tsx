// 실행 선택기 · 실행 액션(17-m6-plan M6-07 ① ② — 10-ui.md 「S4」 의 타이틀바 `▶ <구성> ▾ ▶ 🐞 ■`).
//
// - 툴바(layout/project-toolbar.tsx 의 `[data-toolbar-run]` 자리)에 구성 이름 단추(▾ — 고르기 팝업) · 실행 · 디버그(M6-18 전에는 꺼짐) · 중지.
// - 고르기 팝업은 세 묶음이다: 쓸 수 있는 구성(프로필이 있으면 프로필마다 한 줄) · 감지된 태스크 · 쓸 수 없는 구성(까닭 — 고를 수
//   없다). 감지된 태스크는 바로 띄우지 않고 「구성으로 저장」 이다(코디네이터 판정 2026-11-19 — `run.start` 가 감지 열쇠를 받지
//   않는다). gradle · maven · mise 태스크는 「태스크 읽기」 를 누를 때만 읽는다(D70).
//   쓸 수 있는 구성의 줄은 앞의 ▶ 가 고르고 바로 띄우고, 이름은 고르기만 한다.
// - 띄우기는 `run.start`(첫 실행 확인 — run-confirm.ts), `sql` 구성은 `run.sql.start`(위험 확인 — sql-run.ts). 띄운 실행은 곧바로
//   「실행」 툴 윈도우의 탭이 된다(`windowRuns().upsert`, M6-06).
// - **대상 체크아웃**(18-m7-plan M7-14 ①): 구성 이름 앞의 고르기(run/target.tsx — 기본 활성 체크아웃)가 고른 체크아웃의 머신 연결로
//   구성 목록을 읽고 `run.start { projectId, worktree }` 를 보낸다 — 그 머신의 실행 구성 · 런타임 환경 · 신뢰로 돈다. 「사람이 본
//   구성」 기록(M6-11)도 그 머신의 `state.db` 에 남는다(그 머신 Host 가 쓴다). 첫 실행 확인(7001) · 위험 확인의 문장에 그 머신 이름이
//   든다. 디버그는 활성 체크아웃의 연결로 열리므로(src/debug) 대상이 활성 체크아웃이 아니면 꺼진다 — 다른 머신으로 보내지 않는다.

import type { DockviewApi } from "dockview-react";
import type { RunConfigEntry, RunInfo, RunSqlConfirmRequired } from "@pitwall/rpc-client";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Command } from "cmdk";
import { Bug, ChevronDown, Play, Square, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";

import { useRiskConfirm } from "../db/safety/risk-confirm";
import { startOrInstallAdapter } from "../debug/adapter-install";
import {
  useKeymap,
  useKeymapPopup,
  useRegisterActions,
  useSearchSource,
} from "../keymap/keymap-provider";
import { showPanel } from "../layout/project-layout";
import { useNotify } from "../notifications/notifications";
import { windowDebug } from "../debug/debug-session";
import { type Checkout, LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHost } from "../checkout/checkout-hosts";
import { useRpcQueryOn } from "../rpc/host";
import { activeCheckout } from "../open-with/active-worktree";
import { TargetMachineProvider, useMachineName } from "../checkout/machine-mark";
import { useToolConfirm } from "../tools/confirm-dialog";
import { changeTool, type ToolsCall } from "../tools/install";
import { useToolsStrings } from "../tools/strings";
import { Button } from "../ui/button";
import { GROUP_HEADING_CLASS, SEARCH_ITEM_CLASS, SearchPopup } from "../ui/search-popup";
import { formOf, formOfEntry, idFromName, newForm } from "./config-form";
import { openRunConfigEditor, RunConfigEditorHost } from "./config-editor";
import { runActions } from "./run-actions";
import { confirmAskerOn, withRunConfirms } from "./run-confirm";
import { RunConfirmHost } from "./run-confirm-dialog";
import { errorText, type RunConfigs, sqlConnectionsOf, windowRunConfigs } from "./run-configs";
import { runSearchSource } from "./run-search";
import { isLive, type RunTabs, windowRuns } from "./run-tabs";
import { sqlRunQuestion, startSqlRun } from "./sql-run";
import { type RunStrings, useRunStrings } from "./strings";
import {
  createTargetStore,
  currentTarget,
  sameCheckout,
  TargetChooser,
  type TargetState,
  useActiveCheckout,
  useTarget,
  useWindowMachines,
} from "./target";
import type { StoreApi } from "zustand/vanilla";
import { checkoutArg } from "../terminal/terminal-tool-window";
import { pageDocument } from "../window/app-windows";

const windowTarget = createTargetStore();
/** 이 창의 「실행할 체크아웃」(기본 활성 체크아웃 — run/target.tsx). */
export function runTarget(): StoreApi<TargetState> {
  return windowTarget;
}

/** 파일 경로의 마지막 이름. */
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** 보이는 이름(프로필이 있으면 함께). */
function targetLabel(T: RunStrings["picker"], entry: RunConfigEntry, profile: string | null) {
  const name = entry.config.name || entry.id;
  return profile === null ? name : T.withProfile(name, profile);
}

/**
 * 멈출 실행의 탭: 활성 탭이 돌고 있으면 그것, 아니면 지금 구성의 가장 늦게 띄운 실행, 아니면 가장 늦게 띄운 실행. 탭의 열쇠(`key`)를
 * 돌려준다(`RunTabs.stop` 이 받는다).
 */
export function runToStop(tabs: RunTabs, configId: string | undefined): string | undefined {
  const { tabs: all, activeKey } = tabs.store.getState();
  const active = all.find((t) => t.key === activeKey);
  if (active && isLive(active.run)) return active.key;
  const live = all.filter((t) => isLive(t.run)).sort((a, b) => b.run.startedAt - a.run.startedAt);
  return (live.find((t) => t.run.config === configId) ?? live[0])?.key;
}

/** 타이틀바 · 팝업 · 액션이 함께 쓰는 띄우기. `machine` 은 구성 목록을 읽은(띄울) 체크아웃의 머신. */
function useLauncher(
  configs: RunConfigs,
  tabs: RunTabs,
  api: DockviewApi | undefined,
  machine: string,
  /** 디버그를 이 창에서 열 수 있는가 — 대상이 활성 체크아웃일 때만(`debugHere` — 툴바 · 키 · 메뉴가 같은 판정). */
  debugHere: () => boolean,
) {
  const T = useRunStrings().picker;
  const toolsT = useToolsStrings();
  const notify = useNotify();
  const risk = useRiskConfirm();
  const { client } = useCheckoutHost(machine);
  const machineName = useMachineName();
  const toolsCall = useMemo<ToolsCall | undefined>(
    () => (client ? (method, params) => client.call(method, params) : undefined),
    [client],
  );
  // 디버그 어댑터 설치 확인(실기 F-1): 설정 > 도구 · 언어 서버 배너와 같은 확인 창. 설치는 구성을 읽은 머신의 연결로 가므로
  // (`changeTool(place.client …)`) 그 머신의 설치기가 그 머신에서 받는다 — 확인 창에 그 머신 이름(M7-21 ③ · 결정 M7-D7).
  const toolConfirm = useToolConfirm(
    toolsCall,
    (url) => void openUrl(url).catch(() => {}),
    machine,
  );
  const askSql = useCallback(
    async (data: RunSqlConfirmRequired) => {
      const answer = await risk.confirm(sqlRunQuestion(data));
      return answer === undefined || answer === "busy" ? undefined : answer;
    },
    [risk],
  );
  const launch = useCallback(
    async (entry: RunConfigEntry, profile: string | null) => {
      const place = configs.place();
      if (!place) return;
      const { client, projectId, worktree } = place;
      try {
        let run: RunInfo | undefined;
        if (entry.config.type === "sql" && (entry.config.before ?? []).length === 0) {
          const started = await startSqlRun(
            (params) => client.call("run.sql.start", params),
            // 구성의 연결을 싣는다 — 원격 체크아웃이면 Desktop 의 비밀 관문이 이 연결의 비밀에만 답한다(M7-33).
            { projectId, worktree, configId: entry.id, connectionId: entry.config.connection },
            risk.confirm,
          );
          run = started.kind === "started" ? started.run : undefined;
        } else {
          // 사슬(`before` · 복합 구성)이면 `sql` 단계의 위험 확인도 이 루프가 받는다(run-confirm.ts).
          run = await withRunConfirms(
            (confirmed, sqlConfirmed) =>
              client.call("run.start", {
                projectId,
                worktree,
                configId: entry.id,
                profile,
                confirmed,
                sqlConfirmed,
                // 사슬의 `sql` 단계가 쓰는 연결을 미리 밝힌다 — 원격 체크아웃이면 Desktop 의 비밀 관문이 이 연결들의 비밀에만
                // 답한다(V1-18). 각 단계의 실행 콘솔 첫 줄이 그 연결 이름을 보인다.
                sqlConnections: sqlConnectionsOf(
                  configs.store.getState().list?.configs ?? [],
                  entry.id,
                ),
              }),
            askSql,
            // 확인 창의 머신은 이 실행이 도는 머신(리뷰 B2).
            confirmAskerOn(machine),
          );
        }
        if (!run) return;
        // 그 실행은 구성을 읽은 머신의 것이다 — 탭이 그 머신 연결을 쓴다.
        tabs.upsert(run, machine);
        if (api) showPanel(api, "run");
      } catch (e) {
        notify({ level: "error", title: T.startFailed(errorText(e)) });
      } finally {
        // 쓸 수 없게 된 구성 · 새로 기록된 내용이 선택기에 보이게.
        void configs.reload();
      }
    },
    [configs, tabs, api, risk.confirm, notify, T, machine],
  );
  // 디버그(M6-18): 그 구성의 `[debug]` 로 디버그 세션을 연다 — 세션 · 툴 윈도우는 디버그 화면(src/debug/debug-session.ts)이 맡는다.
  const debug = useCallback(
    async (entry: RunConfigEntry, profile: string | null) => {
      // 디버그 세션은 활성 체크아웃의 연결로 열린다(src/debug) — 대상이 다른 체크아웃이면 그 구성을 이 머신에서 디버그하게 된다.
      // 다른 머신의 디버그(M7-21)가 들어오기 전에는 시작하지 않고 알린다(리뷰 B1 — 툴바 · ⌃D · 메뉴 · 액션 찾기 모두 이 길).
      if (!debugHere()) {
        notify({ level: "info", title: T.debugActiveOnly });
        return;
      }
      const place = configs.place();
      if (!place) return;
      const call: ToolsCall = (method, params) => place.client.call(method, params);
      try {
        // `before` 가 있는 구성은 그 사슬을 먼저 돌린다 — `run.start` 와 같은 확인(7001 · 3001)을 받는다(M6-21).
        const start = () =>
          withRunConfirms(
            (confirmed, sqlConfirmed) =>
              windowDebug().start(entry.id, {
                ...(place.worktree !== null &&
                  place.worktree !== undefined && { worktree: place.worktree }),
                ...(profile !== null && { profile }),
                confirmed,
                sqlConfirmed,
                sqlConnections: sqlConnectionsOf(
                  configs.store.getState().list?.configs ?? [],
                  entry.id,
                  { beforeOnly: true },
                ),
              }),
            askSql,
            confirmAskerOn(machine),
          );
        // 어댑터가 없으면 설치 확인 → 설치 → 같은 시작을 한 번 더(src/debug/adapter-install.ts). 취소하면 시작하지 않는다.
        await startOrInstallAdapter(start, async ({ mason, adapter }) => {
          try {
            return (await changeTool(call, toolConfirm.ask, "install", mason)) !== undefined;
          } catch (e) {
            // 다른 머신이 받지 못하면(인터넷을 막은 원격 등) 그 머신의 경로 설정을 안내한다(M7-21 ③ · 결정 M7-D7).
            const hint =
              machine === LOCAL_MACHINE || adapter === ""
                ? ""
                : `\n${T.debugInstallPath(machineName(machine), adapter)}`;
            notify({
              level: "error",
              title: toolsT.banner.failed(mason),
              body: `${errorText(e)}${hint}`,
            });
            return false;
          }
        });
      } catch (e) {
        notify({ level: "error", title: T.debugFailed(errorText(e)) });
      }
    },
    [configs, notify, T, toolsT, askSql, toolConfirm.ask, debugHere, machine, machineName],
  );
  return { launch, debug, riskElement: risk.element, toolConfirmElement: toolConfirm.element };
}

/** 구성 고르기 팝업. `mode` 가 `run` 이면 고른 구성을 곧바로 띄운다(⌃⌥R). */
export function RunChooser({
  configs,
  machine = LOCAL_MACHINE,
  mode,
  onClose,
  onRun,
}: {
  configs: RunConfigs;
  /** 목록의 체크아웃 머신. */
  machine?: string;
  mode: "select" | "run";
  onClose(): void;
  onRun(entry: RunConfigEntry, profile: string | null): void;
}) {
  const T = useRunStrings().picker;
  useKeymapPopup(true);
  const state = useStore(configs.store);
  // 다른 머신 체크아웃의 설정 모드가 이 머신 프로젝트와 다르면 알린다(그 머신에 이미 있던 프로젝트를 더한 멤버 — 결정 D87).
  const local = useCheckoutHost(LOCAL_MACHINE);
  // 다른 머신 목록일 때만 읽는다(연결이 없으면 쿼리는 부르지 않고 기다린다).
  const asks = machine !== LOCAL_MACHINE && local.projectId !== undefined;
  const localMode = useRpcQueryOn(
    { client: asks ? local.client : undefined, key: local.key },
    "project.get",
    { id: local.projectId ?? "" },
    { retry: false },
  ).data?.configMode;
  const machineName = useMachineName();
  const listMode = state.list?.configMode;
  const otherMode =
    machine !== LOCAL_MACHINE &&
    listMode !== undefined &&
    localMode !== undefined &&
    listMode !== localMode
      ? listMode
      : undefined;
  const { configs: usable, detected, unusable } = configs.groups();
  useEffect(() => {
    void configs.reload();
  }, [configs]);
  const picked = useRef(false);
  const pick = (entry: RunConfigEntry, profile: string | null, run = mode === "run") => {
    // 팝업이 사라지기 전의 둘째 누름은 버린다 — 두 번 누르기가 두 번 띄우지 않게.
    if (picked.current) return;
    picked.current = true;
    configs.select({ id: entry.id, profile });
    onClose();
    if (run) onRun(entry, profile);
  };
  const current = configs.current();
  const taken = [...usable.map((c) => c.id), ...unusable.map((u) => u.id)];
  return (
    <SearchPopup
      open
      onOpenChange={(open) => !open && onClose()}
      label={T.choose}
      placeholder={T.search}
      empty={T.empty}
      title={state.error ? T.listFailed(state.error) : undefined}
    >
      {otherMode !== undefined && (
        <Command.Item
          value="note:config-mode"
          disabled
          data-testid="run-config-mode-differs"
          className={SEARCH_ITEM_CLASS}
        >
          <TriangleAlert size={12} aria-hidden />
          <span className="text-ui-sm whitespace-normal">
            {otherMode === "repository"
              ? T.readsRepository(machineName(machine))
              : T.personalThere(machineName(machine))}
          </span>
        </Command.Item>
      )}
      {/* 개인 전용 프로젝트는 저장소 `.pitwall/run/` 을 읽지 않는다 — 비어 보이는 까닭(03 「설정 계층」, 실기 3회차 O-15). */}
      {(state.list?.repositorySkipped ?? 0) > 0 && (
        <Command.Item
          value="note:repository-skipped"
          disabled
          data-testid="run-repository-skipped"
          className={SEARCH_ITEM_CLASS}
        >
          <TriangleAlert size={12} aria-hidden />
          <span className="text-ui-sm whitespace-normal">
            {T.repositorySkipped(state.list!.repositorySkipped!)}
          </span>
        </Command.Item>
      )}
      {usable.length > 0 && (
        <Command.Group heading={T.groupConfigs} className={GROUP_HEADING_CLASS}>
          {usable.flatMap((entry) =>
            [null, ...Object.keys(entry.config.profiles ?? {})].map((profile) => (
              <Command.Item
                key={`${entry.id}\u0000${profile ?? ""}`}
                value={`config:${entry.id}:${profile ?? ""}`}
                keywords={[entry.config.name, entry.id, profile ?? ""]}
                data-run-config={entry.id}
                data-run-profile={profile ?? ""}
                className={SEARCH_ITEM_CLASS}
                onSelect={() => pick(entry, profile)}
              >
                <RunNow
                  label={T.runNow(targetLabel(T, entry, profile))}
                  onRun={() => pick(entry, profile, true)}
                />
                <span className="truncate">{targetLabel(T, entry, profile)}</span>
                <span className="ml-auto text-ui-sm text-ui-muted-foreground">
                  {entry.config.type}
                </span>
              </Command.Item>
            )),
          )}
        </Command.Group>
      )}
      {detected.length > 0 && (
        <Command.Group heading={T.groupDetected} className={GROUP_HEADING_CLASS}>
          {detected.map((task) => (
            <Command.Item
              key={task.key}
              value={task.key}
              keywords={[task.config.name, task.detector]}
              data-run-detected={task.key}
              className={SEARCH_ITEM_CLASS}
              onSelect={() => {
                onClose();
                openRunConfigEditor({
                  creating: true,
                  form: formOf(idFromName(task.config.name, taken), task.config),
                  kept: task.config,
                });
              }}
            >
              <span className="truncate">{task.config.name}</span>
              <span className="truncate text-ui-sm text-ui-muted-foreground">
                {T.detectedFrom(task.detector, baseName(task.source))}
              </span>
              <span className="ml-auto flex-none text-ui-sm text-ui-muted-foreground">
                {T.saveDetected}
              </span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
      {unusable.length > 0 && (
        <Command.Group heading={T.groupUnusable} className={GROUP_HEADING_CLASS}>
          {unusable.map((u) => (
            <Command.Item
              key={u.id}
              value={`unusable:${u.id}`}
              keywords={[u.name ?? "", u.id]}
              disabled
              data-run-unusable={u.id}
              className={SEARCH_ITEM_CLASS}
            >
              <TriangleAlert size={12} aria-hidden />
              <span className="truncate">{u.name ?? u.id}</span>
              <span className="truncate text-ui-sm" data-run-unusable-reason>
                {T.unusable(u.reason)}
              </span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
      <Command.Group heading={T.groupMore} className={GROUP_HEADING_CLASS}>
        {current?.kind === "usable" && (
          <Command.Item
            value="more:edit"
            className={SEARCH_ITEM_CLASS}
            onSelect={() => {
              onClose();
              openRunConfigEditor({
                creating: false,
                form: formOfEntry(current.entry),
                kept: current.entry.config,
              });
            }}
          >
            {T.edit}
          </Command.Item>
        )}
        <Command.Item
          value="more:new"
          className={SEARCH_ITEM_CLASS}
          onSelect={() => {
            onClose();
            openRunConfigEditor({ creating: true, form: newForm(idFromName("run", taken)) });
          }}
        >
          {T.create}
        </Command.Item>
        {(state.list?.taskLists ?? [])
          .filter((l) => l.state !== "read")
          .map((l) => (
            <Command.Item
              key={l.detector}
              value={`more:read:${l.detector}`}
              data-run-read-tasks={l.detector}
              disabled={state.reading.includes(l.detector)}
              className={SEARCH_ITEM_CLASS}
              onSelect={() => void configs.readTasks(l.detector)}
            >
              {l.state === "stale" ? T.rereadTasks(l.detector) : T.readTasks(l.detector)}
              {state.readErrors[l.detector] && (
                <span role="alert" className="truncate text-ui-sm text-ui-danger">
                  {T.readFailed(l.detector, state.readErrors[l.detector]!)}
                </span>
              )}
            </Command.Item>
          ))}
      </Command.Group>
    </SearchPopup>
  );
}

/**
 * 줄 앞의 ▶: 고르고 바로 띄운다. 이름은 고르기만 한다(`mode` 가 `select` 일 때). 누르는 자리는 줄의 나머지와 겹치지 않는다. 키보드로는
 * ⌃⌥R 이 같은 일을 하므로 Tab 이 서지 않는다.
 */
function RunNow({ label, onRun }: { label: string; onRun(): void }) {
  return (
    <button
      type="button"
      data-run-now=""
      tabIndex={-1}
      aria-label={label}
      title={label}
      onClick={(e) => {
        // 줄의 고르기(`Command.Item`)까지 가면 한 번 누름에 두 번 고른다.
        e.stopPropagation();
        onRun();
      }}
      className="-ml-1.5 flex size-[22px] flex-none items-center justify-center rounded-sm text-ui-muted-foreground hover:bg-ui-hover hover:text-ui-foreground"
    >
      <Play size={12} aria-hidden />
    </button>
  );
}

/** 타이틀바의 `▶ <구성> ▾ ▶ 🐞 ■`. */
export function RunToolbar({
  configs,
  tabs,
  onChoose,
  onRun,
  onDebug,
  debugElsewhere = false,
}: {
  configs: RunConfigs;
  tabs: RunTabs;
  onChoose(): void;
  onRun(entry: RunConfigEntry, profile: string | null): void;
  onDebug(entry: RunConfigEntry, profile: string | null): void;
  /** 대상이 활성 체크아웃이 아니면 디버그를 끈다(디버그는 활성 체크아웃 연결로 열린다). */
  debugElsewhere?: boolean;
}) {
  const T = useRunStrings().picker;
  useStore(configs.store);
  const runTabs = useStore(tabs.store, (s) => s.tabs);
  const current = configs.current();
  const usable = current?.kind === "usable" ? current : undefined;
  const debuggable = usable?.entry.config.debug && !debugElsewhere ? usable : undefined;
  const label = usable
    ? targetLabel(T, usable.entry, usable.profile)
    : current?.kind === "unusable"
      ? (current.entry.name ?? current.entry.id)
      : T.none;
  const reason = current?.kind === "unusable" ? T.unusable(current.entry.reason) : undefined;
  const stoppable = runTabs.some((t) => isLive(t.run));
  // 툴팁(ui/tooltip-dom.ts)에 그 액션(run-actions.ts)의 첫 단축키를 붙인다 — 다른 툴바 단추(layout/project-toolbar.tsx)와 같게. 쓸 수 없는
  // 까닭이 있으면 그 까닭만 보인다.
  const { shortcuts } = useKeymap();
  const key = (action: string) => shortcuts(action)[0]?.text;
  return (
    <div className="flex items-center gap-0.5 font-normal" data-testid="run-toolbar">
      <TargetChooser store={windowTarget} label={T.target} testId="run-target" />
      <Button
        variant="ghost"
        className="max-w-[220px] min-w-0"
        aria-label={T.choose}
        tooltip={reason ?? T.choose}
        data-testid="run-picker"
        onClick={onChoose}
      >
        {reason ? <TriangleAlert size={12} aria-hidden /> : <Play size={12} aria-hidden />}
        <span className="truncate">{label}</span>
        <ChevronDown size={12} aria-hidden />
      </Button>
      {reason && (
        <span className="sr-only" data-testid="run-unusable-reason">
          {reason}
        </span>
      )}
      <Button
        variant="ghost"
        aria-label={T.run}
        tooltip={reason ?? T.run}
        shortcut={reason ? undefined : key("run.current")}
        data-testid="run-start"
        disabled={!usable}
        onClick={() => usable && onRun(usable.entry, usable.profile)}
      >
        <Play size={14} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        aria-label={T.debug}
        tooltip={
          reason ?? (debuggable ? T.debug : debugElsewhere ? T.debugActiveOnly : T.debugNone)
        }
        shortcut={!reason && debuggable ? key("debug.current") : undefined}
        data-testid="run-debug"
        disabled={!debuggable}
        onClick={() => debuggable && onDebug(debuggable.entry, debuggable.profile)}
      >
        <Bug size={14} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        aria-label={T.stop}
        tooltip={T.stop}
        shortcut={key("run.stop")}
        data-testid="run-stop"
        disabled={!stoppable}
        onClick={() => {
          const key = runToStop(tabs, current?.entry.id);
          if (key) void tabs.stop(key);
        }}
      >
        <Square size={13} aria-hidden />
      </Button>
    </div>
  );
}

/** 툴바의 실행 단추 자리(layout/project-toolbar.tsx). 프로젝트 창이 그린 뒤에 찾는다. */
function useTitlebarSlot(): Element | null {
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => setSlot(pageDocument.querySelector("[data-toolbar-run]")), []);
  return slot;
}

/**
 * 프로젝트 창의 실행 선택기 · 액션 · 첫 실행 확인 · 구성 편집을 붙인다. `StatusBarProvider` · 키맵 안에 둔다. `api` 는 띄운 뒤
 * 「실행」 툴 윈도우를 보이는 데 쓴다.
 */
export function RunPickerFeature({
  projectId,
  api,
  configs = windowRunConfigs(),
  tabs = windowRuns(),
}: {
  projectId: string;
  api: DockviewApi | undefined;
  configs?: RunConfigs;
  tabs?: RunTabs;
}) {
  const strings = useRunStrings();
  // 대상 체크아웃(기본 활성 체크아웃)의 머신 연결 · 그 머신 프로젝트 · 그 머신의 워크트리로 구성을 읽고 띄운다.
  // 기억된 대상(툴바의 고르기)과, 「거기서 실행」(`run.chooseIn`)이 그 팝업 한 번에만 쓰는 대상(델타 리뷰 C1 — 기억된 대상을 바꾸지
  // 않는다: 팝업을 닫으면, 실행해도, 다음 ⌃R 은 사람이 고른 원래 대상이다).
  const remembered = useTarget(windowTarget);
  const [once, setOnce] = useState<Checkout>();
  // 팝업에서 골라 띄우는 동안은 그 대상을 둔다 — 띄우기의 위험 확인(3001)이 그 머신 이름을 보이게. 끝나면 놓는다.
  const launchingOnce = useRef(false);
  const target = once ?? remembered;
  const active = useActiveCheckout();
  const host = useCheckoutHost(target.machine);
  const client = host.client;
  const targetProject =
    host.projectId ?? (target.machine === active.machine ? projectId : undefined);
  const worktree = target.worktree ?? null;
  const [chooser, setChooser] = useState<"select" | "run">();
  const machines = useWindowMachines();
  const machinesRef = useRef(machines);
  machinesRef.current = machines;
  // 키를 누른 때의 대상이 활성 체크아웃인가 — 디버그의 판정 한 자리.
  const debugHere = useCallback(
    () => sameCheckout(currentTarget(windowTarget, machinesRef.current), activeCheckout()),
    [],
  );
  const { launch, debug, riskElement, toolConfirmElement } = useLauncher(
    configs,
    tabs,
    api,
    target.machine,
    debugHere,
  );
  const slot = useTitlebarSlot();

  useEffect(
    () =>
      client && targetProject !== undefined
        ? configs.connect(client, targetProject, worktree)
        : undefined,
    [configs, client, targetProject, worktree],
  );

  const runCurrent = useCallback(() => {
    const current = configs.current();
    if (current?.kind === "usable") void launch(current.entry, current.profile);
  }, [configs, launch]);

  const actions = useMemo(
    () =>
      runActions({
        strings,
        canRun: () => configs.current()?.kind === "usable",
        runCurrent,
        canDebug: () => {
          const current = configs.current();
          // 대상이 다른 체크아웃이어도 키는 받는다 — `debug` 가 시작하지 않고 까닭을 알린다(조용히 삼키지 않게).
          return current?.kind === "usable" && Boolean(current.entry.config.debug);
        },
        debugCurrent: () => {
          const current = configs.current();
          if (current?.kind === "usable" && current.entry.config.debug)
            void debug(current.entry, current.profile);
        },
        chooseAndRun: () => setChooser("run"),
        // 그 체크아웃에서 골라 실행(M7-17 의 「거기서 실행」): 대상을 그 체크아웃으로 두고 고르기 팝업을 연다.
        chooseIn: (args) => {
          const checkout = checkoutArg(args, machinesRef.current);
          if (!checkout) {
            console.warn("[run] chooseIn: not a checkout of this window", args);
            return;
          }
          setOnce(checkout);
          setChooser("run");
        },
        canStop: () => runToStop(tabs, configs.current()?.entry.id) !== undefined,
        stop: () => {
          const key = runToStop(tabs, configs.current()?.entry.id);
          if (key) void tabs.stop(key);
        },
        editConfigs: () => {
          const current = configs.current();
          if (current?.kind === "usable")
            openRunConfigEditor({
              creating: false,
              form: formOfEntry(current.entry),
              kept: current.entry.config,
            });
          else {
            const { configs: usable, unusable } = configs.groups();
            const taken = [...usable.map((c) => c.id), ...unusable.map((u) => u.id)];
            openRunConfigEditor({ creating: true, form: newForm(idFromName("run", taken)) });
          }
        },
      }),
    [strings, configs, tabs, runCurrent, debug],
  );
  useRegisterActions(actions);
  // 통합 검색에서 고른 구성도 ⌃⌥R 에서 고른 것과 같은 길로 띄운다.
  const launcher = useRef({ launch, machine: target.machine });
  launcher.current = { launch, machine: target.machine };
  const [searched] = useState(() =>
    runSearchSource({
      configs,
      machine: () => launcher.current.machine,
      run: (entry, profile) => {
        configs.select({ id: entry.id, profile });
        void launcher.current.launch(entry, profile);
      },
    }),
  );
  useSearchSource(searched);
  // 실행 · 중지 액션의 `enabled` 가 목록 · 탭을 본다 — 바뀌면 메뉴 · 키가 다시 본다.
  useStore(configs.store);
  useStore(tabs.store);

  return (
    <>
      {slot &&
        createPortal(
          <RunToolbar
            configs={configs}
            tabs={tabs}
            onChoose={() => setChooser("select")}
            onRun={(entry, profile) => void launch(entry, profile)}
            onDebug={(entry, profile) => void debug(entry, profile)}
            debugElsewhere={!sameCheckout(target, active)}
          />,
          slot,
        )}
      {chooser && (
        <RunChooser
          configs={configs}
          machine={target.machine}
          mode={chooser}
          onClose={() => {
            setChooser(undefined);
            // 고르면 `onRun` 이 곧바로 온다 — 그때는 띄우기가 끝난 뒤에 놓는다.
            queueMicrotask(() => {
              if (!launchingOnce.current) setOnce(undefined);
            });
          }}
          onRun={(entry, profile) => {
            launchingOnce.current = true;
            void launch(entry, profile).finally(() => {
              launchingOnce.current = false;
              setOnce(undefined);
            });
          }}
        />
      )}
      {/* 첫 실행 확인(7001) · 위험 확인은 띄우는 체크아웃의 머신 이름을 문장에 넣는다. */}
      <TargetMachineProvider machine={target.machine}>
        <RunConfirmHost />
        <RunConfigEditorHost configs={configs} />
        {riskElement}
        {toolConfirmElement}
      </TargetMachineProvider>
    </>
  );
}
