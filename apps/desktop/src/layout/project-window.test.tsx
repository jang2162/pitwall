// @vitest-environment happy-dom
import { LocalizationProvider } from "@fluent/react";
import type { DockviewApi } from "dockview-react";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { bundledLocalization, bundledTranslator, KO_PROJECT } from "../i18n/testing";
import { NotificationProvider } from "../notifications/notifications";
import { EDITOR_AREA_GROUP } from "./dock-groups";
import {
  applyPreset,
  dockGroup,
  LAYOUT_STORAGE_KEY,
  moveToolWindow,
  toolWindowPlace,
} from "./project-layout";
import { ProjectDock } from "./project-window";
import { projectStrings } from "./strings";
import { act, endTest, it } from "../test-support/ended-test";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

// 레이아웃만 본다. 파일 트리 · Git 로그 · 구조는 에디터 · 키맵 · Host 를 쓰므로(file-tree.test.tsx · git-log-window.test.tsx ·
// structure-window.test.tsx 가 본다) 빈 내용으로 바꾼다.
vi.mock("../file-tree/file-tree", () => ({ FileTreeToolWindow: () => null }));
vi.mock("../structure/structure-tool-window", () => ({ StructureToolWindow: () => null }));
// Git 로그 자리는 마운트 · 언마운트를 센다(프리셋이 툴 윈도우 내용을 다시 만들지 않는지).
const gitLog = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
vi.mock("../git/log/git-log-tool-window", async () => {
  const { useEffect } = await import("react");
  return {
    GitLogToolWindow: ({ api }: { api: { id: string } }) => {
      useEffect(() => {
        gitLog.mounts += 1;
        return () => {
          gitLog.unmounts += 1;
        };
      }, []);
      return <div data-tool-window={api.id} data-testid="git-log" />;
    },
  };
});

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function render(
  storage: ReturnType<typeof memoryStorage>,
  locale: "ko" | "en",
  onApi: (api: DockviewApi) => void,
) {
  const l10n = bundledLocalization(locale);
  const titles = projectStringsFor(locale).toolWindows;
  // 앱처럼 StrictMode 로 렌더한다. StrictMode 는 effect 를 한 번 해제했다 다시 붙인다.
  return root!.render(
    <StrictMode>
      <LocalizationProvider l10n={l10n}>
        <NotificationProvider>
          <ProjectDock storage={storage} titles={titles} onApi={onApi} />
        </NotificationProvider>
      </LocalizationProvider>
    </StrictMode>,
  );
}

const EN_PROJECT = projectStrings(bundledTranslator("en"));
const projectStringsFor = (locale: "ko" | "en") => (locale === "ko" ? KO_PROJECT : EN_PROJECT);

async function mount(storage: ReturnType<typeof memoryStorage>, locale: "ko" | "en" = "ko") {
  const element = document.createElement("div");
  element.style.width = "1280px";
  element.style.height = "760px";
  document.body.append(element);
  let api: DockviewApi | undefined;
  root = createRoot(element);
  await act(async () => render(storage, locale, (a) => (api = a)));
  return api!;
}

it("keeps saving layout changes after StrictMode remounts effects, and restores them", async () => {
  const storage = memoryStorage();
  const api = await mount(storage);
  expect(edge(api).activePanel?.id).toBe("project");

  await act(async () => api.getPanel("commit")!.api.setActive());
  await vi.waitFor(() => expect(storage.items.has(LAYOUT_STORAGE_KEY)).toBe(true), {
    timeout: 2000,
  });

  act(() => root!.unmount());
  root = undefined;
  const restored = await mount(storage);
  expect(edge(restored).activePanel?.id).toBe("commit");
});

/** 왼쪽 위 칸의 그룹. */
function edge(api: DockviewApi) {
  return dockGroup(api, "leftTop")!;
}

function tabOf(title: string) {
  const tab = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find(
    (el) => el.textContent === title,
  );
  if (!tab) throw new Error(`탭 ${title} 이 없다`);
  return tab;
}

it("names the tabs in the UI language and renames them when the language changes", async () => {
  const storage = memoryStorage();
  const api = await mount(storage, "ko");
  expect(tabOf("쿼리 결과")).toBeDefined();
  expect(api.getPanel("terminal")!.title).toBe("터미널");

  await act(async () => render(storage, "en", () => {}));
  expect(tabOf("Query Results")).toBeDefined();
  expect(api.getPanel("terminal")!.title).toBe("Terminal");
});

it("names restored tabs in the current language, not the one they were saved in", async () => {
  const storage = memoryStorage();
  const api = await mount(storage, "ko");
  await act(async () => api.getPanel("structure")!.api.setActive());
  await vi.waitFor(() => expect(storage.items.get(LAYOUT_STORAGE_KEY)).toContain("구조"), {
    timeout: 2000,
  });
  act(() => root!.unmount());
  root = undefined;

  const restored = await mount(storage, "en");
  expect(restored.getPanel("project")!.title).toBe("Project");
  expect(tabOf("Project")).toBeDefined();
});

it("moves tool windows into a preset without mounting their content again", async () => {
  const api = await mount(memoryStorage());
  // 다른 패널이 든 가운데 그룹 · floating 그룹으로 Git 로그를 옮겨 두고 프리셋을 오간다(옮기기 자체도 다시 마운트하지 않는다).
  await act(async () => {
    const group = api.addGroup({ referenceGroup: EDITOR_AREA_GROUP, direction: "right" });
    api.addPanel({ id: "e1", component: "toolWindow", position: { referenceGroup: group.id } });
    api.getPanel("git")!.api.moveTo({ group });
  });
  const node = document.querySelector("[data-testid=git-log]");
  const { mounts, unmounts } = gitLog;
  expect(node).not.toBeNull();

  await act(async () => applyPreset(api, "gitReview"));
  expect(dockGroup(api, "bottom")!.id).toBe(api.getPanel("git")!.group.id);
  await act(async () => {
    api.addFloatingGroup(api.getPanel("git")!);
  });
  await act(async () => applyPreset(api, "default"));
  await act(async () => applyPreset(api, "gitReview"));
  expect(dockGroup(api, "bottom")!.id).toBe(api.getPanel("git")!.group.id);
  expect(gitLog).toMatchObject({ mounts, unmounts });
  expect(document.querySelector("[data-testid=git-log]")).toBe(node);
});

it("refuses a centre tab dragged into a dock", async () => {
  const api = await mount(memoryStorage());
  await act(async () => moveToolWindow(api, "git", "centre"));
  const tab = document.querySelector<HTMLElement>('.dv-tab[data-tab-panel-id="git"]')!;
  const content = edge(api).element.querySelector<HTMLElement>(".dv-content-container")!;
  // happy-dom 은 요소 크기가 0 이라 dockview 가 놓을 자리를 셈하지 않는다.
  Object.defineProperty(content, "offsetWidth", { configurable: true, get: () => 260 });
  Object.defineProperty(content, "offsetHeight", { configurable: true, get: () => 600 });
  const transfer = new DataTransfer();
  const at = {
    bubbles: true,
    cancelable: true,
    dataTransfer: transfer,
    clientX: 100,
    clientY: 300,
  };
  await act(async () => {
    tab.dispatchEvent(new DragEvent("dragstart", at));
    content.dispatchEvent(new DragEvent("dragenter", at));
    content.dispatchEvent(new DragEvent("dragover", at));
  });
  expect(content.querySelector(".dv-drop-target-dropzone")).toBeNull();
  await act(async () => {
    content.dispatchEvent(new DragEvent("drop", at));
    tab.dispatchEvent(new DragEvent("dragend", at));
  });
  expect(toolWindowPlace(api, "git")).toBe("centre");
});
