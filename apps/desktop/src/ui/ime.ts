// IME(한글 등) 조합 중인 키를 가린다. 키맵 엔진은 자기 규칙을 따로 갖는다(packages/keymap engine.ts `isComposingEvent`) —
// 여기는 엔진을 거치지 않고 키를 받는 칸 · 위젯용이다.

/** 조합 중이거나(isComposing) 입력기가 처리한 키(keyCode 229 — WebKit 은 조합을 끝낸 키를 이렇게 보낸다). */
export function isComposingKey(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}
