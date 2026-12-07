// 웰컴 창(S1 · S2 · S3)이 보여 주는 문자열. 내용은 Fluent 리소스(extensions/i18n-default/i18n/*/welcome.ftl)에 있고, 이 파일은
// 화면 자리와 메시지 id 를 잇는다 — 화면 코드에는 문자열을 두지 않고 여기서만 가져다 쓴다. 값이 끼는 문자열은 함수다(Fluent 의
// 변수 자리). 여기 적은 id 가 ko · en 리소스에 모두 있는지는 src/i18n/resources.test.ts 가 본다.

import type { Platform } from "@pitwall/keymap";
import type {
  RemoteDiscoverySource,
  RemoteFailureKind,
  RemoteHostSource,
  RemoteLastLinkState,
  RemoteStage,
  RemoteStopOutcome,
  RemoteVia,
  Role,
} from "@pitwall/rpc-client";
import { useLocalization } from "@fluent/react";
import { useMemo } from "react";

import { type Translate, translator } from "../i18n/localization";

export function welcomeStrings(t: Translate) {
  const error = {
    action: (what: string, message: string) => t("welcome-error-action", { what, message }),
    open: t("welcome-error-open"),
    remove: t("welcome-error-remove"),
    pickFolder: t("welcome-error-pick-folder"),
    reveal: (platform: Platform) => t("welcome-error-reveal", { platform }),
    create: t("welcome-error-create"),
    findProject: t("welcome-error-find-project"),
    candidates: t("welcome-error-candidates"),
    openFile: t("welcome-error-open-file"),
  };
  return {
    nav: {
      label: t("welcome-nav-label"),
      projects: t("welcome-nav-projects"),
      remoteHosts: t("welcome-nav-remote-hosts"),
      extensions: t("welcome-nav-extensions"),
      /** 아직 없는 탭에 붙는 설명. */
      notYet: t("welcome-nav-not-yet"),
    },
    list: {
      label: t("welcome-list-label"),
      search: t("welcome-list-search"),
      empty: t("welcome-list-empty"),
      noMatch: t("welcome-list-no-match"),
      favorite: t("welcome-list-favorite"),
      branch: (name: string) => t("welcome-list-branch", { name }),
    },
    buttons: {
      newProject: t("welcome-button-new-project"),
      openFolder: t("welcome-button-open-folder"),
    },
    menu: {
      open: t("welcome-menu-open"),
      reveal: (platform: Platform) => t("welcome-menu-reveal", { platform }),
      remove: t("welcome-menu-remove"),
    },
    actions: {
      newProject: t("welcome-action-new-project"),
      openFolder: t("welcome-action-open-folder"),
      open: t("welcome-action-open"),
      reveal: (platform: Platform) => t("welcome-action-reveal", { platform }),
      remove: t("welcome-action-remove"),
      create: t("welcome-action-create"),
    },
    drop: t("welcome-drop"),
    storage: {
      recovered: (reason: string, backup: string) =>
        t("welcome-storage-recovered", { reason, backup }),
      readOnly: (reason: string) => t("welcome-storage-read-only", { reason }),
      memory: (reason: string) => t("welcome-storage-memory", { reason }),
    },
    find: {
      label: t("welcome-find-label"),
      title: (path: string) => t("welcome-find-title", { path }),
      search: t("welcome-find-search"),
      empty: t("welcome-find-empty"),
      loading: t("welcome-find-loading"),
      recommended: t("welcome-find-recommended"),
      worktreeMain: t("welcome-find-worktree-main"),
      pickFolder: t("welcome-find-pick-folder"),
      fileOnly: t("welcome-find-file-only"),
    },
    create: {
      title: (name: string) => t("welcome-create-title", { name }),
      name: t("welcome-create-name"),
      root: t("welcome-create-root"),
      changeRoot: t("welcome-create-change-root"),
      chooseRoot: t("welcome-create-choose-root"),
      rootNone: t("welcome-create-root-none"),
      configMode: t("welcome-create-config-mode"),
      repository: t("welcome-create-repository"),
      personal: t("welcome-create-personal"),
      detected: t("welcome-create-detected"),
      detectedEmpty: t("welcome-create-detected-empty"),
      cancel: t("welcome-create-cancel"),
      submit: t("welcome-create-submit"),
    },
    remote: {
      label: t("welcome-remote-label"),
      empty: t("welcome-remote-empty"),
      addHint: t("welcome-remote-add-hint"),
      source: {
        settings: t("welcome-remote-source-settings"),
        sshConfig: t("welcome-remote-source-ssh-config"),
      } satisfies Record<RemoteHostSource, string>,
      connect: t("welcome-remote-connect"),
      disconnect: t("welcome-remote-disconnect"),
      retry: t("welcome-remote-retry"),
      showLog: t("welcome-remote-show-log"),
      hideLog: t("welcome-remote-hide-log"),
      trust: t("welcome-remote-trust"),
      stages: t("welcome-remote-stages"),
      stage: {
        direct: t("welcome-remote-stage-direct"),
        ssh: t("welcome-remote-stage-ssh"),
        install: t("welcome-remote-stage-install"),
        daemon: t("welcome-remote-stage-daemon"),
        handshake: t("welcome-remote-stage-handshake"),
      } satisfies Record<RemoteStage, string>,
      status: {
        idle: t("welcome-remote-status-idle"),
        byUser: t("welcome-remote-status-by-user"),
        connecting: (stage: string) => t("welcome-remote-status-connecting", { stage }),
        connected: t("welcome-remote-status-connected"),
        resuming: t("welcome-remote-status-resuming"),
        reconnecting: (seconds: number, attempt: number) =>
          t("welcome-remote-status-reconnecting", { seconds, attempt }),
        machineChanged: (expected: string, found: string) =>
          t("welcome-remote-status-machine-changed", { expected, found }),
      },
      failed: (stage: string) => t("welcome-remote-failed", { stage }),
      stopped: t("welcome-remote-stopped"),
      stoppedShort: t("welcome-remote-stopped-short"),
      localNetworkRetrying: t("welcome-remote-failure-local-network-blocked-retrying"),
      failure: {
        hostKeyChanged: t("welcome-remote-failure-host-key-changed"),
        hostKeyNotAccepted: t("welcome-remote-failure-host-key-not-accepted"),
        ssh: t("welcome-remote-failure-ssh"),
        localNetworkBlocked: t("welcome-remote-failure-local-network-blocked"),
        auth: t("welcome-remote-failure-auth"),
        unsupported: t("welcome-remote-failure-unsupported"),
        install: t("welcome-remote-failure-install"),
        versionMismatch: t("welcome-remote-failure-version-mismatch"),
        rejected: t("welcome-remote-failure-rejected"),
        link: t("welcome-remote-failure-link"),
        alreadyConnected: t("welcome-remote-failure-already-connected"),
        unavailable: t("welcome-remote-failure-unavailable"),
      } satisfies Record<RemoteFailureKind, string>,
      last: {
        connected: (when: string) => t("welcome-remote-last-connected", { when }),
        disconnected: (when: string) => t("welcome-remote-last-disconnected", { when }),
        failed: (when: string) => t("welcome-remote-last-failed", { when }),
      } satisfies Record<RemoteLastLinkState, (when: string) => string>,
      master: t("welcome-remote-master"),
      logTitle: (name: string) => t("welcome-remote-log-title", { name }),
      logEmpty: t("welcome-remote-log-empty"),
      stageSkipped: t("welcome-remote-stage-skipped"),
      stageFellBack: t("welcome-remote-stage-fell-back"),
      disconnectHolds: t("welcome-remote-disconnect-holds"),
      disconnectAsk: {
        title: t("welcome-remote-disconnect-ask-title"),
        windows: (count: number) => t("welcome-remote-disconnect-ask-windows", { count }),
        agents: (count: number) => t("welcome-remote-disconnect-ask-agents", { count }),
        users: (users: string) => t("welcome-remote-disconnect-ask", { users }),
        unknown: t("welcome-remote-disconnect-ask-unknown"),
        cancel: t("welcome-remote-disconnect-cancel"),
      },
      old: {
        title: t("welcome-remote-old-title"),
        left: (version: string, runs: number, terminals: number) =>
          t("welcome-remote-old-left", { version, runs, terminals }),
        links: (links: number) => t("welcome-remote-old-links", { links }),
        stop: t("welcome-remote-old-stop"),
        stopLinks: (links: number) => t("welcome-remote-old-stop-links", { links }),
        silent: (version: string) => t("welcome-remote-old-silent", { version }),
        outcome: {
          stopped: t("welcome-remote-old-stopped"),
          stopping: t("welcome-remote-old-stopping"),
          changed: t("welcome-remote-old-changed"),
          gone: t("welcome-remote-old-gone"),
          noAnswer: t("welcome-remote-old-no-answer"),
        } satisfies Record<RemoteStopOutcome["outcome"], string>,
      },
      command: t("welcome-remote-command"),
      commandOther: t("welcome-remote-command-other"),
      via: {
        direct: t("welcome-remote-via-direct"),
        ssh: t("welcome-remote-via-ssh"),
      } satisfies Record<RemoteVia, string>,
      agents: (count: number) => t("welcome-remote-agents", { count }),
      agentsHint: t("welcome-remote-agents-hint"),
      resident: t("welcome-remote-resident"),
      residentHint: t("welcome-remote-resident-hint"),
      direct: {
        open: t("welcome-remote-direct-open"),
        title: t("welcome-remote-direct-title"),
        hint: t("welcome-remote-direct-hint"),
        search: t("welcome-remote-direct-search"),
        searching: t("welcome-remote-direct-searching"),
        source: {
          tailscale: t("welcome-remote-direct-source-tailscale"),
          lan: t("welcome-remote-direct-source-lan"),
        } satisfies Record<RemoteDiscoverySource, string>,
        listening: t("welcome-remote-direct-listening"),
        notListening: t("welcome-remote-direct-not-listening"),
        nothing: t("welcome-remote-direct-nothing"),
        address: t("welcome-remote-direct-address"),
        port: t("welcome-remote-direct-port"),
        code: t("welcome-remote-direct-code"),
        nickname: t("welcome-remote-direct-nickname"),
        pair: t("welcome-remote-direct-pair"),
        cancel: t("welcome-remote-direct-cancel"),
        paired: (name: string) => t("welcome-remote-direct-paired", { name }),
      },
      showDevices: t("welcome-remote-devices-show"),
      hideDevices: t("welcome-remote-devices-hide"),
      devices: {
        title: t("welcome-remote-devices-title"),
        unreadable: t("welcome-remote-devices-unreadable"),
        unnamed: t("welcome-remote-devices-unnamed"),
        you: t("welcome-remote-devices-you"),
        role: {
          owner: t("welcome-remote-devices-role-owner"),
          mobile: t("welcome-remote-devices-role-mobile"),
          readonly: t("welcome-remote-devices-role-readonly"),
        } satisfies Record<Role, string>,
        pairedAt: (when: string) => t("welcome-remote-devices-paired-at", { when }),
        lastSeen: (when: string) => t("welcome-remote-devices-last-seen", { when }),
        unknown: t("welcome-remote-devices-unknown"),
        never: t("welcome-remote-devices-never"),
        unpair: t("welcome-remote-devices-unpair"),
        unpairConfirm: t("welcome-remote-devices-unpair-confirm"),
        cancel: t("welcome-remote-devices-cancel"),
        confirmTitle: t("welcome-remote-devices-confirm-title"),
        confirm: (name: string) => t("welcome-remote-devices-confirm", { name }),
        confirmSelf: t("welcome-remote-devices-confirm-self"),
        confirmLastOwner: t("welcome-remote-devices-confirm-last-owner"),
        codeRole: t("welcome-remote-devices-code-role"),
        showCode: t("welcome-remote-devices-show-code"),
        codeHint: (until: string) => t("welcome-remote-devices-code-hint", { until }),
        wide: t("welcome-remote-devices-wide"),
        listening: (addresses: string) => t("welcome-remote-devices-listening", { addresses }),
        notListening: t("welcome-remote-devices-not-listening"),
      },
    },
    notices: {
      fileNotInProject: (path: string) => t("welcome-notice-file-not-in-project", { path }),
    },
    errors: error,
  };
}

export type WelcomeStrings = ReturnType<typeof welcomeStrings>;

/** 지금 언어의 웰컴 창 문자열. 언어가 바뀌면 새 객체다. */
export function useWelcomeStrings(): WelcomeStrings {
  const { l10n } = useLocalization();
  return useMemo(() => welcomeStrings(translator(l10n)), [l10n]);
}
