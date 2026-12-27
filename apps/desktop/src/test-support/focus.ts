// happy-dom 은 DOM 선택을 바꾸는 그 자리에서 `selectionchange` 를 동기로 보낸다(브라우저는 나중에 보낸다). 포커스를 가진 CodeMirror 는 그것을 갱신
// 도중에 받아 던지거나 사람이 커서를 옮긴 것으로 적는다. 시험이 글이나 커서를 코드로 바꾸기 전에 부른다.
export function leaveFocus() {
  (document.activeElement as HTMLElement | null)?.blur();
}
