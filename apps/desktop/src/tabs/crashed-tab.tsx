// 웹뷰의 프로세스가 죽은 탭의 페이지(20-project-tabs.md 결정 PT-D6). Host 에 연결하지 않고 프로젝트를 읽지 않는다. 지금은 앱이 멈춰 보이지
// 않게 하는 최소한이다 — 탭 줄 · UI 언어 · 잃은 것의 안내는 PT-05 가 채운다(그래서 글이 영어 하나다: 번역은 Host 가 준다).

import { Button } from "../ui/button";
import { type TabsNative, tauriTabsNative } from "./native";

export function CrashedTab({ native = tauriTabsNative }: { native?: TabsNative }) {
  const failed = (e: unknown) => console.warn("[tabs] the crashed tab could not act", e);
  return (
    <main
      className="flex h-full flex-col items-center justify-center gap-3 bg-ui-background text-ui-foreground"
      data-tauri-drag-region
    >
      <p role="alert">
        This tab stopped unexpectedly. Unsaved edits and its local terminals were lost.
      </p>
      <div className="flex gap-2">
        <Button onClick={() => native.reload().catch(failed)}>Reload</Button>
        <Button onClick={() => native.close([native.self()]).catch(failed)}>Close tab</Button>
      </div>
    </main>
  );
}
