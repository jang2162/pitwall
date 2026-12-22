// @vitest-environment happy-dom
// 19-v1-plan V1-26 완료 기준(웹뷰): ▶ 이 그 블록 하나만 보낸다(그 줄 · 에디터 글을 넘긴다 — 블록 고르기는 Host 시험이 본다),
// 원격 체크아웃이면 그 머신 연결로, 보내는 머신이 보인다, 응답 본문은 HTML 로 그리지 않는다, TLS 검증 끄기는 응답마다 경고한다.

import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { HttpEnvironments, HttpResponse, RpcClient } from "@pitwall/rpc-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { qualify } from "../checkout/checkout";
import { http as httpFeature } from "../editor/extensions/http";
import {
  type EditorFeatureContext,
  editorExtensions,
  reconfigureEditor,
} from "../editor/extensions";
import { tooltipOf } from "../test-support/tooltip";
import { requestLines } from "./http-blocks";
import { createEditorHttp, type HttpHosts } from "./http-host";
import {
  type EditorHttp,
  type HttpSendRequest,
  type HttpStrings,
  formatBytes,
  httpPanelOf,
  httpRunner,
  PANEL_SHARE,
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
  resize: "Response pane height",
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

function open(host: EditorHttp, text = FILE, path = "/p/api.http", extra: Extension = []) {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text,
      extensions: [httpRunner(host, path, undefined, "http"), extra],
    }),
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
    expect(tooltipOf(marks[0]!)).toBe("Send from Dev Box");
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
    expect(tooltipOf(second)).toBe("Send from Dev Box");
    second.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    await settle();
    expect(resolved.map((r) => r.line)).toEqual([8]);
    expect(tooltipOf(second)).toBe("Send POST http://api.test/items?t=•••••• from Dev Box");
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
    expect(tooltipOf(mark)).toBe("Send POST http://api.test/items?t=•••••• from Dev Box");
    resolveFails.push(true);
    mark.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await settle();
    await settle();
    expect(tooltipOf(mark)).toBe("cannot resolve: variable `nope` is not defined — from Dev Box");
    expect(mark.getAttribute("aria-label")).toBe(tooltipOf(mark));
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

describe("the response pane (V1 field check 2 F-7 · O-11)", () => {
  // V1 실기 2회차 F-7: 응답 칸에 테마 스타일이 없어 다크 테마에서 흰 바탕, 탭 이름이 「본문머리」 로 붙어 보였다.
  it("styles the response pane with theme tokens and its tabs like the other result tabs", async () => {
    const { host } = fakeHost();
    const view = open(host);
    await httpPanelOf(view)!.send(4);
    const tabs = [...view.dom.querySelectorAll<HTMLElement>("[data-http-tab]")];
    expect(tabs.map((t) => [t.className, t.getAttribute("aria-selected")])).toEqual([
      ["pw-http-tab", "true"],
      ["pw-http-tab", "false"],
    ]);
    const css = [
      ...[...document.querySelectorAll("style")].map((s) => s.textContent ?? ""),
      ...(document.adoptedStyleSheets ?? []).flatMap((sheet) =>
        [...sheet.cssRules].map((r) => r.cssText),
      ),
    ].join("\n");
    const rule = (selector: string) =>
      css.match(new RegExp(`[^}]*${selector.replace(/[.[\]=]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ??
      "";
    expect(rule(".pw-http-panel")).toContain("var(--pw-ui-panelBackground)");
    expect(rule(".pw-http-panel")).toContain("var(--pw-ui-foreground)");
    expect(rule(".pw-http-tab[aria-selected=true]")).toContain("var(--pw-ui-activeBackground)");
    expect(rule(".pw-http-tabs")).toMatch(/gap:\s*2px/);
    // 경고 · 오류는 강조색이 아니라 진단 토큰(리뷰 R-9).
    expect(css).toMatch(/pw-http-warning[^{}]*\{[^}]*var\(--pw-diagnostic-warning\)/);
    expect(css).toMatch(/pw-http-error\s*\{[^}]*var\(--pw-diagnostic-error\)/);
    expect(css).not.toMatch(/pw-http-(warning|error)[^{}]*\{[^}]*--pw-ui-accent/);
  });

  // V1 실기 2회차 O-11: 응답 칸이 응답 크기만큼 자라 편집기를 7줄로 줄였다. 높이는 편집기의 몫(기본 35%)이고 위 경계를 끌어
  // 15 ~ 85% 안에서 바꾼다.
  it("gives the response pane a share of the editor and lets the border above it change that share", async () => {
    const { host } = fakeHost();
    const view = open(host);
    view.dom.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 700,
        height: 600,
        left: 0,
        right: 0,
        width: 0,
        x: 0,
        y: 100,
      }) as DOMRect;
    const panel = view.dom.querySelector<HTMLElement>("[data-http-panel]")!;
    const measured = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    view.requestMeasure();
    await measured();
    expect(panel.style.height).toBe(`${Math.round(600 * PANEL_SHARE.initial)}px`);

    const handle = panel.querySelector<HTMLElement>("[data-http-resize]")!;
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-label")).toBe("Response pane height");
    const drag = async (clientY: number) => {
      handle.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY: 600 }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", { clientY }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientY }));
      await measured();
    };
    await drag(400);
    expect(panel.style.height).toBe("300px");
    await drag(0);
    expect(panel.style.height).toBe(`${Math.round(600 * PANEL_SHARE.max)}px`);
    await drag(700);
    expect(panel.style.height).toBe(`${Math.round(600 * PANEL_SHARE.min)}px`);
    // 응답이 와도 높이는 그대로다.
    await httpPanelOf(view)!.send(4);
    await measured();
    expect(panel.style.height).toBe(`${Math.round(600 * PANEL_SHARE.min)}px`);
  });

  // V1 실기 2회차 O-11: 보낸 뒤 편집기 스크롤이 맨 위로 돌아갔다. 보내기 전 자리(스크롤 스냅숏)로 되돌린다.
  it("puts the editor scroll back where it was after sending", async () => {
    const { host } = fakeHost();
    const dispatched: unknown[] = [];
    const view = open(
      host,
      FILE,
      "/p/api.http",
      EditorView.updateListener.of((u) => {
        for (const tr of u.transactions) dispatched.push(...tr.effects);
      }),
    );
    const snapshots: unknown[] = [];
    const real = view.scrollSnapshot.bind(view);
    vi.spyOn(view, "scrollSnapshot").mockImplementation(() => {
      const effect = real();
      snapshots.push(effect);
      return effect;
    });
    const restored = (n: number) => dispatched.filter((e) => e === snapshots[n]).length;
    await httpPanelOf(view)!.send(4);
    // 보내는 중 패널을 그린 뒤 · 응답을 그린 뒤 각각 그 직전 자리로 되돌린다 — 응답 때는 새로 찍는다(리뷰 R-8: 기다리는 동안 옮긴
    // 스크롤을 보내기 전 자리로 되돌리지 않게).
    expect(snapshots).toHaveLength(2);
    expect([restored(0), restored(1)]).toEqual([1, 1]);

    // 환경을 고른 뒤에도(누를 때 찍고 고른 뒤 되돌린다).
    await settle();
    const env = view.dom.querySelector<HTMLSelectElement>("[data-http-env]")!;
    env.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    env.value = env.options[env.options.length - 1]!.value;
    env.dispatchEvent(new Event("change", { bubbles: true }));
    expect(restored(2)).toBe(1);
    // 고르지 않고 띠를 떠나면 그 자리는 버린다 — 뒤에 키보드로 고르면 낡은 자리로 되돌리지 않는다(리뷰 R-8).
    env.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    const before = snapshots.length;
    env.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    env.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    const stale = snapshots.length - 1;
    expect(stale).toBe(before);
    env.selectedIndex = 0;
    env.dispatchEvent(new Event("change", { bubbles: true }));
    expect(restored(stale)).toBe(0);

    // 본문 · 머리 탭을 바꾼 뒤에도.
    const tabSnapshot = snapshots.length;
    view.dom.querySelector<HTMLElement>('[data-http-tab="headers"]')!.click();
    expect(restored(tabSnapshot)).toBe(1);
  });

  // 환경을 키보드로 고를 때 어느 자리로 되돌리는가. jsdom 은 스크롤하지 않으므로 「자리」 는 시험이 정한 이름이다 — 스냅숏을 찍을 때의
  // 이름을 붙여 두고, 고른 뒤 되돌린(보낸) 스냅숏의 이름을 읽는다. 「밀림」 은 사람이 하지 않은 자리 바뀜(O-11 의 맨 위로 돌아감)이다.
  function keyboardPicks() {
    const { host } = fakeHost();
    const dispatched: unknown[] = [];
    const view = open(
      host,
      FILE,
      "/p/api.http",
      EditorView.updateListener.of((u) => {
        for (const tr of u.transactions) dispatched.push(...tr.effects);
      }),
    );
    let place = "start";
    const placeOf = new Map<unknown, string>();
    const real = view.scrollSnapshot.bind(view);
    vi.spyOn(view, "scrollSnapshot").mockImplementation(() => {
      const effect = real();
      placeOf.set(effect, place);
      return effect;
    });
    const env = view.dom.querySelector<HTMLSelectElement>("[data-http-env]")!;
    return {
      env,
      /** 편집기 자리가 바뀐다(이름만). */
      moveTo: (to: string) => (place = to),
      /** 사람이 휠로 편집기를 굴린다 — 포커스는 띠에 그대로다. */
      wheel: (to: string) => {
        place = to;
        view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }));
      },
      /** 키보드로 다음 환경을 고른다. 되돌린 자리(없으면 `undefined`). `between` 은 키를 누른 뒤 · 고르기 전에 일어난다. */
      pick: (between?: () => void) => {
        const from = dispatched.length;
        env.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));
        between?.();
        env.selectedIndex = (env.selectedIndex + 1) % env.options.length;
        env.dispatchEvent(new Event("change", { bubbles: true }));
        const restored = dispatched.slice(from).filter((e) => placeOf.has(e));
        return restored.map((e) => placeOf.get(e)).at(-1);
      },
    };
  }

  // 리뷰 D4: 키보드로 띠에 들어와(`focusin`) 고르면, 들어온 그 자리로 되돌린다 — 그 사이 사람이 하지 않은 밀림은 따르지 않는다.
  it("a keyboard pick puts the editor scroll back where it was when focus came into the bar", async () => {
    const t = keyboardPicks();
    await settle();
    t.moveTo("A");
    t.env.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    t.moveTo("pushed");
    expect(t.pick()).toBe("A");
  });

  // 리뷰 D5: 이어서 고르면(포커스가 띠에 그대로) 앞서 고른 뒤의 자리로 되돌린다 — 고른 뒤 밀려도 다음 키의 자리를 따르지 않는다.
  it("a following keyboard pick puts the editor scroll back where the previous pick left it", async () => {
    const t = keyboardPicks();
    await settle();
    t.moveTo("A");
    t.env.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(t.pick()).toBe("A");
    t.moveTo("pushed");
    expect(t.pick()).toBe("A");
  });

  // 델타 리뷰 D-R2: 띠에 포커스가 머문 채 사람이 휠로 편집기를 굴린 뒤 키보드로 고르면, 들어올 때의 낡은 자리가 아니라 고르는 그
  // 순간의 자리로 되돌린다. 이어서 다시 굴린 뒤 고를 때도.
  it("a keyboard pick after wheeling the editor keeps the place the person scrolled to", async () => {
    const t = keyboardPicks();
    await settle();
    t.moveTo("A");
    t.env.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    t.wheel("B");
    // 키를 누른 뒤 · 고르기 전의 밀림은 따르지 않는다.
    expect(t.pick(() => t.moveTo("pushed"))).toBe("B");
    t.wheel("C");
    expect(t.pick()).toBe("C");
  });
});

describe("a response across a reconfigure (V1 field check 3 F-8)", () => {
  // V1 실기 3회차 F-8: 테마를 바꾸면 편집기가 기능의 확장을 다시 불러 칸을 다시 채운다 — 응답 칸이 새로 만들어져 받은 응답이
  // 첫 안내로 돌아갔다. 실제 기능(`http`)과 실제 다시 구성(`reconfigureEditor`)으로 본다.
  it("keeps the shown response, the picked tab, environment and TLS box when the theme changes", async () => {
    const { host } = fakeHost();
    const context = (appearance: "light" | "dark") =>
      ({
        path: "/p/api.http",
        language: "HTTP",
        appearance,
        http: { host, worktree: undefined },
      }) as unknown as EditorFeatureContext;
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: FILE,
        extensions: editorExtensions(context("dark"), [httpFeature]),
      }),
    });
    views.push(view);
    await settle();
    await httpPanelOf(view)!.send(4);
    view.dom.querySelector<HTMLButtonElement>('[data-http-tab="headers"]')!.click();
    const select = view.dom.querySelector<HTMLSelectElement>("[data-http-env]")!;
    select.value = "dev";
    view.dom.querySelector<HTMLInputElement>("[data-http-insecure]")!.checked = true;
    const shown = () => ({
      request: view.dom.querySelector("[data-http-request]")?.textContent,
      status: view.dom.querySelector("[data-http-status]")?.textContent,
      headers: view.dom.querySelector("[data-http-headers]")?.textContent,
      tab: view.dom
        .querySelector('[data-http-tab][aria-selected="true"]')
        ?.getAttribute("data-http-tab"),
      environment: view.dom.querySelector<HTMLSelectElement>("[data-http-env]")?.value,
      insecure: view.dom.querySelector<HTMLInputElement>("[data-http-insecure]")?.checked,
      panels: view.dom.querySelectorAll("[data-http-panel]").length,
    });
    const before = shown();
    expect(before).toEqual({
      request: "Sent: GET http://localhost:8080/items",
      status: "HTTP/1.1 200 OK · 12 ms · 7 B",
      headers: "content-typeapplication/json",
      tab: "headers",
      environment: "dev",
      insecure: true,
      panels: 1,
    });

    view.dispatch(reconfigureEditor(context("light"), [httpFeature]));
    expect(shown()).toEqual(before);
    view.dispatch(reconfigureEditor(context("dark"), [httpFeature]));
    expect(shown()).toEqual(before);
    // 본문 탭으로 돌아가도 받은 본문이 그대로다.
    view.dom.querySelector<HTMLButtonElement>('[data-http-tab="body"]')!.click();
    expect(view.dom.querySelector("[data-http-body]")!.textContent).toBe('{\n  "a": 1\n}');
  });

  it("builds a new pane when the window hangs a new host", () => {
    const first = fakeHost().host;
    const second = fakeHost().host;
    expect(httpRunner(first, "/p/a.http", undefined, "http")).toBe(
      httpRunner(first, "/p/a.http", undefined, "http"),
    );
    expect(httpRunner(second, "/p/a.http", undefined, "http")).not.toBe(
      httpRunner(first, "/p/a.http", undefined, "http"),
    );
    expect(httpRunner(first, "/p/b.http", undefined, "http")).not.toBe(
      httpRunner(first, "/p/a.http", undefined, "http"),
    );
    expect(httpRunner(first, "/p/a.http", "/w", "http")).not.toBe(
      httpRunner(first, "/p/a.http", undefined, "http"),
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
