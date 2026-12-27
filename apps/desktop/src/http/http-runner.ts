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
// - **패널 꼴은 다른 아래 칸을 따른다**(V1 실기 2회차 F-7 · O-11): 색은 테마 토큰(`--pw-ui-*`), 본문 · 머리 탭은 DB 콘솔 결과 탭 꼴,
//   높이는 편집기의 몫(기본 35%, 15 ~ 85%)으로 고정하고 위 경계를 끌어 바꾼다(DB 콘솔 `ConsoleSplit` 과 같은 범위). 응답의 크기에
//   따라 편집기가 줄었다 늘지 않고, 보낸 뒤에도 편집기 스크롤은 보내기 전 자리에 둔다.

import { type EditorState, type Extension, RangeSet, StateField } from "@codemirror/state";
import {
  EditorView,
  gutter,
  GutterMarker,
  type Panel,
  showPanel,
  type ViewUpdate,
} from "@codemirror/view";
import type { HttpEnvironments, HttpResolved, HttpResponse } from "@pitwall/rpc-client";

import { agentLine } from "../mcp/agent-text";
import { setTooltip } from "../ui/tooltip-dom";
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
  /** 응답 칸 위 경계의 접근성 이름(끌어서 높이를 바꾼다). */
  resize: string;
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

/** ▶ 의 이름과 툴팁(같은 글). */
function nameMarker(mark: HTMLElement, title: string) {
  mark.setAttribute("aria-label", title);
  setTooltip(mark, title);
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
    el.setAttribute("role", "button");
    nameMarker(el, this.title);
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

/** 응답 칸이 편집기 높이에서 차지하는 몫 — 기본값과 끌 수 있는 범위(DB 콘솔의 결과 칸과 같은 15 ~ 85%). */
export const PANEL_SHARE = { initial: 0.35, min: 0.15, max: 0.85 } as const;

/** 패널 하나(뷰마다). 상태는 이 객체가 쥔다 — 뷰가 다시 구성돼도 패널이 그대로면 응답이 남는다. */
class HttpPanel implements Panel {
  readonly dom: HTMLElement;
  private share: number = PANEL_SHARE.initial;
  private readonly result: HTMLElement;
  private readonly select: HTMLSelectElement;
  private readonly insecure: HTMLInputElement;
  private readonly hint: HTMLElement;
  private readonly skipped: HTMLElement;
  private tab: "body" | "headers" = "body";
  private shown: Shown = { kind: "idle" };
  private seq = 0;
  private destroyed = false;
  /** 편집기 휠에 건 것 — 띠에서 찍은 스크롤 자리를 버린다(생성자). `destroy` 가 뗀다. */
  private readonly dropHold: () => void;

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
    const handle = el("div", {
      class: "pw-http-resize",
      role: "separator",
      "aria-orientation": "horizontal",
      "aria-label": T.resize,
      "data-http-resize": "",
    });
    handle.addEventListener("pointerdown", (e) => this.drag(e));
    const inner = el("div", { class: "pw-http-inner" });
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
    // 환경 · TLS 를 고르는 동안에도 편집기 스크롤을 고르기 전 자리에 둔다(V1 실기 2회차 O-11). 누르거나 키보드로 들어오는 순간
    // 찍고, 고른 뒤 되돌린다. 고르지 않고 띠를 떠나면 버린다 — 낡은 자리로 되돌리지 않게(리뷰 R-8). 고른 뒤에는 지금 자리를 다시
    // 찍어 이어서 고르는 것(키보드)도 지킨다.
    //
    // 사람이 편집기를 휠로 굴리면 포커스가 띠에 머문 채 자리가 바뀐다(`focusout` 이 오지 않는다) — 찍은 자리를 버리고, 다음 키를
    // 누르는 순간(키보드로 고르는 순간) 다시 찍는다(델타 리뷰 D-R2).
    let restoreAfterPick: (() => void) | undefined;
    const hold = () => (restoreAfterPick = this.holdScroll());
    bar.addEventListener("pointerdown", hold, true);
    bar.addEventListener("focusin", hold);
    bar.addEventListener("keydown", () => (restoreAfterPick ??= this.holdScroll()), true);
    bar.addEventListener("focusout", () => (restoreAfterPick = undefined));
    bar.addEventListener("change", () => {
      const restore = restoreAfterPick;
      restoreAfterPick = undefined;
      restore?.();
      restoreAfterPick = this.holdScroll();
    });
    this.dropHold = () => (restoreAfterPick = undefined);
    view.scrollDOM.addEventListener("wheel", this.dropHold, { passive: true });
    this.result = el("div", { class: "pw-http-result", "data-http-result": "", role: "status" });
    inner.append(bar, this.skipped, this.result);
    this.dom.append(handle, inner);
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

  mount() {
    this.fit();
  }

  update(update: ViewUpdate) {
    if (update.geometryChanged) this.fit();
  }

  /** 패널 높이를 편집기 높이의 몫으로 둔다(읽기 · 쓰기는 CodeMirror 의 측정 차례에). */
  private fit() {
    this.view.requestMeasure({
      key: this,
      read: (view) => view.dom.getBoundingClientRect().height,
      write: (height) => {
        if (height > 0) this.dom.style.height = `${Math.round(height * this.share)}px`;
      },
    });
  }

  /** 위 경계를 끌어 몫을 바꾼다. */
  private drag(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const win = this.view.dom.ownerDocument.defaultView!;
    (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const rect = this.view.dom.getBoundingClientRect();
      if (rect.height <= 0) return;
      const share = (rect.bottom - ev.clientY) / rect.height;
      this.share = Math.min(PANEL_SHARE.max, Math.max(PANEL_SHARE.min, share));
      this.fit();
    };
    const up = () => {
      win.removeEventListener("pointermove", move);
      win.removeEventListener("pointerup", up);
    };
    win.addEventListener("pointermove", move);
    win.addEventListener("pointerup", up);
  }

  /** 편집기 스크롤을 지금 자리에 붙잡는다 — 돌려준 함수를 부르면 그 자리로 되돌린다(패널을 다시 그린 뒤). */
  private holdScroll(): () => void {
    const snapshot = this.view.scrollSnapshot();
    return () => {
      if (!this.destroyed) this.view.dispatch({ effects: snapshot });
    };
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
      nameMarker(target, title);
    } catch (e) {
      if (this.destroyed) return;
      // 옛 목적지를 남기지 않는다 — 글 · 환경이 바뀌어 풀지 못하면 앞서 풀린 URL 은 이제 틀린 것이다(델타 리뷰 R4).
      const title = T.resolveFailed(e instanceof Error ? e.message : String(e), machine);
      nameMarker(target, title);
    }
  }

  /** ▶ 을 눌렀다 — 그 줄의 블록 하나를 보낸다. 늦게 온 앞 응답은 버린다. */
  async send(line: number): Promise<void> {
    const seq = ++this.seq;
    // 패널을 다시 그릴 때마다 편집기 스크롤을 그리기 전 자리에 둔다(V1 실기 2회차 O-11 — 맨 위로 돌아갔다). 응답 때는 그때 자리를
    // 새로 찍는다 — 기다리는 동안 사람이 옮긴 스크롤을 보내기 전 자리로 되돌리지 않게(리뷰 R-8).
    this.shown = { kind: "sending" };
    this.renderKeepingScroll();
    try {
      const response = await this.host.send(this.request(line));
      if (seq !== this.seq || this.destroyed) return;
      this.shown = { kind: "done", response };
    } catch (e) {
      if (seq !== this.seq || this.destroyed) return;
      this.shown = { kind: "failed", message: e instanceof Error ? e.message : String(e) };
    }
    this.renderKeepingScroll();
  }

  private renderKeepingScroll() {
    const restore = this.holdScroll();
    this.render();
    restore();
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
      const b = el(
        "button",
        { type: "button", role: "tab", class: "pw-http-tab", "data-http-tab": id },
        label,
      );
      b.setAttribute("aria-selected", String(this.tab === id));
      b.addEventListener("click", () => {
        this.tab = id;
        this.renderKeepingScroll();
      });
      tabs.append(b);
    }
    this.result.append(tabs);
    if (this.tab === "headers") {
      const table = el("table", { class: "pw-http-headers", "data-http-headers": "" });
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
    this.view.scrollDOM.removeEventListener("wheel", this.dropHold);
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
  // 색은 테마 토큰만(다크 · 라이트 모두 — 실기 F-7: 다크 테마에서 흰 바탕이었다). CodeMirror 의 패널 틀(`.cm-panels`)도 덮는다.
  ".cm-panels-bottom:has(> .pw-http-panel)": {
    backgroundColor: "var(--pw-ui-panelBackground)",
    color: "var(--pw-ui-foreground)",
    borderTop: "none",
  },
  ".pw-http-panel": {
    display: "flex",
    flexDirection: "column",
    minHeight: "0",
    fontSize: "var(--text-ui-sm)",
    backgroundColor: "var(--pw-ui-panelBackground)",
    color: "var(--pw-ui-foreground)",
  },
  ".pw-http-resize": {
    flex: "none",
    height: "4px",
    cursor: "row-resize",
    borderTop: "1px solid var(--pw-ui-border)",
    borderBottom: "1px solid var(--pw-ui-border)",
  },
  ".pw-http-inner": { flex: "1 1 0", minHeight: "0", overflow: "auto", padding: "4px 8px" },
  ".pw-http-bar": { display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" },
  ".pw-http-bar select": {
    backgroundColor: "var(--pw-ui-background)",
    color: "var(--pw-ui-foreground)",
    border: "1px solid var(--pw-ui-border)",
    borderRadius: "2px",
  },
  ".pw-http-muted, .pw-http-hint": { color: "var(--pw-ui-mutedForeground)" },
  // 경고 · 오류는 진단 토큰 색의 왼쪽 막대로 가른다(리뷰 R-9 — 강조색이 아니라). 진단 토큰은 그래픽 대비(3:1)만 보장하므로 글자는
  // 전경색 그대로 둔다(lsp/outside-sources.tsx 의 경고 표지와 같은 꼴).
  ".pw-http-warning, .pw-http-error": {
    fontWeight: "600",
    color: "var(--pw-ui-foreground)",
    paddingLeft: "6px",
    borderLeft: "2px solid var(--pw-diagnostic-warning)",
  },
  ".pw-http-error": { borderLeftColor: "var(--pw-diagnostic-error)" },
  ".pw-http-status": { fontWeight: "600", margin: "2px 0" },
  ".pw-http-body": { whiteSpace: "pre-wrap", margin: "4px 0", fontFamily: "inherit" },
  // 본문 · 머리 탭: DB 콘솔의 결과 탭과 같은 꼴(고른 탭은 바탕색, 탭 사이 틈 — 「본문머리」 로 붙어 보이지 않게).
  ".pw-http-tabs": { display: "flex", gap: "2px", margin: "4px 0" },
  ".pw-http-tab": {
    border: "none",
    borderRadius: "2px",
    padding: "0 8px",
    background: "transparent",
    color: "inherit",
    font: "inherit",
    cursor: "pointer",
  },
  ".pw-http-tab:hover": { backgroundColor: "var(--pw-ui-hoverBackground)" },
  ".pw-http-tab[aria-selected=true]": { backgroundColor: "var(--pw-ui-activeBackground)" },
  ".pw-http-headers": { borderCollapse: "collapse" },
  ".pw-http-headers th, .pw-http-headers td": {
    textAlign: "left",
    verticalAlign: "top",
    padding: "1px 12px 1px 0",
    borderBottom: "1px solid var(--pw-ui-border)",
    wordBreak: "break-all",
  },
  ".pw-http-headers th": {
    fontWeight: "600",
    whiteSpace: "nowrap",
    color: "var(--pw-ui-mutedForeground)",
  },
});

// 같은 호스트 · 문서에는 같은 확장을 돌려준다. 편집기는 context(외관 · 글꼴 · 읽기 전용 …)가 바뀔 때마다 기능의 확장을 다시
// 불러 칸을 다시 채우는데(editor/extensions/index.ts `reconfigureEditor`), 새로 만든 `showPanel.of(…)` 는 CodeMirror 에 다른 패널로
// 보여 패널을 버리고 새로 만든다 — 받은 응답 · 고른 환경 · TLS 체크가 첫 안내로 돌아갔다(V1 실기 3회차 F-8, 테마를 바꾸면). 열쇠는
// 호스트(창이 다시 걸면 새 호스트 — 그때는 새로 만든다)와 문서 · 워크트리 · 언어다.
const runners = new WeakMap<EditorHttp, Map<string, Extension>>();

/** 실행기가 걸린 문서의 ▶ 거터 · 응답 패널. `language` 는 확장의 언어 id. 같은 인자에는 같은 확장이다(위 주석). */
export function httpRunner(
  host: EditorHttp,
  path: string,
  worktree: string | undefined,
  language: string,
): Extension {
  let byDoc = runners.get(host);
  if (!byDoc) {
    byDoc = new Map();
    runners.set(host, byDoc);
  }
  const key = JSON.stringify([path, worktree ?? null, language]);
  let made = byDoc.get(key);
  if (!made) {
    made = makeRunner(host, path, worktree, language);
    byDoc.set(key, made);
  }
  return made;
}

function makeRunner(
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
