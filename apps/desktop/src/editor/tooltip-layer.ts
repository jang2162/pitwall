// 에디터 툴팁의 자리(15-m4-plan 「M4 에서 하지 않는 것」 의 「타이핑 지연 LSP 켬 − 끔」, 사람 결정 2026-11-13): 에디터의 툴팁(자동완성 · 호버 · 진단 · 시그니처 ·
// 코드 액션 · 이름 바꾸기 · git 거터)을 `.cm-editor` 안이 아니라 body 의 툴팁 층(`#pw-editor-tooltips`)에 그린다.
//
// - 까닭: 툴팁이 에디터 패널 안에 있으면 패널 경계에서 잘린다. 잘린 툴팁은 CodeMirror 툴팁 플러그인의 IntersectionObserver 가 키마다
//   비율 < 1 을 보고 50 ms 뒤 다시 재는 그리기를 걸어 다음 키의 프레임을 밀었다. 층에 두면 툴팁은 창 안에서 옆 툴 윈도우 · 분할
//   에디터 · 상태바 위로 겹쳐 뜬다(창 밖으로는 나가지 않는다 — CodeMirror 가 창 크기 안으로 맞춘다).
// - 겹침 순서: 층은 `z-index: TOOLTIP_LAYER_Z`(2000)다 — 패널 안의 `z-10` · `z-20`, dockview 의 탭(5 · 10)과 플로팅 그룹
//   (`999 + 2i`) 위. 창 안 모달(탭 전환기 · 탐색 팝업)과 blame 메뉴는 `OVERLAY_Z`(2100)로 층 위에 둔다. body 에 붙는 포털(
//   대화상자 · 메뉴 등 — `#root` 와 이 층이 아닌 body 의 자식)은 모두 `PORTAL_Z`(2200)다(styles.css 「창 위에 뜨는 층」 — 실기 F-2:
//   z-index 가 없던 때는 CodeMirror 패널의 배너가 대화상자를 가렸다). 모달이 열려 나머지가 막히면(`inert`) 층을 숨긴다
//   (styles.css 의 `#pw-editor-tooltips`).
// - 글자 선택: body 의 `user-select: none`(styles.css)을 층에서 푼다 — 호버 · 진단 글을 전처럼 끌어 골라 복사한다.
// - 보임: 에디터가 숨으면(다른 탭 · 비교 화면 — dockview 는 숨은 탭의 DOM 을 떼어 낸다) 툴팁도 숨긴다(`setTooltipsShown`). 전에는
//   툴팁이 `view.dom` 안이라 함께 떨어졌다.
// - 키맵 문맥: 에디터마다 호스트(`.pw-editor-tooltip-host`) 하나를 층에 두고, 에디터를 감싼 `data-keymap-context` ·
//   `data-tool-window` 를 호스트에 옮겨 적는다(뷰 갱신마다 — 툴팁은 갱신으로만 열린다) — 팝업 안(이름 바꾸기 칸 · 코드 액션 단추 ·
//   링크)에 포커스가 있을 때의 키가 전처럼 그 에디터의 문맥으로 처리된다(src/keymap/context.ts 는 포커스에서 가장 가까운 것을 본다).
//   포커스가 팝업 안일 때 「그 에디터」 는 `editorOfElement` 로 찾는다.
// - `view.dom` 에 단 이벤트 처리는 툴팁 안의 이벤트를 받지 못한다. 그것에 기대는 곳은 `tooltipHostOf` 로 호스트에도 단다
//   (lsp/navigation.ts 의 호버 `mouseleave`).
// - 범위: 편집기 확장(`editor/extensions/base.ts`)을 쓰는 메인 에디터와, 에디터 탭 안에 따로 만든 EditorView — DB 콘솔(base 를
//   쓴다) · DDL · diff(커밋 상세 · 비교 · 히스토리 · 스테이징 · git 거터 팝업 안) · 병합 세 칸 · 리비전 파일 · 외부 소스 · 디스크
//   비교(16-m5-plan M5-21). 따로 만든 뷰는 `editorTooltips()` 를 뷰마다 한 번 부르고(같은 값을 두 뷰에 넣으면 호스트를 나눠 써
//   한쪽이 내려갈 때 다른 쪽 툴팁도 걷힌다), 뷰를 만든 곳에서 `followTab` 으로 든 탭의 보임을 따른다 — 탭은 에디터 패널
//   (editor-panel.tsx)이 `TooltipTab` 으로 준다.
//   git 거터 팝업 안의 diff 는 `buildDiffView` 를 바로 불러 `DiffView` 의 `followTab` 을 지나지 않는다 — 탭을 따르지 않는다.
//   지금 diff 뷰는 툴팁을 내지 않아 그 호스트는 비어 있다. 안쪽 뷰가 툴팁을 내게 되면 거터 팝업 쪽에서 메인 에디터의 숨김을
//   따르게 한다.
// - 모달 안 에디터(찾기 미리보기 search/find-preview.tsx · 일괄 편집 미리보기 lsp/edit-preview.tsx)는 층에 넣지 않는다(메인 판정
//   2026-11-17): 모달 동안 층은 숨고(위 「겹침 순서」), 층은 대화상자 밖이라 툴팁을 누르면 바깥 누름이 되어 모달을 닫으며
//   포커스 트랩이 툴팁 안 단추로 포커스를 보내지 않는다. 지금 두 뷰에는 툴팁을 내는 확장이 없다 — 나중에 붙이면 그 툴팁은
//   대화상자 안에 그린다.

import type { Extension } from "@codemirror/state";
import { EditorView, tooltips, ViewPlugin } from "@codemirror/view";
import { createContext, useContext } from "react";

import { onSettle } from "../window/settle";
import { pageDocument } from "../window/app-windows";

export const TOOLTIP_LAYER_ID = "pw-editor-tooltips";
/** 패널 안의 겹침(`z-10` · `z-20`, dockview 탭 5 · 10, 플로팅 그룹 `999 + 2i`) 위, `OVERLAY_Z` 아래. */
export const TOOLTIP_LAYER_Z = 2000;
/** 툴팁 층 위에 올 창 안 겹침(탭 전환기 · 탐색 팝업 — `z-[2100]` — · blame 메뉴). */
export const OVERLAY_Z = 2100;
/** body 에 붙는 포털(대화상자 · 메뉴)의 겹침 — 창 안의 모든 겹침 위. styles.css 「창 위에 뜨는 층」 이 이 값을 쓴다. */
export const PORTAL_Z = 2200;
export const TOOLTIP_HOST_CLASS = "pw-editor-tooltip-host";

/** 옮겨 적는 속성 — 키맵의 포커스 층(src/keymap/context.ts)이 가장 가까운 것을 본다. */
const CARRIED = ["data-keymap-context", "data-tool-window"] as const;

const hosts = new WeakMap<EditorView, HTMLElement>();
/** 숨긴 에디터(`setTooltipsShown(view, false)`) — 다시 구성해 생긴 새 호스트도 따른다. */
const hidden = new WeakSet<EditorView>();
const views = new WeakMap<Element, EditorView>();

/** 문서의 툴팁 층. 없으면 `#root` 바로 뒤(없으면 body 끝)에 만든다 — 포털보다 앞에 있어야 모달이 그 위에 그려진다. */
export function tooltipLayer(doc: Document = pageDocument): HTMLElement {
  const found = doc.getElementById(TOOLTIP_LAYER_ID);
  if (found) return found;
  const layer = doc.createElement("div");
  layer.id = TOOLTIP_LAYER_ID;
  layer.style.position = "relative";
  layer.style.zIndex = String(TOOLTIP_LAYER_Z);
  const root = doc.getElementById("root");
  if (root?.parentElement === doc.body) root.after(layer);
  else doc.body.append(layer);
  return layer;
}

/** 에디터를 감싼 문맥 속성을 호스트에 옮겨 적는다(같으면 건드리지 않는다). */
function carry(view: EditorView, host: HTMLElement) {
  for (const name of CARRIED) {
    const value = view.dom.closest(`[${name}]`)?.getAttribute(name) ?? null;
    if (host.getAttribute(name) === value) continue;
    if (value === null) host.removeAttribute(name);
    else host.setAttribute(name, value);
  }
}

/** 에디터의 툴팁을 툴팁 층에 그린다. 뷰마다(다시 구성할 때도) 새 호스트를 만들고, 플러그인이 내려가면 걷는다. */
export function editorTooltips(): Extension {
  const host = document.createElement("div");
  host.className = TOOLTIP_HOST_CLASS;
  return [
    tooltips({ parent: host }),
    ViewPlugin.define((view) => {
      tooltipLayer(view.dom.ownerDocument).append(host);
      hosts.set(view, host);
      views.set(host, view);
      host.hidden = hidden.has(view);
      carry(view, host);
      // 편집기가 다른 창으로 옮겨졌다: 스타일과 창에서 듣는 것(스크롤 · 고른 글)을 그 문서의 것으로 바꾸고 툴팁도 따라간다.
      const settled = onSettle(() => {
        const doc = view.dom.ownerDocument;
        if (!doc.defaultView || view.root === doc) return;
        view.setRoot(doc);
        tooltipLayer(doc).append(host);
      });
      return {
        // 에디터가 DOM 에 붙거나 옮겨진 뒤의 첫 갱신에서 문맥을 다시 본다(툴팁은 갱신으로만 열린다).
        update: () => carry(view, host),
        destroy: () => {
          settled();
          if (hosts.get(view) === host) hosts.delete(view);
          host.remove();
        },
      };
    }),
  ];
}

/** 에디터가 보이는지에 맞춰 그 툴팁을 보이거나 숨긴다(다른 탭 · 비교 화면으로 에디터가 숨을 때). */
export function setTooltipsShown(view: EditorView, shown: boolean) {
  if (shown) hidden.delete(view);
  else hidden.add(view);
  const host = hosts.get(view);
  if (host) host.hidden = !shown;
}

/** 에디터의 툴팁 호스트(툴팁 층에 둔 것). 이 확장이 없는 뷰면 `undefined`. */
export function tooltipHostOf(view: EditorView): HTMLElement | undefined {
  return hosts.get(view);
}

/** 요소가 든 에디터 — 글자 영역이든 그 에디터의 툴팁 안이든. */
export function editorOfElement(el: Element | null | undefined): EditorView | undefined {
  if (!el) return undefined;
  const dom = el.closest(".cm-editor");
  if (dom instanceof HTMLElement) return EditorView.findFromDOM(dom) ?? undefined;
  const host = el.closest(`.${TOOLTIP_HOST_CLASS}`);
  return host ? views.get(host) : undefined;
}

/** 툴팁의 보임을 정하는 탭 — dockview 패널 api(`DockviewPanelApi`)가 이 꼴이다. */
export interface TooltipTabSource {
  readonly isVisible: boolean;
  onDidVisibilityChange(listener: (event: { isVisible: boolean }) => void): { dispose(): void };
}

/** 에디터 탭의 내용이 든 탭. 에디터 패널(editor-panel.tsx)이 준다 — 따로 만든 EditorView 가 `followTab` 에 넘긴다. */
export const TooltipTab = createContext<TooltipTabSource | undefined>(undefined);

/** 지금 그리는 내용이 든 에디터 탭. 탭 밖(대화상자 · 시험)이면 `undefined`. */
export function useTooltipTab(): TooltipTabSource | undefined {
  return useContext(TooltipTab);
}

/**
 * 뷰의 툴팁이 탭의 보임을 따르게 한다 — 탭이 가려지면(dockview 가 그 DOM 을 떼어 낸다) 툴팁도 숨는다(메인 에디터는
 * text-viewer.tsx 가 같은 일을 한다). 탭이 없으면 아무것도 하지 않는다. 그만 따르는 함수를 돌려준다.
 */
export function followTab(view: EditorView, tab: TooltipTabSource | undefined): () => void {
  if (!tab) return () => {};
  setTooltipsShown(view, tab.isVisible);
  const sub = tab.onDidVisibilityChange(({ isVisible }) => setTooltipsShown(view, isVisible));
  return () => sub.dispose();
}
