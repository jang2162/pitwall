// 시간 초과한 시험의 본문은 멈추지 않고 계속 돈다 — 그대로 두면 다음 시험의 act · DOM · inbox 와 겹쳐 같은 파일의 시험이 줄줄이
// 실패한다(부하에서 26 개). 시험마다 토큰을 달고, 끝난 시험이 `act` 를 부르면 던져서 본문을 끊는다. 시험 파일은 react 의 `act` 와
// vitest 의 `it` 대신 여기 것을 쓰고, `afterEach` 맨 앞에서 `endTest()` 를 기다린다.
// 시한은 vitest 처럼 세 번째 인자(ms)로 받고, `it.each` 의 튜플 케이스는 vitest 처럼 펼쳐서 받는다.

import { AsyncLocalStorage } from "node:async_hooks";

import { act as reactAct } from "react";
import { vi, it as vitestIt } from "vitest";

const testToken = new AsyncLocalStorage<{ ended: boolean }>();
let liveToken: { ended: boolean } | undefined;
const inFlight = new Set<PromiseLike<unknown>>();

/** react 의 `act`. 끝난 시험의 본문이 부르면 던진다. */
export const act = ((callback: Parameters<typeof reactAct>[0]) => {
  if (testToken.getStore()?.ended) throw new Error("이 시험은 이미 끝났다");
  let bodyIsAsync = false;
  const result = reactAct((() => {
    const value: unknown = (callback as () => unknown)();
    bodyIsAsync = isThenable(value);
    return value;
  }) as never) as PromiseLike<unknown> | undefined;
  if (!isThenable(result)) return result;
  if (!bodyIsAsync) {
    inFlight.add(result);
    const done = () => void inFlight.delete(result);
    void result.then(done, done);
    return result;
  }
  // 비동기 본문의 thenable 은 `then` 이 불릴 때마다 act 범위를 한 번씩 닫아, 두 번째부터 「overlapping act()」 를 낸다
  // (react 19.3 `popActScope`). 여기서 한 번만 걸어 네이티브 Promise 로 바꾸고, 부른 쪽 · `endTest` 는 그것을 기다린다.
  // 동기 본문의 thenable 은 그런 경고가 없어 그대로 돌려준다.
  const settled = new Promise((resolve, reject) => result.then(resolve, reject));
  inFlight.add(settled);
  const done = () => void inFlight.delete(settled);
  void settled.then(done, done);
  return settled;
}) as typeof reactAct;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/** vitest 의 `it`(비동기 본문과 시한만 받는다). 본문이 끝났는지를 `act` 가 안다. */
export const it = (name: string, body: () => Promise<void>, timeout?: number) =>
  vitestIt(
    name,
    () => {
      const token = { ended: false };
      liveToken = token;
      return testToken.run(token, body);
    },
    timeout,
  );

/** 케이스가 튜플이면 vitest 처럼 펼쳐서, 아니면 하나로 받는다. */
type EachBody<T> = [T] extends [readonly unknown[]]
  ? (...args: [...T]) => Promise<void>
  : (item: T) => Promise<void>;

/** `it.each` 꼴. */
it.each =
  <T>(cases: readonly T[]) =>
  (name: string, body: EachBody<T>, timeout?: number) =>
    vitestIt.each(cases)(
      name,
      (...args: unknown[]) => {
        const token = { ended: false };
        liveToken = token;
        return testToken.run(token, () => (body as (...a: unknown[]) => Promise<void>)(...args));
      },
      timeout,
    );

/** 시험이 끝났음을 알리고, 진행 중인 `act` 가 마치기를 기다린다(영영 안 끝나도 1 초만). 닫히는 중인 sonner 토스트가 다 지워지기도
 * 기다린다. `afterEach` 맨 앞(unmount 앞)에서 부른다. */
export async function endTest() {
  if (liveToken) liveToken.ended = true;
  await Promise.race([Promise.allSettled(inFlight), new Promise((r) => setTimeout(r, 1000))]);
  inFlight.clear();
  await removingToastsGone();
}

/** 닫혀서 지워지는 중인 sonner 토스트(`li`). */
export const REMOVING_TOAST = "[data-sonner-toast][data-removed=true]";

// sonner 2 는 닫힌 토스트를 200 ms 뒤 Node 의 `setTimeout` 으로 지우고(`deleteToast`), 그 타이머를 unmount 가 치우지 않는다. 파일의
// 마지막 시험이 토스트를 닫으면 그 타이머가 환경 teardown 뒤에 돌아 `ReferenceError: window is not defined` 로 vitest 가 시험은 다
// 통과한 채 `Errors` 로 실패한다. 그래서 unmount 앞에서 그 `li` 가 DOM 에서 빠지기(= 타이머가 돈 것)를 기다린다. 토스트가 없으면
// 곧바로 돌아와 기다림이 없다. 전역 `afterEach`(setupFiles)는 vitest 의 `sequence.hooks: "stack"` 으로 파일의 `afterEach` 뒤
// (unmount 뒤)에 돌아 이 자리를 대신하지 못한다.
// - act 로 감싸지 않는다: act 범위 안의 갱신은 범위가 끝나야 DOM 에 닿아 기다림이 끝나지 않는다. 대신 기다리는 동안만 act 환경을
//   꺼서, 끝난 시험 뒤의 이 지우기가 「not wrapped in act」 경고를 내지 않게 한다.
// - 시한은 200 ms 타이머가 부하에 밀려도 닿을 만큼 둔다. 넘으면 던지지 않고 경고만 남기고 그만둔다 — 그때는 지울 타이머가 이미
//   없다(그 타이머가 돈 act 가 던져 쌓인 갱신이 버려졌거나, 가짜 타이머를 건 채 닫고 `useRealTimers()` 로 버렸다). 던지면 창 시험의
//   `afterEach` 가 이 뒤의 unmount 를 건너뛰고, 남은 토스트 때문에 같은 파일의 뒤 시험도 매번 기다린 끝에 줄줄이 실패한다.
async function removingToastsGone() {
  if (typeof document === "undefined" || !document.querySelector(REMOVING_TOAST)) return;
  const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  try {
    await vi
      .waitFor(
        () => {
          if (document.querySelector(REMOVING_TOAST))
            throw new Error("닫힌 sonner 토스트가 2 초 안에 지워지지 않았다");
        },
        { timeout: 2000, interval: 20 },
      )
      .catch((e: unknown) => console.warn(String(e)));
  } finally {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  }
}
