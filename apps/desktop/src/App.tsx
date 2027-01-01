import { UIProvider } from "@develma/ui";
import type { UiLogger } from "@pitwall/logger";
import type { DockviewApi } from "dockview-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";

import { useAppStrings } from "./i18n/app-strings";
import { DensitySync } from "./density/density";
import { I18nProvider, useI18n } from "./i18n/i18n-provider";

import { appActions } from "./keymap/actions";
import {
  KeymapErrorBar,
  KeymapProvider,
  useKeymap,
  useRegisterActions,
} from "./keymap/keymap-provider";
import { type KeymapNative, keymapNativeFor } from "./keymap/native";
import {
  FileWindow,
  type FileWindowNative,
  filePathFromQuery,
  fileWindowTitle,
} from "./file-window/file-window";
import { CheckoutHostsProvider } from "./checkout/checkout-hosts";
import { ProjectToolbar } from "./layout/project-toolbar";
import { ProjectWindow } from "./layout/project-window";
import { OVERVIEW_APPROVALS } from "./welcome/overview";
import { McpApprovals } from "./mcp/approvals-host";
import { projectIdFromQuery } from "./project-open";
import { HostProvider } from "./rpc/host";
import { type SettingsNative, tauriSettingsNative } from "./settings/native";
import { SettingsWindow } from "./settings/settings-window";
import type { HostTarget } from "./tauri-transport";
import { StatusBarProvider } from "./status-bar/status-bar";
import { type TabsNative, tauriTabsNative, TabsNativeContext } from "./tabs/native";
import { TabStrip } from "./tabs/tab-strip";
import { useTheme } from "./theme/theme-switcher";
import { PartBoundary } from "./ui/part-boundary";
import { tauriWelcomeNative, type WelcomeNative } from "./welcome/native";
import { WelcomeWindow } from "./welcome/welcome-window";
import type { WindowKind } from "./window-kind";

// src-tauri/src/main.rs 의 LOCAL_HOST_ID.
const LOCAL_HOST = { hostId: "local" };

/**
 * 창의 연결 대상. 프로젝트 창은 자기 프로젝트로 연결한다 — 연결 범위가 그 프로젝트가 되고, 그 연결만 그 프로젝트의 상태를 쓴다
 * (`project.state.set`, crates/pw-core/src/registry/state.rs 의 `connection_may_write`). 다른 창(웰컴 · 설정 · 단일 파일)은 Host 를
 * 직접 고른다 — Rust 는 그 창들의 프로젝트 연결을 거절한다(src-tauri/src/ipc.rs `caller_for`).
 */
export function windowHostTarget(kind: WindowKind, search: string): HostTarget {
  const projectId = kind === "project" ? projectIdFromQuery(search) : undefined;
  return projectId === undefined ? LOCAL_HOST : { projectId };
}

// 모든 창에 있는 액션. 프로젝트 창의 툴 윈도우 액션은 ProjectWindow 가 등록한다. `window.close` 는 에디터가 있는 창(프로젝트 창 ·
// 단일 파일 창)이면 그 창이(탭을 먼저 닫는다), 아니면 여기서 등록한다.
function AppActions({ native, kind }: { native: KeymapNative; kind: WindowKind }) {
  const { openFindAction, openSearch } = useKeymap();
  const setTheme = useTheme((s) => s.setPreference);
  const strings = useAppStrings();
  const { languages, setLanguage } = useI18n();
  const actions = useMemo(
    () =>
      appActions({
        strings,
        languages,
        setLanguage,
        openFindAction,
        openSearchEverywhere: () => openSearch("all"),
        openSettings: native.openSettings,
        setTheme,
        installShellCommand: native.installShellCommand,
        closeWindow: kind === "project" || kind === "file" ? undefined : native.closeWindow,
        closesTab: kind === "welcome",
      }),
    [strings, languages, setLanguage, openFindAction, openSearch, native, setTheme, kind],
  );
  useRegisterActions(actions);
  return null;
}

/** 설정 · 단일 파일 창의 제목 줄. 프로젝트 창은 툴바(layout/project-toolbar.tsx)가, 새 탭 화면은 탭 줄이 이름을 단다. */
function WindowTitle({ kind }: { kind: "settings" | "file" }) {
  const titles = useAppStrings().windowTitles;
  const title =
    kind === "file"
      ? fileWindowTitle(filePathFromQuery(window.location.search) ?? "")
      : titles.settings;
  return <span data-tauri-drag-region>{title}</span>;
}

/** 프로젝트 창은 체크아웃별 연결을 둔다(checkout/checkout-hosts.tsx, 18-m7-plan M7-11). 다른 창은 그대로다. */
function WindowCheckouts({ kind, children }: { kind: WindowKind; children: ReactNode }) {
  if (kind !== "project") return children;
  return (
    <CheckoutHostsProvider windowId={projectIdFromQuery(window.location.search)}>
      {children}
    </CheckoutHostsProvider>
  );
}

export function App({
  kind,
  native = keymapNativeFor(kind),
  welcomeNative = tauriWelcomeNative,
  tabsNative = tauriTabsNative,
  settingsNative = tauriSettingsNative,
  fileNative,
  log,
  onDockApi,
}: {
  kind: WindowKind;
  native?: KeymapNative;
  welcomeNative?: WelcomeNative;
  /** 탭 줄이 네이티브와 주고받는 것(시험은 test-support/tabs.ts 의 가짜를 넘긴다). */
  tabsNative?: TabsNative;
  settingsNative?: SettingsNative;
  /** 단일 파일 창의 「프로젝트로 열기」(시험은 가짜를 넘긴다). */
  fileNative?: FileWindowNative;
  log?: Pick<UiLogger, "info" | "warn" | "debug">;
  /** 프로젝트 창 · 단일 파일 창의 도킹 영역 api(시험). */
  onDockApi?(api: DockviewApi): void;
}) {
  const [queryClient] = useState(() => new QueryClient());
  // HostProvider 는 대상 객체가 바뀌면 다시 연결하므로 창마다 한 번 정한다.
  const [target] = useState(() => windowHostTarget(kind, window.location.search));
  return (
    <TabsNativeContext value={tabsNative}>
      <QueryClientProvider client={queryClient}>
        <HostProvider target={target}>
          <WindowCheckouts kind={kind}>
            <I18nProvider log={log}>
              <DensitySync />
              {/* 토스트는 아직 앱의 것이다(notifications/notifications.tsx). */}
              <UIProvider toastRegion={false}>
                <KeymapProvider native={native} log={log}>
                  <AppActions native={native} kind={kind} />
                  <div className="flex h-full flex-col bg-ui-background text-ui-foreground">
                    {/* macOS 에서는 웹뷰가 타이틀바 자리까지 덮으므로 맨 윗줄이 창을 옮기는 손잡이가 된다. 탭은 탭 줄이 맨 위이고 그 아래 둘째 줄이
                    툴바다(20-project-tabs.md 결정 PT-D4) — Win/Linux 에서도 네이티브 타이틀바 아래에 보인다. */}
                    {(kind === "project" || kind === "welcome") && <TabStrip native={tabsNative} />}
                    {kind !== "welcome" && (
                      <header
                        className="titlebar bg-ui-toolbar"
                        data-tauri-drag-region
                        data-toolbar={kind === "project" ? "" : undefined}
                      >
                        {kind === "project" ? (
                          <ProjectToolbar setWindowTitle={native.setWindowTitle} />
                        ) : (
                          <WindowTitle kind={kind} />
                        )}
                      </header>
                    )}
                    <PartBoundary>
                      {kind === "welcome" && (
                        <StatusBarProvider>
                          <WelcomeWindow native={welcomeNative} log={log} />
                        </StatusBarProvider>
                      )}
                      {kind === "project" && (
                        <ProjectWindow
                          log={log}
                          closeWindow={native.closeWindow}
                          guardClose={native.guardClose}
                          openProjectWindow={native.openProjectWindow}
                          startProject={native.startProject}
                          reopenProjectWindow={native.reopenProjectWindow}
                          setTabMarks={tabsNative.setMarks}
                          onDockApi={onDockApi}
                        />
                      )}
                      {kind === "settings" && <SettingsWindow native={settingsNative} />}
                      {/* 프로젝트 없는 MCP 승인 요청(16-m5-plan M5-14) — 프로젝트 창은 layout/project-window.tsx 가 자기 프로젝트로 둔다. */}
                      {(kind === "welcome" || kind === "settings") && (
                        <McpApprovals
                          projectId={null}
                          // 현황에서 연 승인 창이 있으면 기다린다 — 한 번에 하나다.
                          yieldTo={OVERVIEW_APPROVALS}
                        />
                      )}
                      {kind === "file" && (
                        <FileWindow
                          native={fileNative}
                          log={log}
                          closeWindow={native.closeWindow}
                          guardClose={native.guardClose}
                          onDockApi={onDockApi}
                        />
                      )}
                    </PartBoundary>
                    <KeymapErrorBar />
                  </div>
                </KeymapProvider>
              </UIProvider>
            </I18nProvider>
          </WindowCheckouts>
        </HostProvider>
      </QueryClientProvider>
    </TabsNativeContext>
  );
}
