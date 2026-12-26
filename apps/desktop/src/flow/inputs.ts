// 실행 확인 창의 입력값. 글로 치고, 보낼 때 형식대로 바꾼다. 맞는지는 Host 가 다시 본다(`pattern` 도 Host 만 안다).

import type { JsonValue } from "@pitwall/rpc-client";

import type { InputModel } from "./flow-model";

export type InputTexts = Readonly<Record<string, string>>;

export const firstInputs = (inputs: readonly InputModel[]): InputTexts =>
  Object.fromEntries(
    inputs.map((i) => [
      i.id,
      i.default === undefined || i.default === null
        ? i.type === "boolean"
          ? "false"
          : ""
        : String(i.default),
    ]),
  );

/** 보낼 값. 틀린 칸이 있으면 그 이름들. 비운 선택 칸은 보내지 않는다. */
export function sentInputs(
  inputs: readonly InputModel[],
  texts: InputTexts,
): { values: Record<string, JsonValue>; wrong: string[] } {
  const values: Record<string, JsonValue> = {};
  const wrong: string[] = [];
  for (const { id, type, required } of inputs) {
    const text = texts[id] ?? "";
    if (text === "") {
      if (required) wrong.push(id);
    } else if (type === "string") values[id] = text;
    else if (type === "boolean") values[id] = text === "true";
    else {
      const ok = (type === "integer" ? /^-?\d+$/ : /^-?\d+(\.\d+)?$/).test(text.trim());
      const n = Number(text);
      // 자바스크립트의 수로 담지 못하는 정수는 다른 값이 되어 나간다.
      if (!ok || (type === "integer" && !Number.isSafeInteger(n))) wrong.push(id);
      else values[id] = n;
    }
  }
  return { values, wrong };
}
