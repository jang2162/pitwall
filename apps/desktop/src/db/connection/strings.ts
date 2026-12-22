// DB 연결 편집 다이얼로그의 문자열(14-m3-plan.md M3-14). 내용은 Fluent 리소스 extensions/i18n-default/i18n/*/db-connection.ftl 에
// 있다. 여기 적은 id 가 ko · en 리소스에 모두 있는지는 src/i18n/resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import type { SslMode, TlsProblem, TlsStatus } from "@pitwall/rpc-client";
import { useMemo } from "react";

import { type Translate, translator } from "../../i18n/localization";
import type { TabId } from "./form";

export function dbConnectionStrings(t: Translate) {
  return {
    actions: {
      add: t("action-db-connection-add"),
      edit: t("action-db-connection-edit"),
    },
    // 에이전트의 비밀 입력 요청(16-m5-plan M5-17 ②) — 리소스는 mcp.ftl(접두 `mcp-`).
    secretRequest: {
      title: (name: string) => t("mcp-db-secret-request-title", { name }),
      body: t("mcp-db-secret-request-body"),
      action: t("mcp-db-secret-request-action"),
    },
    title: {
      new: t("db-conn-title-new"),
      edit: (name: string) => t("db-conn-title-edit", { name }),
    },
    loading: t("db-conn-loading"),
    loadFailed: (message: string) => t("db-conn-load-failed", { message }),
    notFound: (id: string) => t("db-conn-not-found", { id }),
    invalid: (message: string) => t("db-conn-invalid", { message }),
    configProblem: (problem: string) => t("db-conn-config-problem", { problem }),
    tab: {
      general: t("db-conn-tab-general"),
      ssh: t("db-conn-tab-ssh"),
      ssl: t("db-conn-tab-ssl"),
      options: t("db-conn-tab-options"),
    } satisfies Record<TabId, string>,
    field: {
      id: t("db-conn-field-id"),
      idHint: t("db-conn-field-id-hint"),
      name: t("db-conn-field-name"),
      driver: t("db-conn-field-driver"),
      driverName: (driver: string) => t("db-conn-driver", { driver }),
      host: t("db-conn-field-host"),
      hostTunnel: t("db-conn-field-host-tunnel"),
      port: t("db-conn-field-port"),
      portDefault: (port: string) => t("db-conn-field-port-default", { port }),
      database: t("db-conn-field-database"),
      databaseRedis: t("db-conn-field-database-redis"),
      user: t("db-conn-field-user"),
      path: t("db-conn-field-path"),
      pathHint: t("db-conn-field-path-hint"),
      required: (field: string) => t("db-conn-required", { field }),
    },
    password: {
      label: t("db-conn-password"),
      source: {
        none: t("db-conn-password-source-none"),
        keychain: t("db-conn-password-source-keychain"),
        env: t("db-conn-password-source-env"),
      },
      stored: t("db-conn-password-stored"),
      missing: t("db-conn-password-missing"),
      targetChanged: t("db-conn-password-target-changed"),
      unavailable: t("db-conn-password-unavailable"),
      afterApproval: t("db-conn-password-after-approval"),
      untrusted: t("db-conn-password-untrusted"),
      hint: t("db-conn-password-hint"),
      envVariable: t("db-conn-env-variable"),
      envHint: t("db-conn-env-hint"),
      stateProblem: (problem: string) => t("db-conn-state-problem", { problem }),
    },
    ssh: {
      use: t("db-conn-ssh-use"),
      host: t("db-conn-ssh-host"),
      pick: t("db-conn-ssh-pick"),
      direct: t("db-conn-ssh-direct"),
      directPlaceholder: t("db-conn-ssh-direct-placeholder"),
      noHosts: t("db-conn-ssh-no-hosts"),
      untrusted: t("db-conn-ssh-untrusted"),
      hint: t("db-conn-ssh-hint"),
    },
    ssl: {
      mode: t("db-conn-ssl-mode"),
      auto: t("db-conn-ssl-auto"),
      unverified: t("db-conn-ssl-unverified"),
      plaintext: t("db-conn-ssl-plaintext"),
      unsupported: (driver: string, mode: SslMode) =>
        t("db-conn-ssl-unsupported", { driver, mode }),
      unsupportedMysqlVerifyCa: t("db-conn-ssl-unsupported-mysql-verify-ca"),
      unsupportedChosen: t("db-conn-ssl-unsupported-chosen"),
      followed: (from: SslMode, to: SslMode) => t("db-conn-ssl-followed", { from, to }),
      rootcert: t("db-conn-ssl-rootcert"),
      cert: t("db-conn-ssl-cert"),
      key: t("db-conn-ssl-key"),
      pathHint: t("db-conn-ssl-path-hint"),
    },
    options: {
      readOnly: t("db-conn-read-only"),
      readOnlyHint: t("db-conn-read-only-hint"),
      production: t("db-conn-production"),
      productionHint: t("db-conn-production-hint"),
      color: t("db-conn-color"),
      colorNone: t("db-conn-color-none"),
      /** 테마 토큰 `db.tag.<색>`(M3-19 `DB_TAG_TOKENS`)의 이름. Fluent 의 선택 키에는 `.` 이 들 수 없어 색 이름만 넘긴다. */
      colorTag: (tag: string) => t("db-conn-color-tag", { tag: tag.replace(/^db\.tag\./, "") }),
      connectTimeout: t("db-conn-connect-timeout"),
      connectTimeoutHint: t("db-conn-connect-timeout-hint"),
    },
    // 에이전트용 표지 기억(결정 M5-D37 — M5-17b).
    marks: {
      title: t("db-conn-marks-title"),
      remembered: (marks: "production" | "readOnly" | "both") =>
        t("db-conn-marks-remembered", { marks }),
      configured: t("db-conn-marks-configured"),
      forget: t("db-conn-marks-forget"),
      confirmTitle: (name: string) => t("db-conn-marks-confirm-title", { name }),
      confirmBody: t("db-conn-marks-confirm-body"),
      confirm: t("db-conn-marks-confirm"),
      forgotten: t("db-conn-marks-forgotten"),
      forgottenAgain: t("db-conn-marks-forgotten-again"),
      failed: (message: string) => t("db-conn-marks-failed", { message }),
    },
    location: {
      label: t("db-conn-location"),
      shared: (id: string) => t("db-conn-location-shared", { id }),
      local: (id: string) => t("db-conn-location-local", { id }),
      localHint: t("db-conn-location-local-hint"),
    },
    button: {
      test: t("db-conn-test"),
      testing: t("db-conn-testing"),
      save: t("db-conn-save"),
      saving: t("db-conn-saving"),
      cancel: t("db-conn-cancel"),
    },
    test: {
      ok: (version: string) => t("db-conn-test-ok", { version }),
      okNoVersion: t("db-conn-test-ok-no-version"),
      tls: (tls: TlsStatus) => t("db-conn-test-tls", { tls }),
      draft: t("db-conn-test-draft"),
      failed: (message: string) => t("db-conn-test-failed", { message }),
      secret: t("db-conn-test-secret"),
      approval: (kind: string) => t("db-conn-test-approval", { kind }),
    },
    // 서버 인증서 검증 실패의 안내(tls-problem.tsx — DB 탐색기도 쓴다).
    tlsProblem: {
      reason: (problem: TlsProblem) => t("db-conn-tls-problem", { problem }),
      hint: (problem: TlsProblem) => t("db-conn-tls-problem-hint", { problem }),
      edit: t("db-conn-tls-edit"),
      openSsl: t("db-conn-tls-open-ssl"),
      useRequire: t("db-conn-tls-use-require"),
      /** 탐색기의 좁은 행에서 — 확인 창이 전체 뜻을 말한다. */
      useRequireShort: t("db-conn-tls-use-require-short"),
      requireNote: t("db-conn-tls-require-note"),
      requireMismatch: t("db-conn-tls-require-mismatch"),
      details: t("db-conn-tls-details"),
      confirmTitle: (name: string) => t("db-conn-tls-require-title", { name }),
      confirmBody: t("db-conn-tls-require-body"),
      /** 저장할 파일. `personalProject` 는 설정을 저장소 밖에 두는 프로젝트(개인 전용)다. */
      confirmFile: (place: "shared" | "local" | "personalProject", file: string) =>
        t("db-conn-tls-require-file", { place, file }),
      /** 확인 창의 위험 표시. 연결 편집에서 되돌릴 수 있어 git 의 「되돌릴 수 없다」 를 쓰지 않는다. */
      confirmDanger: t("db-conn-tls-require-danger"),
      confirmShared: t("db-conn-tls-require-shared"),
      confirm: t("db-conn-tls-require-confirm"),
      changed: (name: string) => t("db-conn-tls-require-changed", { name }),
      changedBody: t("db-conn-tls-require-changed-body"),
      failed: (message: string) => t("db-conn-tls-require-failed", { message }),
    },
    saveFailed: (message: string) => t("db-conn-save-failed", { message }),
    secretFailed: (message: string) => t("db-conn-secret-failed", { message }),
    saved: (name: string) => t("db-conn-saved", { name }),
  };
}

export type DbConnectionStrings = ReturnType<typeof dbConnectionStrings>;

/** 지금 언어의 문자열. 언어가 바뀌면 새 객체다. */
export function useDbConnectionStrings(): DbConnectionStrings {
  const { l10n } = useLocalization();
  return useMemo(() => dbConnectionStrings(translator(l10n)), [l10n]);
}
