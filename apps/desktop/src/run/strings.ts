// 실행 화면이 보이는 문자열(17-m6-plan M6-06 — 「실행」 툴 윈도우 · 콘솔 · 상태바 · 닫기 확인). 내용은
// extensions/i18n-default/i18n/*/run.ftl 이다. 실행 선택기 · 구성 편집(M6-07) · 포트(M6-08) · `sql` 콘솔(M6-09) · 디버그(M6-18)가
// 같은 파일에 묶음을 더한다. id 가 두 언어에 모두 있는지는 src/i18n/resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import type { RunExit, RunPhaseKind, RunRemoteEnd, RunState } from "@pitwall/rpc-client";
import { useMemo } from "react";

import { type Translate, translator } from "../i18n/localization";
import { formatBytes, type HttpStrings } from "../http/http-runner";
import { agentLine } from "../mcp/agent-text";

/**
 * 실행을 띄운 에이전트의 클라이언트 이름(세션의 clientInfo — 에이전트가 정한 글이고 다른 머신의 Host 를 거쳐 온다): 승인 다이얼로그와
 * 같은 규칙(`agentLine` — 보이지 않는 글자 · 줄바꿈은 표지, 길면 자름)으로 보인다(실기 3회차 O-14).
 */
const AGENT_NAME_CHARS = 60;
const agentName = (client: string) => agentLine(client, AGENT_NAME_CHARS);

/** 끝 코드 없이 끝난 SSH 명령을 말하는 갈래. 원격에서 아직 돌 수 있으면 멈춘 것도 결과를 모르는 것이다. */
function remoteEnd(end: RunRemoteEnd): string {
  if (end.reason === "connectionLost") return end.mayStillRun ? "lost" : "unknown";
  if (end.mayStillRun) return "unconfirmed";
  if (end.connectTimedOut) return "connectTimedOut";
  return end.reason === "stopped" && end.started === false ? "notStarted" : end.reason;
}

export function runStrings(t: Translate) {
  return {
    empty: t("run-empty"),
    noHost: t("run-no-host"),
    state: (state: RunState) => t("run-state", { state }),
    /** 탭 머리의 끝 표시. */
    exit: (exit: RunExit) =>
      typeof exit.code === "number"
        ? t("run-exit-code", { code: exit.code })
        : exit.remote
          ? t("run-exit-remote", { end: remoteEnd(exit.remote) })
          : t("run-exit-signal", { signal: exit.signal ?? "?" }),
    /** SSH 명령이 연결을 기다린다. */
    phase: (kind: RunPhaseKind) => t("run-phase", { kind }),
    launchedByWindow: t("run-launched-by-window"),
    launchedByAgent: (client: string | null) =>
      t("run-launched-by-agent", {
        client: client ? agentName(client) : t("run-agent-unknown"),
      }),
    startedAt: (time: string) => t("run-started-at", { time }),
    closeTab: (name: string) => t("run-close-tab", { name }),
    toolbar: {
      label: t("run-toolbar-label"),
      rerun: t("run-rerun"),
      stop: t("run-stop"),
      scrollLock: t("run-scroll-lock"),
      clear: t("run-clear"),
      search: t("run-search"),
    },
    search: {
      input: t("run-search-input"),
      next: t("run-search-next"),
      previous: t("run-search-previous"),
      close: t("run-search-close"),
    },
    /** 서버의 준비와 뜻밖의 종료(22-run-history-plan). */
    ready: {
      waiting: t("run-ready-waiting"),
      timedOut: t("run-ready-timed-out"),
      unexpected: t("run-unexpected-exit"),
      unexpectedTitle: (name: string) => t("run-unexpected-title", { name }),
      strip: (server: string, config: string) => t("run-waiting-for", { server, config }),
      port: (port: number) => t("run-waiting-port", { port: String(port) }),
      log: t("run-waiting-log"),
    },
    history: {
      live: t("run-list-live"),
      past: t("run-list-past"),
      all: t("run-history-all"),
      filter: t("run-history-filter"),
      off: t("run-history-off"),
      openSettings: t("run-history-open-settings"),
      yesterday: t("run-history-yesterday"),
      seconds: (s: number) => t("run-history-seconds", { s }),
      minutes: (m: number, s: number) => t("run-history-minutes", { m, s }),
      hours: (h: number, m: number) => t("run-history-hours", { h, m }),
      unknown: t("run-history-unknown"),
      stopped: t("run-history-stopped"),
      noLog: (state: string) => t("run-history-no-log", { state }),
      clear: t("run-history-clear"),
      clearTitle: t("run-history-clear-title"),
      clearBody: t("run-history-clear-body"),
      clearFailed: t("run-history-clear-failed"),
      listFailed: (error: string) => t("run-history-list-failed", { error }),
      logFailed: (error: string) => t("run-history-log-failed", { error }),
      more: t("run-history-more"),
      configGone: t("run-history-config-gone"),
      clearConfirm: t("run-history-clear-confirm"),
    },
    stopFailed: t("run-stop-failed"),
    rerunFailed: t("run-rerun-failed"),
    /** 콘솔에 덧붙이는 끝 줄. */
    exitedLine: (exit: RunExit) =>
      exit.remote
        ? t("run-exited-remote-line", { end: remoteEnd(exit.remote) })
        : t("run-exited-line", { code: exit.code ?? "none", signal: exit.signal ?? "?" }),
    droppedLine: (bytes: number) => t("run-dropped-line", { bytes }),
    tooLargeLine: t("run-too-large-line"),
    attachFailed: (message: string) => t("run-attach-failed", { message }),
    /** 포트 칩(탭 머리 · 상태바 — 내용은 M6-08 의 포트를 받아 채운다, run-ports.tsx). */
    port: {
      // 글로 넘긴다 — 숫자면 Fluent 가 자리수를 묶어 `:5,173` 이 된다.
      label: (port: number) => t("run-port-label", { port: String(port) }),
      open: (url: string) => t("run-port-open", { url }),
      allAddresses: t("run-port-all-addresses"),
      /** 다른 머신의 포트(18-m7-plan M7-14 ③ — 이 컴퓨터의 브라우저로 열지 않는다). */
      remote: (port: number, machine: string) =>
        t("run-port-remote", { port: String(port), machine }),
      forward: t("run-port-forward"),
      forwardOpening: t("run-port-forward-opening"),
      forwarded: (url: string) => t("run-port-forwarded", { url }),
      forwardStop: t("run-port-forward-stop"),
      forwardInUse: (port: number) => t("run-port-forward-in-use", { port: String(port) }),
      forwardJustUsed: (port: number) => t("run-port-forward-just-used", { port: String(port) }),
      forwardOther: t("run-port-forward-other"),
      forwardOtherHint: t("run-port-forward-other-hint"),
      forwardRetry: t("run-port-forward-retry"),
      forwardFailed: (message: string) => t("run-port-forward-failed", { message }),
    },
    /** 포트 포워딩 목록(상태바 · 원격 호스트 시트 — forward-list.tsx). */
    forwards: {
      title: t("run-forwards-title"),
      empty: t("run-forwards-empty"),
      fromSettings: t("run-forwards-from-settings"),
      row: (local: string, remote: string, host: string) =>
        t("run-forwards-row", { local, remote, host }),
      origin: {
        settings: t("run-forwards-origin-settings"),
        run: t("run-forwards-origin-run"),
      },
      off: t("run-forwards-off"),
      traffic: (connections: number, bytes: string) =>
        t("run-forwards-traffic", { connections, bytes }),
      notLoopback: (host: string) => t("run-forwards-not-loopback", { host }),
      portInUse: (port: number) => t("run-forwards-port-in-use", { port: String(port) }),
      portJustUsed: (port: number) => t("run-forwards-port-just-used", { port: String(port) }),
      failed: (message: string) => t("run-forwards-failed", { message }),
      status: (count: number) => t("run-forwards-status", { count }),
      statusHint: (count: number) => t("run-forwards-status-hint", { count }),
    },
    status: {
      label: (count: number) => t("run-status-label", { count }),
      hint: (count: number) => t("run-status-hint", { count }),
    },
    close: {
      title: (count: number) => t("run-close-title", { count }),
      body: t("run-close-body"),
      human: t("run-close-human"),
      agent: (client: string | null) =>
        t("run-close-agent", {
          client: client ? agentName(client) : t("run-agent-unknown"),
        }),
      confirm: t("run-close-confirm"),
      cancel: t("run-close-cancel"),
    },
    /** 실행 선택기(M6-07 ① — run-picker.tsx). */
    picker: {
      label: t("run-picker-label"),
      none: t("run-picker-none"),
      withProfile: (name: string, profile: string) =>
        t("run-picker-with-profile", { name, profile }),
      choose: t("run-picker-choose"),
      target: t("run-target"),
      targetActive: (checkout: string) => t("run-target-active", { checkout }),
      checkout: (machine: string, worktree: string | undefined) =>
        t("run-target-checkout", { machine, worktree: worktree ?? "main" }),
      search: t("run-picker-search"),
      empty: t("run-picker-empty"),
      groupConfigs: t("run-picker-group-configs"),
      groupDetected: t("run-picker-group-detected"),
      groupUnusable: t("run-picker-group-unusable"),
      groupMore: t("run-picker-group-more"),
      detectedFrom: (detector: string, source: string) =>
        t("run-picker-detected-from", { detector, source }),
      saveDetected: t("run-picker-save-detected"),
      edit: t("run-picker-edit"),
      create: t("run-picker-new"),
      readTasks: (detector: string) => t("run-picker-read-tasks", { detector }),
      rereadTasks: (detector: string) => t("run-picker-reread-tasks", { detector }),
      readFailed: (detector: string, message: string) =>
        t("run-picker-read-failed", { detector, message }),
      run: t("run-picker-run"),
      runNow: (name: string) => t("run-picker-run-now", { name }),
      debug: t("run-picker-debug"),
      debugNone: t("run-picker-debug-none"),
      debugActiveOnly: t("run-picker-debug-active-only"),
      debugInstallPath: (machine: string, adapter: string) =>
        t("run-picker-debug-install-path", { machine, adapter }),
      debugFailed: (message: string) => t("run-picker-debug-failed", { message }),
      stop: t("run-picker-stop"),
      unusable: (reason: string) => t("run-picker-unusable-reason", { reason }),
      /** 개인 전용 프로젝트라 저장소 `.pitwall/run/` 의 구성을 읽지 않았다(실기 3회차 O-15). */
      repositorySkipped: (count: number) => t("run-picker-repository-skipped", { count }),
      /** 그 머신 체크아웃의 설정 모드가 이 머신 프로젝트와 다르다(결정 D87). */
      readsRepository: (machine: string) => t("run-picker-reads-repository", { machine }),
      personalThere: (machine: string) => t("run-picker-personal-there", { machine }),
      listFailed: (message: string) => t("run-picker-list-failed", { message }),
      startFailed: (message: string) => t("run-start-failed", { message }),
    },
    /** 사슬(`before` · 복합 구성 — M6-21, run-chain.tsx). */
    chain: {
      failed: (config: string, step: string, message: string) =>
        t("run-chain-failed", { config, step, message }),
      stopped: (config: string, step: string) => t("run-chain-stopped", { config, step }),
      /** 사슬 소식 하나가 원격 링크의 틀 상한을 넘어 빠졌다(19-v1-plan V1-17). */
      eventDropped: t("run-chain-event-dropped"),
    },
    /** 키맵 액션(M6-07 ② — run-actions.ts). */
    actions: {
      current: t("run-action-current"),
      debug: t("run-action-debug"),
      choose: t("run-action-choose"),
      chooseIn: t("run-action-choose-in"),
      stop: t("run-action-stop"),
      edit: t("run-action-edit"),
    },
    /** 첫 실행 확인(M6-07 ⑥ — run-confirm-dialog.tsx). */
    confirm: {
      title: (name: string) => t("run-confirm-title", { name }),
      body: t("run-confirm-body"),
      kind: t("run-confirm-kind"),
      command: t("run-confirm-command"),
      definition: t("run-confirm-definition"),
      cwd: t("run-confirm-cwd"),
      profile: t("run-confirm-profile"),
      env: t("run-confirm-env"),
      envNone: t("run-confirm-env-none"),
      envFiles: t("run-confirm-env-files"),
      masked: t("run-confirm-masked"),
      secretWarning: t("run-confirm-secret-warning"),
      mayDownload: t("run-confirm-may-download"),
      notRecorded: t("run-confirm-not-recorded"),
      order: t("run-confirm-order"),
      orderThen: (first: string, next: string) => t("run-confirm-order-then", { first, next }),
      orderTogether: (items: string) => t("run-confirm-order-together", { items }),
      sqlConnections: t("run-confirm-sql-connections"),
      run: t("run-confirm-run"),
      cancel: t("run-confirm-cancel"),
    },
    /** 구성 `ssh` 의 칸. */
    ssh: {
      host: t("run-editor-ssh-host"),
      hostHint: t("run-editor-ssh-host-hint"),
      production: (name: string) => t("run-editor-ssh-production", { name }),
      script: t("run-editor-ssh-script"),
      scriptHint: t("run-editor-ssh-script-hint"),
      argsHint: t("run-editor-ssh-args-hint"),
      timeout: t("run-editor-ssh-timeout"),
    },
    confirmSsh: {
      production: t("run-confirm-ssh-production"),
      title: (name: string) => t("run-confirm-ssh-title", { name }),
    },
    /** 머신별 값 비교(places.tsx). */
    places: {
      open: t("run-places-open"),
      title: t("run-places-title"),
      hint: t("run-places-hint"),
      setting: t("run-places-setting"),
      shared: t("run-places-shared"),
      same: t("run-places-same"),
      none: t("run-places-none"),
      secret: t("run-places-secret"),
      unknownHost: t("run-places-unknown-host"),
      close: t("run-places-close"),
      empty: t("run-places-empty"),
      loading: t("run-places-loading"),
      failed: (message: string) => t("run-places-failed", { message }),
    },
    /** 구성 편집(M6-07 ③ — config-editor.tsx). */
    editor: {
      titleNew: t("run-editor-title-new"),
      titleEdit: (name: string) => t("run-editor-title-edit", { name }),
      id: t("run-editor-id"),
      idHint: t("run-editor-id-hint"),
      name: t("run-editor-name"),
      type: t("run-editor-type"),
      cwd: t("run-editor-cwd"),
      cwdHint: t("run-editor-cwd-hint"),
      env: t("run-editor-env"),
      envName: t("run-editor-env-name"),
      envValue: t("run-editor-env-value"),
      envAdd: t("run-editor-env-add"),
      envRemove: (name: string) => t("run-editor-env-remove", { name }),
      envFile: t("run-editor-env-file"),
      envFileHint: t("run-editor-env-file-hint"),
      before: t("run-editor-before"),
      beforeHint: t("run-editor-before-hint"),
      listHint: t("run-editor-list-hint"),
      location: t("run-editor-location"),
      locationShared: t("run-editor-location-shared"),
      locationLocal: t("run-editor-location-local"),
      form: t("run-editor-form"),
      toml: t("run-editor-toml"),
      tomlHint: t("run-editor-toml-hint"),
      tomlPath: (path: string) => t("run-editor-toml-path", { path }),
      tomlFailed: (message: string) => t("run-editor-toml-failed", { message }),
      required: (field: string) => t("run-editor-required", { field }),
      save: t("run-editor-save"),
      cancel: t("run-editor-cancel"),
      remove: t("run-editor-delete"),
      saveFailed: (message: string) => t("run-editor-save-failed", { message }),
      deleteFailed: (message: string) => t("run-editor-delete-failed", { message }),
      kept: t("run-editor-kept"),
      program: t("run-editor-program"),
      args: t("run-editor-args"),
      /** 종류마다의 칸 이름. 키는 파일의 키다 — 여기 없는 칸(새 종류)은 키 그대로 보인다. */
      fields: {
        args: t("run-editor-args"),
        command: t("run-editor-command"),
        configs: t("run-editor-configs"),
        connection: t("run-editor-connection"),
        file: t("run-editor-file"),
        files: t("run-editor-files"),
        host: t("run-editor-ssh-host"),
        mode: t("run-editor-mode"),
        module: t("run-editor-module"),
        package: t("run-editor-package"),
        program: t("run-editor-program"),
        script: t("run-editor-ssh-script"),
        services: t("run-editor-services"),
        task: t("run-editor-tasks"),
        tasks: t("run-editor-tasks"),
        timeout: t("run-editor-ssh-timeout"),
        transaction: t("run-editor-transaction"),
      } as Readonly<Record<string, string>>,
      /** 고르는 값의 이름(`칸.값`). */
      choices: {
        "mode.sequence": t("run-editor-mode-sequence"),
        "mode.parallel": t("run-editor-mode-parallel"),
        "transaction.all": t("run-editor-transaction-all"),
        "transaction.per_file": t("run-editor-transaction-per-file"),
        "transaction.none": t("run-editor-transaction-none"),
      } as Readonly<Record<string, string>>,
      /** 종류의 설명. 앱이 모르는 종류면 빈 글이다. */
      kindHint: (type: string) => t("run-editor-kind-hint", { type }),
      ready: t("run-editor-ready"),
      readyHint: t("run-editor-ready-hint"),
      readyNone: t("run-editor-ready-none"),
      readyPort: t("run-editor-ready-port"),
      portNumber: t("run-editor-ready-port-number"),
      portInvalid: t("run-editor-ready-port-invalid"),
      readyLog: t("run-editor-ready-log"),
      readyPattern: t("run-editor-ready-pattern"),
      readyTimeout: t("run-editor-ready-timeout"),
      readyTimeoutHint: t("run-editor-ready-timeout-hint"),
    },
    /** `.http` 의 ▶ 거터 · 응답 패널(19-v1-plan V1-26). */
    http: {
      send: (machine: string) => t("http-send", { machine }),
      sendTo: (target: string, machine: string) => t("http-send-to", { target, machine }),
      sendsFrom: (machine: string) => t("http-sends-from", { machine }),
      request: (target: string) => t("http-request", { target }),
      redirect: (status: number, url: string) =>
        t("http-redirect", { status: String(status), url }),
      redirectStopped: {
        crossOriginBody: t("http-redirect-cross-origin-body"),
        downgrade: t("http-redirect-downgrade"),
      },
      resolveFailed: (message: string, machine: string) =>
        t("http-resolve-failed", { message, machine }),
      shortSecrets: (names: string) => t("http-short-secrets", { names }),
      skippedLinks: (names: string) => t("http-skipped-links", { names }),
      environment: t("http-environment"),
      noEnvironment: t("http-no-environment"),
      insecure: t("http-insecure"),
      insecureWarning: t("http-insecure-warning"),
      privateHint: t("http-private-hint"),
      idle: t("http-idle"),
      sending: t("http-sending"),
      failed: (message: string) => t("http-failed", { message }),
      elapsed: (ms: number) => t("http-elapsed", { ms }),
      size: (bytes: number) => formatBytes(bytes),
      truncated: (limit: string) => t("http-truncated", { limit }),
      binary: (size: string) => t("http-binary", { size }),
      handlersSkipped: t("http-handlers-skipped"),
      body: t("http-body"),
      headers: t("http-headers"),
      resize: t("http-panel-resize"),
    } satisfies HttpStrings,
    /** 설정 창 「실행」 페이지(M6-07 ③). */
    settings: {
      title: t("run-settings-title"),
      body: t("run-settings-body"),
      history: t("run-settings-history"),
      historyHint: t("run-settings-history-hint"),
      logs: t("run-settings-logs"),
      logsHint: t("run-settings-logs-hint"),
    },
  };
}

export type RunStrings = ReturnType<typeof runStrings>;

/** 지금 언어의 실행 화면 문자열. 언어가 바뀌면 새 객체다. */
export function useRunStrings(): RunStrings {
  const { l10n } = useLocalization();
  return useMemo(() => runStrings(translator(l10n)), [l10n]);
}
