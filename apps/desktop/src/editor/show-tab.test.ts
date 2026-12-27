// @vitest-environment happy-dom
// 이미 열린 탭을 다시 열면 그 탭이 든 창이 앞으로 온다. 앞에 세우기만 하면 다른 창에 있는 탭은 눌러도 아무 일이 없는 것처럼 보인다.
import type { DockviewApi } from "dockview-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { DbDocumentSpec } from "../db/documents/spec";
import { openDdlDocument } from "../db/explorer/ddl-document";
import { openRedisDocument } from "../db/redis/redis-feature";
import { openTableDataTab } from "../db/table-data/table-data-tab";
import { openFlow } from "../flow/open-tab";
import { addWindow } from "../window/app-windows";
import { showTab } from "./editor-tabs";
import type { EditorWorkspace } from "./editor-workspace";

let other: Window & typeof globalThis;
let remove: () => void;
const raised = vi.fn();
beforeEach(() => {
  raised.mockClear();
  document.hasFocus = () => true;
  other = window.open("about:blank", "_blank", "width=300")! as Window & typeof globalThis;
  other.document.hasFocus = () => false;
  remove = addWindow(other, raised);
});
afterEach(() => remove());

/** `spec` 의 탭 하나가 `doc` 의 창에 열려 있는 작업 공간. */
function holding(spec: DbDocumentSpec, doc: Document) {
  const setActive = vi.fn();
  const panel = {
    id: "p",
    params: { path: "x", db: spec },
    api: { setActive },
    group: { element: { ownerDocument: doc } },
  };
  const api = { panels: [panel] } as unknown as DockviewApi;
  const workspace = {
    api: () => api,
    recent: () => [],
    focus: () => {},
  } as unknown as EditorWorkspace;
  return { workspace, setActive, panel };
}

const object = { schema: "public", name: "users", kind: "table" } as never;
const CASES: [string, DbDocumentSpec, (w: EditorWorkspace) => unknown][] = [
  [
    "table data",
    { kind: "tableData", tabId: "t", connectionId: "c", object, where: "", orderBy: "" },
    (w) => openTableDataTab(w, { connectionId: "c", object }, "users"),
  ],
  [
    "DDL",
    { kind: "ddl", tabId: "t", connectionId: "c", object },
    (w) => openDdlDocument(w, "c", object, "users", undefined),
  ],
  [
    "Redis keys",
    { kind: "redis", tabId: "t", connectionId: "c", database: "0" },
    (w) =>
      openRedisDocument(w, { connectionId: "c", database: "0", title: "r", worktree: undefined }),
  ],
  [
    "a flow",
    { kind: "flow", tabId: "t", flowId: "f" },
    (w) => openFlow(w, { flowId: "f", name: "f" }),
  ],
];

it.each(CASES)("brings the window of %s to the front", (_, spec, open) => {
  const away = holding(spec, other.document);
  open(away.workspace);
  expect(away.setActive).toHaveBeenCalledTimes(1);
  expect(raised).toHaveBeenCalledTimes(1);
});

it("leaves the windows alone when the tab is in the one in use", () => {
  const here = holding({ kind: "flow", tabId: "t", flowId: "f" }, document);
  showTab(here.panel as never);
  expect(here.setActive).toHaveBeenCalledTimes(1);
  expect(raised).not.toHaveBeenCalled();
});
