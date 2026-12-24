// 시간 초과한 시험의 본문은 멈추지 않고 계속 돈다 — 그대로 두면 다음 시험의 act · DOM · inbox 와 겹쳐 같은 파일의 시험이 줄줄이
// 실패한다(부하에서 26 개). 시험마다 토큰을 달고, 끝난 시험이 `act` 를 부르면 던져서 본문을 끊는다. 시험 파일은 react 의 `act` 와
// vitest 의 `it` 대신 여기 것을 쓰고, `afterEach` 맨 앞에서 `endTest()` 를 기다린다.
// 시한은 vitest 처럼 세 번째 인자(ms)로 받고, `it.each` 의 튜플 케이스는 vitest 처럼 펼쳐서 받는다.

import { AsyncLocalStorage } from "node:async_hooks";

import { act as reactAct } from "react";
import { it as vitestIt } from "vitest";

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

/** 시험이 끝났음을 알리고, 진행 중인 `act` 가 마치기를 기다린다(영영 안 끝나도 1 초만). `afterEach` 맨 앞(unmount 앞)에서 부른다. */
export async function endTest() {
  if (liveToken) liveToken.ended = true;
  await Promise.race([Promise.allSettled(inFlight), new Promise((r) => setTimeout(r, 1000))]);
  inFlight.clear();
}
