// 파일 조작의 대화상자(M1-21): 이름 묻기(새 파일 · 새 폴더 · 이름 바꾸기)와 확인(삭제 · 영구 삭제). 무엇을 묻고 답대로 무엇을
// 하는지는 file-ops.ts 가 정하고, 여기는 묻기만 한다. Esc 로 닫거나 바깥을 누르면 취소다 — 되돌릴 수 없는
// 확인만 바깥을 눌러도 남는다(ui/dialog.tsx). 한글 조합 중의 Enter 는 조합을 끝낼 뿐 확인이 아니다.

import { Field, TextInput } from "@develma/ui";
import { type ReactNode, useCallback, useRef, useState } from "react";

import { Button } from "../ui/button";
import { ConfirmDialog, Dialog } from "../ui/dialog";
import { isComposingKey } from "../ui/ime";
import type { ConfirmQuestion, NameQuestion } from "./file-ops";
import { useFileTreeStrings } from "./strings";
import { TargetMachineLine } from "../checkout/machine-mark";

/** 처음 고를 범위: 이름 바꾸기는 마지막 `.` 앞까지(`.gitignore` 처럼 점으로 시작하면 전부). */
export function stemRange(name: string): [number, number] {
  const dot = name.lastIndexOf(".");
  return [0, dot > 0 ? dot : name.length];
}

function NameDialog({
  question,
  onAnswer,
}: {
  question: NameQuestion;
  onAnswer(name: string | undefined): void;
}) {
  const T = useFileTreeStrings().ops;
  const [name, setName] = useState(question.initial);
  // 처음에는 빈 이름을 탓하지 않는다 — 친 뒤에 지웠을 때부터.
  const [touched, setTouched] = useState(false);
  const problem = question.validate(name);
  const submit = () => {
    setTouched(true);
    if (!problem) onAnswer(name);
  };
  return (
    <Dialog
      size="sm"
      isDismissable
      title={question.title}
      onClose={() => onAnswer(undefined)}
      footer={
        <>
          <Button size="md" onClick={() => onAnswer(undefined)}>
            {T.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={touched && problem !== undefined}
            onClick={submit}
          >
            {T.ok}
          </Button>
        </>
      }
    >
      <div data-testid="file-name-dialog">
        <Field
          label={T.name.label}
          description={question.hint}
          isInvalid={touched && problem !== undefined}
          errorMessage={<span role="alert">{problem}</span>}
        >
          <TextInput
            autoFocus
            value={name}
            spellCheck={false}
            onFocus={(e) => {
              if (!question.selectStem) return;
              const [from, to] = stemRange(question.initial);
              e.currentTarget.setSelectionRange(from, to);
            }}
            onChange={(e) => {
              setName(e.target.value);
              setTouched(true);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || isComposingKey(e.nativeEvent)) return;
              e.preventDefault();
              submit();
            }}
          />
        </Field>
      </div>
    </Dialog>
  );
}

function AskConfirm({
  question,
  onAnswer,
}: {
  question: ConfirmQuestion;
  onAnswer(ok: boolean): void;
}) {
  const T = useFileTreeStrings().ops;
  return (
    <ConfirmDialog
      title={question.title}
      description={
        <span data-testid="file-confirm-dialog" className="whitespace-pre-line">
          {question.body}
        </span>
      }
      confirmLabel={question.confirm}
      cancelLabel={T.cancel}
      danger={question.danger === true}
      onAnswer={onAnswer}
    >
      <TargetMachineLine />
      {question.warning && (
        <p role="alert" className="whitespace-pre-line text-ui-warning">
          {question.warning}
        </p>
      )}
    </ConfirmDialog>
  );
}

type Asked =
  | { kind: "name"; question: NameQuestion; answer(name: string | undefined): void }
  | { kind: "confirm"; question: ConfirmQuestion; answer(ok: boolean): void };

/** 이름 묻기 · 확인을 묻는 함수와 그 대화상자. `element` 를 그린다. 한 번에 하나만 묻는다 — 떠 있는 동안의 질문은 곧바로 취소다. */
export function useFileDialogs(): {
  askName(question: NameQuestion): Promise<string | undefined>;
  confirm(question: ConfirmQuestion): Promise<boolean>;
  element: ReactNode;
} {
  const [asked, setAsked] = useState<Asked>();
  const open = useRef(false);
  const ask = useCallback(
    <T,>(make: (answer: (value: T) => void) => Asked, cancelled: T) =>
      new Promise<T>((resolve) => {
        if (open.current) return resolve(cancelled);
        open.current = true;
        setAsked(
          make((value) => {
            open.current = false;
            setAsked(undefined);
            resolve(value);
          }),
        );
      }),
    [],
  );
  const askName = useCallback(
    (question: NameQuestion) =>
      ask<string | undefined>((answer) => ({ kind: "name", question, answer }), undefined),
    [ask],
  );
  const confirm = useCallback(
    (question: ConfirmQuestion) =>
      ask<boolean>((answer) => ({ kind: "confirm", question, answer }), false),
    [ask],
  );
  const element =
    asked?.kind === "name" ? (
      <NameDialog question={asked.question} onAnswer={asked.answer} />
    ) : asked?.kind === "confirm" ? (
      <AskConfirm question={asked.question} onAnswer={asked.answer} />
    ) : undefined;
  return { askName, confirm, element };
}
