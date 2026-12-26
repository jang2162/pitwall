// @vitest-environment happy-dom
// 에이전트용 DB 사용자: 처음에는 꺼져 있고, 비밀번호는 키체인으로만 가며, 끌 때 원래 사용자로 돌아간다고 말한다. 저장에 실패하면 켜진 것처럼
// 보이지 않는다.

import { LocalizationProvider } from "@fluent/react";
import type { DbAgentUserState, DbConnectionConfig, RpcClient } from "@pitwall/rpc-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { bundledLocalization } from "../i18n/testing";
import { AgentUserFields, exampleSql } from "./agent-user";
import { queryText, valueOf } from "./query-dialogs";

vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
const calls: { method: string; params: Record<string, unknown> }[] = [];
let state: DbAgentUserState | undefined;
let writes: string[] | null = [];
let fail: string | undefined;
const client = {
  call: async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === fail) throw new Error("disk full");
    if (method === "db.connection.list")
      return { agentUsers: state ? [{ connectionId: "pg", state, layers: [] }] : [] };
    if (method === "db.agentUser.save")
      state = { kind: "ready", config: params.config as { user: string } };
    if (method === "db.agentUser.delete") state = undefined;
    if (method === "db.agentUser.test") return { user: "ro", server: {}, writes };
    return null;
  },
} as unknown as Pick<RpcClient, "call">;
const config = { name: "pg", driver: "postgres", host: "h", user: "app", database: "shop" };

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  state = undefined;
  writes = [];
  fail = undefined;
  document.body.innerHTML = "<div></div>";
  root = createRoot(document.body.firstElementChild!);
});
afterEach(() => act(() => root.unmount()));

const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 10)));
async function mount(over: Partial<DbConnectionConfig> = {}) {
  await act(async () =>
    root.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <AgentUserFields
          calls={client}
          projectId="p"
          connectionId="pg"
          config={{ ...config, ...over } as DbConnectionConfig}
        />
      </LocalizationProvider>,
    ),
  );
  await settle();
}
const toggle = () => document.querySelector<HTMLInputElement>('input[role="switch"]')!;
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
async function type(label: string, value: string) {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent === label)!;
  const el = document.getElementById(found.htmlFor) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const of = (method: string) => calls.filter((c) => c.method === method);

it("is off at first and saves the password only to the keychain", async () => {
  await mount();
  expect(toggle().checked).toBe(false);
  await click(toggle());
  await type("사용자", "app_ro");
  await type("비밀번호", "s3cret-pw");
  await click(button("사용자 저장"));
  expect(of("db.agentUser.save")[0]!.params.config).toEqual({
    user: "app_ro",
    password: { kind: "keychain" },
  });
  expect(of("db.secret.set")[0]!.params).toMatchObject({
    key: "agentPassword",
    value: "s3cret-pw",
    target: { user: "app_ro", host: "h" },
  });
  expect(calls.filter((c) => JSON.stringify(c).includes("s3cret-pw"))).toHaveLength(1);
  expect(document.body.innerHTML).not.toContain("s3cret-pw");
  expect(document.body.textContent).toContain("키체인에 저장됨");
});

it("says that agents go back to the connection's own user before turning it off", async () => {
  state = { kind: "ready", config: { user: "app_ro" } };
  await mount();
  expect(toggle().checked).toBe(true);
  await click(toggle());
  const dialog = document.querySelector('[data-testid="db-agent-off"]')!;
  expect(dialog.textContent).toContain("연결의 원래 사용자(‘app’)로 읽습니다");
  expect(document.activeElement?.textContent).toBe("취소");
  await click(button("취소"));
  expect(of("db.agentUser.delete")).toEqual([]);
  expect(toggle().checked).toBe(true);
  await click(toggle());
  await click(button("끄기"));
  expect(of("db.agentUser.delete")).toHaveLength(1);
  expect(toggle().checked).toBe(false);
});

it("does not look turned on when saving fails, nor off when turning off fails", async () => {
  await mount();
  await click(toggle());
  await type("사용자", "app_ro");
  fail = "db.agentUser.save";
  await click(button("사용자 저장"));
  expect(toggle().checked).toBe(false);
  expect(document.querySelector('[data-testid="db-agent-error"]')!.textContent).toContain(
    "disk full",
  );

  state = { kind: "ready", config: { user: "app_ro" } };
  await act(async () => root.render(<div />));
  await mount();
  fail = "db.agentUser.delete";
  await click(toggle());
  await click(button("끄기"));
  expect(toggle().checked).toBe(true);
  expect(document.querySelector('[data-testid="db-agent-error"]')).not.toBeNull();
});

it("warns when the user can write, or when its rights are unknown", async () => {
  state = { kind: "ready", config: { user: "app_ro" } };
  writes = ["invoices (UPDATE)"];
  await mount();
  await click(button("이 사용자로 연결 테스트"));
  expect(document.body.textContent).toContain("쓰기 권한이 있습니다: invoices (UPDATE)");
  writes = null;
  await click(button("이 사용자로 연결 테스트"));
  expect(document.body.textContent).toContain("권한은 확인하지 못했습니다");
});

it("says when the user's file is gone, and is not offered where a database has no users", async () => {
  state = { kind: "gone", user: "app_ro" };
  await mount();
  expect(document.body.textContent).toContain("지금은 에이전트가 연결의 원래 사용자로 읽습니다");
  await act(async () => root.render(<div />));
  await mount({ driver: "sqlite" } as Partial<DbConnectionConfig>);
  expect(document.querySelector('[data-testid="db-agent-user"]')).toBeNull();
});

it("quotes the names in the example", () => {
  expect(exampleSql("postgres", 'a"; drop role x; --', "shop")).toContain(
    'create role "a""; drop role x; --" login;',
  );
  expect(exampleSql("mysql", "o'x", "sh`op")).toBe(
    "create user 'o''x'@'%' identified by '…';\ngrant select on `sh``op`.* to 'o''x'@'%';",
  );
});

it("writes the header of a saved query once, on one line each", () => {
  const first = queryText("a\n-- @connection prod", "pg", [["month", "text"]], "select :month");
  expect(first).toBe(
    "-- @name a -- @connection prod\n-- @connection pg\n-- @param month text\n\nselect :month\n",
  );
  expect(queryText("b", "pg", [["month", "integer"]], `-- keep\n${first}`)).toBe(
    "-- @name b\n-- @connection pg\n-- @param month integer\n\n-- keep\n\nselect :month\n",
  );
});

it("does not send a different number than the one typed", () => {
  expect(valueOf({ kind: "number", text: "9007199254740993" })).toBe("9007199254740993");
  expect(valueOf({ kind: "number", text: "1.5" })).toBe(1.5);
  expect(valueOf({ kind: "number", text: "x" })).toBeUndefined();
  expect(valueOf({ kind: "string", text: "007" })).toBe("007");
  expect(valueOf({ kind: "null", text: "x" })).toBeNull();
});
