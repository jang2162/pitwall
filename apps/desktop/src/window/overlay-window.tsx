// 떠 있는 것(대화상자 · 메뉴 · 팝업)이 뜨는 창(docs/design/20-project-tabs.md 「에디터 탭의 새 창」). `@develma/ui` 와 react-aria 는 전역 `document` 의 body 에
// 띄우고 본 창의 크기로 자리를 잡는다. 앱의 공용 부품(ui/dialog.tsx · ui/popup.tsx · ui/context-menu.tsx)은 모두 여기를 지난다.
//
// - 대화상자와 팝업은 **연 순간 사람이 쓰던 창**에 뜨고, 떠 있는 동안 옮겨 다니지 않는다. 그 창이 사라지면 본 창에 다시 뜬다 — 답을 기다리는
//   것이 창과 함께 없어지지 않는다.
// - 새 창에 뜬 메뉴의 자리는 앱이 잡는다(`usePlaceInWindow`).

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { UNSAFE_PortalProvider } from "react-aria";
import { createPortal } from "react-dom";

import { currentDocument, onWindows, pageDocument, windowOf } from "./app-windows";

const OverlayDocument = createContext<Document | undefined>(undefined);

/** 이 화면이 든 문서. 떠 있는 것 안에서만 정해져 있다 — 그 밖에서는 본 창이다. */
export const useOverlayDocument = (): Document => useContext(OverlayDocument) ?? pageDocument;

/** 이 안의 부품이 `doc` 에 뜬다. */
export function OverlaysIn({ doc, children }: { doc(): Document; children: ReactNode }) {
  return <UNSAFE_PortalProvider getContainer={() => doc().body}>{children}</UNSAFE_PortalProvider>;
}

/**
 * 열린 순간 사람이 쓰던 창에 `children` 을 띄운다. 다른 떠 있는 것 안이면 그 창이다. 닫힌 채 그려 두는 것(메뉴)은 `open` 을 준다 — 열 때마다
 * 창을 다시 고르고, 닫히는 동안에는 있던 창에 남는다.
 */
export function InCurrentWindow({
  open = true,
  children,
}: {
  open?: boolean;
  children: ReactNode;
}) {
  const outer = useContext(OverlayDocument);
  const [own, setOwn] = useState(currentDocument);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOwn(currentDocument());
  }
  useEffect(
    () =>
      onWindows(() => {
        if (!windowOf(own)) setOwn(pageDocument);
      }),
    [own],
  );
  const doc = outer ?? own;
  return (
    <OverlayDocument value={doc}>
      <OverlaysIn doc={() => doc}>{children}</OverlaysIn>
    </OverlayDocument>
  );
}

/** 새 창에서만 쓰는 클래스(styles.css). react-aria 가 요소에 쓰는 자리를 이긴다. */
const PLACED = "pw-placed";
const GAP = 4;
const MIN_HEIGHT = 80;

/**
 * 새 창에 뜬 메뉴를 `anchor` 옆에 둔다. react-aria 는 본 창의 크기로 자리를 잡아 새 창의 밖으로 나가거나 엉뚱한 곳에 둔다. 돌려준 클래스를
 * 떠 있는 상자에 단다. 본 창에서는 아무것도 하지 않는다.
 */
export function usePlaceInWindow(
  anchor: () => { doc: Document; rect(): DOMRect; gap?: boolean } | undefined,
  open: boolean,
): string | undefined {
  const id = useId().replace(/\W/g, "");
  const mark = `${PLACED}-${id}`;
  const at = open ? anchor() : undefined;
  const doc = at && at.doc !== pageDocument ? at.doc : undefined;
  useEffect(() => {
    if (!doc || !at) return;
    const box = doc.querySelector<HTMLElement>(`.${mark}`);
    if (!box) return;
    const win = doc.defaultView!;
    const place = () => {
      const target = at.rect();
      const gap = at.gap ? GAP : 0;
      const { innerWidth, innerHeight } = win;
      const below = innerHeight - GAP - (target.bottom + gap);
      const above = target.top - gap - GAP;
      box.style.setProperty("--placed-max-height", `${Math.max(below, above, MIN_HEIGHT)}px`);
      const { offsetWidth: width, offsetHeight: height } = box;
      const top =
        height <= below || below >= above ? target.bottom + gap : target.top - gap - height;
      const inside = (value: number, length: number, room: number) =>
        Math.max(GAP, Math.min(value, room - length - GAP));
      box.style.setProperty("--placed-left", `${inside(target.left, width, innerWidth)}px`);
      box.style.setProperty("--placed-top", `${inside(top, height, innerHeight)}px`);
    };
    place();
    const sized = new ResizeObserver(place);
    sized.observe(box);
    win.addEventListener("resize", place);
    return () => {
      sized.disconnect();
      win.removeEventListener("resize", place);
    };
    // 연 자리는 떠 있는 동안 바뀌지 않는다.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, mark]);
  return useMemo(() => (doc ? `${PLACED} ${mark}` : undefined), [doc, mark]);
}

/** 열린 순간 사람이 쓰던 창을 덮는 것(탭 전환기 · 최근 위치). 본 창이면 있는 자리에 그대로 그린다. */
export function OverWindow({ children }: { children: ReactNode }) {
  return (
    <InCurrentWindow>
      <Over>{children}</Over>
    </InCurrentWindow>
  );
}

function Over({ children }: { children: ReactNode }) {
  const doc = useOverlayDocument();
  return doc === pageDocument ? children : createPortal(children, doc.body);
}
