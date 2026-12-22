// @vitest-environment happy-dom
import { createDockview, type DockviewApi } from "dockview-react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect } from "vitest";

import { act, endTest, it } from "../test-support/ended-test";
import { usePanelVisible } from "./notifications";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

function dockview(): DockviewApi {
  const element = document.createElement("div");
  document.body.append(element);
  const api = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  api.layout(800, 600);
  api.addPanel({ id: "front", component: "x" });
  api.addPanel({
    id: "back",
    component: "x",
    position: { referencePanel: "front" },
    inactive: true,
  });
  api.addPanel({ id: "other", component: "x", position: { direction: "right" } });
  return api;
}

it("takes a tool window that comes to the front inside a folded dock for hidden", async () => {
  const api = dockview();
  const back = api.getPanel("back")!;
  const seen: boolean[] = [];
  function Probe() {
    seen.push(usePanelVisible(back.api));
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Probe />));
  expect(seen.at(-1)).toBe(false);

  const { group } = back;
  await act(async () => group.api.setVisible(false));
  // 접힌 칸의 앞 탭이 닫혀 뒤 탭이 앞에 온다 — 화면에는 여전히 없다.
  await act(async () => api.getPanel("front")!.api.close());
  expect(group.activePanel?.id).toBe("back");
  expect(seen.at(-1)).toBe(false);

  await act(async () => group.api.setVisible(true));
  expect(seen.at(-1)).toBe(true);
  await act(async () => group.api.setVisible(false));
  expect(seen.at(-1)).toBe(false);
  // 보이는 그룹으로 옮기면 그 그룹을 본다.
  await act(async () => back.api.moveTo({ group: api.getPanel("other")!.group }));
  expect(seen.at(-1)).toBe(true);
});
