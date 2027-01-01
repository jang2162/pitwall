// 설정 창이 보여 주는 문자열(외관, 외부 도구 > Orca 에서 Pitwall 열기). 설정 창에만 나오는 문자열은 모두 여기 둔다 — 다른 창도
// 쓰는 것(창 제목, 액션 이름, 테마 이름)은 i18n/app-strings.ts 에 있다. 내용은 Fluent 리소스(extensions/i18n-default/i18n/*/app.ftl
// 의 `settings-*`)에 있고, 이 파일은 화면 자리와 메시지 id 를 잇는다. 여기 적은 id 가 ko · en 리소스에 모두 있는지는
// src/i18n/resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import { useMemo } from "react";

import { type Translate, translator } from "../i18n/localization";

export function settingsStrings(t: Translate) {
  return {
    appearance: {
      theme: t("settings-theme"),
      size: t("settings-size"),
      sizeNote: t("settings-size-note"),
      sizes: { default: t("settings-size-default"), compact: t("settings-size-compact") },
      language: t("settings-language"),
      languageSystem: t("settings-language-system"),
      languageFailed: (error: string) => t("settings-language-failed", { error }),
    },
    /** 왼쪽 메뉴(panes.ts). */
    nav: t("settings-nav"),
    groups: {
      app: t("settings-group-app"),
      work: t("settings-group-work"),
      agents: t("settings-group-agents"),
      device: t("settings-group-device"),
      project: t("settings-group-project"),
    },
    panes: {
      look: t("settings-pane-look"),
      editor: t("settings-pane-editor"),
      update: t("settings-pane-update"),
      git: t("settings-pane-git"),
      run: t("settings-pane-run"),
      db: t("settings-pane-db"),
      tools: t("settings-pane-tools"),
      agentTools: t("settings-pane-agent-tools"),
      agentConnect: t("settings-pane-agent-connect"),
      sync: t("settings-pane-sync"),
      cli: t("settings-pane-cli"),
      project: t("settings-pane-project"),
    },
    /** 화면에 보이지 않는, 검색이 찾는 다른 이름. */
    find: {
      look: t("settings-find-look"),
      editor: t("settings-find-editor"),
      update: t("settings-find-update"),
      git: t("settings-find-git"),
      run: t("settings-find-run"),
      db: t("settings-find-db"),
      tools: t("settings-find-tools"),
      agentTools: t("settings-find-agent-tools"),
      agentConnect: t("settings-find-agent-connect"),
      sync: t("settings-find-sync"),
      cli: t("settings-find-cli"),
      project: t("settings-find-project"),
    },
    agentConnectTitle: t("settings-agent-connect-title"),
    serversTitle: t("settings-servers-title"),
    diagnosticsTitle: t("settings-diagnostics-title"),
    version: t("settings-version"),
    checkUpdates: t("settings-check-updates"),
    checking: t("settings-checking-updates"),
    checkFailed: (error: string) => t("settings-check-updates-failed", { error }),
    openSettingsFile: t("settings-open-settings-file"),
    projectOf: (name: string) => t("settings-project-of", { name }),
    /** 키 표(V1-21 — key-table.tsx)와 프로젝트별 설정. */
    keys: {
      search: t("settings-keys-search"),
      other: t("settings-keys-other"),
      loading: t("settings-keys-loading"),
      failed: (error: string) => t("settings-keys-failed", { error }),
      none: t("settings-keys-none"),
      notConnected: t("settings-keys-not-connected"),
      project: t("settings-keys-project"),
      projectNone: t("settings-keys-project-none"),
      pickProject: t("settings-keys-pick-project"),
      layerPick: t("settings-keys-layer-pick"),
      layerShared: t("settings-keys-layer-shared"),
      layerPersonal: t("settings-keys-layer-personal"),
      layerPersonalFolder: t("settings-keys-layer-personal-folder"),
      personalOnlyProject: t("settings-keys-personal-only-project"),
      writesTo: (path: string) => t("settings-keys-writes-to", { path }),
      openFile: t("settings-keys-open-file"),
      openFailed: (path: string) => t("settings-keys-open-failed", { path }),
      fileMissing: t("settings-keys-file-missing"),
      link: t("settings-keys-link"),
      hiddenChars: t("settings-keys-hidden-chars"),
      expand: (count: number) => t("settings-keys-expand", { count }),
      collapse: t("settings-keys-collapse"),
      secretStructured: t("settings-keys-secret-structured"),
      layer: {
        builtin: t("settings-keys-layer-builtin"),
        global: t("settings-keys-layer-global"),
        shared: t("settings-keys-layer-shared-tag"),
        personal: t("settings-keys-layer-personal-tag"),
      },
      personalOnly: t("settings-keys-personal-only"),
      reset: t("settings-keys-reset"),
      overridden: (file: string) => t("settings-keys-overridden", { file }),
      overriddenClear: t("settings-keys-overridden-clear"),
      defaultIs: (value: string) => t("settings-keys-default", { value }),
      unset: t("settings-keys-unset"),
      /** 고르는 값을 그대로 보이지 않는 키: 값마다 화면의 이름과, 고르면 달라지는 것. */
      named: {
        "update.channel": {
          hint: t("settings-update-channel-hint"),
          values: {
            stable: t("settings-update-channel-stable"),
            preview: t("settings-update-channel-preview"),
          },
        },
      } as Readonly<
        Partial<Record<string, { hint: string; values: Readonly<Partial<Record<string, string>>> }>>
      >,
      name: t("settings-keys-name"),
      notJson: t("settings-keys-not-json"),
      secret: t("settings-keys-secret"),
      secretNew: t("settings-keys-secret-new"),
      scope: {
        global: t("settings-keys-scope-global"),
        project: t("settings-keys-scope-project"),
        both: t("settings-keys-scope-both"),
      },
      kind: {
        bool: t("settings-keys-kind-bool"),
        int: t("settings-keys-kind-int"),
        text: t("settings-keys-kind-text"),
        choice: t("settings-keys-kind-choice"),
        textList: t("settings-keys-kind-text-list"),
        choiceList: t("settings-keys-kind-choice-list"),
        textMap: t("settings-keys-kind-text-map"),
        table: t("settings-keys-kind-table"),
      },
      refused: {
        badKey: (key: string) => t("settings-keys-refused-bad-key", { key }),
        unknown: (key: string) => t("settings-keys-refused-unknown", { key }),
        scope: (allowed: string) => t("settings-keys-refused-scope", { allowed }),
        layer: t("settings-keys-refused-layer"),
        type: (expected: string) => t("settings-keys-refused-type", { expected }),
        range: (min: number, max: number) => t("settings-keys-refused-range", { min, max }),
        choice: (choices: string) => t("settings-keys-refused-choice", { choices }),
        denied: (error: string) => t("settings-keys-refused-denied", { error }),
      },
    },
    /** 「DB」 페이지(M3-20, db-section.tsx). */
    db: {
      title: t("settings-db-title"),
      intro: t("settings-db-intro"),
      loading: t("settings-db-loading"),
      failed: (error: string) => t("settings-db-failed", { error }),
      labels: {
        gridMaxRows: t("settings-db-grid-max-rows"),
        gridMaxBytes: t("settings-db-grid-max-bytes"),
        cellMaxBytes: t("settings-db-cell-max-bytes"),
        redisResponseTimeout: t("settings-db-redis-response-timeout"),
        redisKeySeparator: t("settings-db-redis-key-separator"),
        connectTimeout: t("settings-db-connect-timeout"),
      },
      units: {
        rows: t("settings-db-unit-rows"),
        bytes: t("settings-db-unit-bytes"),
        seconds: t("settings-db-unit-seconds"),
      },
      apply: t("settings-db-apply"),
      reset: t("settings-db-reset"),
      defaultIs: (value: string) => t("settings-db-default", { value }),
      rangeHint: (min: number, max: number, unit: string) =>
        t("settings-db-range", { min, max, unit }),
      now: (value: string) => t("settings-db-now", { value }),
      notInteger: t("settings-db-not-integer"),
      range: (min: number, max: number) => t("settings-db-out-of-range", { min, max }),
      notText: t("settings-db-not-text"),
      separator: (max: number) => t("settings-db-bad-separator", { max }),
      fileRefused: (key: string, reason: string) => t("settings-db-file-refused", { key, reason }),
    },
    /** 설정 > 동기화(V1-30 — sync-section.tsx). */
    sync: {
      title: t("settings-sync-title"),
      intro: t("settings-sync-intro"),
      twoWays: t("settings-sync-two-ways"),
      network: t("settings-sync-network"),
      loading: t("settings-sync-loading"),
      failed: (error: string) => t("settings-sync-failed", { error }),
      repo: t("settings-sync-repo"),
      enable: t("settings-sync-enable"),
      disable: t("settings-sync-disable"),
      off: t("settings-sync-off"),
      run: t("settings-sync-run"),
      running: t("settings-sync-running"),
      device: (name: string) => t("settings-sync-device", { name }),
      lastNone: t("settings-sync-last-none"),
      lastSynced: (time: string, written: number) =>
        t("settings-sync-last-synced", { time, written }),
      lastPushed: t("settings-sync-last-pushed"),
      lastConflicts: (time: string) => t("settings-sync-last-conflicts", { time }),
      lastFailed: (time: string, reason: string) =>
        t("settings-sync-last-failed", { time, reason }),
      lastWritten: (files: string) => t("settings-sync-last-written", { files }),
      message: t("settings-sync-message"),
      ignored: (keys: string) => t("settings-sync-ignored", { keys }),
      secretsDropped: (count: number) => t("settings-sync-secrets-dropped", { count }),
      actionFailed: (error: string) => t("settings-sync-action-failed", { error }),
      reason: {
        notConfigured: t("settings-sync-reason-not-configured"),
        invalidAddress: t("settings-sync-reason-invalid-address"),
        unexpectedGitConfig: t("settings-sync-reason-unexpected-git-config"),
        busy: t("settings-sync-reason-busy"),
        git: t("settings-sync-reason-git"),
        unsafeRepository: t("settings-sync-reason-unsafe-repository"),
        tooLarge: t("settings-sync-reason-too-large"),
        invalidFile: t("settings-sync-reason-invalid-file"),
        fileChanged: t("settings-sync-reason-file-changed"),
        remoteMoved: t("settings-sync-reason-remote-moved"),
        io: t("settings-sync-reason-io"),
        cancelled: t("settings-sync-reason-cancelled"),
        firstSyncChoice: t("settings-sync-reason-first-sync-choice"),
      },
      first: {
        title: t("settings-sync-first-title"),
        intro: t("settings-sync-first-intro"),
        overwriteRepository: t("settings-sync-first-overwrite"),
        overwriteRepositoryNote: t("settings-sync-first-overwrite-note"),
        takeRepository: t("settings-sync-first-take"),
        takeRepositoryNote: t("settings-sync-first-take-note"),
        merge: t("settings-sync-first-merge"),
        mergeNote: t("settings-sync-first-merge-note"),
      },
      conflicts: {
        title: t("settings-sync-conflicts-title"),
        intro: t("settings-sync-conflicts-intro"),
        local: t("settings-sync-conflict-local"),
        remote: t("settings-sync-conflict-remote"),
        base: t("settings-sync-conflict-base"),
        apply: t("settings-sync-conflict-apply"),
      },
      none: t("settings-sync-value-none"),
      review: {
        title: (count: number) => t("settings-sync-review-title", { count }),
        intro: t("settings-sync-review-intro"),
        kept: (count: number) => t("settings-sync-review-kept", { count }),
        wholeFile: t("settings-sync-review-whole-file"),
        local: t("settings-sync-review-local"),
        remote: t("settings-sync-review-remote"),
        from: (device: string, time: string) => t("settings-sync-review-from", { device, time }),
        fromUnknown: (time: string) => t("settings-sync-review-from-unknown", { time }),
        changed: t("settings-sync-review-changed"),
        reasked: t("settings-sync-review-reasked"),
        accept: t("settings-sync-review-accept"),
        discard: t("settings-sync-review-discard"),
        acceptAll: t("settings-sync-review-accept-all"),
        discardAll: t("settings-sync-review-discard-all"),
        itemFailed: (key: string, error: string) =>
          t("settings-sync-review-item-failed", { key, error }),
        secretsDropped: (count: number) => t("settings-sync-review-secrets-dropped", { count }),
      },
    },
    orca: {
      title: t("settings-orca-title"),
      intro: t("settings-orca-intro"),
      label: t("settings-orca-label"),
      command: t("settings-orca-command"),
      copy: t("settings-orca-copy"),
      copyValue: (value: string) => t("settings-orca-copy-value", { value }),
      copied: t("settings-orca-copied"),
      copyFailed: (error: string) => t("settings-orca-copy-failed", { error }),
      checking: t("settings-orca-checking"),
      checkFailed: (error: string) => t("settings-orca-check-failed", { error }),
      recheck: t("settings-orca-recheck"),
      install: {
        thisApp: t("settings-orca-installed"),
        missing: t("settings-orca-not-installed"),
        otherLink: t("settings-orca-other-link"),
        notALink: t("settings-orca-not-a-link"),
      },
      onPath: {
        thisApp: t("settings-orca-on-path"),
        notFound: t("settings-orca-not-on-path"),
        other: t("settings-orca-other-on-path"),
      },
      /** 설치 위치에는 없지만 PATH 의 `pitwall` 이 이미 이 앱이다. */
      worksFromPath: t("settings-orca-works-from-path"),
      detail: {
        installed: (target: string) => t("settings-orca-detail-installed", { target }),
        missing: (target: string) => t("settings-orca-detail-missing", { target }),
        otherLink: (target: string, points: string) =>
          t("settings-orca-detail-other-link", { target, points }),
        notALink: (target: string) => t("settings-orca-detail-not-a-link", { target }),
        worksFromPath: (path: string, target: string) =>
          t("settings-orca-detail-works-from-path", { path, target }),
        otherOnPath: (path: string) => t("settings-orca-detail-other-on-path", { path }),
        resolved: (resolved: string) => t("settings-orca-detail-resolved", { resolved }),
      },
      installButton: t("settings-orca-install"),
      installing: t("settings-orca-installing"),
      /** 설치가 거절할 출처(`CliSource`)일 때 버튼 대신 보이는 이유. */
      source: {
        developmentBuild: (app: string, target: string) =>
          t("settings-orca-source-development-build", { app, target }),
        transient: (app: string) => t("settings-orca-source-transient", { app }),
      },
      absolute: (target: string) => t("settings-orca-absolute", { target }),
      pathFallback: (reason: string) => t("settings-orca-path-fallback", { reason }),
      worktree: t("settings-orca-worktree"),
    },
  };
}

export type SettingsStrings = ReturnType<typeof settingsStrings>;

/** 지금 언어의 설정 창 문자열. 언어가 바뀌면 새 객체다. */
export function useSettingsStrings(): SettingsStrings {
  const { l10n } = useLocalization();
  return useMemo(() => settingsStrings(translator(l10n)), [l10n]);
}
