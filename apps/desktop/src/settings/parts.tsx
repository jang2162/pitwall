// 설정 창의 절이 함께 쓰는 틀. 모양은 `@develma/ui` 의 `SettingsGroup` 이고, 여기서는 앱이 쓰는 이름(제목 단계 · 접근명)만 잇는다.

import { SettingsGroup } from "@develma/ui";
import { type HTMLAttributes, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../ui/button";
import { pageDocument } from "../window/app-windows";

/** 흐린 도움말. */
export const NOTE = "text-ui-sm text-ui-muted-foreground";
export const ALERT = "text-ui-sm text-ui-danger";
export const WARNING = "text-ui-sm text-ui-warning";

/**
 * 줄 사이의 선. Tailwind 의 줄 사이 규칙(`divide` · `space`)은 쓰지 않는다 — WebKit 에서는 그 규칙 하나가 있는 것만으로 툴팁 · 메뉴 · 창이 뜰
 * 때마다 문서 전체의 스타일을 다시 계산한다. `:not` 안에 `:last-child` 를 넣은 꼴도 창을 겹쳐 띄운 뒤 같아진다(perf/screens/css-cost.mjs 가 잰다, ui/css-cost.test.ts 가 막는다).
 */
export const DIVIDED =
  "[&>*:nth-last-child(n+2)]:border-b [&>*:nth-last-child(n+2)]:border-ui-border";

/** 제목과 설명이 붙은 상자 하나. 안에는 `SettingsRow` 나 `Block` 을 둔다. */
export function Section({
  id,
  title,
  intro,
  children,
}: {
  /** 제목의 id. 절은 이 이름으로 읽힌다. */
  id: string;
  title: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      {/* 이름을 다는 것은 바깥의 `section` 이다. 안의 상자가 같은 이름의 묶음으로 한 번 더 읽히지 않게 한다. */}
      <SettingsGroup
        role={undefined}
        aria-labelledby={undefined}
        aria-describedby={undefined}
        title={
          <h2 id={id} className="text-ui-lg font-semibold">
            {title}
          </h2>
        }
        description={intro}
      >
        {children}
      </SettingsGroup>
    </section>
  );
}

/** 상자 안에서 한 줄(라벨 · 값)로 떨어지지 않는 내용의 자리. 여백은 `SettingsRow` 와 같다. */
export function Block({ children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className="flex flex-col gap-1 px-3 py-2">
      {children}
    </div>
  );
}

/** `SettingsRow` 의 `error`. 값을 바꾼 답으로 뒤늦게 나타나므로 바로 읽히게 한다. */
export function rowError(error: ReactNode): ReactNode {
  return error ? <span role="alert">{error}</span> : undefined;
}

/** 글 칸의 [적용]. 값을 바꿨을 때만 나온다 — 줄마다 늘 있으면 무엇을 더 해야 하는 화면으로 읽힌다. 칸의 Enter 는 늘 저장한다. */
export function ApplyButton({
  changed,
  busy,
  children,
}: {
  changed: boolean;
  busy: boolean;
  children: ReactNode;
}) {
  if (!changed) return null;
  return (
    <Button type="submit" disabled={busy}>
      {children}
    </Button>
  );
}

/**
 * 「기본값으로」 · [적용] 을 누른 뒤의 포커스. 그 단추는 저장하면 사라지므로, 포커스를 잃었으면 그 줄의 칸으로 옮긴다 — 키보드로 쓰는 사람이 긴 창에서
 * 자리를 잃지 않게. 그사이 다른 곳으로 갔으면 건드리지 않는다.
 */
export function useRowFocus() {
  const rowRef = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (done === 0) return;
    const at = pageDocument.activeElement;
    if (at !== null && at !== pageDocument.body) return;
    // [적용] 한 값에는 「기본값으로」 단추가 칸보다 앞에 생긴다.
    const row = rowRef.current;
    const field = row?.querySelector<HTMLElement>("input, select, textarea");
    (field ?? row?.querySelector<HTMLElement>("button"))?.focus();
  }, [done]);
  return {
    rowRef,
    keepFocus: async (saving: Promise<void>) => {
      await saving;
      setDone((n) => n + 1);
    },
  };
}
