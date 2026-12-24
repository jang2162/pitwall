// 떠 있는 대화상자를 찾는 선택자. 토스트도 `role=alertdialog` 인데(react-aria) 사람의 답을 기다리지 않고 아무것도 가리지 않는다 —
// 넣으면 토스트가 떠 있는 동안 탭 닫기가 「묻는 중」 으로 보이고 보안 창의 잠금이 풀리지 않는다.
export const MODAL = '[role=dialog], [role=alertdialog]:not([aria-modal="false"])';
