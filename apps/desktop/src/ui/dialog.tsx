// 앱의 대화상자(10-ui 「다이얼로그 · 팝업 목록」, 21-ui-migration 「대화상자」). 그리는 것은 `@develma/ui` 이고, 여기서는 떠 있는 동안 창의
// 키맵을 쉬게 하고(창 팝업 규칙, keymap-provider.tsx) 부품의 글을 UI 언어로 준다.
//
// 모양은 하나다: 창 가운데. 크기만 하는 일로 고른다 — 묻기 · 이름 하나 `sm`, 양식 `lg`, 목록과 미리보기를 오가는 것 `2xl` · `window`.
// 확인은 `ConfirmDialog` 다. 되돌릴 수 없으면 `danger` — [취소] 에서 시작하고 마지막 단추만 칠한 위험색이다.

import {
  ConfirmDialog as UiConfirmDialog,
  Dialog as UiDialog,
  type DialogProps as UiDialogProps,
} from "@develma/ui";
import { type ReactNode, useId } from "react";

import { useAppStrings } from "../i18n/app-strings";
import { useKeymapPopup } from "../keymap/keymap-provider";
import { Button } from "./button";
import { useRadixGone } from "./radix-dialog";

export interface DialogProps extends Pick<
  UiDialogProps,
  | "size"
  | "title"
  | "footer"
  | "headerEnd"
  | "nav"
  | "flush"
  | "returnFocusRef"
  | "isDismissable"
  | "aria-describedby"
> {
  children: ReactNode;
  /** Esc · 닫기 단추. */
  onClose(): void;
}

/** 떠 있는 대화상자. 닫는 것은 부르는 쪽이 그리지 않는 것이다. */
export function Dialog({ onClose, children, ...rest }: DialogProps) {
  useKeymapPopup(true);
  const T = useAppStrings().parts;
  return (
    <UiDialog
      {...rest}
      isOpen={useRadixGone()}
      onOpenChange={(open) => !open && onClose()}
      closeLabel={T.close}
      maximizeLabel={T.maximize}
    >
      {children}
    </UiDialog>
  );
}

/**
 * 하나를 묻는 확인. 답은 한 번 온다(닫으면 `false`).
 *
 * 되돌릴 수 없는 것이 아니면 Enter 가 확인이다 — ui 의 `ConfirmDialog` 는 늘 [취소] 에서 시작해, 트리에서 ⌫ 뒤 Enter 로 지우던 손이 매번
 * 취소를 누른다.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger = false,
  onAnswer,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** 되돌릴 수 없는 일인가. */
  danger?: boolean;
  onAnswer(ok: boolean): void;
  children?: ReactNode;
}) {
  const descriptionId = useId();
  if (danger)
    return (
      <DangerConfirm {...{ title, description, confirmLabel, cancelLabel, onAnswer }}>
        {children}
      </DangerConfirm>
    );
  return (
    <Dialog
      size="sm"
      isDismissable
      title={title}
      aria-describedby={description ? descriptionId : undefined}
      onClose={() => onAnswer(false)}
      footer={
        <>
          <Button size="md" onClick={() => onAnswer(false)}>
            {cancelLabel}
          </Button>
          <Button variant="primary" size="md" autoFocus onClick={() => onAnswer(true)}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {description && (
          <div id={descriptionId} className="text-ui-muted-foreground">
            {description}
          </div>
        )}
        {children}
      </div>
    </Dialog>
  );
}

function DangerConfirm({
  onAnswer,
  children,
  ...rest
}: {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onAnswer(ok: boolean): void;
  children?: ReactNode;
}) {
  useKeymapPopup(true);
  return (
    <UiConfirmDialog
      {...rest}
      isOpen={useRadixGone()}
      tone="danger"
      // 답하면 부르는 쪽이 이 창을 치운다. 부품이 스스로 한 번 더 닫으면 그사이 새로 연 물음에 「취소」 로 답한다.
      closesOnConfirm={false}
      onConfirm={() => onAnswer(true)}
      onOpenChange={(open) => !open && onAnswer(false)}
    >
      {children}
    </UiConfirmDialog>
  );
}
