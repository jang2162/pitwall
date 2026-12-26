// 흐름 양식의 칸. 고침은 Host 를 거쳐 돌아오므로(flow-draft.ts) 글 칸은 치는 글을 자기가 쥐고, 보낸 고침이 모두 돌아온 뒤에만 바깥 값을
// 받는다 — 아니면 늦게 온 앞 글자가 그사이 친 글자를 지운다.
//
// **양식의 Enter 는 아무것도 저장하거나 실행하지 않는다.** Linux 의 웹뷰는 한글 조합을 끝내는 Enter 를 조합 중이 아닌 것으로 준다. 그래서
// `<form>` 을 쓰지 않는다.

import { Field, NativeSelect, Textarea, TextInput } from "@develma/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { MONO_TEXT } from "../ui/inputs";
import { type FlowModel, placeIn, type StepModel, valueOptions } from "./flow-model";
import { useFlowStrings } from "./strings";

/** 보낸 고침이 모두 돌아오기 전에는 바깥 값을 받지 않는 글. */
export function useLocalText(value: string, onCommit: (text: string) => Promise<void> | void) {
  const [text, setText] = useState(value);
  const [waiting, setWaiting] = useState(0);
  const seen = useRef(value);
  useEffect(() => {
    if (waiting > 0 || seen.current === value) return;
    seen.current = value;
    setText(value);
  }, [value, waiting]);
  const change = (next: string) => {
    setText(next);
    const sent = onCommit(next);
    if (!sent) return;
    setWaiting((n) => n + 1);
    void sent.catch(() => undefined).finally(() => setWaiting((n) => n - 1));
  };
  return [text, change] as const;
}

export interface TextFieldProps {
  label: string;
  value: string;
  onCommit(text: string): Promise<void> | void;
  description?: string;
  error?: string;
  mono?: boolean;
  /** 여러 줄이면 줄 수. */
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}

export function TextField({
  label,
  value,
  onCommit,
  description,
  error,
  mono,
  rows,
  placeholder,
  disabled,
}: TextFieldProps) {
  const [text, change] = useLocalText(value, onCommit);
  const common = {
    size: "sm" as const,
    value: text,
    onChange: (e: { target: { value: string } }) => change(e.target.value),
    style: mono ? MONO_TEXT : undefined,
    placeholder,
    disabled,
    spellCheck: false,
    autoCapitalize: "off",
    autoCorrect: "off",
  };
  return (
    <Field label={label} description={description} errorMessage={error} isInvalid={!!error}>
      {rows ? <Textarea {...common} rows={rows} /> : <TextInput {...common} />}
    </Field>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  children,
  description,
  error,
  disabled,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  children: ReactNode;
  description?: string;
  error?: string;
  disabled?: boolean;
}) {
  return (
    <Field label={label} description={description} errorMessage={error} isInvalid={!!error}>
      <NativeSelect
        size="sm"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </NativeSelect>
    </Field>
  );
}

/** 고르는 칸의 특별한 값. 파일에는 적히지 않는다. */
const TYPED = "#typed";
const ITEM = "#item";
const JSON_OF = "#json:";

/** 적힌 글을 고르는 칸의 값과 옆 칸의 글로 가른다. */
function split(text: string, known: ReadonlySet<string>): { choice: string; rest: string } {
  if (text === "") return { choice: "", rest: "" };
  if (known.has(text)) return { choice: text, rest: "" };
  const place = placeIn(text);
  const item = place && /^item\.(.+)$/.exec(place);
  if (item) return { choice: ITEM, rest: item[1]! };
  const json = place && /^steps\.([^.]+)\.json\.(.+)$/.exec(place);
  if (json) return { choice: JSON_OF + json[1]!, rest: json[2]! };
  return { choice: TYPED, rest: text };
}

/**
 * 값 하나: 앞 단계의 결과 · 입력값 · 항목에서 고르거나(그 밖은 직접 적는다). 앞이 아닌 단계의 값이 적혀 있으면 적힌 그대로 보인다 — 조용히
 * 지우거나 다른 값으로 바꾸지 않는다.
 */
export function ValueField({
  label,
  value,
  flow,
  step,
  item = false,
  lists = false,
  typed = true,
  none,
  error,
  description,
  onCommit,
  disabled,
}: {
  label: string;
  value: string;
  flow: FlowModel;
  step: StepModel;
  /** 항목마다 도는 단계의 매개변수다 — 항목의 칸을 고를 수 있다. */
  item?: boolean;
  /** 목록만 고른다(항목마다 실행). */
  lists?: boolean;
  /** 직접 적을 수 있다. */
  typed?: boolean;
  /** 비운 칸의 글. */
  none?: string;
  error?: string;
  description?: string;
  onCommit(text: string | null): Promise<void> | void;
  disabled?: boolean;
}) {
  const F = useFlowStrings();
  const options = valueOptions(flow, step.id, item ? { fields: [] } : undefined).filter(
    (o) => !lists || o.list,
  );
  const before = options.flatMap((o) =>
    o.say.kind === "json" ? [{ id: placeIn(o.text)!.split(".")[1]!, title: o.say.step }] : [],
  );
  const now = split(value, new Set(options.map((o) => o.text)));
  // 옆 칸이 필요한 것을 막 골랐으면 아직 적힌 것이 없다. 그동안만 여기서 쥔다. 치는 동안 같은 글이 목록에 생겨도 칸이 바뀌지 않는다.
  const [chosen, setChosen] = useState<string>();
  const choice = chosen ?? now.choice;
  const beside = choice === TYPED || choice === ITEM || choice.startsWith(JSON_OF);
  const rest =
    choice === now.choice
      ? now.rest
      : choice.startsWith(JSON_OF)
        ? (placeIn(value)?.split(".json.")[1] ?? "")
        : "";
  const pick = (next: string) => {
    if (next === TYPED || next === ITEM || next.startsWith(JSON_OF)) return setChosen(next);
    setChosen(undefined);
    void onCommit(next === "" ? null : next);
  };
  const write = (text: string) => {
    setChosen(choice);
    if (text === "") return onCommit(null);
    if (choice === ITEM) return onCommit(`\${item.${text}}`);
    if (choice.startsWith(JSON_OF))
      return onCommit(`\${steps.${choice.slice(JSON_OF.length)}.json.${text}}`);
    return onCommit(text);
  };
  return (
    <Field label={label} description={description} errorMessage={error} isInvalid={!!error}>
      <NativeSelect
        size="sm"
        value={choice}
        disabled={disabled}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="">{none ?? F.form.chooseValue}</option>
        {item && <option value={ITEM}>{F.form.itemOf}</option>}
        {options.map((o) => (
          <option key={o.text} value={o.text}>
            {F.value(o.say)}
          </option>
        ))}
        {before.map((s) => (
          <option key={s.id} value={JSON_OF + s.id}>
            {F.form.jsonOf(s.title)}
          </option>
        ))}
        {/* 이제 앞이 아닌 단계의 값: 고를 수는 없지만 무엇이 적혀 있는지는 보인다. */}
        {choice.startsWith(JSON_OF) && !before.some((s) => JSON_OF + s.id === choice) && (
          <option value={choice}>{value}</option>
        )}
        {(typed || choice === TYPED) && <option value={TYPED}>{F.form.typeValue}</option>}
      </NativeSelect>
      {beside && (
        <Beside
          key={choice}
          label={`${label}: ${choice === TYPED ? F.form.typeValue : F.form.fieldName}`}
          value={rest}
          onCommit={write}
          disabled={disabled}
        />
      )}
    </Field>
  );
}

function Beside({
  label,
  value,
  onCommit,
  disabled,
}: {
  label: string;
  value: string;
  onCommit(text: string): Promise<void> | void;
  disabled?: boolean;
}) {
  const [text, change] = useLocalText(value, onCommit);
  return (
    <TextInput
      size="sm"
      aria-label={label}
      value={text}
      disabled={disabled}
      style={MONO_TEXT}
      className="mt-1"
      spellCheck={false}
      onChange={(e) => change(e.target.value)}
    />
  );
}
