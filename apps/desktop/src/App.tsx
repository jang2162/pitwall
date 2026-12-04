import type { UiLogger } from "@pitwall/logger";
import type { DockviewApi } from "dockview-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { useAppStrings } from "./i18n/app-strings";
import { I18nProvider, useI18n } from "./i18n/i18n-provider";

import { appActions } from "./keymap/actions";
import {
  KeymapErrorBar,
  KeymapProvider,
  useKeymap,
  useRegisterActions,
} from "./keymap/keymap-provider";
import { type KeymapNative, tauriKeymapNative } from "./keymap/native";
import {
  FileWindow,
  type FileWindowNative,
  filePathFromQuery,
  fileWindowTitle,
} from "./file-window/file-window";
import { CheckoutHostsProvider, useWindowProject } from "./checkout/checkout-hosts";
import { ActiveMachineMark, ProjectWindow } from "./layout/project-window";
import { McpApprovals } from "./mcp/approvals-host";
import { projectIdFromQuery } from "./project-open";
import { HostProvider, useRpcQuery } from "./rpc/host";
import { type SettingsNative, tauriSettingsNative } from "./settings/native";
import { SettingsWindow } from "./settings/settings-window";
import type { HostTarget } from "./tauri-transport";
import { ThemeSwitcher, useTheme } from "./theme/theme-switcher";
import { tauriWelcomeNative, type WelcomeNative } from "./welcome/native";
import { type WelcomeLog, WelcomeWindow } from "./welcome/welcome-window";
import { WELCOME_TITLE, type WindowKind } from "./window-kind";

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

function Welcome({ native, log }: { native: WelcomeNative; log?: WelcomeLog }) {
  return (
    <>
      <main className="flex min-h-0 flex-1 flex-col">
        <WelcomeWindow native={native} log={log} />
      </main>
      <footer className="flex h-[22px] flex-none items-center justify-end border-t border-ui-border bg-ui-statusbar px-2 text-ui-statusbar-foreground">
        <ThemeSwitcher />
      </footer>
    </>
  );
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
      }),
    [strings, languages, setLanguage, openFindAction, openSearch, native, setTheme, kind],
  );
  useRegisterActions(actions);
  return null;
}

function WindowTitle({
  kind,
  setWindowTitle,
}: {
  kind: WindowKind;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  const titles = useAppStrings().windowTitles;
  if (kind === "project") return <ProjectWindowTitle setWindowTitle={setWindowTitle} />;
  const title =
    kind === "welcome"
      ? WELCOME_TITLE
      : kind === "file"
        ? fileWindowTitle(filePathFromQuery(window.location.search) ?? "")
        : titles.settings;
  return <span data-tauri-drag-region>{title}</span>;
}

/**
 * 프로젝트 창의 제목 줄은 그 묶음(사람에게는 「프로젝트」)의 이름이다 — OS 창 제목과 같다(src-tauri/src/windows.rs `open_project_as`).
 * 읽기 전에는 비운다. 이름이 바뀌면(`bundle.update` · `project.update` — `project.changed` 로 다시 읽는다) OS 제목도 따라 바꾼다
 * (19-v1-plan V1-06).
 */
function ProjectWindowTitle({
  setWindowTitle,
}: {
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  const windowId = projectIdFromQuery(window.location.search);
  // 묶음 창(`project-b-…`)은 묶음 이름이다 — 묶음 id 는 Host 의 프로젝트가 아니다(18-m7-plan M7-11b). 로컬 프로젝트 id 창도 그
  // 프로젝트가 행 있는 묶음의 멤버면 그 묶음 이름이다(창은 묶음마다 하나 — launch.rs `window_id_for`).
  const { bundleWindow, bundle } = useWindowProject(windowId);
  return (
    <span data-tauri-drag-region className="flex items-center gap-1.5">
      {bundle ? (
        <TitleName name={bundle.name} setWindowTitle={setWindowTitle} />
      ) : bundleWindow ? null : (
        <ProjectName id={windowId ?? ""} setWindowTitle={setWindowTitle} />
      )}
      {/* 활성 체크아웃이 다른 머신이면 그 머신 이름을 글로 단다(18-m7-plan M7-11 ③). */}
      <ActiveMachineMark />
    </span>
  );
}

/** 제목 글. 바뀌면 OS 제목도 바꾼다. */
function TitleName({
  name,
  setWindowTitle,
}: {
  name: string;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  useEffect(() => {
    if (name === "" || !setWindowTitle) return;
    setWindowTitle(name).catch((e: unknown) =>
      console.warn("[window] could not set the window title", e),
    );
  }, [name, setWindowTitle]);
  return name;
}

function ProjectName({
  id,
  setWindowTitle,
}: {
  id: string;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  const name = useRpcQuery("project.get", { id }).data?.name;
  return name === undefined ? "" : <TitleName name={name} setWindowTitle={setWindowTitle} />;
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
  native = tauriKeymapNative,
  welcomeNative = tauriWelcomeNative,
  settingsNative = tauriSettingsNative,
  fileNative,
  log,
  onDockApi,
}: {
  kind: WindowKind;
  native?: KeymapNative;
  welcomeNative?: WelcomeNative;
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
    <QueryClientProvider client={queryClient}>
      <HostProvider target={target}>
        <WindowCheckouts kind={kind}>
          <I18nProvider log={log}>
            <KeymapProvider native={native} log={log}>
              <AppActions native={native} kind={kind} />
              <div className="flex h-full flex-col bg-ui-background text-ui-foreground">
                {/* macOS 에서는 웹뷰가 타이틀바 자리까지 덮으므로 이 줄이 창을 옮기는 손잡이가 된다. */}
                <header className="titlebar bg-ui-toolbar" data-tauri-drag-region>
                  <WindowTitle kind={kind} setWindowTitle={native.setWindowTitle} />
                  {/* 창 기능이 그리는 툴바 자리(프로젝트 창의 실행 선택기 — run/run-picker.tsx). */}
                  <div className="titlebar-end" data-titlebar-end />
                </header>
                {kind === "welcome" && <Welcome native={welcomeNative} log={log} />}
                {kind === "project" && (
                  <ProjectWindow
                    log={log}
                    closeWindow={native.closeWindow}
                    guardClose={native.guardClose}
                    openProjectWindow={native.openProjectWindow}
                    reopenProjectWindow={native.reopenProjectWindow}
                    onDockApi={onDockApi}
                  />
                )}
                {kind === "settings" && <SettingsWindow native={settingsNative} />}
                {/* 프로젝트 없는 MCP 승인 요청(16-m5-plan M5-14) — 프로젝트 창은 layout/project-window.tsx 가 자기 프로젝트로 둔다. */}
                {(kind === "welcome" || kind === "settings") && <McpApprovals projectId={null} />}
                {kind === "file" && (
                  <FileWindow
                    native={fileNative}
                    log={log}
                    closeWindow={native.closeWindow}
                    guardClose={native.guardClose}
                    onDockApi={onDockApi}
                  />
                )}
                <KeymapErrorBar />
              </div>
            </KeymapProvider>
          </I18nProvider>
        </WindowCheckouts>
      </HostProvider>
    </QueryClientProvider>
  );
}
