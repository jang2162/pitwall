// 그리다 난 오류를 받는 자리. 받는 것이 없으면 React 는 창의 모든 것을 지운다 — 툴 윈도우 하나의 오류로 편집하던 파일까지 사라지고 빈 화면만
// 남는다. 툴 윈도우와 에디터 탭마다 하나씩, 창의 몸통에 하나를 둔다(layout/project-window.tsx, App.tsx).

import { Component, type ReactNode } from "react";

import { useAppStrings } from "../i18n/app-strings";
import { Button } from "./button";

interface State {
  failed: boolean;
  error?: unknown;
}

export class PartBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { failed: false };

  private readonly retry = () => this.setState({ failed: false, error: undefined });

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown) {
    // 받은 오류는 전역 오류가 아니다. 다시 알려야 창의 로그에 남는다(ui-log.ts).
    reportError(error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <Failed error={this.state.error} onRetry={this.retry} />;
  }
}

function Failed({ error, onRetry }: { error: unknown; onRetry(): void }) {
  const T = useAppStrings().parts;
  return (
    <div
      role="alert"
      className="flex h-full flex-1 flex-col items-start gap-2 overflow-auto bg-ui-panel p-3 text-ui-base"
    >
      <p>{T.drawFailed}</p>
      <p className="break-words text-ui-sm text-ui-muted-foreground select-text" lang="en">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <Button onClick={onRetry}>{T.drawAgain}</Button>
    </div>
  );
}
