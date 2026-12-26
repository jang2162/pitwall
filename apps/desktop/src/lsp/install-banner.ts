// LSP 기능 `installBanner`(15-m4-plan M4-17 — `LSP_FEATURES` 의 한 줄): 열린 문서의 서버가 띄워지지 못한 까닭을 탭 위 배너(에디터 위쪽
// 패널 — 10-ui 「빈 상태 · 오류 상태」 의 배너 꼴, 디스크 배너와 같은 모양)로 보인다.
//
// - `notInstalled`(설치 패키지가 있고 `[lsp.<id>] install_prompt` 가 꺼지지 않음): 「<언어> 언어 서버 <이름>(<라이선스>)가 없다 —
//   [설치] [설정] [이 프로젝트에서 묻지 않기]」. [설치] 는 확인 흐름(라이선스 · 출처 다이얼로그 — 처음 한 번)을 지나 설치하고 그 서버를
//   다시 띄운다(허가를 다시 받는다). 「묻지 않기」 는 개인 파일(`project.local.toml`)에만 쓴다.
// - `runtimeMissing`: 「서버용 <도구> <판> 이상이 필요하다 — `mise install <도구>@<판>`(프로젝트 고정은 바꾸지 않는다)」. 설치
//   단추가 없다 — Pitwall 은 런타임을 설치하지 않는다(D26 · 결정 M4-D6).
// - `untrusted`: 「프로젝트를 신뢰해야 언어 서버를 켠다 [신뢰…]」.
// - `expired`(06-roadmap.md 결정 D86 — kotlin-server EAP 빌드의 30일 만료): 「<이름> 언어 서버가 만료됐다 … [업데이트]」. [업데이트] 는
//   확인 흐름을 지나 최신 판을 설치하고 그 서버를 다시 띄운다. 관리자는 만료된 서버를 스스로 다시 띄우지 않는다(재시작 폭주 없음).
//
// 상태는 창의 상태 표(status-window.ts)를 `doc.services` 로 찾아 본다 — 창이 붙지 않았으면(시험 · 파일 창) 배너가 없다. 라이선스 ·
// 서버 이름 같은 registry · 설정의 글은 `textContent` 로만 넣는다(HTML 로 해석하지 않는다).
//
// 다른 머신의 문서(18-m7-plan M7-31): `doc.services` 는 그 머신 길의 것이라 그 머신의 표를 찾는다 — 상태도 [설치] 도 그 머신 연결로
// 간다. 글 앞에 그 머신 이름을 붙인다. 그 머신의 링크가 끊기면 「연결 끊김」 이고 [설치] · [업데이트] · [묻지 않기] · [신뢰…] 가
// 꺼진다. 그 머신의 표는 창이 묶음을 읽은 뒤에 생길 수 있어 표가 생기기를 기다린다(`watchStatusWindow`).

import { type Panel, showPanel } from "@codemirror/view";

import { LOCAL_MACHINE } from "../checkout/checkout";
import type { LspEditorFeature } from "./features";
import type { LspDocument } from "./lsp-sessions";
import { type LspStatusWindow, docKey, servesDoc, watchStatusWindow } from "./status-window";
import { runtimeHint } from "../tools/install";
import { DOM_BUTTON } from "../ui/button";
import { setTooltip } from "../ui/tooltip-dom";

export interface BannerView {
  kind: "notInstalled" | "runtimeMissing" | "untrusted" | "expired";
  server: string;
  text: string;
  /** 그 머신의 링크가 끊겼다 — 글은 「연결 끊김」, 그 머신에 가는 단추는 꺼진다. */
  offline?: boolean;
  /** 단추(라벨, 동작). */
  buttons: { id: string; label: string; disabled?: boolean; run(): void }[];
}

/** 이 문서의 배너. 보일 것이 없으면 `undefined`. */
export function bannerFor(win: LspStatusWindow, doc: LspDocument): BannerView | undefined {
  if (!servesDoc(win, doc)) return undefined;
  const view = stateBanner(win, doc);
  if (!view) return undefined;
  if (!win.store.getState().offline) return { ...view, text: win.onMachine(view.text) };
  // 링크가 끊겼다: 마지막으로 읽은 상태의 배너를 「연결 끊김」 으로 — 그 머신에 가는 단추는 끈다(설정 창은 이 머신의 것이라 둔다).
  return {
    ...view,
    offline: true,
    text: win.strings().banner.offline(win.machineName()),
    buttons: view.buttons.map((b) => (b.id === "settings" ? b : { ...b, disabled: true })),
  };
}

function stateBanner(win: LspStatusWindow, doc: LspDocument): BannerView | undefined {
  const state = win.store.getState();
  const tracked = state.docs[docKey(doc)];
  const T = win.strings();
  const instances = tracked?.status?.instances ?? [];
  const untrusted = instances.find((i) => i.state.kind === "untrusted");
  if (untrusted)
    return {
      kind: "untrusted",
      server: untrusted.server,
      text: T.untrusted,
      // 창의 신뢰 액션은 이 머신 프로젝트의 것이다 — 다른 머신 문서에서는 그 머신의 미신뢰를 풀지 못해 단추를 두지 않는다(M7-31 리뷰
      // R4). 글은 머신 이름을 앞에 붙여 그 머신의 일임을 보인다(`onMachine`).
      buttons:
        win.machine === LOCAL_MACHINE
          ? [{ id: "trust", label: T.trust, run: () => win.trust() }]
          : [],
    };
  for (const instance of instances) {
    const s = instance.state;
    if (s.kind === "runtimeMissing") {
      const hint = runtimeHint(s.tool, s.needed);
      return {
        kind: "runtimeMissing",
        server: instance.server,
        text: T.runtimeMissing(hint.name, s.needed, hint.install),
        buttons: [],
      };
    }
    if (s.kind === "expired") {
      const server = instance.server;
      // Pitwall 설치본이 아닌 실행 파일(설정 경로 · 프로젝트 로컬 · PATH — 19-v1-plan.md V1-09): 해석 순서상 그쪽이 먼저라 업데이트가
      // 만료를 풀지 못한다. [업데이트] 대신 그 경로를 보인다.
      if (s.external)
        return {
          kind: "expired",
          server,
          text: T.popup.expiredExternal(server, s.external),
          buttons: [],
        };
      const installing = state.installing[server] === true;
      return {
        kind: "expired",
        server,
        text: installing ? T.banner.installing(server) : T.popup.expiredDetail(server),
        buttons: [
          {
            id: "update",
            label: T.popup.update,
            disabled: installing,
            run: () => void win.update(server, doc.worktree),
          },
        ],
      };
    }
    if (s.kind === "notInstalled" && s.mason) {
      const info = win.serverInfo(instance.server, doc.worktree);
      // 설정을 아직 읽지 못했으면 기다린다(묻지 않기로 한 서버를 잠깐이라도 보이지 않게).
      if (!info || !info.installPrompt) continue;
      const licenses = state.licenses[s.mason];
      const installing = state.installing[instance.server] === true;
      const server = instance.server;
      return {
        kind: "notInstalled",
        server,
        text: installing
          ? T.banner.installing(server)
          : T.banner.notInstalled(
              doc.language,
              server,
              licenses && licenses.length > 0 ? licenses.join(" · ") : undefined,
            ),
        buttons: [
          {
            id: "install",
            label: T.banner.install,
            disabled: installing,
            run: () => void win.install(server, doc.worktree),
          },
          { id: "settings", label: T.banner.settings, run: () => win.openSettings() },
          {
            id: "dontAsk",
            label: T.banner.dontAsk,
            disabled: installing,
            run: () => void win.dontAsk(server, doc.worktree),
          },
        ],
      };
    }
  }
  return undefined;
}

function bannerPanel(doc: LspDocument): Panel {
  const dom = document.createElement("div");
  dom.setAttribute("role", "status");
  dom.dataset.testid = "lsp-banner";
  dom.className =
    "pw-lsp-banner flex flex-none flex-wrap items-center gap-2 border-b border-ui-border bg-ui-panel px-2 py-1 text-ui-sm text-ui-foreground";
  dom.hidden = true;
  let win: LspStatusWindow | undefined;
  let release: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let unwatch: (() => void) | undefined;
  let shown = "";
  const render = () => {
    const view = win && bannerFor(win, doc);
    // 같은 내용이면 다시 그리지 않는다(포커스를 잃지 않게).
    const signature = view
      ? JSON.stringify([
          view.kind,
          view.text,
          view.offline,
          view.buttons.map((b) => [b.id, b.label, b.disabled]),
        ])
      : "";
    if (signature === shown) return;
    shown = signature;
    dom.replaceChildren();
    dom.hidden = !view;
    if (!view) return;
    dom.dataset.kind = view.kind;
    dom.dataset.server = view.server;
    dom.dataset.machine = win!.machine;
    if (view.offline) dom.dataset.link = "disconnected";
    else delete dom.dataset.link;
    const text = document.createElement("span");
    // 늘 한 줄이다 — 좁은 그룹에서 글이 단추 옆의 남은 폭으로 접히면 배너가 편집기를 가린다. 단추는 다 들어가지 않을 때만 꺾인다.
    text.className = "min-w-8 flex-1 truncate";
    text.textContent = view.text;
    setTooltip(text, view.text);
    dom.append(text);
    for (const b of view.buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `flex-none ${DOM_BUTTON}`;
      button.dataset.action = b.id;
      button.textContent = b.label;
      button.disabled = b.disabled === true;
      button.addEventListener("click", () => b.run());
      dom.append(button);
    }
  };
  return {
    dom,
    top: true,
    mount() {
      unwatch = watchStatusWindow(doc.services, (next) => {
        if (next === win) return;
        unsubscribe?.();
        release?.();
        unsubscribe = release = undefined;
        win = next;
        if (win && servesDoc(win, doc)) {
          release = win.track({ path: doc.path, language: doc.language, worktree: doc.worktree });
          unsubscribe = win.store.subscribe(render);
        }
        render();
      });
    },
    destroy() {
      unwatch?.();
      unsubscribe?.();
      release?.();
    },
  };
}

export const installBanner: LspEditorFeature = {
  id: "installBanner",
  extension: (_context, doc) => showPanel.of(() => bannerPanel(doc)),
};
