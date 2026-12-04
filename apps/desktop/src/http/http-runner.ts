// `.http` 문서의 거터 ▶ 과 응답 패널(19-v1-plan V1-26). 실행기(`http` — crates/pw-http)가 걸린 언어의 파일 탭에만 붙는다
// (editor/extensions/http.ts 가 켠다).
//
// - **▶ 은 사람이 누를 때만 보낸다.** 파일을 열거나 저장하는 것으로는 아무것도 보내지 않는다. 누르면 그 줄 번호와 에디터의 글을
//   Host 에 넘기고 Host 가 **그 줄이 든 블록 하나만** 보낸다.
// - **어느 머신에서 보내는지 늘 보인다**: 패널 머리와 ▶ 의 풍선 도움말에 그 문서의 머신 이름(원격 체크아웃이면 그 머신 — 그 머신의
//   Host 가 보내므로 원격 dev 서버의 localhost 에 닿는다).
// - TLS 검증 끄기는 패널의 체크 상자뿐이고(파일로는 끌 수 없다), 그 응답마다 경고 줄이 붙는다.
// - **응답 본문은 글로만 그린다** — `textContent` 만 쓰고 HTML 로 해석하지 않는다(스크립트 · 이미지 · 링크가 돌거나 불리지 않는다).
//   JSON 이면 들여쓰기만 한다.

import { type EditorState, type Extension, RangeSet, StateField } from "@codemirror/state";
import { EditorView, gutter, GutterMarker, type Panel, showPanel } from "@codemirror/view";
import type { HttpEnvironments, HttpResolved, HttpResponse } from "@pitwall/rpc-client";

import { agentLine } from "../mcp/agent-text";
import { requestLines } from "./http-blocks";

/** 패널 · 거터의 문자열(run.ftl 의 `http-*`). */
export interface HttpStrings {
  /** ▶ 풍선(풀기 전): 보내는 머신만. */
  send: (machine: string) => string;
  /** ▶ 풍선(풀린 뒤): 「<메서드 URL> 을 <머신>에서 보냄」. */
  sendTo: (target: string, machine: string) => string;
  /** 패널 머리: 보내는 **머신**(목적지가 아니다). */
  sendsFrom: (machine: string) => string;
  /** 응답의 요청 줄(보낸 메서드 · URL). */
  request: (target: string) => string;
  /** 따른 리다이렉트 한 단계. */
  redirect: (status: number, url: string) => string;
  /** 리다이렉트를 멈춘 까닭. */
  redirectStopped: { crossOriginBody: string; downgrade: string };
  /** ▶ 풍선: 풀지 못했다(옛 목적지를 지우고 까닭과 머신을 보인다). */
  resolveFailed: (message: string, machine: string) => string;
  /** 짧아서 응답에서 가려지지 않는 개인 값의 이름(쉼표로 이은 글). */
  shortSecrets: (names: string) => string;
  /** 링크가 프로젝트 밖이라 읽지 않은 환경 파일(이름을 쉼표로 이은 글). */
  skippedLinks: (names: string) => string;
  environment: string;
  noEnvironment: string;
  insecure: string;
  insecureWarning: string;
  privateHint: string;
  idle: string;
  sending: string;
  failed: (message: string) => string;
  elapsed: (ms: number) => string;
  size: (bytes: number) => string;
  truncated: (limit: string) => string;
  binary: (size: string) => string;
  handlersSkipped: string;
  body: string;
  headers: string;
}

/** 보낼 것. 경로 · 워크트리는 창 안의 꼴(머신 접두 포함)이다 — 호스트가 그 머신의 꼴로 푼다. */
export interface HttpSendRequest {
  path: string;
  worktree: string | undefined;
  /** 확장의 언어 id. */
  language: string;
  text: string;
  line: number;
  environment: string | undefined;
  insecure: boolean;
}

/** 에디터 확장이 받는 `.http` 쪽(`EditorFeatureContext.http`). 창이 만든다(./http-feature.tsx). */
export interface EditorHttp {
  /** 문서 언어(Linguist 이름) → 실행기가 걸린 언어 id. 없으면 `undefined`(▶ 을 그리지 않는다). */
  runnerFor(linguist: string | null): string | undefined;
  /** 그 문서를 보내는 머신의 이름(화면에 보인다). */
  machine(path: string, worktree: string | undefined): string;
  environments(path: string, worktree: string | undefined): Promise<HttpEnvironments>;
  /** 보내지 않고 메서드 · 변수를 푼 URL(개인 환경의 값은 가렸다)을 읽는다(`http.resolve`). ▶ 풍선이 쓴다. */
  resolve(request: HttpSendRequest): Promise<HttpResolved>;
  /** 그 문서의 머신 연결로 `http.send` 를 부른다. 실패는 `Error`(가린 글). */
  send(request: HttpSendRequest): Promise<HttpResponse>;
  readonly strings: HttpStrings;
}

/** ▶ 하나. 줄을 실어 둔다 — 누른 요소에서 줄을 읽는다(누른 높이로 줄을 찾지 않는다). */
class RunMarker extends GutterMarker {
  constructor(
    readonly title: string,
    readonly line: number,
  ) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof RunMarker && other.title === this.title && other.line === this.line;
  }

  override toDOM(): Node {
    const el = document.createElement("span");
    el.className = "pw-http-run";
    el.textContent = "▶";
    el.title = this.title;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", this.title);
    el.dataset["httpRun"] = String(this.line);
    return el;
  }
}

/** 요청 줄(1부터). 글이 바뀔 때만 다시 센다. */
const linesField = StateField.define<readonly number[]>({
  create: (state) => requestLines(state.doc.toString()),
  update: (value, tr) => (tr.docChanged ? requestLines(tr.state.doc.toString()) : value),
});

/** 뷰의 ▶ 줄(시험 · 진단). */
export function runLines(state: EditorState): readonly number[] {
  return state.field(linesField, false) ?? [];
}

const controllers = new WeakMap<EditorView, HttpPanel>();

type Shown =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "failed"; message: string }
  | { kind: "done"; response: HttpResponse };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 「어디로 보내는가」 를 사람이 판단하는 자리(▶ 풍선 · 패널의 요청 줄 · 리다이렉트 단계)의 URL. Host 가 이미 보이지 않는 글자를
 * `%XX` 로 바꿔 보내지만, 한 번 더 승인 다이얼로그와 같은 거르기(`agentLine` — 제어 · 양방향 제어 · 0폭 글자를 `⟨U+XXXX⟩` 로, 줄바꿈도
 * 표지로)를 지난다 — 옛 Host · 다른 머신의 Relay 가 걸러 주지 않아도 뒤집힌 호스트를 보이지 않는다(V1-26 델타 리뷰 2 F4).
 */
export function shownUrl(url: string): string {
  return agentLine(url, 2000);
}

/** 크기 글(B · KiB · MiB). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** 본문 글: JSON 이면 들여쓴다(못 읽으면 그대로). */
export function bodyText(response: HttpResponse): string | undefined {
  if (response.body === null) return undefined;
  const type = response.headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  if (/json/i.test(type) && !response.truncated) {
    try {
      return JSON.stringify(JSON.parse(response.body), null, 2);
    } catch {
      return response.body;
    }
  }
  return response.body;
}

/** 패널 하나(뷰마다). 상태는 이 객체가 쥔다 — 뷰가 다시 구성돼도 패널이 그대로면 응답이 남는다. */
class HttpPanel implements Panel {
  readonly dom: HTMLElement;
  private readonly result: HTMLElement;
  private readonly select: HTMLSelectElement;
  private readonly insecure: HTMLInputElement;
  private readonly hint: HTMLElement;
  private readonly skipped: HTMLElement;
  private tab: "body" | "headers" = "body";
  private shown: Shown = { kind: "idle" };
  private seq = 0;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly host: EditorHttp,
    private readonly path: string,
    private readonly worktree: string | undefined,
    private readonly language: string,
  ) {
    const T = host.strings;
    const machine = host.machine(path, worktree);
    this.dom = el("div", { class: "pw-http-panel", "data-http-panel": "" });
    const bar = el("div", { class: "pw-http-bar" });
    bar.append(el("span", { "data-http-machine": "" }, T.sendsFrom(machine)));
    const envLabel = el("label", {}, `${T.environment} `);
    this.select = el("select", { "data-http-env": "" });
    this.select.append(el("option", { value: "" }, T.noEnvironment));
    envLabel.append(this.select);
    const insecureLabel = el("label");
    this.insecure = el("input", { type: "checkbox", "data-http-insecure": "" });
    insecureLabel.append(this.insecure, ` ${T.insecure}`);
    this.hint = el("span", { "data-http-private-hint": "", class: "pw-http-hint" });
    this.hint.hidden = true;
    this.skipped = el("div", { "data-http-skipped-links": "", class: "pw-http-warning" });
    this.skipped.hidden = true;
    bar.append(envLabel, insecureLabel, this.hint);
    this.result = el("div", { class: "pw-http-result", "data-http-result": "", role: "status" });
    this.dom.append(bar, this.skipped, this.result);
    this.render();
    controllers.set(view, this);
    void host.environments(path, worktree).then(
      (envs) => {
        if (this.destroyed) return;
        for (const name of envs.environments)
          this.select.append(el("option", { value: name }, name));
        const hints: string[] = [];
        if (envs.privateFile !== null) hints.push(T.privateHint);
        if (envs.shortSecrets.length > 0) hints.push(T.shortSecrets(envs.shortSecrets.join(", ")));
        if (hints.length > 0) {
          this.hint.hidden = false;
          this.hint.textContent = hints.join(" · ");
        }
        // 링크가 프로젝트 밖이라 읽지 않은 환경 파일 — 말없이 위 폴더의 파일로 넘어가지 않게 한 줄로 알린다(이름은 저장소의 글이라
        // 승인 다이얼로그와 같은 거르기).
        if (envs.skippedLinks.length > 0) {
          this.skipped.hidden = false;
          this.skipped.textContent = T.skippedLinks(
            envs.skippedLinks.map((name) => agentLine(name, 200)).join(", "),
          );
        }
      },
      (e: unknown) => console.warn("[http] environments not read", e),
    );
  }

  private request(line: number): HttpSendRequest {
    return {
      path: this.path,
      worktree: this.worktree,
      language: this.language,
      text: this.view.state.doc.toString(),
      line,
      environment: this.select.value === "" ? undefined : this.select.value,
      insecure: this.insecure.checked,
    };
  }

  /** ▶ 풍선에 그 요청이 갈 곳(메서드 · 풀린 URL)과 보내는 머신을 적는다 — 보내지 않는다. 못 풀면 머신만 둔다. */
  async describe(line: number, target: HTMLElement): Promise<void> {
    const T = this.host.strings;
    const machine = this.host.machine(this.path, this.worktree);
    try {
      const r = await this.host.resolve(this.request(line));
      if (this.destroyed) return;
      const title = T.sendTo(`${r.method} ${shownUrl(r.url)}`, machine);
      target.title = title;
      target.setAttribute("aria-label", title);
    } catch (e) {
      if (this.destroyed) return;
      // 옛 목적지를 남기지 않는다 — 글 · 환경이 바뀌어 풀지 못하면 앞서 풀린 URL 은 이제 틀린 것이다(델타 리뷰 R4).
      const title = T.resolveFailed(e instanceof Error ? e.message : String(e), machine);
      target.title = title;
      target.setAttribute("aria-label", title);
    }
  }

  /** ▶ 을 눌렀다 — 그 줄의 블록 하나를 보낸다. 늦게 온 앞 응답은 버린다. */
  async send(line: number): Promise<void> {
    const seq = ++this.seq;
    this.shown = { kind: "sending" };
    this.render();
    try {
      const response = await this.host.send(this.request(line));
      if (seq !== this.seq || this.destroyed) return;
      this.shown = { kind: "done", response };
    } catch (e) {
      if (seq !== this.seq || this.destroyed) return;
      this.shown = { kind: "failed", message: e instanceof Error ? e.message : String(e) };
    }
    this.render();
  }

  private render() {
    const T = this.host.strings;
    const shown = this.shown;
    this.result.replaceChildren();
    switch (shown.kind) {
      case "idle":
        this.result.append(el("div", { class: "pw-http-muted" }, T.idle));
        return;
      case "sending":
        this.result.append(el("div", { class: "pw-http-muted" }, T.sending));
        return;
      case "failed":
        this.result.append(
          el("div", { class: "pw-http-error", "data-http-error": "" }, T.failed(shown.message)),
        );
        return;
      case "done":
        break;
    }
    const r = shown.response;
    // 어디로 갔는가: 보낸 메서드 · URL(가린 것), 따른 리다이렉트 단계, 멈춘 까닭(V1-26 리뷰 F1 · B1).
    this.result.append(
      el(
        "div",
        { class: "pw-http-request", "data-http-request": "" },
        T.request(`${r.method} ${shownUrl(r.url)}`),
      ),
    );
    for (const step of r.redirects)
      this.result.append(
        el(
          "div",
          { class: "pw-http-muted", "data-http-redirect": "" },
          T.redirect(step.status, shownUrl(step.url)),
        ),
      );
    if (r.redirectStopped !== null && r.redirectStopped !== undefined)
      this.result.append(
        el(
          "div",
          { class: "pw-http-warning", "data-http-redirect-stopped": r.redirectStopped },
          T.redirectStopped[r.redirectStopped],
        ),
      );
    if (r.insecure)
      this.result.append(
        el(
          "div",
          { class: "pw-http-warning", "data-http-insecure-warning": "" },
          T.insecureWarning,
        ),
      );
    const status = [
      `${r.version} ${r.status}${r.reason ? ` ${r.reason}` : ""}`,
      T.elapsed(r.elapsedMs),
      T.size(r.bodyBytes),
    ].join(" · ");
    this.result.append(el("div", { class: "pw-http-status", "data-http-status": "" }, status));
    if (r.truncated)
      this.result.append(
        el(
          "div",
          { class: "pw-http-warning", "data-http-truncated": "" },
          T.truncated(formatBytes(r.maxBody)),
        ),
      );
    if (r.handlersSkipped)
      this.result.append(el("div", { class: "pw-http-muted" }, T.handlersSkipped));
    const tabs = el("div", { class: "pw-http-tabs", role: "tablist" });
    for (const [id, label] of [
      ["body", T.body],
      ["headers", T.headers],
    ] as const) {
      const b = el("button", { type: "button", role: "tab", "data-http-tab": id }, label);
      b.setAttribute("aria-selected", String(this.tab === id));
      b.addEventListener("click", () => {
        this.tab = id;
        this.render();
      });
      tabs.append(b);
    }
    this.result.append(tabs);
    if (this.tab === "headers") {
      const table = el("table", { "data-http-headers": "" });
      for (const h of r.headers) {
        const row = el("tr");
        row.append(el("th", {}, h.name), el("td", {}, h.value));
        table.append(row);
      }
      this.result.append(table);
      return;
    }
    const text = bodyText(r);
    // 글로만 — textContent(HTML 로 해석하지 않는다).
    this.result.append(
      text === undefined
        ? el("div", { class: "pw-http-muted" }, T.binary(formatBytes(r.bodyBytes)))
        : el("pre", { class: "pw-http-body", "data-http-body": "" }, text),
    );
  }

  destroy() {
    this.destroyed = true;
    if (controllers.get(this.view) === this) controllers.delete(this.view);
  }
}

/** 뷰의 패널(시험이 누름을 흉내 낼 때). */
export function httpPanelOf(view: EditorView):
  | {
      send(line: number): Promise<void>;
      describe(line: number, target: HTMLElement): Promise<void>;
    }
  | undefined {
  return controllers.get(view);
}

const theme = EditorView.baseTheme({
  ".pw-http-gutter .pw-http-run": {
    cursor: "pointer",
    color: "var(--color-ui-success, #3a3)",
    fontSize: "10px",
    padding: "0 2px",
  },
  ".pw-http-panel": { fontSize: "12px", maxHeight: "45%", overflow: "auto", padding: "2px 8px" },
  ".pw-http-bar": { display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" },
  ".pw-http-warning": { fontWeight: "600" },
  ".pw-http-body": { whiteSpace: "pre-wrap", margin: "4px 0", fontFamily: "inherit" },
  ".pw-http-tabs button[aria-selected=true]": { fontWeight: "600" },
});

/** 실행기가 걸린 문서의 ▶ 거터 · 응답 패널. `language` 는 확장의 언어 id. */
export function httpRunner(
  host: EditorHttp,
  path: string,
  worktree: string | undefined,
  language: string,
): Extension {
  const T = host.strings;
  const title = T.send(host.machine(path, worktree));
  return [
    linesField,
    gutter({
      class: "pw-http-gutter",
      markers: (view) =>
        RangeSet.of(
          view.state
            .field(linesField)
            .map((n) => new RunMarker(title, n).range(view.state.doc.line(n).from)),
        ),
      domEventHandlers: {
        // 가리키면 그 요청이 갈 곳을 풀어 풍선에 적는다(보내지 않는다).
        mouseover(view, _block, event) {
          const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
            "[data-http-run]",
          );
          // 가리킬 때마다 다시 푼다(글 · 환경이 바뀌었을 수 있다) — 푸는 중이면 겹쳐 묻지 않는다.
          if (!target || target.dataset["httpResolving"] === "1") return false;
          target.dataset["httpResolving"] = "1";
          void controllers
            .get(view)
            ?.describe(Number(target.dataset["httpRun"]), target)
            .finally(() => delete target.dataset["httpResolving"]);
          return false;
        },
        mousedown(view, block, event) {
          if ((event as MouseEvent).button !== 0) return false;
          const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
            "[data-http-run]",
          );
          const line = target
            ? Number(target.dataset["httpRun"])
            : view.state.doc.lineAt(block.from).number;
          if (!view.state.field(linesField).includes(line)) return false;
          void controllers.get(view)?.send(line);
          return true;
        },
      },
    }),
    showPanel.of((view) => new HttpPanel(view, host, path, worktree, language)),
    theme,
  ];
}
