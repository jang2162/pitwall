// @vitest-environment happy-dom
// ended-test.ts 자기 시험: 시한이 vitest 에 닿는다(`afterEach` 의 `ctx.task.timeout`), `it.each` 가 본문에 넘기는 값이 vitest 와 같다,
// 끝난 시험의 남은 일이 `act` 를 부르면 던진다(`it` · `it.each` 둘 다), 비동기 본문을 기다려도 「overlapping act()」 가 없다,
// `endTest()` 가 진행 중인 `act` 와 닫히는 중인 sonner 토스트를 기다린다(토스트가 없으면 기다리지 않는다). 이 도우미를 쓰는 창
// 시험들은 시한을 빠뜨려도 한가한 기기에서 기본 시한 안에 끝나 실패하지 않는다 — 여기서 직접 본다.

import { act as reactAct, createElement } from "react";
import { createRoot } from "react-dom/client";
import { toast, Toaster } from "sonner";
import { afterEach, describe, expect, vi, it as vitestIt } from "vitest";

import { act, endTest, it, REMOVING_TOAST } from "./ended-test";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** 본문이 적어 두면 `afterEach` 가 그 시험의 시한과 견준다. */
let wantTimeout: number | undefined;

afterEach(async (ctx) => {
  await endTest();
  const want = wantTimeout;
  wantTimeout = undefined;
  if (want !== undefined) expect(ctx.task.timeout).toBe(want);
});

describe("timeout", () => {
  /** 이 실행의 기본 시한 — 설정(vite.config.ts)이나 `--testTimeout` 이 준 값을 vitest 의 `it` 에게서 읽는다. */
  let plainTimeout: number | undefined;
  vitestIt("of a plain vitest test is the default of this run", (ctx) => {
    plainTimeout = ctx.task.timeout;
    expect(plainTimeout).toBeGreaterThan(0);
  });
  /** 앞 시험이 읽은 기본 시한. 시험 하나만 골라 돌리면 없다. */
  function defaultTimeout() {
    if (plainTimeout === undefined)
      throw new Error('앞 시험 「of a plain vitest test…」 과 함께 돌린다 — -t "timeout"');
    return plainTimeout;
  }

  it("reaches vitest when given to it", async () => {
    wantTimeout = 1234;
  }, 1234);

  it("is the vitest default when not given to it", async () => {
    wantTimeout = defaultTimeout();
  });

  it.each([1, 2])(
    "reaches vitest when given to it.each (case %#)",
    async () => {
      wantTimeout = 4321;
    },
    4321,
  );

  it.each([1])("is the vitest default when not given to it.each", async () => {
    wantTimeout = defaultTimeout();
  });
});

describe("it.each hands the body", () => {
  const object = { k: 1 };

  it.each([object])("an object case as that one object", async (...args: unknown[]) => {
    expect(args).toHaveLength(1);
    expect(args[0]).toBe(object);
  });

  it.each(["x", "y"])("a primitive case as that one value (%s)", async (...args: unknown[]) => {
    expect(args).toHaveLength(1);
    expect(["x", "y"]).toContain(args[0]);
  });

  it.each([
    ["a", 1],
    ["b", 2],
  ] as const)("a tuple case spread into its elements (%s)", async (...args: unknown[]) => {
    expect(args).toHaveLength(2);
    expect([
      ["a", 1],
      ["b", 2],
    ]).toContainEqual(args);
  });

  it.each<readonly number[] | { a: number }>([[1, 2], { a: 1 }])(
    "a case of a mixed list as one value, unspread (%#)",
    async (...args: unknown[]) => {
      expect(args).toHaveLength(1);
    },
  );
});

describe("an ended test", () => {
  /** 시험의 맥락(AsyncLocalStorage)을 지닌 채 시험이 끝난 뒤에 도는 일 — 시한을 넘긴 본문과 같은 꼴. `release` 로 풀어 준다. */
  function leaveWorkBehind() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const leftover = gate.then(() => {
      try {
        void act(() => {});
        return "act did not throw";
      } catch (error) {
        return error;
      }
    });
    return { release, leftover };
  }

  /** 앞 시험이 남긴 일을 풀고, 그 일의 `act` 는 던지고 이 시험의 `act` 는 던지지 않음을 본다. */
  async function expectLeftoverThrows(
    left: ReturnType<typeof leaveWorkBehind> | undefined,
    pair: string,
  ) {
    if (!left) throw new Error(`앞 시험 「leaves work behind…」 과 함께 돌린다 — -t "${pair}"`);
    left.release();
    const outcome = await left.leftover;
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toBe("이 시험은 이미 끝났다");
    await act(async () => {});
  }

  describe("of it", () => {
    let left: ReturnType<typeof leaveWorkBehind> | undefined;

    it("leaves work behind that calls act after it ends", async () => {
      left = leaveWorkBehind();
    });

    it("throws when that leftover work calls act, and this test's own act does not", async () => {
      await expectLeftoverThrows(left, "an ended test of it ");
    });
  });

  describe("of it.each", () => {
    let left: ReturnType<typeof leaveWorkBehind> | undefined;

    it.each([1])("leaves work behind that calls act after it ends", async () => {
      left = leaveWorkBehind();
    });

    it.each([1])(
      "throws when that leftover work calls act, and this test's own act does not",
      async () => {
        await expectLeftoverThrows(left, "an ended test of it.each");
      },
    );
  });
});

describe("act", () => {
  it("does not warn of overlapping act calls when an async body is awaited", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let logged: string;
    try {
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {});
    } finally {
      logged = error.mock.calls.flat().map(String).join("\n");
      error.mockRestore();
    }
    expect(logged).not.toContain("overlapping act()");
  });
});

describe("endTest", () => {
  it("waits for an act that is still running", async () => {
    let done = false;
    void act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      done = true;
    });
    await endTest();
    expect(done).toBe(true);
  });

  // sonner 는 닫힌 토스트를 200 ms 타이머로 지우고 그 타이머를 unmount 가 치우지 않는다 — 파일의 마지막 시험이면 환경 teardown 뒤에
  // 돌아 vitest 가 `Errors` 로 실패한다(ended-test.ts `removingToastsGone`). unmount 앞인 `endTest()` 가 그 지우기를 기다린다.
  it("waits until a closed sonner toast is removed, without act warnings", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const error = vi.spyOn(console, "error");
    try {
      await act(async () => root.render(createElement(Toaster)));
      // sonner 는 토스트를 0 ms 타이머 안에서 더한다 — 그 뒤에 건 타이머가 돌면 더해져 있다.
      await act(async () => {
        toast("closing");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector("[data-sonner-toast]")).not.toBeNull();
      // 닫기는 다음 프레임에 반영하고, 그 렌더의 effect 가 지우는 타이머를 건다.
      await act(async () => {
        toast.dismiss();
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(document.querySelector(REMOVING_TOAST)).not.toBeNull();
      await endTest();
      expect(document.querySelector("[data-sonner-toast]")).toBeNull();
      expect(error.mock.calls.flat().map(String).join("\n")).not.toContain("not wrapped in act");
      expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true);
    } finally {
      error.mockRestore();
      reactAct(() => root.unmount());
      host.remove();
    }
  });

  // 가짜 타이머를 건 채 닫고 `useRealTimers()` 로 돌리면 지우는 타이머가 버려져 토스트가 영영 남는다(act 가 던져 쌓인 갱신이
  // 버려질 때도 같다). 그때는 기다릴 것이 없으니 `endTest()` 는 경고만 남기고 돌아와야 한다 — 던지면 `afterEach` 의 unmount 가
  // 빠지고 같은 파일의 뒤 시험이 줄줄이 실패한다.
  it("does not fail when a closed toast can no longer be removed", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      await act(async () => root.render(createElement(Toaster)));
      await act(async () => {
        toast("stuck");
        vi.advanceTimersByTime(0);
      });
      expect(document.querySelector("[data-sonner-toast]")).not.toBeNull();
      await act(async () => {
        toast.dismiss();
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(document.querySelector(REMOVING_TOAST)).not.toBeNull();
      vi.useRealTimers();
      await expect(endTest()).resolves.toBeUndefined();
      expect(document.querySelector(REMOVING_TOAST)).not.toBeNull();
      expect(warn).toHaveBeenCalledOnce();
      expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
      reactAct(() => root.unmount());
      host.remove();
    }
  });

  it("does not wait when no toast is closing", async () => {
    let done = false;
    void endTest().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(true);
  });
});
