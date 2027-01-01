// 화면 상단 중앙의 검색 팝업(10-ui 「화면 목록」 S5, S2 「검색 팝업과 같은 컴포넌트」). 액션 찾기(⌘⇧A)와 프로젝트 찾기(S2)가 함께 쓴다.
// cmdk 의 팝업에 앱의 겉모양과 자모 단위 비교를 입힌다 — 한글을 조합하는 동안에도 목록이 맞는다(packages/keymap hangul.ts).
// ↑↓ · Enter 는 cmdk 가, Esc 는 팝업의 틀(ui/popup.tsx)이 받는다. 조합을 확정하는 Enter 는 cmdk 가 고르지 않고(isComposing · keyCode
// 229 를 거른다), 조합을 취소하는 Esc 는 팝업을 닫지 않는다.

import { matchScore } from "@pitwall/keymap";
import { Command } from "cmdk";
import type { ReactNode } from "react";

import { Popup, POPUP_INPUT } from "./popup";

export function searchFilter(value: string, search: string, keywords?: string[]): number {
  return Math.max(matchScore(value, search), ...(keywords ?? []).map((k) => matchScore(k, search)));
}

/** 목록 한 줄. 고른 줄은 cmdk 가 `data-selected` 를 단다. */
export const SEARCH_ITEM_CLASS =
  "flex h-[26px] cursor-default items-center gap-3 px-3 data-[disabled=true]:text-ui-muted-foreground data-[selected=true]:bg-ui-active";

/** 묶음의 제목. 줄의 글과 왼쪽 끝이 같다. cmdk 는 제목에 모양을 주지 않는다. */
export const GROUP_HEADING_CLASS =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-1 [&_[cmdk-group-heading]]:text-ui-sm [&_[cmdk-group-heading]]:text-ui-muted-foreground";

export function SearchPopup({
  open,
  onOpenChange,
  label,
  title,
  placeholder,
  empty,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** 화면 읽기 프로그램에 읽히는 이름. */
  label: string;
  /** 입력 칸 위의 제목 줄. 없으면 두지 않는다. */
  title?: ReactNode;
  placeholder: string;
  /** 맞는 줄이 없을 때. */
  empty: ReactNode;
  /** `Command.Item` · `Command.Group` · `Command.Separator`. */
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <Popup label={label} onClose={() => onOpenChange(false)}>
      <Command label={label} filter={searchFilter} loop>
        {title !== undefined && (
          <div className="truncate border-b border-ui-border px-3 py-1 text-center text-ui-sm text-ui-muted-foreground">
            {title}
          </div>
        )}
        <Command.Input autoFocus placeholder={placeholder} className={POPUP_INPUT} />
        <Command.List className="max-h-[320px] overflow-y-auto py-1">
          <Command.Empty className="px-3 py-2 text-ui-muted-foreground">{empty}</Command.Empty>
          {children}
        </Command.List>
      </Command>
    </Popup>
  );
}
