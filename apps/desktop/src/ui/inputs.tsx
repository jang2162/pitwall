// `@develma/ui` 의 입력 가운데 안에 단추가 든 것. 그 단추의 이름을 UI 언어로 준다(부품의 기본은 한국어다). 나머지 입력은 ui 의 것을
// 바로 쓴다.

import {
  PasswordInput as UiPasswordInput,
  type PasswordInputProps,
  SearchInput as UiSearchInput,
  type SearchInputProps,
} from "@develma/ui";

import { useAppStrings } from "../i18n/app-strings";

export function SearchInput(props: Omit<SearchInputProps, "clearLabel">) {
  return <UiSearchInput {...props} clearLabel={useAppStrings().parts.clearSearch} />;
}

export function PasswordInput(props: Omit<PasswordInputProps, "showLabel" | "hideLabel">) {
  const T = useAppStrings().parts;
  return <UiPasswordInput {...props} showLabel={T.showPassword} hideLabel={T.hidePassword} />;
}
