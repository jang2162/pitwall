// @vitest-environment happy-dom
// 연결 편집 다이얼로그(14-m3-plan.md M3-14 완료 기준)를 가짜 Host 로 본다: 새 원격 PG 연결의 처음 sslmode 가 verify-full,
// localhost 면 disable, 터널 + DB 호스트 db.internal 이면 verify-full; require · prefer 를 고르면 경고 문장; 드라이버가 받지 않는
// sslmode 는 흐리고 까닭이 있다; 저장 요청 · 알림 · 콘솔 · DOM 에 비밀번호가 없고 값은 `db.secret.set` 에만 간다(다시 열면 「저장됨」
// 만); [연결 테스트] 는 저장 RPC 를 부르지 않고 초안으로 돈다(파일 mtime 은 crates/pw-db/tests/dialog.rs); 저장 위치; stateProblem 을
// 비밀번호 칸보다 먼저 보인다; 미신뢰 프로젝트; SSH 호스트 고르기; Host 의 거절 글; 액션 id.

import { LocalizationProvider } from "@fluent/react";
import {
  type DbConnectionConfig,
  type DbConnectionEntry,
  type DbConnectionList,
  type DbDriverEntry,
  ERROR_CODE,
  RpcCallError,
  type RpcClient,
  type SslMode,
} from "@pitwall/rpc-client";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, vi } from "vitest";

import { bundledLocalization, bundledTranslator } from "../../i18n/testing";
import type { NotificationInput } from "../../notifications/notifications";
import { act, endTest, it } from "../../test-support/ended-test";
import { ConnectionDialog, type ConnectionDialogDeps } from "./connection-dialog";
import {
  connectionActions,
  editArgs,
  followSecretRequests,
  SECRET_REQUESTED_TOPIC,
} from "./connection-feature";
import { dbConnectionStrings } from "./strings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.mock("../../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

// happy-dom 21 에는 표준 속성 `HTMLSelectElement.size`(기본 0) · `HTMLOptionElement.defaultSelected`(`selected` 속성)가 없다.
// react-hook-form 은 이 둘로 「준비되기 전에 사람이 고른 select」 를 가려(`isSelectEdited`) 그렇다고 보면 기본값 대신 첫 옵션을
// 읽는다 — WebKit · Chromium 에서는 일어나지 않는 일이라 표준대로 채운다.
beforeAll(() => {
  if (!("size" in HTMLSelectElement.prototype))
    Object.defineProperty(HTMLSelectElement.prototype, "size", {
      configurable: true,
      get(this: HTMLSelectElement) {
        return Number(this.getAttribute("size") ?? 0);
      },
    });
  if (!("defaultSelected" in HTMLOptionElement.prototype))
    Object.defineProperty(HTMLOptionElement.prototype, "defaultSelected", {
      configurable: true,
      get(this: HTMLOptionElement) {
        return this.hasAttribute("selected");
      },
    });
});

const T = dbConnectionStrings(bundledTranslator("ko"));
const NO_MARKS = { production: false, readOnly: false };
const PRODUCTION = { production: true, readOnly: false };
const SECRET = "pw-dialog-secret-5e1b77";
const ALL_SSL: SslMode[] = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"];

function driver(kind: string, sslModes: SslMode[]): DbDriverEntry {
  return {
    kind,
    capabilities: {
      sql: kind !== "redis",
      kv: kind === "redis",
      serverCursor: false,
      cancel: false,
      transactions: false,
      savepoints: false,
      readOnlyTransaction: false,
      explain: false,
      metadata: false,
      schemas: false,
      multipleDatabases: false,
      sslModes,
    },
  };
}

const DRIVERS: DbDriverEntry[] = [
  driver("mysql", ["disable", "allow", "prefer", "require", "verify-full"]),
  driver("postgres", ALL_SSL),
  driver("redis", ["disable", "require", "verify-full"]),
  driver("sqlite", []),
];

interface Call {
  method: string;
  params: Record<string, unknown>;
}

type Answer = (params: Record<string, unknown>) => unknown;

let calls: Call[] = [];
let answers: Record<string, Answer> = {};
let notes: NotificationInput[] = [];
let consoleLines: string[] = [];
let root: Root | undefined;

function list(over: Partial<DbConnectionList> = {}): DbConnectionList {
  return { connections: [], problem: null, stateProblem: null, trusted: true, ...over };
}

function entryOf(
  id: string,
  config: DbConnectionConfig,
  over: Partial<DbConnectionEntry> = {},
): DbConnectionEntry {
  return { id, config, layers: ["shared"], readOnly: false, state: { kind: "ready" }, ...over };
}

function client(): RpcClient {
  return {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params: structuredClone(params ?? {}) });
      const answer = answers[method];
      if (!answer) throw new Error(`unexpected call ${method}`);
      const value = await answer(params ?? {});
      if (value instanceof RpcCallError) throw value;
      return value;
    },
  } as unknown as RpcClient;
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  calls = [];
  notes = [];
  consoleLines = [];
  answers = {
    "db.driver.list": () => DRIVERS,
    "db.connection.list": () => list(),
    "db.ssh.hosts": () => ({ hosts: ["bastion", "jump-eu"] }),
    "db.connection.upsert": (p) =>
      entryOf(p.connectionId as string, p.config as DbConnectionConfig, {
        layers: [p.location === "local" ? "local" : "shared"],
        state: { kind: "secretRequired", reason: "missing", target: null as never, previous: null },
      }),
    "db.secret.set": () => null,
    "db.secret.clear": () => null,
    "db.connection.test": () => ({ version: "17.6", tls: "verified" }),
    "db.connection.marks": () => ({ remembered: NO_MARKS, configured: NO_MARKS }),
  };
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleLines.push(
        args
          .map((a) => (a instanceof Error ? a.message : (JSON.stringify(a) ?? String(a))))
          .join(" "),
      );
    });
  }
});

afterEach(async () => {
  await endTest();
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function open(
  connectionId?: string,
  closed: () => void = () => {},
  focusSecret = false,
  focus?: "ssl",
) {
  const deps: ConnectionDialogDeps = {
    client: client(),
    projectId: "p1",
    worktree: "/work/wt",
    notify: (n) => notes.push(n),
  };
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        <ConnectionDialog
          deps={deps}
          {...(connectionId !== undefined && { connectionId })}
          focusSecret={focusSecret}
          {...(focus !== undefined && { focus })}
          onClose={closed}
        />
      </LocalizationProvider>,
    ),
  );
  // 스키마(동적 import) · 목록을 읽는다.
  for (let i = 0; i < 200 && !form(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  if (!form())
    throw new Error(
      `no form: ${document.body.textContent} ${consoleLines.join("\n").slice(0, 1500)}`,
    );
}

/** 표지를 잊을지 묻는 확인 창과 그 단추. */
const marksConfirm = () =>
  testid("db-conn-marks-confirm")?.closest<HTMLElement>("[role=alertdialog]") ?? undefined;
const marksButton = (label: string) =>
  [...(marksConfirm()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label)!;
const form = () => document.querySelector<HTMLFormElement>("[data-testid=db-connection-form]");
const field = <E extends HTMLElement = HTMLInputElement>(name: string) =>
  document.querySelector<E>(`div[data-field="${name}"] input`) ??
  document.querySelector<E>(`[data-field="${name}"]`);
const testid = <E extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<E>(`[data-testid="${id}"]`);

async function type(el: HTMLInputElement | null, value: string) {
  expect(el).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(el: HTMLSelectElement | null, value: string) {
  expect(el).toBeTruthy();
  await act(async () => {
    el!.value = value;
    el!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function click(el: HTMLElement | null) {
  expect(el).toBeTruthy();
  await act(async () => el!.click());
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

async function tab(id: string) {
  await click(document.querySelector<HTMLElement>(`[role=tab][data-key="${id}"]`));
}

async function submit() {
  await click(testid("db-conn-save"));
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

const sslmode = () => field<HTMLSelectElement>("sslmode")!.value;
const calledWith = (method: string) => calls.filter((c) => c.method === method);

describe("sslmode default (decision M3-D10)", () => {
  it("a new remote PG starts at verify-full, localhost gives disable, a tunnel to db.internal gives verify-full", async () => {
    await open();
    expect(field<HTMLSelectElement>("driver")!.value).toBe("postgres");
    expect(sslmode()).toBe("verify-full");
    await type(field("host"), "db.example.com");
    expect(sslmode()).toBe("verify-full");
    await type(field("host"), "localhost");
    expect(sslmode()).toBe("disable");
    await tab("ssh");
    await click(field("tunnel"));
    await type(field("host"), "db.internal");
    expect(sslmode()).toBe("verify-full");
    // 터널이 있어도 루프백은 바스티언 기준의 루프백이다.
    await type(field("host"), "127.0.0.1");
    expect(sslmode()).toBe("disable");
  });

  it("stops following the host once the person picks a mode", async () => {
    await open();
    await tab("ssl");
    await choose(field("sslmode"), "verify-ca");
    await type(field("host"), "localhost");
    expect(sslmode()).toBe("verify-ca");
  });
});

describe("sslmode of a saved connection (review H1)", () => {
  it("a default the dialog saved follows the host again: localhost → remote saves verify-full", async () => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "localhost",
      sslmode: "disable",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    await open("p");
    await type(field("host"), "db.example.com");
    expect(sslmode()).toBe("verify-full");
    expect(testid("db-conn-ssl-summary")).toBeNull();
    await type(testid<HTMLInputElement>("db-conn-password"), SECRET);
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params.config).toMatchObject({
      host: "db.example.com",
      sslmode: "verify-full",
    });
    expect(calledWith("db.secret.set")[0]!.params.target).toMatchObject({
      host: "db.example.com",
      sslmode: "verify-full",
    });
  });

  it("a mode the person chose stays, and plaintext to a remote host is shown beside [Save]", async () => {
    const chosen: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "localhost",
      sslmode: "require",
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", chosen)] });
    await open("p");
    await type(field("host"), "db.example.com");
    expect(sslmode()).toBe("require");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";

    const remotePlain: DbConnectionConfig = {
      name: "q",
      driver: "postgres",
      host: "db.internal",
      sslmode: "disable",
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("q", remotePlain)] });
    await open("q");
    expect(sslmode()).toBe("disable");
    // 일반 탭에 있어도 [저장] 옆에 보인다(SSL 탭은 숨어 있다).
    expect(document.querySelector("[data-panel=ssl]")!.closest("[data-inert]") !== null).toBe(true);
    const summary = testid("db-conn-ssl-summary")!;
    expect(summary.dataset.warning).toBe("plaintext");
    expect(summary.textContent).toBe(T.ssl.plaintext);
    expect(summary.closest("[data-inert]")).toBeNull();
  });
});

describe("sslmode beside [Save] (re-review N1 · N2)", () => {
  it("a chosen prefer moved to a remote host is shown as unverified beside [Save]", async () => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "localhost",
      sslmode: "prefer",
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    await open("p");
    expect(testid("db-conn-ssl-summary")).toBeNull();
    await type(field("host"), "db.example.com");
    expect(sslmode()).toBe("prefer");
    const summary = testid("db-conn-ssl-summary")!;
    expect(summary.dataset.warning).toBe("unverified");
    expect(summary.textContent).toBe(T.ssl.unverified);
    expect(summary.closest("[data-inert]")).toBeNull();
    await choose(field("sslmode"), "verify-full");
    expect(testid("db-conn-ssl-summary")).toBeNull();
  });

  it("a mode that follows the host while editing is shown as before → now", async () => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "db.a.com",
      sslmode: "verify-full",
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    await open("p");
    expect(testid("db-conn-ssl-followed")).toBeNull();
    await type(field("host"), "localhost");
    expect(sslmode()).toBe("disable");
    const followed = testid("db-conn-ssl-followed")!;
    expect(followed.textContent).toBe(T.ssl.followed("verify-full", "disable"));
    expect(followed.closest("[data-inert]")).toBeNull();
    // 저장한 호스트로 돌아오면 사라진다.
    await type(field("host"), "db.a.com");
    expect(testid("db-conn-ssl-followed")).toBeNull();
    // 사람이 고른 값은 따라 바뀌지 않으므로 줄도 없다.
    await choose(field("sslmode"), "require");
    await type(field("host"), "localhost");
    expect(testid("db-conn-ssl-followed")).toBeNull();
  });
});

describe("sslmode warnings and the driver's modes", () => {
  it("require and prefer warn that the server certificate is not verified", async () => {
    await open();
    await tab("ssl");
    expect(testid("db-conn-ssl-warning")).toBeNull();
    for (const mode of ["require", "prefer", "allow"] as const) {
      await choose(field("sslmode"), mode);
      const warning = testid("db-conn-ssl-warning");
      expect(warning?.dataset.warning, mode).toBe("unverified");
      expect(warning?.textContent).toBe(T.ssl.unverified);
    }
    await choose(field("sslmode"), "verify-full");
    expect(testid("db-conn-ssl-warning")).toBeNull();
  });

  it("dims the modes a driver does not take and says why", async () => {
    await open();
    await tab("ssl");
    const disabled = () =>
      [...field<HTMLSelectElement>("sslmode")!.options]
        .filter((o) => o.disabled)
        .map((o) => o.value);
    expect(disabled()).toEqual([]);
    await choose(field("driver"), "mysql");
    expect(disabled()).toEqual(["verify-ca"]);
    const option = [...field<HTMLSelectElement>("sslmode")!.options].find(
      (o) => o.value === "verify-ca",
    )!;
    expect(option.title).toBe(T.ssl.unsupportedMysqlVerifyCa);
    expect(testid("db-conn-ssl-unsupported-list")?.textContent).toContain(
      T.ssl.unsupportedMysqlVerifyCa,
    );
    await choose(field("driver"), "redis");
    expect(disabled()).toEqual(["allow", "prefer", "verify-ca"]);
    expect(
      [...field<HTMLSelectElement>("sslmode")!.options].find((o) => o.value === "prefer")!.title,
    ).toBe(T.ssl.unsupported(T.field.driverName("redis"), "prefer"));
  });

  it("refuses to save a mode the driver does not take", async () => {
    await open();
    await type(field("name"), "cache");
    await type(field("host"), "cache.internal");
    await tab("ssl");
    await choose(field("sslmode"), "prefer");
    await choose(field("driver"), "redis");
    expect(testid("db-conn-ssl-unsupported")).toBeTruthy();
    // 다른 탭에서도 [저장] 이 꺼진 까닭이 [저장] 옆에 보인다.
    await tab("general");
    const summary = testid("db-conn-ssl-summary")!;
    expect(summary.dataset.warning).toBe("unsupported");
    expect(summary.closest("[data-inert]")).toBeNull();
    expect(summary.textContent).toContain(T.ssl.unsupportedChosen);
    expect(testid<HTMLButtonElement>("db-conn-save")!.disabled).toBe(true);
    expect(testid<HTMLButtonElement>("db-conn-test")!.disabled).toBe(true);
  });

  it("does not dim anything when the driver list could not be read (the host judges)", async () => {
    answers["db.driver.list"] = () =>
      new RpcCallError({ code: ERROR_CODE.INTERNAL_ERROR, message: "x" });
    await open();
    await tab("ssl");
    expect([...field<HTMLSelectElement>("sslmode")!.options].some((o) => o.disabled)).toBe(false);
  });
});

describe("fields per driver", () => {
  it("sqlite shows the file and the options only", async () => {
    await open();
    await choose(field("driver"), "sqlite");
    const tabs = [...document.querySelectorAll<HTMLElement>("[role=tab]")].map(
      (t) => t.dataset.key,
    );
    expect(tabs).toEqual(["general", "options"]);
    for (const gone of ["host", "port", "user", "database", "passwordSource"])
      expect(field(gone), gone).toBeNull();
    expect(field("path")).toBeTruthy();
    await type(field("name"), "local");
    await type(field("path"), "data/app.db");
    await submit();
    const [upsert] = calledWith("db.connection.upsert");
    expect(upsert!.params.config).toMatchObject({
      driver: "sqlite",
      path: "data/app.db",
      host: null,
      sslmode: null,
    });
  });
});

describe("the password", () => {
  it("goes only to db.secret.set — not to the saved config, notifications, console or the DOM", async () => {
    await open();
    await type(field("name"), "Prod PG");
    await type(field("host"), "db.internal");
    const input = testid<HTMLInputElement>("db-conn-password")!;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("off");
    await type(input, SECRET);
    expect(document.body.innerHTML).not.toContain(SECRET);
    await tab("options");
    await choose(field("color"), "db.tag.green");
    await type(field("connectTimeout"), "30");
    await submit();

    const upsert = calledWith("db.connection.upsert");
    expect(upsert).toHaveLength(1);
    expect(JSON.stringify(upsert[0]!.params)).not.toContain(SECRET);
    expect(upsert[0]!.params).toMatchObject({
      projectId: "p1",
      worktree: "/work/wt",
      connectionId: "prod-pg",
      location: "shared",
      config: {
        name: "Prod PG",
        host: "db.internal",
        password: { kind: "keychain" },
        sslmode: "verify-full",
        color: "db.tag.green",
        connectTimeout: 30,
      },
    });
    const secrets = calledWith("db.secret.set");
    expect(secrets).toHaveLength(1);
    expect(secrets[0]!.params).toEqual({
      projectId: "p1",
      worktree: "/work/wt",
      connectionId: "prod-pg",
      key: "password",
      value: SECRET,
      target: {
        driver: "postgres",
        host: "db.internal",
        port: 5432,
        user: null,
        tunnel: null,
        sslmode: "verify-full",
        sslrootcert: null,
        sslcert: null,
        sslkey: null,
      },
    });
    const elsewhere = calls.filter((c) => c.method !== "db.secret.set");
    expect(JSON.stringify(elsewhere)).not.toContain(SECRET);
    expect(JSON.stringify(notes)).not.toContain(SECRET);
    expect(notes).toEqual([{ level: "info", title: T.saved("Prod PG") }]);
    expect(consoleLines.join("\n")).not.toContain(SECRET);
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("is not kept when the dialog opens again — only “saved” is shown", async () => {
    const config: DbConnectionConfig = {
      name: "prod",
      driver: "postgres",
      host: "db.internal",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("prod", config)] });
    await open("prod");
    const input = testid<HTMLInputElement>("db-conn-password")!;
    expect(input.value).toBe("");
    expect(testid("db-conn-password-note")?.textContent).toBe(T.password.stored);
    // 비밀번호를 치지 않고 저장하면 키체인을 건드리지 않는다.
    await submit();
    expect(calledWith("db.connection.upsert")).toHaveLength(1);
    expect(calledWith("db.secret.set")).toHaveLength(0);
  });

  it.each([
    {
      state: { kind: "secretRequired", reason: "missing", target: null, previous: null },
      key: "missing",
    },
    {
      state: { kind: "secretRequired", reason: "targetChanged", target: null, previous: null },
      key: "targetChanged",
    },
    { state: { kind: "approvalRequired", request: { kind: "tunnel" } }, key: "afterApproval" },
  ] as const)("says what is known about the stored password (%#)", async ({ state, key }) => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "h",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () =>
      list({
        connections: [
          entryOf("p", config, { state: state as unknown as DbConnectionEntry["state"] }),
        ],
      });
    await open("p");
    expect(testid("db-conn-password-note")?.textContent).toBe(T.password[key]);
  });

  it("shows a broken approvals record before asking for the password", async () => {
    const problem = "/data/projects/p1/db.json is unreadable: expected value";
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "h",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () =>
      list({
        stateProblem: problem,
        connections: [
          entryOf("p", config, {
            state: {
              kind: "secretRequired",
              reason: "missing",
              target: null as never,
              previous: null,
            },
          }),
        ],
      });
    await open("p");
    const banner = testid("db-conn-state-problem")!;
    expect(banner.textContent).toBe(T.password.stateProblem(problem));
    expect(banner.textContent).toContain("/data/projects/p1/db.json");
    const password = testid("db-conn-password")!;
    expect(
      banner.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("clears the keychain item when the connection stops using the keychain", async () => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "h",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    await open("p");
    await choose(field("passwordSource"), "env");
    await type(field("envVariable"), "PGPASSWORD");
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params.config).toMatchObject({
      password: { kind: "env", variable: "PGPASSWORD" },
    });
    expect(calledWith("db.secret.clear").map((c) => c.params)).toEqual([
      { projectId: "p1", connectionId: "p", key: "password" },
    ]);
  });
});

describe("[Test Connection]", () => {
  it("runs on the unsaved draft: no upsert, no secret.set, the typed password only in that request", async () => {
    await open();
    await type(field("name"), "draft");
    await type(field("host"), "db.internal");
    await type(testid<HTMLInputElement>("db-conn-password"), SECRET);
    await click(testid("db-conn-test"));
    const tests = calledWith("db.connection.test");
    expect(tests).toHaveLength(1);
    expect(tests[0]!.params).toMatchObject({
      projectId: "p1",
      worktree: "/work/wt",
      connectionId: null,
      secret: SECRET,
      draft: { name: "draft", host: "db.internal", sslmode: "verify-full" },
    });
    // 부른 메서드의 종류만 본다 — 시험은 앱처럼 StrictMode 로 그려 목록 읽기가 한 번 더 나간다. `db.connection.test` 는 한 번이다.
    expect([...new Set(calls.map((c) => c.method))].sort()).toEqual(
      ["db.connection.list", "db.connection.test", "db.driver.list", "db.ssh.hosts"].sort(),
    );
    expect(calls.filter((c) => c.method === "db.connection.test")).toHaveLength(1);
    const result = testid("db-conn-test-result")!;
    expect(result.dataset.result).toBe("ok");
    expect(result.textContent).toContain(T.test.ok("17.6"));
    expect(result.textContent).toContain(T.test.tls("verified"));
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(consoleLines.join("\n")).not.toContain(SECRET);
    expect(notes).toEqual([]);
  });

  it("tests an edited connection as a draft of that connection and shows an unverified TLS mark", async () => {
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "h",
      sslmode: "require",
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    answers["db.connection.test"] = () => ({ version: null, tls: "unverified" });
    await open("p");
    await click(testid("db-conn-test"));
    expect(calledWith("db.connection.test")[0]!.params).toMatchObject({
      connectionId: "p",
      secret: null,
    });
    expect(testid("db-tls-mark")?.dataset.tls).toBe("unverified");
    expect(calledWith("db.connection.upsert")).toHaveLength(0);
  });

  it("explains the host's refusals: password needed, approval needed, driver error", async () => {
    await open();
    await type(field("name"), "x");
    await type(field("host"), "db.internal");
    const failWith = async (error: RpcCallError, text: string) => {
      answers["db.connection.test"] = () => error;
      await click(testid("db-conn-test"));
      const result = testid("db-conn-test-result")!;
      expect(result.dataset.result).toBe("failed");
      expect(result.textContent).toBe(text);
    };
    await failWith(
      new RpcCallError({ code: 3101, message: "needs password", data: {} }),
      T.test.secret,
    );
    await failWith(
      new RpcCallError({ code: 3102, message: "approval", data: { request: { kind: "env" } } }),
      T.test.approval("env"),
    );
    await failWith(
      new RpcCallError({
        code: 3003,
        message: "db",
        data: { error: { kind: "auth", message: "password authentication failed" } },
      }),
      T.test.failed("password authentication failed"),
    );
  });
});

describe("saving", () => {
  it("saves to the personal file when chosen and shows the host's refusal as it is", async () => {
    answers["db.connection.upsert"] = () =>
      new RpcCallError({
        code: ERROR_CODE.INVALID_PARAMS,
        message: "invalid params",
        data: 'ssh_tunnel.host_ref "a;b" must be a host name from ~/.ssh/config',
      });
    await open();
    await type(field("name"), "x");
    await type(field("host"), "db.internal");
    await tab("ssh");
    await click(field("tunnel"));
    await type(field("hostRef"), "a;b");
    await click(
      document.querySelector<HTMLInputElement>(
        '[data-testid=db-conn-location] input[value="local"]',
      ),
    );
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params).toMatchObject({
      location: "local",
      config: { sshTunnel: { hostRef: "a;b" } },
    });
    expect(testid("db-conn-save-error")?.textContent).toBe(
      T.saveFailed('ssh_tunnel.host_ref "a;b" must be a host name from ~/.ssh/config'),
    );
    expect(calledWith("db.secret.set")).toHaveLength(0);
  });

  it("needs a name before saving", async () => {
    await open();
    await type(field("host"), "db.internal");
    await submit();
    expect(calledWith("db.connection.upsert")).toHaveLength(0);
    expect(document.querySelector('[data-error="name"]')?.textContent).toBe(
      T.field.required(T.field.name),
    );
  });

  it("keeps a saved connection's automatic sslmode and its personal file", async () => {
    const config: DbConnectionConfig = { name: "p", driver: "postgres", host: "localhost" };
    answers["db.connection.list"] = () =>
      list({ connections: [entryOf("p", config, { layers: ["shared", "local"] })] });
    await open("p");
    expect(field("id")!.readOnly).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        '[data-testid=db-conn-location] input[value="local"]',
      )!.checked,
    ).toBe(true);
    await tab("ssl");
    expect(sslmode()).toBe("disable");
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params).toMatchObject({
      connectionId: "p",
      location: "local",
      config: { sslmode: null },
    });
  });
});

describe("SSH tunnel tab", () => {
  it("picks a host from ~/.ssh/config or takes one typed directly", async () => {
    await open();
    await type(field("name"), "x");
    await type(field("host"), "db.internal");
    await tab("ssh");
    await click(field("tunnel"));
    const pick = field<HTMLSelectElement>("hostPick")!;
    expect([...pick.options].map((o) => o.value)).toEqual(["", "bastion", "jump-eu"]);
    await choose(pick, "jump-eu");
    expect(field("hostRef")!.value).toBe("jump-eu");
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params.config).toMatchObject({
      sshTunnel: { hostRef: "jump-eu" },
    });
    expect(calledWith("db.ssh.hosts")[0]!.params).toEqual({
      projectId: "p1",
      worktree: "/work/wt",
    });
  });
});

describe("the ssh host list (review L1)", () => {
  it("does not hold the form back: the form is drawn before ~/.ssh/config is read", async () => {
    let answer: (v: unknown) => void = () => {};
    answers["db.ssh.hosts"] = () => new Promise((resolve) => (answer = resolve));
    await open();
    await tab("ssh");
    await click(field("tunnel"));
    expect(document.body.textContent).toContain(T.loading);
    expect(field<HTMLSelectElement>("hostPick")!.disabled).toBe(true);
    await act(async () => answer({ hosts: ["bastion"] }));
    expect([...field<HTMLSelectElement>("hostPick")!.options].map((o) => o.value)).toEqual([
      "",
      "bastion",
    ]);
  });

  it("a saved destination from the list is shown as picked once the list arrives", async () => {
    let answer: (v: unknown) => void = () => {};
    answers["db.ssh.hosts"] = () => new Promise((resolve) => (answer = resolve));
    const config: DbConnectionConfig = {
      name: "p",
      driver: "postgres",
      host: "db.internal",
      sshTunnel: { hostRef: "bastion" },
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("p", config)] });
    await open("p");
    await act(async () => answer({ hosts: ["bastion", "jump-eu"] }));
    await tab("ssh");
    expect(field<HTMLSelectElement>("hostPick")!.value).toBe("bastion");
    expect(field("hostRef")!.readOnly).toBe(true);
  });
});

describe("an untrusted project", () => {
  it("does not read ~/.ssh/config and cannot store passwords or test", async () => {
    answers["db.connection.list"] = () => list({ trusted: false });
    await open();
    expect(calledWith("db.ssh.hosts")).toHaveLength(0);
    expect(testid<HTMLInputElement>("db-conn-password")!.disabled).toBe(true);
    expect(testid("db-conn-password-note")?.textContent).toBe(T.password.untrusted);
    expect(testid<HTMLButtonElement>("db-conn-test")!.disabled).toBe(true);
    await tab("ssh");
    await click(field("tunnel"));
    expect(document.body.textContent).toContain(T.ssh.untrusted);
  });
});

describe("actions", () => {
  it("db.connection.add opens a new connection; db.connection.edit needs { connectionId }", async () => {
    const opened: (string | undefined)[] = [];
    const [add, edit] = connectionActions(T.actions, (id) => opened.push(id));
    expect(add!.id).toBe("db.connection.add");
    expect(add!.args).toBeUndefined();
    expect(edit!.id).toBe("db.connection.edit");
    expect(edit!.args).toBe(true);
    void add!.run();
    void edit!.run({ connectionId: "prod" });
    void edit!.run({});
    void edit!.run("prod");
    expect(opened).toEqual([undefined, "prod"]);
    expect(editArgs({ connectionId: "" })).toBeUndefined();
    // 서버 인증서 오류의 「연결 편집」 은 SSL 탭으로 연다. 모르는 칸은 버린다.
    expect(editArgs({ connectionId: "prod", focus: "ssl" })).toEqual({
      connectionId: "prod",
      focus: "ssl",
    });
    expect(editArgs({ connectionId: "prod", focus: "general" })).toEqual({ connectionId: "prod" });
  });
});

describe("the agent's password request (16-m5-plan M5-17 ②)", () => {
  it("follows db.secretRequested of this project only and hands each request over", async () => {
    let handler: ((event: { topic: string; payload: unknown }) => void) | undefined;
    const subscribed: unknown[] = [];
    let unsubscribed = 0;
    const fake = {
      subscribe: async (filter: unknown, on: typeof handler) => {
        subscribed.push(filter);
        handler = on;
        return { unsubscribe: async () => void unsubscribed++ };
      },
    } as unknown as RpcClient;
    const seen: unknown[] = [];
    const stop = followSecretRequests(fake, "p1", (r) => seen.push(r));
    expect(subscribed).toEqual([{ projectId: "p1", topics: [SECRET_REQUESTED_TOPIC] }]);
    const request = { connectionId: "kc", name: "Keychain DB", worktree: null };
    handler!({ topic: SECRET_REQUESTED_TOPIC, payload: request });
    handler!({ topic: "db.schemaChanged", payload: request });
    handler!({ topic: SECRET_REQUESTED_TOPIC, payload: { nope: 1 } });
    expect(seen).toEqual([request]);
    stop();
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(unsubscribed).toBe(1);
    handler!({ topic: SECRET_REQUESTED_TOPIC, payload: request });
    expect(seen).toHaveLength(1);
  });

  it("opens the existing connection with the focus in the password field", async () => {
    const config: DbConnectionConfig = {
      name: "kc",
      driver: "postgres",
      host: "db.internal",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () =>
      list({
        connections: [
          entryOf("kc", config, {
            state: {
              kind: "secretRequired",
              reason: "missing",
              target: null as never,
              previous: null,
            },
          }),
        ],
      });
    await open("kc", () => {}, true);
    await act(() => new Promise((r) => setTimeout(r, 0)));
    const input = testid<HTMLInputElement>("db-conn-password")!;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
  });

  it("does not move the focus when opened the usual way", async () => {
    const config: DbConnectionConfig = {
      name: "kc",
      driver: "postgres",
      host: "db.internal",
      password: { kind: "keychain" },
    };
    answers["db.connection.list"] = () => list({ connections: [entryOf("kc", config)] });
    await open("kc");
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(document.activeElement).not.toBe(testid("db-conn-password"));
  });

  it("has its strings in both languages", async () => {
    for (const lang of ["ko", "en"] as const) {
      const S = dbConnectionStrings(bundledTranslator(lang)).secretRequest;
      expect(S.title("Main DB")).toContain("Main DB");
      expect(S.body).not.toMatch(/^mcp-/);
      expect(S.action).not.toMatch(/^mcp-/);
    }
  });
});

describe("the agent mark memory (decision M5-D37 — M5-17b)", () => {
  const prod: DbConnectionConfig = { name: "prod", driver: "postgres", host: "db.prod.example" };

  it("shows nothing for a new connection or a target with no remembered mark", async () => {
    await open();
    expect(calledWith("db.connection.marks")).toHaveLength(0);
    expect(testid("db-conn-marks")).toBeNull();
    act(() => root?.unmount());
    answers["db.connection.list"] = () => list({ connections: [entryOf("prod", prod)] });
    await open("prod");
    expect(calledWith("db.connection.marks")[0]!.params).toEqual({
      projectId: "p1",
      worktree: "/work/wt",
      connectionId: "prod",
    });
    expect(testid("db-conn-marks")).toBeNull();
  });

  it("forgets a remembered mark only after the confirmation, then says what the agents follow", async () => {
    answers["db.connection.list"] = () => list({ connections: [entryOf("prod", prod)] });
    let remembered = PRODUCTION;
    answers["db.connection.marks"] = () => ({ remembered, configured: NO_MARKS });
    answers["db.connection.forgetMarks"] = () => {
      const before = remembered;
      remembered = NO_MARKS;
      return { remembered: before, configured: NO_MARKS };
    };
    await open("prod");
    await tab("options");
    expect(testid("db-conn-marks")?.dataset.remembered).toBe("production");
    expect(testid("db-conn-marks")?.textContent).toContain(T.marks.remembered("production"));
    expect(testid("db-conn-marks-configured")).toBeNull();

    // 취소하면 부르지 않는다.
    await click(testid("db-conn-marks-forget"));
    expect(marksConfirm()?.textContent).toContain(T.marks.confirmTitle("prod"));
    // 기억은 모든 프로젝트에 걸쳐 있다는 것을 말한다(재리뷰 P3).
    expect(marksConfirm()?.textContent).toContain(T.marks.confirmBody);
    expect(T.marks.confirmBody).toContain("모든 프로젝트");
    // 되돌릴 수 없는 확인이라 [취소] 에서 시작한다.
    expect(marksConfirm()?.getAttribute("role")).toBe("alertdialog");
    await vi.waitFor(() => expect(document.activeElement).toBe(marksButton(T.button.cancel)));
    await click(marksButton(T.button.cancel));
    expect(marksConfirm()).toBeUndefined();
    expect(calledWith("db.connection.forgetMarks")).toHaveLength(0);

    await click(testid("db-conn-marks-forget"));
    await click(marksButton(T.marks.confirm));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(calledWith("db.connection.forgetMarks")[0]!.params).toEqual({
      projectId: "p1",
      worktree: "/work/wt",
      connectionId: "prod",
    });
    expect(testid("db-conn-marks")?.dataset.remembered).toBe("none");
    expect(testid("db-conn-marks-note")?.dataset.note).toBe("forgotten");
    expect(testid("db-conn-marks-forget")).toBeNull();
    // 연결 설정은 쓰지 않는다.
    expect(calledWith("db.connection.upsert")).toHaveLength(0);
  });

  it("says that a mark the saved settings still carry is remembered again", async () => {
    answers["db.connection.list"] = () =>
      list({ connections: [entryOf("prod", { ...prod, production: true })] });
    answers["db.connection.marks"] = () => ({ remembered: PRODUCTION, configured: PRODUCTION });
    answers["db.connection.forgetMarks"] = () => ({
      remembered: PRODUCTION,
      configured: PRODUCTION,
    });
    await open("prod");
    await tab("options");
    expect(testid("db-conn-marks-configured")?.textContent).toBe(T.marks.configured);
    await click(testid("db-conn-marks-forget"));
    await click(marksButton(T.marks.confirm));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(testid("db-conn-marks-note")?.dataset.note).toBe("again");
    expect(testid("db-conn-marks")?.dataset.remembered).toBe("production");
  });

  it("shows the host's refusal when the mark cannot be forgotten", async () => {
    answers["db.connection.list"] = () => list({ connections: [entryOf("prod", prod)] });
    answers["db.connection.marks"] = () => ({ remembered: PRODUCTION, configured: NO_MARKS });
    answers["db.connection.forgetMarks"] = () =>
      new RpcCallError({
        code: ERROR_CODE.STORAGE_UNAVAILABLE,
        message: "storage unavailable",
        data: "state.db is read-only",
      });
    await open("prod");
    await click(testid("db-conn-marks-forget"));
    await click(marksButton(T.marks.confirm));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    const note = testid("db-conn-marks-note");
    expect(note?.dataset.note).toBe("failed");
    expect(note?.textContent).toBe(T.marks.failed("state.db is read-only"));
    expect(testid("db-conn-marks")?.dataset.remembered).toBe("production");
  });

  it("has its strings in both languages", async () => {
    for (const lang of ["ko", "en"] as const) {
      const S = dbConnectionStrings(bundledTranslator(lang)).marks;
      for (const kind of ["production", "readOnly", "both"] as const)
        expect(S.remembered(kind)).not.toMatch(/^db-conn-/);
      expect(S.confirmTitle("Main DB")).toContain("Main DB");
      for (const text of [S.title, S.configured, S.forget, S.confirmBody, S.confirm, S.forgotten])
        expect(text).not.toMatch(/^db-conn-/);
      expect(S.forgottenAgain).not.toMatch(/^db-conn-/);
      expect(S.failed("x")).toContain("x");
    }
  });
});

describe("a refused server certificate (10-ui.md §2.5 「서버 인증서 검증 실패」)", () => {
  /** 저장한 원격 연결을 열어 그 갈래로 테스트가 실패하게 한다. */
  const testRefused = async (problem: string) => {
    const config: DbConnectionConfig = { name: "pg", driver: "postgres", host: "db.example.com" };
    answers["db.connection.list"] = () => list({ connections: [entryOf("pg", config)] });
    answers["db.connection.test"] = () => refused(problem);
    await open("pg");
    await click(testid("db-conn-test"));
    return testid("db-tls-problem")!;
  };
  const refused = (tlsProblem: string) =>
    new RpcCallError({
      code: 3003,
      message: "db",
      data: {
        error: {
          kind: "tls",
          message:
            "the server certificate is not trusted (invalid peer certificate: UnknownIssuer)",
          code: null,
          tlsProblem,
        },
      },
    });

  it("tells why, opens the SSL tab, and only switches the draft to require when the person asks", async () => {
    const config: DbConnectionConfig = { name: "my", driver: "mysql", host: "db.example.com" };
    answers["db.connection.list"] = () => list({ connections: [entryOf("my", config)] });
    answers["db.connection.test"] = () => refused("unknownIssuer");
    await open("my");
    expect(sslmode()).toBe("verify-full");
    await click(testid("db-conn-test"));
    const help = testid("db-tls-problem")!;
    expect(help.dataset.problem).toBe("unknownIssuer");
    expect(help.textContent).toContain(T.tlsProblem.reason("unknownIssuer"));
    expect(help.textContent).toContain(T.tlsProblem.hint("unknownIssuer"));
    // 보안이 낮아진다는 것을 단추 아래에 적는다.
    expect(testid("db-tls-problem-require-note")!.textContent).toBe(T.tlsProblem.requireNote);
    // 드라이버의 글은 접힌 「자세히」 에 있다.
    const details = help.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("invalid peer certificate: UnknownIssuer");

    // [SSL 탭 열기] — SSL 탭의 sslmode 칸으로.
    expect(
      document.querySelector('[role=tab][data-key="ssl"]')!.getAttribute("aria-selected"),
    ).toBe("false");
    expect(testid("db-tls-problem-edit")!.textContent).toBe(T.tlsProblem.openSsl);
    await click(testid("db-tls-problem-edit"));
    expect(
      document.querySelector('[role=tab][data-key="ssl"]')!.getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(field("sslmode"));
    expect(calledWith("db.connection.test")).toHaveLength(1);

    // [검증 없이 암호화] — 초안을 require 로 바꿔 다시 테스트한다. 저장하지 않는다.
    answers["db.connection.test"] = () => ({ version: "8.4.6", tls: "unverified" });
    await click(testid("db-tls-problem-require"));
    expect(sslmode()).toBe("require");
    const tests = calledWith("db.connection.test");
    expect(tests).toHaveLength(2);
    expect(tests[1]!.params).toMatchObject({ draft: { sslmode: "require" } });
    expect(testid("db-conn-test-result")!.dataset.result).toBe("ok");
    expect(testid("db-conn-ssl-summary")?.dataset.warning).toBe("unverified");
    expect(calledWith("db.connection.upsert")).toHaveLength(0);
    // [저장] 하면 require 가 저장된다(사람이 고른 값 — 호스트를 따르지 않는다).
    await submit();
    expect(calledWith("db.connection.upsert")[0]!.params.config).toMatchObject({
      sslmode: "require",
    });
  });

  it("opens at the SSL tab when asked to, and names a host-name mismatch", async () => {
    const config: DbConnectionConfig = { name: "pg", driver: "postgres", host: "db.example.com" };
    answers["db.connection.list"] = () => list({ connections: [entryOf("pg", config)] });
    answers["db.connection.test"] = () => refused("nameMismatch");
    await open("pg", () => {}, false, "ssl");
    expect(
      document.querySelector('[role=tab][data-key="ssl"]')!.getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(field("sslmode"));
    await click(testid("db-conn-test"));
    expect(testid("db-tls-problem")!.textContent).toContain(T.tlsProblem.reason("nameMismatch"));
  });

  it("offers no require for a revoked certificate, and says a name mismatch may be another server", async () => {
    const revoked = await testRefused("revoked");
    expect(revoked.textContent).toContain(T.tlsProblem.hint("revoked"));
    expect(testid("db-tls-problem-edit")).not.toBeNull();
    expect(testid("db-tls-problem-require")).toBeNull();
    expect(testid("db-tls-problem-require-note")).toBeNull();
    expect(T.tlsProblem.hint("revoked")).not.toContain("require");

    answers["db.connection.test"] = () => refused("nameMismatch");
    await click(testid("db-conn-test"));
    expect(testid("db-tls-problem-require-note")!.textContent).toContain(
      T.tlsProblem.requireMismatch,
    );
  });

  it("asks to reissue a certificate that is not meant for a server instead of setting it as the CA", async () => {
    const help = await testRefused("wrongPurpose");
    expect(help.textContent).toContain(T.tlsProblem.hint("wrongPurpose"));
    expect(testid("db-tls-problem-require")).not.toBeNull();
    for (const [locale, noHelp] of [
      ["ko", "이 인증서를 CA 로 지정해도 풀리지 않는다"],
      ["en", "setting this certificate as the CA does not help"],
    ] as const) {
      const S = dbConnectionStrings(bundledTranslator(locale)).tlsProblem;
      expect(S.hint("wrongPurpose")).toContain("serverAuth");
      expect(S.hint("wrongPurpose")).toContain(noHelp);
      expect(S.reason("wrongPurpose")).not.toBe(S.reason("other"));
    }
  });

  it("shows the driver's own words when it cannot name the reason", async () => {
    const other = await testRefused("other");
    expect(testid("db-tls-problem-detail")!.textContent).toContain("invalid peer certificate");
    expect(other.querySelector("details")).toBeNull();
  });
});
