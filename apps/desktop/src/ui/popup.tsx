// 찾기 팝업의 틀(10-ui 「다이얼로그 · 팝업 목록」): 창 위쪽에 뜨고, 바깥을 누르거나 Esc 로 닫히고, 제목 줄 · 단추 줄이 없다. 여닫기 · 포커스
// 가두기 · 돌려주기 · 조합 중의 Esc 는 `@develma/ui` 가 맡는다. 목록과 고르기는 부르는 쪽의 `cmdk` 다(결정 UM-D3).

import { ModalShell } from "@develma/ui";
import type { ReactNode } from "react";

/** 팝업의 검색 칸(`Command.Input`). 테두리는 아래 선 하나이고 포커스를 받으면 강조색이 된다. */
export const POPUP_INPUT =
  "w-full border-b border-ui-border bg-transparent px-3 py-2 outline-none placeholder:text-ui-muted-foreground focus:border-ui-accent";

const WIDTHS = {
  md: "w-[520px]",
  lg: "w-[640px]",
  xl: "w-[760px]",
};

/** 떠 있는 팝업. 닫는 것은 부르는 쪽이 그리지 않는 것이다. */
export function Popup({
  label,
  width = "md",
  onClose,
  children,
}: {
  /** 화면 읽기 프로그램에 읽히는 이름. */
  label: string;
  width?: keyof typeof WIDTHS;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <ModalShell
      isOpen
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      showCloseButton={false}
      flush
      aria-label={label}
      overlayClassName="fixed inset-0 flex items-start justify-center bg-black/20 pt-[12vh]"
      panelClassName={`${WIDTHS[width]} flex max-h-[80vh] max-w-[92vw] flex-col overflow-hidden rounded-md border border-ui-border bg-ui-panel text-ui-foreground shadow-lg`}
    >
      {/* `ModalShell` 은 속성을 넘기지 않는다. 시험 · 측정이 팝업을 찾는 표지다. */}
      <div data-popup={label} className="flex min-h-0 flex-col">
        {children}
      </div>
    </ModalShell>
  );
}
