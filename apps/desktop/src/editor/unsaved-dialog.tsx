// 미저장 확인(12-m1-plan M1-13): 탭 · 창을 닫거나 앱을 끝내면 잃는 미저장 편집이 있을 때 [저장] [저장 안 함] [취소] 를 묻는다.
// 묻는 때와 답에 따라 하는 일은 작업 공간(editor-workspace.tsx 의 `closeTabs` · `confirmWindowClose`)이 정하고, 여기는 묻기만
// 한다. 바깥을 누르거나 Esc 로 닫으면 [취소] 다. 떠 있는 동안 창의 키맵은 쉰다(창 팝업 규칙, keymap-provider.tsx).

import { type ReactNode, useCallback, useId, useRef, useState } from "react";

import { useProjectStrings } from "../layout/strings";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { baseName } from "./editor-tabs";
import type { UnsavedAnswer } from "./editor-workspace";

function UnsavedDialog({
  paths,
  onAnswer,
}: {
  paths: readonly string[];
  onAnswer(answer: UnsavedAnswer): void;
}) {
  const T = useProjectStrings().editor.unsavedDialog;
  const body = useId();
  return (
    <Dialog
      size="md"
      isDismissable
      // Tab 의 차례가 [저장] → [저장 안 함] → [취소] 다(10-ui 「다이얼로그 · 팝업 목록」). 닫기 단추는 [취소] 와 같은 일이고 그 사이에 낀다.
      showCloseButton={false}
      testId="unsaved-dialog"
      title={T.title}
      aria-describedby={body}
      onClose={() => onAnswer("cancel")}
      footer={
        <>
          {/* macOS 의 차례 — [저장 안 함] 은 되돌릴 수 없어 danger 로 왼쪽에 떨어뜨리고, Enter 가 누르는 [저장] 이 primary 로 오른쪽
              끝이다(ui/button.tsx). */}
          <Button
            variant="danger"
            size="md"
            className="mr-auto"
            data-answer="discard"
            onClick={() => onAnswer("discard")}
          >
            {T.discard}
          </Button>
          <Button size="md" data-answer="cancel" onClick={() => onAnswer("cancel")}>
            {T.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            autoFocus
            data-answer="save"
            onClick={() => onAnswer("save")}
          >
            {T.save}
          </Button>
        </>
      }
    >
      <p id={body} className="whitespace-pre-line text-ui-muted-foreground">
        {T.body(...paths.map(baseName))}
      </p>
    </Dialog>
  );
}

/** 미저장 확인을 묻는 함수와 그 대화상자. `element` 를 창에 그린다. 한 번에 하나만 묻는다. */
export function useUnsavedPrompt(): {
  ask(paths: readonly string[]): Promise<UnsavedAnswer>;
  element: ReactNode;
} {
  const [question, setQuestion] = useState<{
    paths: readonly string[];
    answer(answer: UnsavedAnswer): void;
  }>();
  const open = useRef(false);
  const ask = useCallback(
    (paths: readonly string[]) =>
      new Promise<UnsavedAnswer>((resolve) => {
        if (open.current) return resolve("cancel");
        open.current = true;
        setQuestion({
          paths,
          answer: (answer) => {
            open.current = false;
            setQuestion(undefined);
            resolve(answer);
          },
        });
      }),
    [],
  );
  return {
    ask,
    element: question && <UnsavedDialog paths={question.paths} onAnswer={question.answer} />,
  };
}
