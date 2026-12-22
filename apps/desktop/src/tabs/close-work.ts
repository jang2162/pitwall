// 닫기 확인에서 사람이 고른 답을 실행하는 일(저장 · 커밋 · 원격 터미널 끝내기). 질문은 이미 내려갔지만 페이지는 멈추지 않았다 — 도는 동안
// 다시 온 닫기 요청에 native.ts 가 「받음」 을 답해, 느린 저장을 멈춘 탭으로 보고 「편집을 버리고 닫기」 를 권하지 않게 한다.

/** 이보다 오래 끝나지 않는 일은 멈춘 것으로 본다 — Host 가 영영 답하지 않으면 탭을 닫을 길이 없어진다. */
export const CLOSE_WORK_LIMIT_MS = 60_000;

const running = new Set<{ since: number }>();

/** 닫기의 답을 실행하는 동안 표시해 둔다. 결과는 그대로 돌려준다. */
export async function closeWork<T>(work: Promise<T>): Promise<T> {
  const mark = { since: performance.now() };
  running.add(mark);
  try {
    return await work;
  } finally {
    running.delete(mark);
  }
}

export function isCloseWorkRunning(): boolean {
  const now = performance.now();
  return [...running].some(({ since }) => now - since < CLOSE_WORK_LIMIT_MS);
}
