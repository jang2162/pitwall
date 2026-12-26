// 프로젝트 탭 줄(src/tabs/tab-strip.tsx)의 배치를 헤드리스 WebKit 에서 보는 페이지. 앱이 아니다. 줄어드는 폭 · 구르기 · 실제 마우스 끌기는
// 배치가 없는 happy-dom 시험이 보지 못한다. 가짜 탭 계층이 명령을 받아 목록을 바꿔 돌려준다(누르면 보이고, 끌면 차례가 바뀐다).
//
// `?scene=<one|three|thirty|long|marks>&theme=<light|dark>`. 조작 · 판정 · 스크린숏은 drive.cjs 가 한다.

import { LocalizationProvider } from "@fluent/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { BUNDLED_RESOURCES, buildLocalization } from "../../src/i18n/localization";
import type { Tab, TabList } from "../../src/tabs/contract";
import type { TabsNative } from "../../src/tabs/native";
import { TabStripBar, useTabList } from "../../src/tabs/tab-strip";
import { documentThemeApplier } from "../../src/theme/adapters";
import { createThemeStore } from "../../src/theme/theme-store";
import { parseTheme } from "../../src/theme/tokens";
import { installTooltips } from "../../src/ui/tooltip-dom";
import "../bench.css";

const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.platform = "mac";
createThemeStore({
  system: { current: () => theme, subscribe: () => () => {} },
  storage: { read: () => undefined, write() {} },
  theme: parseTheme(defaultTheme),
  apply: documentThemeApplier(document.documentElement),
});
installTooltips();

const project = (title: string, over: Partial<Tab> = {}): Tab => ({
  id: `project-${title}`,
  kind: "project",
  title,
  root: `/Users/me/work/${title}`,
  loaded: true,
  dead: false,
  marks: { unsaved: false, approvals: 0, machine: null },
  ...over,
});
const newTab: Tab = { ...project("new"), id: "welcome-1", kind: "newTab", title: null, root: null };
const LONG = "a-very-long-project-name-that-does-not-fit-in-one-tab";
const SCENES: Record<string, Tab[]> = {
  one: [project("billing-api")],
  three: [project("billing-api"), project("web"), newTab],
  thirty: Array.from({ length: 30 }, (_, i) => project(`service-${i + 1}`)),
  long: [project(LONG), project("web"), project(`${LONG}-too`)],
  marks: [
    project("billing-api", { marks: { unsaved: true, approvals: 2, machine: "mini" } }),
    project("api", { id: "project-1", root: "/Users/me/work/api" }),
    project("api", {
      id: "project-2",
      root: "/Users/me/side/api",
      // 계약에서 죽은 탭의 표지는 비어 있다 — 함께 오는 일은 없지만 다 붙어도 깨지지 않는지 본다.
      dead: true,
      marks: { unsaved: true, approvals: 120, machine: "build-server-seoul" },
    }),
    project("worker", { dead: true }),
  ],
};

let list: TabList = {
  revision: 1,
  window: "main-1",
  active: "",
  front: true,
  tabs: SCENES[params.get("scene") ?? "three"]!,
};
list = { ...list, active: list.tabs[0]!.id };
const listeners = new Set<(list: TabList) => void>();
function change(next: Partial<TabList>) {
  list = { ...list, ...next, revision: list.revision + 1 };
  for (const l of listeners) l(list);
}
const calls: unknown[][] = [];
const native: TabsNative = {
  self: () => list.active,
  watch(listener) {
    listeners.add(listener);
    listener(list);
    return () => listeners.delete(listener);
  },
  async show(tab) {
    calls.push(["show", tab]);
    change({ active: tab });
  },
  async close(tabs) {
    calls.push(["close", tabs]);
    if (params.has("fail")) throw "the window is closed";
  },
  async reorder(tab, index) {
    calls.push(["reorder", tab, index]);
    const tabs = list.tabs.filter((t) => t.id !== tab);
    tabs.splice(
      index,
      0,
      list.tabs.find((t) => t.id === tab)!,
    );
    change({ tabs });
  },
  async newTab() {
    calls.push(["newTab"]);
  },
  newWindow: async () => {},
  overview: async () => {},
  onOverview: () => () => {},
  openHere: async () => {},
  move: async () => {},
  moveTargets: async () => [{ window: "main-2", title: "web", tail: null }],
  dragMove: async () => undefined,
  dragEnd: () => {},
  drop: async () => true,
  onDragOver: () => () => {},
  dragSlots: async () => {},
  guardClose: () => () => {},
  setTitle: async () => {},
  setMarks: async () => {},
  rendered: async () => {},
  setVisible: async () => {},
  onFailure: () => () => {},
  reload: async () => {},
};

const l10n = buildLocalization(BUNDLED_RESOURCES, ["ko", "en"], (m) => console.error(m));

function Page() {
  return (
    <LocalizationProvider l10n={l10n}>
      <div className="flex h-full flex-col bg-ui-background text-ui-foreground">
        <TabStripBar
          native={native}
          reveal={async (path) => void calls.push(["reveal", path])}
          list={useTabList(native)}
        />
        <div className="h-7 border-b border-ui-border bg-ui-toolbar" />
        <input id="editor" className="m-3 w-60 border border-ui-border bg-transparent" />
      </div>
    </LocalizationProvider>
  );
}

Object.assign(window, { tabStrip: { calls, change, now: () => list } });
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
