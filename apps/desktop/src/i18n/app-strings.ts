// 모든 창이 함께 쓰는 문자열(액션 · 액션 찾기 · Search Everywhere · 테마와 언어 고르기 · 키맵 파일 오류 · 창 제목 · 다음에서 열기). 설정 창에만 나오는 것은
// settings/strings.ts 에 있다. 내용은 Fluent 리소스(extensions/i18n-default/i18n/*/app.ftl)에 있고, 이 파일은 화면 자리와 메시지 id
// 를 잇는다. 여기 적은 id 가 ko · en 리소스에 모두 있는지는 resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import { useMemo } from "react";

import type { ReservedKey } from "@pitwall/keymap";
import type { IndexSymbolKind } from "@pitwall/rpc-client";

import type { ThemePreference } from "../theme/theme-store";
import { type Translate, translator } from "./localization";

export function appStrings(t: Translate) {
  return {
    windowTitles: {
      settings: t("window-title-settings"),
    },
    /** `@develma/ui` 부품이 스스로 다는 이름(부품의 기본은 한국어다). */
    parts: {
      close: t("part-close"),
      maximize: t("part-maximize"),
      clearSearch: t("part-clear-search"),
      showPassword: t("part-show-password"),
      hidePassword: t("part-hide-password"),
      drawFailed: t("part-draw-failed"),
      drawAgain: t("part-draw-again"),
    },
    actions: {
      find: t("action-find"),
      searchEverywhere: t("action-search-everywhere"),
      gotoFile: t("action-goto-file"),
      gotoSymbol: t("action-goto-symbol"),
      gotoClass: t("action-goto-class"),
      recentFiles: t("action-recent-files"),
      projectSwitcher: t("action-project-switcher"),
      settings: t("action-settings"),
      cliInstall: t("action-cli-install"),
      closeWindow: t("action-window-close"),
      closeTab: t("action-editor-close-tab"),
      theme: (theme: ThemePreference) => t("action-theme", { theme }),
      /** `name` 은 그 언어로 쓴 그 언어의 이름(`i18n.get` 의 `languages[].name`). */
      language: (name: string) => t("action-language", { name }),
      languageSystem: t("action-language-system"),
    },
    findAction: {
      label: t("find-action-label"),
      placeholder: t("find-action-placeholder"),
      empty: t("find-action-empty"),
      reserved: (reason: string) => t("find-action-reserved", { reason }),
      /** OS 가 그 키로 하는 일(위의 `reason`). */
      reservedKeys: {
        hideApp: t("reserved-key-hide-app"),
        minimizeWindow: t("reserved-key-minimize-window"),
        quitApp: t("reserved-key-quit-app"),
        switchApp: t("reserved-key-switch-app"),
        spotlight: t("reserved-key-spotlight"),
        inputSource: t("reserved-key-input-source"),
        missionControl: t("reserved-key-mission-control"),
        appWindows: t("reserved-key-app-windows"),
        forceQuit: t("reserved-key-force-quit"),
        closeWindow: t("reserved-key-close-window"),
        securityScreen: t("reserved-key-security-screen"),
        lock: t("reserved-key-lock"),
        showDesktop: t("reserved-key-show-desktop"),
      } satisfies Record<ReservedKey, string>,
    },
    search: {
      label: t("search-everywhere-label"),
      recentFiles: t("search-recent-files-label"),
      classes: t("search-classes-label"),
      tabs: {
        all: t("search-tab-all"),
        files: t("search-tab-files"),
        symbols: t("search-tab-symbols"),
        runs: t("search-tab-runs"),
        actions: t("search-tab-actions"),
        projects: t("search-tab-projects"),
        branches: t("search-tab-branches"),
        dbObjects: t("search-tab-db"),
      },
      /** 탭이 없는 묶음의 제목과, 탭의 이름과 다른 제목. */
      recentRuns: t("search-recent-runs"),
      queries: t("search-queries"),
      dbObjects: t("search-db-objects"),
      settings: t("search-settings"),
      runNow: t("search-run-now"),
      open: t("search-open"),
      flow: (steps: number) => t("search-flow", { steps }),
      onMachine: (what: string, machine: string) => t("search-on-machine", { what, machine }),
      settingIn: (group: string) => t("search-setting-in", { group }),
      placeholder: {
        all: t("search-placeholder-all"),
        files: t("search-placeholder-files"),
        symbols: t("search-placeholder-symbols"),
        classes: t("search-placeholder-classes"),
        projects: t("search-placeholder-projects"),
        branches: t("search-placeholder-branches"),
        runs: t("search-placeholder-runs"),
        dbObjects: t("search-placeholder-db-objects"),
        recentFiles: t("search-placeholder-recent-files"),
      },
      empty: t("search-empty"),
      more: t("search-more"),
      noRecentFiles: t("search-no-recent-files"),
      searching: t("search-files-searching"),
      busy: t("search-files-busy"),
      failed: (message: string) => t("search-failed", { message }),
      /** DB 객체 탭(M3-20 — 캐시된 테이블 · 뷰 이름). */
      db: {
        table: t("search-db-table"),
        view: t("search-db-view"),
        openData: (key: string) => t("search-db-open-data", { key }),
        none: t("search-db-none"),
        untrusted: t("search-db-untrusted"),
        truncated: t("search-db-truncated"),
      },
      /** 상한을 넘어 일부만 보일 때. */
      truncated: (shown: number, matched: number) =>
        t("search-files-truncated", { shown, matched }),
      /** `파일:줄` 로 칠 때 결과 옆의 「줄 N」. */
      atLine: (line: number) => t("search-files-at-line", { line }),
      symbols: {
        busy: t("search-symbols-busy"),
        waitingServer: t("search-symbols-waiting-server"),
        suspended: t("search-symbols-suspended"),
        rebuild: t("search-symbols-rebuild"),
        outside: t("search-symbols-outside"),
        at: (line: number) => t("search-symbols-at", { line }),
        kinds: {
          module: t("search-symbol-kind-module"),
          class: t("search-symbol-kind-class"),
          struct: t("search-symbol-kind-struct"),
          interface: t("search-symbol-kind-interface"),
          trait: t("search-symbol-kind-trait"),
          enum: t("search-symbol-kind-enum"),
          enumMember: t("search-symbol-kind-enumMember"),
          typeAlias: t("search-symbol-kind-typeAlias"),
          function: t("search-symbol-kind-function"),
          method: t("search-symbol-kind-method"),
          constructor: t("search-symbol-kind-constructor"),
          field: t("search-symbol-kind-field"),
          property: t("search-symbol-kind-property"),
          constant: t("search-symbol-kind-constant"),
          variable: t("search-symbol-kind-variable"),
          macro: t("search-symbol-kind-macro"),
          impl: t("search-symbol-kind-impl"),
        } satisfies Record<IndexSymbolKind, string>,
      },
      recentBadge: t("search-recent-badge"),
      currentProject: t("search-current-project"),
      newProject: t("welcome-button-new-project"),
      openFolder: t("welcome-button-open-folder"),
    },
    machines: {
      /** 이 앱이 도는 머신(묶음 멤버의 머신 id `local`). */
      thisMachine: t("machine-this"),
      /** 머신 표지 목록의 접근성 이름. */
      label: t("machine-marks-label"),
      /** 표지 하나의 풀이(접근성 이름 · 툴팁). */
      markTitle: (machine: string) => t("machine-mark-title", { machine }),
      /** 위험 작업 확인의 대상 머신 문장(다른 머신의 체크아웃일 때만). */
      onMachine: (machine: string) => t("machine-on", { machine }),
    },
    /** 체크아웃 추가(checkout/add-checkout.tsx, 18-m7-plan M7-11b ①). */
    checkoutAdd: {
      action: t("checkout-add-action"),
      title: t("checkout-add-title"),
      into: (project: string) => t("checkout-add-into", { project }),
      newBundle: t("checkout-add-new"),
      machine: t("checkout-add-machine"),
      noMachines: t("checkout-add-no-machines"),
      path: t("checkout-add-path"),
      pathHint: t("checkout-add-path-hint"),
      submit: t("checkout-add-submit"),
      cancel: t("checkout-add-cancel"),
      close: t("checkout-add-close"),
      running: (machine: string) => t("checkout-add-running", { machine }),
      connecting: (machine: string) => t("checkout-add-connecting", { machine }),
      added: t("checkout-add-added"),
      allowLarge: t("checkout-add-allow-large"),
      large: (count: number) => t("checkout-add-large", { count }),
      notGit: t("checkout-add-not-git"),
      noCommits: t("checkout-add-no-commits"),
      secondClone: t("checkout-add-second-clone"),
      already: t("checkout-add-already"),
      noCommon: (machine: string) => t("checkout-add-no-common", { machine }),
      shallow: (machine: string) => t("checkout-add-shallow", { machine }),
      otherBundle: t("checkout-add-other-bundle"),
      changed: t("checkout-add-changed"),
      /** 개인 전용 묶음인데 그 머신이 설정 모드를 모르는 옛 Pitwall 이다(결정 D87). */
      configMode: (machine: string) => t("checkout-add-config-mode", { machine }),
      timedOut: (seconds: number) => t("checkout-add-timed-out", { seconds }),
      cancelled: t("checkout-add-cancelled"),
      cancelledButAdded: t("checkout-add-cancelled-added"),
      unavailable: t("checkout-add-unavailable"),
      /** 그 머신의 Relay `roots` 밖(실기 F-2 — 경계는 그 머신의 relay.toml 에서 넓힌다). */
      outsideRoots: (machine: string, path: string, config: string) =>
        t("checkout-add-outside-roots", { machine, path, config }),
      noRoots: (machine: string, path: string, config: string) =>
        t("checkout-add-no-roots", { machine, path, config }),
      refused: (machine: string, detail: string) => t("checkout-add-refused", { machine, detail }),
      /** 연결해 본 머신마다 이미 멤버가 있다(O-2 — 한 머신에 체크아웃 하나). */
      allTaken: t("checkout-add-all-taken"),
      failed: (message: string) => t("checkout-add-failed", { message }),
    },
    theme: {
      label: t("theme-switcher-label"),
      system: t("theme-system"),
      light: t("theme-light"),
      dark: t("theme-dark"),
    },
    keymap: {
      error: (error: string) => t("keymap-file-error", { error }),
      warning: (warnings: string) => t("keymap-file-warning", { warnings }),
    },
    openWith: {
      action: t("action-open-with"),
      actionDefault: t("action-open-with-default"),
      label: t("open-with-label"),
      title: (project: string) => t("open-with-title", { project }),
      placeholder: t("open-with-placeholder"),
      empty: t("open-with-empty"),
      loading: t("open-with-loading"),
      defaultBadge: t("open-with-default-badge"),
      unavailable: (reason: string) => t("open-with-unavailable", { reason }),
      noDefault: t("open-with-no-default"),
      unknownDefault: (tool: string) => t("open-with-unknown-default", { tool }),
      failed: (tool: string, reason: string) => t("open-with-failed", { tool, reason }),
      command: (command: string) => t("open-with-command", { command }),
      dismiss: t("open-with-dismiss"),
      /** 도구를 고르지 않고(⌘⌥E) 실행이 오류로 끝났을 때 도구 이름 자리. */
      defaultTool: t("open-with-default-tool"),
      listFailed: (error: string) => t("open-with-list-failed", { error }),
      problem: {
        unknownTool: t("open-with-problem-unknown-tool"),
        invalidTool: (message: string) => t("open-with-problem-invalid-tool", { message }),
        missingVariable: (variable: string) =>
          t("open-with-problem-missing-variable", { variable }),
        projectRootMissing: (path: string) => t("open-with-problem-project-root-missing", { path }),
        /** `source`: 찾아본 PATH 가 로그인 셸의 것(`login`)인가 앱 프로세스의 것(`process`)인가. */
        notFound: (program: string, source: "login" | "process") =>
          t("open-with-problem-not-found", { program, source }),
        bundlePath: (path: string) => t("open-with-problem-bundle-path", { path }),
        spawnFailed: (program: string, message: string) =>
          t("open-with-problem-spawn-failed", { program, message }),
        /** `code`: 종료 코드, 신호로 끝났으면 `"signal"`. */
        exited: (code: string) => t("open-with-problem-exited", { code }),
      },
    },
    justNow: t("overview-just-now"),
    /** 이름 쳐서 찾기(ui/tree). */
    tree: {
      search: t("tree-search-label"),
      searchNone: t("tree-search-none"),
      oneOnly: t("tree-one-only"),
    },
    rpcErrors: {
      /** 링크 틀 상한을 넘어 그 요청만 끝났다. `size` · `limit` 은 단위를 붙인 크기(UI 언어의 숫자 꼴). */
      messageTooLarge: (size: string, limit: string) =>
        t("rpc-error-message-too-large", { size, limit }),
    },
  };
}

export type AppStrings = ReturnType<typeof appStrings>;

/** 지금 언어의 공용 문자열. 언어가 바뀌면 새 객체다. */
export function useAppStrings(): AppStrings {
  const { l10n } = useLocalization();
  return useMemo(() => appStrings(translator(l10n)), [l10n]);
}
