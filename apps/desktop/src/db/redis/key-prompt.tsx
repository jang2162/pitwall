// 키 동작의 입력 다이얼로그(TTL 수정 · 이름 바꾸기): 칸 하나 + [취소] [바꾸기]. 바깥 ·
// Esc 는 취소, 한글 조합 중의 Enter 는 조합을 끝낼 뿐이다.
// 바꾸기 자체의 확인(등급 · 서버에 갈 명령)은 Host 의 `3001` 로 M3-19 다이얼로그가 따로 묻는다.

import { Field, TextInput } from "@develma/ui";
import { useRef, useState } from "react";

import { Button } from "../../ui/button";
import { isComposingKey } from "../../ui/ime";
import { MONO_TEXT } from "../../ui/inputs";
import { Dialog } from "../../ui/dialog";

export interface KeyPromptQuestion {
  title: string;
  label: string;
  initial: string;
  apply: string;
  cancel: string;
  /** 칸의 값이 틀렸으면 그 까닭(그동안 [바꾸기] 가 꺼진다). */
  check(value: string): string | undefined;
}

export function KeyPromptDialog({
  question,
  onAnswer,
}: {
  question: KeyPromptQuestion;
  onAnswer(value: string | undefined): void;
}) {
  const [value, setValue] = useState(question.initial);
  const picked = useRef(false);
  const problem = question.check(value);
  const submit = () => {
    if (problem === undefined) onAnswer(value);
  };
  return (
    <Dialog
      size="sm"
      isDismissable
      testId="redis-key-prompt"
      title={<span className="break-all">{question.title}</span>}
      onClose={() => onAnswer(undefined)}
      footer={
        <>
          <Button size="md" data-action="cancel" onClick={() => onAnswer(undefined)}>
            {question.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            data-action="apply"
            disabled={problem !== undefined}
            onClick={submit}
          >
            {question.apply}
          </Button>
        </>
      }
    >
      <Field
        label={question.label}
        isInvalid={problem !== undefined && value !== question.initial}
        errorMessage={problem}
      >
        <TextInput
          data-testid="redis-key-prompt-input"
          autoFocus
          // 옛 값을 고른 채 연다 — 바로 친 값이 옛 값 뒤에 붙지 않게.
          // 처음 한 번만이다. 다른 앱에 다녀와도 포커스가 다시 와, 치던 글이 골라진다.
          onFocus={(e) => {
            if (!picked.current) e.currentTarget.select();
            picked.current = true;
          }}
          value={value}
          spellCheck={false}
          autoComplete="off"
          style={MONO_TEXT}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || isComposingKey(e.nativeEvent)) return;
            e.preventDefault();
            submit();
          }}
        />
      </Field>
    </Dialog>
  );
}
