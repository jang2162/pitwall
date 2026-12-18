// ended-test.ts 자기 시험: 시한이 vitest 에 닿는다(`afterEach` 의 `ctx.task.timeout`), `it.each` 가 본문에 넘기는 값이 vitest 와 같다,
// 끝난 시험의 남은 일이 `act` 를 부르면 던진다, 비동기 본문을 기다려도 「overlapping act()」 가 없다,
// `endTest()` 가 진행 중인 `act` 를 기다린다. 창 시험 64 개 파일이 이 도우미를 쓰지만
// 시한을 빠뜨려도 그 시험들은 한가한 기기에서 5 초 안에 끝나 실패하지 않는다 — 여기서 직접 본다.

import { afterEach, describe, expect, vi } from "vitest";

import { act, endTest, it } from "./ended-test";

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
  it("reaches vitest when given to it", async () => {
    wantTimeout = 1234;
  }, 1234);

  it("is the vitest default when not given to it", async () => {
    wantTimeout = 5000;
  });

  it.each([1, 2])(
    "reaches vitest when given to it.each (case %#)",
    async () => {
      wantTimeout = 4321;
    },
    4321,
  );

  it.each([1])("is the vitest default when not given to it.each", async () => {
    wantTimeout = 5000;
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
  let release!: () => void;
  let leftover: Promise<unknown> | undefined;

  it("leaves work behind that calls act after it ends", async () => {
    const gate = new Promise<void>((resolve) => (release = resolve));
    // 시험의 맥락(AsyncLocalStorage)을 지닌 채 시험이 끝난 뒤에 돈다 — 시한을 넘긴 본문과 같은 꼴.
    leftover = gate.then(() => {
      try {
        void act(() => {});
        return "act did not throw";
      } catch (error) {
        return error;
      }
    });
  });

  it("throws when that leftover work calls act, and this test's own act does not", async () => {
    release();
    const outcome = await leftover;
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toBe("이 시험은 이미 끝났다");
    await act(async () => {});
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
});
