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
import { type ReactNode, useEffect, useId, useRef } from "react";

import { useAppStrings } from "../i18n/app-strings";
import { useKeymapPopup } from "../keymap/keymap-provider";
import { InCurrentWindow, useOverlayDocument } from "../window/overlay-window";
import { Button } from "./button";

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
  | "isKeyboardDismissDisabled"
  | "showCloseButton"
  | "aria-describedby"
> {
  children: ReactNode;
  /** Esc · 닫기 단추. */
  onClose(): void;
  /** 시험 · 검사가 이 창을 찾는 이름. */
  testId?: string;
  /** 창 요소에 더 달 `data-*`. */
  marks?: Readonly<Record<`data-${string}`, string>>;
}

/** 창 요소에 `data-testid` 를 단다. ui 의 창은 속성을 넘기지 않는다. */
function Mark({ testId, marks }: Pick<DialogProps, "testId" | "marks">) {
  return (
    <span
      hidden
      ref={(el) => {
        const dialog = el?.closest("[role=dialog], [role=alertdialog]");
        for (const [name, value] of Object.entries({ "data-testid": testId, ...marks }))
          if (value !== undefined) dialog?.setAttribute(name, value);
      }}
    />
  );
}

/** 두 번 누르기로 보는 사이(ms). 운영체제의 기본값과 같다. */
const DOUBLE_PRESS_MS = 500;

/**
 * 마지막으로 누른 것이 창이 뜨자마자 바깥을 누른 것인가. 창을 여는 단추를 두 번 누르면 둘째가 바깥에 떨어져, 막 뜬 창이 아무 일도 없던
 * 것처럼 사라진다.
 */
function useEarlyPressOutside(): () => boolean {
  const early = useRef(false);
  const doc = useOverlayDocument();
  useEffect(() => {
    const openedAt = performance.now();
    const onPress = (e: PointerEvent) => {
      const inside = e.target instanceof Element && e.target.closest("[role=dialog]") !== null;
      early.current = !inside && performance.now() - openedAt < DOUBLE_PRESS_MS;
    };
    // 바깥을 누른 뒤의 Esc 는 닫는다.
    const onKey = () => {
      early.current = false;
    };
    doc.addEventListener("pointerdown", onPress, true);
    doc.addEventListener("keydown", onKey, true);
    return () => {
      doc.removeEventListener("pointerdown", onPress, true);
      doc.removeEventListener("keydown", onKey, true);
    };
  }, [doc]);
  return () => early.current;
}

/** 떠 있는 대화상자. 닫는 것은 부르는 쪽이 그리지 않는 것이다. */
export function Dialog(props: DialogProps) {
  return (
    <InCurrentWindow>
      <DialogHere {...props} />
    </InCurrentWindow>
  );
}

function DialogHere({ onClose, children, testId, marks, ...rest }: DialogProps) {
  useKeymapPopup(true);
  const isEarlyPressOutside = useEarlyPressOutside();
  const T = useAppStrings().parts;
  return (
    <UiDialog
      {...rest}
      isOpen
      onOpenChange={(open) => !open && !isEarlyPressOutside() && onClose()}
      closeLabel={T.close}
      maximizeLabel={T.maximize}
    >
      {(testId || marks) && <Mark testId={testId} marks={marks} />}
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
  blocked = false,
  testId,
  onAnswer,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** 되돌릴 수 없는 일인가. */
  danger?: boolean;
  /** 확인할 수 없다 — 확인 단추를 끄고 [취소] 에서 시작한다. */
  blocked?: boolean;
  testId?: string;
  onAnswer(ok: boolean): void;
  children?: ReactNode;
}) {
  const descriptionId = useId();
  if (danger)
    return (
      <InCurrentWindow>
        <DangerConfirm
          {...{ title, description, confirmLabel, cancelLabel, blocked, testId, onAnswer }}
        >
          {children}
        </DangerConfirm>
      </InCurrentWindow>
    );
  return (
    <Dialog
      size="sm"
      isDismissable
      title={title}
      testId={testId}
      aria-describedby={description ? descriptionId : undefined}
      onClose={() => onAnswer(false)}
      footer={
        <>
          <Button size="md" autoFocus={blocked} onClick={() => onAnswer(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            size="md"
            autoFocus={!blocked}
            disabled={blocked}
            onClick={() => onAnswer(true)}
          >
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
  blocked,
  testId,
  onAnswer,
  children,
  ...rest
}: {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  blocked: boolean;
  testId: string | undefined;
  onAnswer(ok: boolean): void;
  children?: ReactNode;
}) {
  useKeymapPopup(true);
  return (
    <UiConfirmDialog
      {...rest}
      isOpen
      tone="danger"
      isConfirmDisabled={blocked}
      // 답하면 부르는 쪽이 이 창을 치운다. 부품이 스스로 한 번 더 닫으면 그사이 새로 연 물음에 「취소」 로 답한다.
      closesOnConfirm={false}
      onConfirm={() => onAnswer(true)}
      onOpenChange={(open) => !open && onAnswer(false)}
    >
      {testId && <Mark testId={testId} />}
      {children}
    </UiConfirmDialog>
  );
}
