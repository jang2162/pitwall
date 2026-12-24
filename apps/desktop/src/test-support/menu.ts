// 메뉴가 닫히기를 기다린다. 고른 일은 메뉴가 사라지고 포커스가 돌아간 뒤에 한다(ui/context-menu.tsx) — 누른 직후에는 아직 하지 않았다.

import { act } from "react";
import { expect, vi } from "vitest";

export async function menuClosed(): Promise<void> {
  await act(async () => {
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
    // 포커스가 돌아가는 두 그림.
    await new Promise((r) => setTimeout(r, 60));
  });
}
