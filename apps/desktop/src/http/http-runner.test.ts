// @vitest-environment happy-dom
// 19-v1-plan V1-26 완료 기준(웹뷰): ▶ 이 그 블록 하나만 보낸다(그 줄 · 에디터 글을 넘긴다 — 블록 고르기는 Host 시험이 본다),
// 원격 체크아웃이면 그 머신 연결로, 보내는 머신이 보인다, 응답 본문은 HTML 로 그리지 않는다, TLS 검증 끄기는 응답마다 경고한다.

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { HttpEnvironments, HttpResponse, RpcClient } from "@pitwall/rpc-client";
import { afterEach, describe, expect, it } from "vitest";

import { qualify } from "../checkout/checkout";
import { http as httpFeature } from "../editor/extensions/http";
import type { EditorFeatureContext } from "../editor/extensions";
import { requestLines } from "./http-blocks";
import { createEditorHttp, type HttpHosts } from "./http-host";
import {
  type EditorHttp,
  type HttpSendRequest,
  type HttpStrings,
  formatBytes,
  httpPanelOf,
  httpRunner,
  runLines,
} from "./http-runner";

const STRINGS: HttpStrings = {
  send: (m) => `Send from ${m}`,
  sendTo: (t, m) => `Send ${t} from ${m}`,
  sendsFrom: (m) => `Sent from ${m}`,
  request: (t) => `Sent: ${t}`,
  redirect: (s, u) => `${s} → ${u}`,
  redirectStopped: {
    crossOriginBody: "stopped: body to another host",
    downgrade: "stopped: https to http",
  },
  resolveFailed: (msg, m) => `cannot resolve: ${msg} — from ${m}`,
  shortSecrets: (names) => `short: ${names}`,
  skippedLinks: (names) => `not read: ${names}`,
  environment: "Environment",
  noEnvironment: "(none)",
  insecure: "Skip TLS",
  insecureWarning: "TLS verification was off",
  privateHint: "keep the private file out of git",
  idle: "idle",
  sending: "sending",
  failed: (m) => `failed: ${m}`,
  elapsed: (ms) => `${ms} ms`,
  size: formatBytes,
  truncated: (l) => `cut at ${l}`,
  binary: (s) => `binary ${s}`,
  handlersSkipped: "handlers skipped",
  body: "Body",
  headers: "Headers",
};

const FILE = `@base = http://localhost:8080

### list
GET {{base}}/items

### create
# @no-redirect
POST {{base}}/items
Content-Type: application/json

{"name": "a"}
`;

function response(over: Partial<HttpResponse> = {}): HttpResponse {
  return {
    method: "GET",
    url: "http://localhost:8080/items",
    finalUrl: null,
    redirects: [],
    redirectStopped: null,
    status: 200,
    reason: "OK",
    version: "HTTP/1.1",
    headers: [{ name: "content-type", value: "application/json" }],
    body: '{"a":1}',
    binary: false,
    bodyBytes: 7,
    truncated: false,
    maxBody: 1048576,
    elapsedMs: 12,
    insecure: false,
    handlersSkipped: false,
    ...over,
  };
}

const ENVS: HttpEnvironments = {
  environments: ["dev"],
  sharedFile: null,
  privateFile: "/p/x",
  shortSecrets: ["pin"],
  skippedLinks: [],
};

function fakeHost(reply: () => HttpResponse = () => response()) {
  const sent: HttpSendRequest[] = [];
  const resolved: HttpSendRequest[] = [];
  const resolveFails: boolean[] = [];
  const host: EditorHttp = {
    resolve: (r) => {
      resolved.push(r);
      return resolveFails.at(-1)
        ? Promise.reject(new Error("variable `nope` is not defined"))
        : Promise.resolve({ method: "POST", url: "http://api.test/items?t=••••••" });
    },
    strings: STRINGS,
    runnerFor: (l) => (l === "HTTP" ? "http" : undefined),
    machine: () => "Dev Box",
    environments: () => Promise.resolve(ENVS),
    send: (r) => {
      sent.push(r);
      return Promise.resolve(reply());
    },
  };
  return { host, sent, resolved, resolveFails };
}

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  document.body.replaceChildren();
});

function open(host: EditorHttp, text = FILE, path = "/p/api.http") {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: text, extensions: httpRunner(host, path, undefined, "http") }),
  });
  views.push(view);
  return view;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the ▶ gutter of a .http file", () => {
  it("marks each request line, shows the sending machine, and sends the pressed block's line with the editor text", async () => {
    const { host, sent } = fakeHost();
    const view = open(host);
    expect(requestLines(FILE)).toEqual([4, 8]);
    expect(runLines(view.state)).toEqual([4, 8]);
    const marks = view.dom.querySelectorAll<HTMLElement>("[data-http-run]");
    expect(marks.length).toBe(2);
    expect(marks[0]!.title).toBe("Send from Dev Box");
    expect(view.dom.querySelector("[data-http-machine]")!.textContent).toBe("Sent from Dev Box");
    // 열기만으로는 아무것도 보내지 않는다.
    await settle();
    expect(sent).toEqual([]);

    // 사람이 고친 글(저장 전)도 그대로 — 그 블록의 줄을 넘긴다.
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n### more\nGET /x\n" } });
    await httpPanelOf(view)!.send(8);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      path: "/p/api.http",
      language: "http",
      line: 8,
      text: view.state.doc.toString(),
      environment: undefined,
      insecure: false,
    });
    expect(view.dom.querySelector("[data-http-status]")!.textContent).toBe(
      "HTTP/1.1 200 OK · 12 ms · 7 B",
    );
    // JSON 은 들여 쓴다.
    expect(view.dom.querySelector("[data-http-body]")!.textContent).toBe('{\n  "a": 1\n}');
  });

  it("pressing a marker sends that marker's request line", async () => {
    const { host, sent } = fakeHost();
    const view = open(host);
    const second = view.dom.querySelectorAll<HTMLElement>("[data-http-run]")[1]!;
    second.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
    );
    await settle();
    expect(sent.map((r) => r.line)).toEqual([8]);
  });

  it("shows an HTML body as text and never renders it", async () => {
    const html = `<img src="x" onerror="window.__pwned = 1"><script>window.__pwned = 2</script><b>bold</b>`;
    const { host } = fakeHost(() =>
      response({
        headers: [{ name: "content-type", value: "text/html" }],
        body: html,
        bodyBytes: html.length,
      }),
    );
    const view = open(host);
    await httpPanelOf(view)!.send(4);
    const panel = view.dom.querySelector("[data-http-panel]")!;
    expect(panel.querySelector("[data-http-body]")!.textContent).toBe(html);
    expect(panel.querySelector("img, script, b")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("warns on every response sent without TLS verification and says when the body was cut", async () => {
    const { host, sent } = fakeHost(() =>
      response({ insecure: true, truncated: true, bodyBytes: 1048576 }),
    );
    const view = open(host);
    view.dom.querySelector<HTMLInputElement>("[data-http-insecure]")!.checked = true;
    await httpPanelOf(view)!.send(4);
    expect(sent[0]!.insecure).toBe(true);
    expect(view.dom.querySelector("[data-http-insecure-warning]")!.textContent).toBe(
      "TLS verification was off",
    );
    expect(view.dom.querySelector("[data-http-truncated]")!.textContent).toBe("cut at 1.0 MiB");
    await httpPanelOf(view)!.send(8);
    expect(view.dom.querySelector("[data-http-insecure-warning]")).not.toBeNull();
  });

  it("lists the environments and points out the private file", async () => {
    const { host, sent } = fakeHost();
    const view = open(host);
    await settle();
    const select = view.dom.querySelector<HTMLSelectElement>("[data-http-env]")!;
    expect([...select.options].map((o) => o.value)).toEqual(["", "dev"]);
    expect(view.dom.querySelector<HTMLElement>("[data-http-private-hint]")!.hidden).toBe(false);
    select.value = "dev";
    await httpPanelOf(view)!.send(4);
    expect(sent[0]!.environment).toBe("dev");
  });
});

describe("where a request goes (V1-26 review F1 · B1)", () => {
  it("hovering a marker shows the resolved target and the sending machine without sending", async () => {
    const { host, sent, resolved } = fakeHost();
    const view = open(host);
    const second = view.dom.querySelectorAll<HTMLElement>("[data-http-run]")[1]!;
    expect(second.title).toBe("Send from Dev Box");
    second.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    await settle();
    expect(resolved.map((r) => r.line)).toEqual([8]);
    expect(second.title).toBe("Send POST http://api.test/items?t=•••••• from Dev Box");
    expect(sent).toEqual([]);
  });

  it("shows bidi, control and zero-width characters in a URL as visible marks", async () => {
    const tricky = "https://good.example\u202emoc.live\u202c@evil.test/x\u200by";
    const { host } = fakeHost(() =>
      response({ url: tricky, redirects: [{ status: 302, url: `${tricky}\n2` }] }),
    );
    const view = open(host);
    await httpPanelOf(view)!.send(4);
    const line = view.dom.querySelector("[data-http-request]")!.textContent!;
    expect(line).toBe(
      "Sent: GET https://good.example⟨U+202E⟩moc.live⟨U+202C⟩@evil.test/x⟨U+200B⟩y",
    );
    const step = view.dom.querySelector("[data-http-redirect]")!.textContent!;
    expect(step).not.toMatch(/[\u202a-\u202e\u200b\n]/);
  });

  it("a failed resolve drops the old target from the tooltip and says why", async () => {
    const { host, resolveFails } = fakeHost();
    const view = open(host);
    const mark = view.dom.querySelectorAll<HTMLElement>("[data-http-run]")[1]!;
    mark.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    await settle();
    expect(mark.title).toBe("Send POST http://api.test/items?t=•••••• from Dev Box");
    resolveFails.push(true);
    mark.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    await settle();
    expect(mark.title).toBe("cannot resolve: variable `nope` is not defined — from Dev Box");
    expect(mark.getAttribute("aria-label")).toBe(mark.title);
  });

  it("says which environment files were not read because their link points outside the project", async () => {
    const { host } = fakeHost();
    host.environments = () =>
      Promise.resolve({ ...ENVS, skippedLinks: ["sub/http-client.env.json", "evil\u202e.json"] });
    const view = open(host);
    await settle();
    const line = view.dom.querySelector<HTMLElement>("[data-http-skipped-links]")!;
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe("not read: sub/http-client.env.json, evil⟨U+202E⟩.json");
  });

  it("shows no link line when every environment file was read", async () => {
    const { host } = fakeHost();
    const view = open(host);
    await settle();
    expect(view.dom.querySelector<HTMLElement>("[data-http-skipped-links]")!.hidden).toBe(true);
  });

  it("warns which short private values stay unmasked in responses", async () => {
    const { host } = fakeHost();
    const view = open(host);
    await settle();
    expect(view.dom.querySelector("[data-http-private-hint]")!.textContent).toBe(
      "keep the private file out of git · short: pin",
    );
  });

  it("the panel shows the sent URL, every redirect step and why a redirect was stopped", async () => {
    const { host } = fakeHost(() =>
      response({
        method: "POST",
        url: "http://a.test/from?t=••••••",
        status: 307,
        redirects: [{ status: 302, url: "http://a.test/next" }],
        redirectStopped: "crossOriginBody",
      }),
    );
    const view = open(host);
    await httpPanelOf(view)!.send(8);
    expect(view.dom.querySelector("[data-http-request]")!.textContent).toBe(
      "Sent: POST http://a.test/from?t=••••••",
    );
    expect(
      [...view.dom.querySelectorAll("[data-http-redirect]")].map((e) => e.textContent),
    ).toEqual(["302 → http://a.test/next"]);
    expect(view.dom.querySelector("[data-http-redirect-stopped]")!.textContent).toBe(
      "stopped: body to another host",
    );
  });
});

describe("which documents get the ▶", () => {
  it("only files whose language has a runner contribution", () => {
    const { host } = fakeHost();
    const context = (language: string) =>
      ({
        path: "/p/a",
        language,
        http: { host, worktree: undefined },
      }) as unknown as EditorFeatureContext;
    expect(httpFeature.extension(context("Rust"))).toEqual([]);
    expect(httpFeature.extension(context("HTTP"))).not.toEqual([]);
    expect(
      httpFeature.extension({ path: "/p/a", language: "HTTP" } as unknown as EditorFeatureContext),
    ).toEqual([]);
  });
});

describe("the editor host", () => {
  it("sends a remote checkout's file through that machine's connection, with that machine's path", async () => {
    const calls: { machine: string; method: string; params: unknown }[] = [];
    const hosts: HttpHosts = {
      client: (machine) =>
        Promise.resolve({
          projectId: `project-on-${machine}`,
          client: {
            call: (method: string, params: unknown) => {
              calls.push({ machine, method, params });
              return Promise.resolve(response());
            },
          } as unknown as RpcClient,
        }),
    };
    const editor = createEditorHttp({
      hosts,
      runners: [{ id: "http", linguist: "HTTP" }],
      machineName: (m) => (m === "local" ? "This Mac" : `machine ${m}`),
      strings: STRINGS,
    });
    expect(editor.runnerFor("http")).toBe("http");
    expect(editor.runnerFor("Rust")).toBeUndefined();

    const remotePath = qualify("box", "/srv/app/api.http");
    const remoteTree = qualify("box", "/srv/app-wt");
    expect(editor.machine(remotePath, remoteTree)).toBe("machine box");
    await editor.send({
      path: remotePath,
      worktree: remoteTree,
      language: "http",
      text: FILE,
      line: 8,
      environment: "dev",
      insecure: false,
    });
    await editor.send({
      path: "/Users/me/app/api.http",
      worktree: undefined,
      language: "http",
      text: FILE,
      line: 4,
      environment: undefined,
      insecure: false,
    });
    expect(calls).toEqual([
      {
        machine: "box",
        method: "http.send",
        params: expect.objectContaining({
          projectId: "project-on-box",
          path: "/srv/app/api.http",
          worktree: "/srv/app-wt",
          line: 8,
          environment: "dev",
        }),
      },
      {
        machine: "local",
        method: "http.send",
        params: expect.objectContaining({
          projectId: "project-on-local",
          path: "/Users/me/app/api.http",
          worktree: null,
          line: 4,
        }),
      },
    ]);
    expect(editor.machine("/Users/me/app/api.http", undefined)).toBe("This Mac");

    // 보내기 전 풀기도 그 머신의 Host 가 한다(그 머신의 환경 파일).
    await editor.resolve({
      path: remotePath,
      worktree: remoteTree,
      language: "http",
      text: FILE,
      line: 8,
      environment: "dev",
      insecure: false,
    });
    expect(calls.at(-1)).toEqual({
      machine: "box",
      method: "http.resolve",
      params: expect.objectContaining({
        projectId: "project-on-box",
        path: "/srv/app/api.http",
        line: 8,
      }),
    });
  });
});
