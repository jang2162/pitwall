import "./window/install";
import { RpcClient } from "@pitwall/rpc-client";
import { invoke } from "@tauri-apps/api/core";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../extensions/theme-default/themes/default.json";
import { App } from "./App";
import { bootDensity } from "./density/density";
import { followFullScreen } from "./full-screen/full-screen";
import { BundledI18nProvider } from "./i18n/i18n-provider";
import { installPasteNames } from "./files/paste-names";
import { FirstFrameMark, perfMarkRequested, perfScenarioRequested } from "./perf-mark";
import { connectHost } from "./tauri-transport";
import "./styles.css";
import {
  documentThemeApplier,
  localPreferenceStorage,
  mediaAppearance,
  tauriWindowTheme,
} from "./theme/adapters";
import { applyRegistryTheme } from "./theme/registry-theme";
import { createThemeStore } from "./theme/theme-store";
import { ThemeStoreProvider } from "./theme/theme-switcher";
import { parseTheme } from "./theme/tokens";
import { installTooltips } from "./ui/tooltip-dom";
import {
  describeOpen,
  projectIdFromQuery,
  projectOpenInbox,
  tauriProjectOpenSource,
  watchProjectOpens,
} from "./project-open";
import { tauriNoteInput, watchInput } from "./remote-input";
import { CrashedTab } from "./tabs/crashed-tab";
import { installUiLog } from "./ui-log";
import { detectPlatform, installWebviewGuards } from "./webview-guards";
import { onEachWindow, pageDocument } from "./window/app-windows";
import { isCrashedPage, parseWindowKind } from "./window-kind";

/** 모든 페이지가 그리기 전에 하는 것. */
function preparePage() {
  const platform = detectPlatform(navigator.userAgent);
  onEachWindow((w) => installWebviewGuards(w, platform));
  bootDensity();
  pageDocument.documentElement.dataset.platform = platform.mac ? "mac" : "other";
  if (platform.mac) void followFullScreen();
  installTooltips();
  installPasteNames();
}

/** 앱 페이지. */
function startWindow(root: HTMLElement) {
  const log = installUiLog(window);
  const windowKind = parseWindowKind(window.location.search);
  log.info(`window opened: ${windowKind}`, "main");
  // 프로젝트 창이 받은 열기 요청(src-tauri/src/launch.rs · windows.rs). 우편함에 넣는다 — 창이 준비되면 워크트리 세션이 꺼내 활성
  // 워크트리를 바꾸고(지금 워크트리의 탭 묶음을 저장하고 닫은 뒤, src/layout/worktree-session.ts) 탭을 연다. 탭의 파일 읽기는 창의 활성
  // 워크트리가 아니라 요청에 실린 `worktree` 를 쓴다(src/editor/editor-workspace.tsx 머리 주석). 단일 파일 창(M1-24)도 같은 길로 그
  // 파일의 줄 · 열을 받는다.
  if (windowKind === "project" || windowKind === "file") {
    if (windowKind === "project")
      log.info(
        `project window: ${projectIdFromQuery(window.location.search) ?? "(none)"}`,
        "project",
      );
    watchProjectOpens(tauriProjectOpenSource, (request) => {
      log.info(`open request: ${describeOpen(request) ?? "(focus only)"}`, "project");
      projectOpenInbox.push(request);
    });
  }
  // 원격 셸의 열기 요청이 고를 「마지막 사람 입력」(remote-input.ts).
  watchInput(tauriNoteInput);
  preparePage();

  // 렌더 전에 만든다 — 첫 그림부터 저장된 테마의 색으로 그린다. 번들의 기본 테마로 먼저 칠하고 확장 레지스트리의 것으로
  // 바꾼다(theme/registry-theme.ts).
  const themeStore = createThemeStore({
    system: mediaAppearance(window),
    storage: localPreferenceStorage(window),
    native: tauriWindowTheme(),
    theme: parseTheme(defaultTheme),
    apply: documentThemeApplier(pageDocument.documentElement),
  });
  void applyRegistryTheme(
    themeStore,
    async () => {
      // src-tauri/src/main.rs 의 LOCAL_HOST_ID. 레지스트리는 이 기기의 Host 가 갖는다.
      const conn = await connectHost({ hostId: "local" });
      const client = new RpcClient(conn.transport);
      return {
        client,
        close() {
          client.close();
          void conn.close();
        },
      };
    },
    log,
  );

  // src-tauri/src/perf.rs 의 perf_first_frame · perf_hidden · perf_visible · perf_report. 측정 모드가 아니면 그리지 않는다(perf-mark.tsx). 시나리오는
  // 첫 프레임을 알린 뒤에 불러와 돌린다(perf-scenario.ts) — 측정 모드가 아니면 그 모듈을 받지도 않는다.
  const perfScenario = perfScenarioRequested(window.location.search);

  function markFirstFrame(mark: { hidden: boolean }) {
    invoke("perf_first_frame", mark).catch((e: unknown) =>
      log.warn(`perf mark failed: ${String(e)}`, "perf"),
    );
    if (perfScenario)
      void import("./perf-scenario").then(({ runScenario }) =>
        runScenario(perfScenario, (event, data) =>
          invoke<void>("perf_report", { event, data }).catch((e: unknown) =>
            log.warn(`perf report failed: ${String(e)}`, "perf"),
          ),
        ),
      );
  }

  function markHidden() {
    invoke("perf_hidden").catch((e: unknown) => log.warn(`perf mark failed: ${String(e)}`, "perf"));
  }

  function markVisible() {
    invoke("perf_visible").catch((e: unknown) =>
      log.warn(`perf mark failed: ${String(e)}`, "perf"),
    );
  }

  createRoot(root).render(
    <StrictMode>
      <ThemeStoreProvider store={themeStore}>
        <App kind={windowKind} log={log} />
      </ThemeStoreProvider>
      {perfMarkRequested(window.location.search) && (
        <FirstFrameMark onFrame={markFirstFrame} onHidden={markHidden} onVisible={markVisible} />
      )}
    </StrictMode>,
  );
}

/** 죽은 탭의 페이지. 번들의 기본 테마로만 칠한다 — 아무 Host 에도 연결하지 않는다. */
function startCrashedTab(root: HTMLElement) {
  preparePage();
  createThemeStore({
    system: mediaAppearance(window),
    storage: localPreferenceStorage(window),
    theme: parseTheme(defaultTheme),
    apply: documentThemeApplier(pageDocument.documentElement),
  });
  createRoot(root).render(
    <StrictMode>
      <BundledI18nProvider>
        <CrashedTab />
      </BundledI18nProvider>
    </StrictMode>,
  );
}

const root = pageDocument.getElementById("root");
if (!root) throw new Error("#root 가 index.html 에 없다");
if (isCrashedPage(window.location.search)) startCrashedTab(root);
else startWindow(root);
