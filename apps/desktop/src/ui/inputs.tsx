// `@develma/ui` 의 입력 가운데 안에 단추가 든 것. 그 단추의 이름을 UI 언어로 준다(부품의 기본은 한국어다). 나머지 입력은 ui 의 것을
// 바로 쓴다.

import {
  PasswordInput as UiPasswordInput,
  type PasswordInputProps,
  SearchInput as UiSearchInput,
  type SearchInputProps,
} from "@develma/ui";

import { useAppStrings } from "../i18n/app-strings";

/**
 * 코드 · 커밋 메시지를 쓰는 `Textarea` 의 `style`.
 *
 * TODO(develma-ui): `Textarea` 에 고정폭 글꼴이 생기면 지운다. `className` 은 바깥 틀에 붙어 글에 닿지 않는다.
 */
export const MONO_TEXT = { fontFamily: "var(--font-mono)" } as const;

export function SearchInput(props: Omit<SearchInputProps, "clearLabel">) {
  return <UiSearchInput {...props} clearLabel={useAppStrings().parts.clearSearch} />;
}

export function PasswordInput(props: Omit<PasswordInputProps, "showLabel" | "hideLabel">) {
  const T = useAppStrings().parts;
  return <UiPasswordInput {...props} showLabel={T.showPassword} hideLabel={T.hidePassword} />;
}
