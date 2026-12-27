// 잠긴 단추의 글(ui/armed.ts). 자물쇠는 글 앞의 비워 둔 자리에 얹는다 — 풀리며 사라져도 단추의 너비가 그대로다. 너비가 줄면 오른쪽에 맞춘 단추 줄이
// 밀려, 풀리는 순간에 누른 [거절] 이 옆 빈자리로 빗나간다.

import { Lock } from "lucide-react";
import type { ReactNode } from "react";

export function LockLabel({
  locked,
  testId,
  children,
}: {
  locked: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <span className="relative flex min-w-0 px-2">
      {/* 누름을 받으면 react-aria 가 사라진 요소의 누름을 살려 내므로 단추가 받게 한다. */}
      {locked && (
        <Lock
          size={12}
          aria-hidden
          data-testid={testId}
          className="pointer-events-none absolute inset-y-0 left-[-6px] my-auto"
        />
      )}
      <span className="truncate">{children}</span>
    </span>
  );
}
