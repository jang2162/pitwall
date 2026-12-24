// 검사 페이지의 키맵 제공자 대역(vite.config.ts 의 alias). 진짜 제공자는 Host 연결로 키맵 파일을 읽는다 — 여기서는 페이지가 만든
// 레지스트리 하나를 돌려주고 단축키는 없다. 진짜 모듈이 내보내는 이름을 모두 둔다(빌드가 이름을 찾는다).
import { ActionRegistry } from "@pitwall/keymap";
import { type ReactNode, useSyncExternalStore } from "react";

export const stubRegistry = new ActionRegistry();

export const MENU_ACTIONS_OVER_POPUPS: ReadonlySet<string> = new Set();
export const MENU_DUPLICATE_MS = 300;

export function useKeymap() {
  return {
    registry: stubRegistry,
    bindings: [],
    platform: "mac" as const,
    warnings: [],
    shortcuts: () => [],
    runnable: () => true,
  };
}

export function useRegistryVersion(registry: ActionRegistry): number {
  return useSyncExternalStore(registry.subscribe, registry.getVersion);
}

export function useFirstShortcut(_action: string): string | undefined {
  return undefined;
}
export function useRegisterActions() {}
export function useKeymapPopup(_open: boolean) {}
export function useSearchSource() {}
export function sharesKey() {
  return false;
}
export function KeymapProvider({ children }: { children: ReactNode }) {
  return children;
}
export function KeymapErrorBar() {
  return null;
}
