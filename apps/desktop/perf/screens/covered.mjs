// 저절로 뜨는 보안 창 둘(git 암호 · 호스트 키와 MCP 승인)이 서로 가렸다 드러날 때의 잠금을 실제 브라우저에서 본다. 드러난 순간의
// 누름 · 키는 답이 되지 않고, 풀린 뒤의 보통 답하기는 그대로여야 한다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/covered.mjs <지은 앱 폴더> [webkit|chromium|firefox] [장면 이름의 일부]

import { openWindow, playwright, serve } from "./browser.mjs";
import { APPROVAL } from "./data.mjs";

const [dir, engine = "webkit", only = ""] = process.argv.slice(2);
const server = await serve(dir);
const browser = await playwright()[engine].launch({ headless: true });
const HOST = "The authenticity of host 'mini (10.0.0.1)' can't be established.\nContinue?";
const YES = [{ kind: "askpass", value: "yes" }];
/** 잠금(1초)이 풀리고도 남는 시간. */
const UNLOCK = 1300;
/** 잠금(1초) 안에 끝나야 하는 누름들의 시한. */
const LOCKED = 900;
let failed = 0;
let ran = 0;

/** 한꺼번에 여는 창의 수. 모두 함께 열면 창끼리 밀려, 누름이 늦게 처리되는 것을 본 것인지 알 수 없다. */
const AT_ONCE = 4;
const jobs = [];
const scenario = (...job) => void jobs.push(job);

/** 검사가 제때 누르지 못했다. 앱의 잘못이 아니므로 그 장면을 처음부터 다시 한다. */
class TooSlow extends Error {}
const TRIES = 8;

async function play(what, run, options) {
  for (let i = 1; ; i += 1) {
    const checks = [];
    try {
      await playOnce(run, options, (...check) => void checks.push(check));
    } catch (e) {
      // 이미 틀린 것이 있으면 다시 하지 않는다 — 가끔 나는 결함을 덮지 않게.
      const wrong = checks.some(([, got, want]) => JSON.stringify(got) !== JSON.stringify(want));
      if (e instanceof TooSlow && i < TRIES && !wrong) {
        console.log(engine, `다시 ${i}`, `${what}: ${e.message}`);
        continue;
      }
      checks.push([String(e.message).split("\n")[0], "오류", "끝까지 돔"]);
    }
    for (const [part, got, want] of checks) {
      const ok = JSON.stringify(got) === JSON.stringify(want);
      ran += 1;
      if (!ok) failed += 1;
      const tail = ok ? "" : JSON.stringify(want);
      console.log(engine, ok ? "맞음" : "틀림", `${what}: ${part}`, JSON.stringify(got), tail);
    }
    return;
  }
}

async function playOnce(run, options, check) {
  const page = await openWindow(browser, server.url, "project", options);
  await page.evaluate(() => {
    window.__released = [];
    for (const type of ["pointerup", "keyup"])
      addEventListener(type, (e) => window.__released.push(e.timeStamp), true);
    window.__down = undefined;
    addEventListener(
      "pointerdown",
      (e) => (window.__down = e.target.closest?.("button")?.textContent),
      true,
    );
  });
  await page.getByRole("treeitem", { name: /README/ }).click();
  page.setDefaultTimeout(5000);
  const stream = (method, data) => page.evaluate(([m, d]) => window.__stream(m, d), [method, data]);
  const called = (method) =>
    page.evaluate(
      (m) => window.__calls.filter((c) => c.method === m).map((c) => c.params.answer),
      method,
    );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const t = {
    page,
    button,
    git: () => called("git.prompt.answer"),
    mcp: () => called("mcp.approval.answer"),
    remote: () => called("remote.prompt.answer"),
    pause: (ms) => page.waitForTimeout(ms),
    /** 자리를 바로 누른다 — `locator.click` 은 꺼진 단추가 풀리기를 기다린다. */
    async press(name) {
      await page.mouse.click(...(await t.spot(name)));
      // 잠금이 풀리면 자물쇠가 사라지며 단추들이 조금 밀린다. 그 순간이었으면 옆을 누른 것이다.
      const on = await page.evaluate(() => window.__down);
      if (on !== name) throw new TooSlow(`[${name}] 이 아니라 ${on} 을 눌렀다`);
    },
    /** 단추의 가운데. 창이 자리를 잡을 때까지 기다린다. */
    async spot(name) {
      let last;
      for (;;) {
        const box = await button(name).boundingBox();
        const at = [box.x + box.width / 2, box.y + box.height / 2];
        if (last?.join() === at.join()) return at;
        last = at;
        await t.pause(30);
      }
    },
    /** `act` 가 `ms` 안에 끝나야 뜻이 있다(잠긴 동안 누르기). 넘겼으면 장면을 다시 한다. */
    async within(ms, act) {
      const at = performance.now();
      await act();
      if (performance.now() - at > ms) throw new TooSlow(`${ms}ms 안에 누르지 못했다`);
    },
    async ask(request, method = "git.prompts") {
      await stream(method, {
        kind: "open",
        prompt: { promptId: 7, request: { kind: "askpass", hint: "secret", ...request } },
      });
      await page.getByText(request.text.split("\n")[0].slice(0, 20)).first().waitFor();
    },
    async approve(over = {}) {
      await stream("mcp.approvals", {
        kind: "open",
        request: {
          ...APPROVAL,
          ...over,
          expiresAt: await page.evaluate(() => Date.now() + 300_000),
        },
      });
      await button("거절").waitFor();
    },
    /**
     * 사이를 `gap` 으로 두고 두 번 한다. 앞의 것이 처리되기를 기다리지 않는다 — 기다리면 화면이 바쁠 때 둘째가 실제로 늦게 눌려, 되풀이가
     * 아닌 것이 된다.
     */
    async twice(act, gap = 120) {
      const first = act(1);
      await t.pause(gap);
      await Promise.all([first, act(2)]);
      const [one, two] = await page.evaluate(() => window.__released.slice(-2));
      if (two - one > 450) throw new TooSlow("두 번 누르기가 늦었다");
    },
    click: ([x, y], clickCount) =>
      Promise.all([
        page.mouse.move(x, y),
        page.mouse.down({ clickCount }),
        page.mouse.up({ clickCount }),
      ]),
    /** 누름의 처리를 기다리지 않고 뗀다(`keyboard.press` 는 기다린다). */
    tap: (key) => Promise.all([page.keyboard.down(key), page.keyboard.up(key)]),
    enter: () => t.tap("Enter"),
    /** 다음 `type` 사건을 처리한 뒤 화면을 `ms` 동안 멈춘다. Firefox 에서는 도구가 누른 때를 처리할 때 찍어 뜻이 없다. */
    stallAfter: (type, ms) =>
      page.evaluate(
        ([on, stop]) => {
          const stall = () =>
            setTimeout(() => {
              const until = performance.now() + stop;
              while (performance.now() < until);
            });
          addEventListener(on, stall, { once: true, capture: true });
        },
        [type, ms],
      ),
    /** 답이 `want` 가 되기를 기다린다. 그대로면 마지막 답. */
    async answered(read, want) {
      let got = await read();
      for (let i = 0; i < 40 && JSON.stringify(got) !== JSON.stringify(want); i += 1) {
        await t.pause(50);
        got = await read();
      }
      return got;
    },
    closeApproval: () => stream("mcp.approvals", { kind: "closed", id: 1 }),
  };
  try {
    await run(t, check);
  } finally {
    await page.context().close();
  }
}

scenario("가려진 채 1초가 지난 호스트 키", async (t, check) => {
  await t.ask({ text: HOST });
  await t.approve();
  await t.pause(1800);
  await t.within(LOCKED, async () => {
    await t.press("거절");
    await t.button("거절").waitFor({ state: "detached" });
    await t.press("예");
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Space");
  });
  check("드러난 순간의 누름", await t.git(), []);
  await t.pause(UNLOCK);
  await t.press("예");
  await t.pause(200);
  check("풀린 뒤 [예]", await t.git(), YES);
});
scenario("풀린 뒤 가려진 호스트 키", async (t, check) => {
  await t.ask({ text: HOST });
  await t.pause(UNLOCK);
  await t.approve();
  await t.within(LOCKED, async () => {
    await t.press("거절");
    await t.button("거절").waitFor({ state: "detached" });
    await t.press("예");
  });
  check("드러난 순간의 누름", await t.git(), []);
});
scenario("가려진 채 뜬 암호 칸", async (t, check) => {
  await t.ask({ text: "me@mini's password: " });
  await t.approve();
  await t.pause(1800);
  await t.within(LOCKED, async () => {
    await t.page.keyboard.press("Enter");
    await t.button("거절").waitFor({ state: "detached" });
    await t.page.locator("input[type=password]").evaluate((el) => el.focus());
    await t.page.keyboard.type("ls");
    await t.page.keyboard.press("Enter");
  });
  check("드러난 직후 치던 글과 Enter", await t.git(), []);
  await t.pause(UNLOCK);
  await t.page.locator("input[type=password]").focus();
  await t.page.keyboard.type("pw");
  await t.page.keyboard.press("Enter");
  await t.pause(200);
  check("풀린 뒤의 암호", await t.git(), [{ kind: "askpass", value: "pw" }]);
});
scenario("누르고 있는 Enter", async (t, check) => {
  await t.ask({ text: "me@mini's password: " });
  await t.pause(UNLOCK);
  await t.approve();
  // 단추에 따라 누를 때 또는 뗄 때 답한다. 어느 쪽이든 이어지는 Enter 가 드러난 칸의 답이 되지 않아야 한다.
  await t.page.keyboard.down("Enter");
  await t.pause(300);
  if ((await t.button("거절").count()) === 0)
    await t.page.locator("input[type=password]").evaluate((el) => el.focus());
  for (let i = 0; i < 4; i += 1) {
    await t.page.keyboard.down("Enter");
    await t.pause(50);
  }
  await t.page.keyboard.up("Enter");
  await t.pause(300);
  check("드러난 암호 칸", await t.git(), []);
  check("위의 승인 창은 거절로 답한다", await t.mcp(), ["deny"]);
});
scenario("마우스를 누른 채 드러난 [예]", async (t, check) => {
  await t.ask({ text: HOST });
  await t.pause(UNLOCK);
  const box = await t.button("예").boundingBox();
  await t.approve();
  await t.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await t.page.mouse.down();
  await t.closeApproval();
  await t.pause(UNLOCK);
  await t.page.mouse.up();
  await t.pause(200);
  check("뗀 순간", await t.git(), []);
});
scenario("호스트 키가 가린 승인 창", async (t, check) => {
  await t.approve();
  await t.pause(UNLOCK);
  await t.ask({ text: HOST });
  await t.pause(1800);
  await t.within(LOCKED, async () => {
    await t.press("취소");
    await t.button("취소").waitFor({ state: "detached" });
    await t.press("이번만 허용");
  });
  check("드러난 순간의 [이번만 허용]", await t.mcp(), []);
  await t.pause(UNLOCK);
  await t.press("이번만 허용");
  await t.pause(200);
  check("풀린 뒤", await t.mcp(), ["once"]);
});
scenario("암호에 두 번 친 Enter 와 가려진 승인", async (t, check) => {
  await t.approve();
  await t.ask({ text: "me@mini's password: " });
  await t.pause(UNLOCK);
  await t.page.locator("input[type=password]").focus();
  await t.page.keyboard.type("pw");
  await t.within(LOCKED, async () => {
    await t.page.keyboard.press("Enter");
    await t.pause(300);
    await t.page.keyboard.press("Enter");
  });
  await t.pause(200);
  check("둘째 Enter 는 거절이 아니다", await t.mcp(), []);
  await t.pause(UNLOCK);
  await t.button("거절").press("Enter");
  await t.pause(200);
  check("그 뒤의 Enter 는 거절이다", await t.mcp(), ["deny"]);
});
// 풀린 채 있던 창은 가려졌다 드러나도 칸이 다시 잠기지 않는다(쓰던 암호를 잇는다). 위의 승인에 두 번 친 키의 둘째가 답이 되지 않아야 한다.
const CANCEL = [{ kind: "cancel" }];
const PASSWORD = "me@mini's password: ";
for (const [who, method, read] of [
  ["git", "git.prompts", "git"],
  ["원격 ssh", "remote.prompts", "remote"],
])
  for (const [key, answer] of [
    ["Escape", CANCEL],
    ["Enter", [{ kind: "askpass", value: "hunter" }]],
  ])
    scenario(`${who}: 쓰던 암호 위의 승인에 ${key} 두 번`, async (t, check) => {
      await t.ask({ text: PASSWORD }, method);
      await t.pause(UNLOCK);
      const field = t.page.locator("input[type=password]");
      await field.focus();
      await t.page.keyboard.type("hun");
      await t.approve();
      await t.within(LOCKED, async () => {
        await t.twice(() => t.tap(key));
        await t.button("거절").waitFor({ state: "detached" });
        await t.pause(150);
        check("답하지 않았다", await t[read](), []);
        await t.page.keyboard.type("ter");
      });
      check("친 것이 남고 이어서 친다", await field.inputValue(), "hunter");
      await t.pause(UNLOCK);
      await t.page.keyboard.press(key);
      check("1초 뒤에는 듣는다", await t.answered(t[read], answer), answer);
    });
for (const key of ["Escape", "Enter"]) {
  scenario(`쓰던 암호 위의 승인에 누르고 있는 ${key}`, async (t, check) => {
    await t.ask({ text: PASSWORD });
    await t.pause(UNLOCK);
    await t.page.locator("input[type=password]").focus();
    await t.page.keyboard.type("hun");
    await t.approve();
    // Enter 는 단추가 뗄 때 답하므로 승인을 Host 가 거둔다.
    await t.page.keyboard.down(key);
    if (key === "Enter") await t.closeApproval();
    await t.button("거절").waitFor({ state: "detached" });
    for (let i = 0; i < 25; i += 1) {
      await t.pause(50);
      await t.page.keyboard.down(key);
    }
    await t.page.keyboard.up(key);
    await t.pause(200);
    check("1초가 지나도록 눌러도 답하지 않았다", await t.git(), []);
  });
  scenario(`풀린 호스트 키 위의 승인에 ${key} 두 번`, async (t, check) => {
    await t.ask({ text: HOST });
    await t.pause(UNLOCK);
    await t.approve();
    await t.twice(() => t.tap(key));
    await t.pause(200);
    check("답하지 않았다", await t.git(), []);
    await t.pause(UNLOCK);
    await t.page.keyboard.press(key);
    check("1초 뒤에는 듣는다", await t.answered(t.git, CANCEL), CANCEL);
  });
}
for (const key of ["Escape", "Enter"])
  scenario(`쓰던 암호가 드러나며 화면이 멈춘 사이의 ${key} 두 번`, async (t, check) => {
    if (engine === "firefox") return;
    await t.ask({ text: PASSWORD });
    await t.pause(UNLOCK);
    await t.page.locator("input[type=password]").focus();
    await t.page.keyboard.type("hun");
    await t.approve();
    await t.stallAfter("keyup", 1400);
    await t.twice(() => t.tap(key));
    await t.pause(300);
    check("답하지 않았다", await t.git(), []);
  });
for (const name of ["취소", "확인", "바깥"])
  scenario(`쓰던 암호가 드러난 순간의 마우스: ${name}`, async (t, check) => {
    await t.ask({ text: PASSWORD });
    await t.pause(UNLOCK);
    await t.page.locator("input[type=password]").focus();
    await t.page.keyboard.type("hun");
    await t.approve();
    await t.within(LOCKED, async () => {
      await t.press("거절");
      await t.button("거절").waitFor({ state: "detached" });
      if (name === "바깥") await t.page.mouse.click(5, 500);
      else await t.press(name);
    });
    await t.pause(200);
    check("답하지 않았다", await t.git(), []);
  });
scenario("같은 id 로 내용이 바뀐 승인", async (t, check) => {
  await t.approve();
  await t.pause(UNLOCK);
  const [x, y] = await t.spot("이번만 허용");
  await t.page.mouse.move(x, y);
  await t.page.mouse.down();
  await t.within(LOCKED, async () => {
    await t.approve({ tool: "other_tool" });
    await t.page.getByText("other_tool").first().waitFor();
    await t.page.mouse.up();
    await t.page.mouse.click(x, y);
  });
  await t.pause(200);
  check("바뀌기 전에 누르던 것과 바뀐 순간의 누름", await t.mcp(), []);
  await t.pause(UNLOCK);
  await t.press("이번만 허용");
  await t.pause(200);
  check("다시 풀린 뒤", await t.mcp(), ["once"]);
});
for (const [how, twice] of [
  ["마우스", (t) => t.twice((n) => t.click(t.at, n))],
  ["Enter", (t) => t.twice(() => t.enter())],
  [
    "누르고 있는 Enter",
    async (t) => {
      for (let i = 0; i < 20; i += 1) {
        await t.page.keyboard.down("Enter");
        await t.pause(50);
      }
      await t.page.keyboard.up("Enter");
    },
  ],
])
  scenario("[거절] 을 두 번", async (t, check) => {
    await t.approve({ id: 1 });
    await t.approve({ id: 2 });
    await t.pause(300);
    t.at = await t.spot("거절");
    await twice(t);
    await t.pause(300);
    check(`${how}: 다음 요청은 남는다`, await t.mcp(), ["deny"]);
    await t.pause(400);
    await t.press("거절");
    await t.pause(200);
    const both = ["deny", "deny"];
    check(`${how}: 사이를 두면 바로 거절한다`, await t.answered(t.mcp, both), both);
  });
for (const [how, type, act] of [
  ["마우스", "pointerup", (t, n) => t.click(t.at, n)],
  ["Enter", "keyup", (t) => t.enter()],
])
  scenario("화면이 멈춘 사이의 [거절] 두 번", async (t, check) => {
    if (engine === "firefox") return;
    // 다음 창을 그리느라 멈춘 동안 누른 것은 늦게 처리된다. 누른 때로 재야 되풀이로 보인다.
    await t.approve({ id: 1 });
    await t.approve({ id: 2 });
    t.at = await t.spot("거절");
    await t.stallAfter(type, 900);
    await t.twice((n) => act(t, n));
    await t.pause(300);
    check(`${how}: 다음 요청은 남는다`, await t.mcp(), ["deny"]);
  });
scenario("허용한 자리에 온 다음 요청의 [거절]", async (t, check) => {
  // 단추 수와 글의 길이가 요청마다 달라 자리가 겹친다. 겹치는 짝을 먼저 찾는다.
  const next = { id: 2, tier: "dangerous", answers: ["deny", "once"] };
  await t.approve(next);
  await t.spot("거절");
  const deny = await t.button("거절").boundingBox();
  await t.page.evaluate(() => window.__stream("mcp.approvals", { kind: "closed", id: 2 }));
  await t.button("거절").waitFor({ state: "detached" });
  await t.approve({ id: 1 });
  await t.pause(UNLOCK);
  await t.spot("거절");
  const names = ["이번만 허용", "이 세션 동안 허용"];
  const boxes = await Promise.all(names.map((name) => t.button(name).boundingBox()));
  const spots = boxes.map((b) => [
    Math.max(b.x, deny.x) + 4,
    Math.min(b.x + b.width, deny.x + deny.width) - 4,
  ]);
  const at = spots.findIndex(([from, to]) => from < to);
  check("겹치는 단추가 있다", at >= 0, true);
  await t.approve(next);
  const [x, y] = [spots[at][0], boxes[at].y + boxes[at].height / 2];
  let under;
  await t.twice(async (n) => {
    if (n === 2)
      under = await t.page.evaluate(
        ([px, py]) => ({
          answered: window.__calls.some((c) => c.method === "mcp.approval.answer"),
          button: document.elementFromPoint(px, py)?.closest("button")?.textContent,
        }),
        [x, y],
      );
    await t.click([x, y], n);
  });
  // 첫 누름이 아직 처리되지 않았으면 앞 요청의 단추를 또 누른 것이다.
  if (!under.answered) throw new TooSlow("첫 누름이 아직 처리되지 않았다");
  check("누른 자리에 [거절] 이 왔다", under.button, "거절");
  await t.pause(200);
  check("둘째 누름은 거절이 아니다", await t.mcp(), [["once", "session"][at]]);
});
scenario(
  "이름 창 위의 승인을 닫는 Escape 두 번",
  async (t, check) => {
    // 위의 창이 닫히자마자 누른 둘째 Escape 는 아래 창의 것이다.
    await t.page.getByRole("treeitem", { name: /README/ }).click();
    await t.page.keyboard.press("Shift+F6");
    const name = t.page.getByTestId("file-name-dialog");
    await name.waitFor();
    await t.approve();
    await t.pause(300);
    await t.page.keyboard.press("Escape");
    await t.pause(40);
    await t.page.keyboard.press("Escape");
    await t.pause(500);
    check("이름 창이 닫혔다", await name.count(), 0);
    check("승인에는 답하지 않았다", await t.mcp(), []);
  },
  { motion: true },
);
scenario("토스트가 떠 있는 동안", async (t, check) => {
  // 토스트도 `role=alertdialog` 다. 가린 창으로 세면 잠금이 영영 풀리지 않는다.
  await t.page.evaluate(() =>
    window.__emit("notification.show", {
      level: "error",
      message: "notification-dropped-too-large",
    }),
  );
  await t.page.getByText("너무 커서 표시하지 못했습니다 (×2)").waitFor();
  await t.page.getByRole("treeitem", { name: /README/ }).click();
  await t.page.keyboard.press("Shift+F6");
  await t.page.getByTestId("file-name-dialog").waitFor();
  check("⇧F6 은 이름 바꾸기다", await t.page.getByTestId("file-name-dialog").count(), 1);
  await t.page.keyboard.press("Escape");
  await t.page.getByTestId("file-name-dialog").waitFor({ state: "detached" });
  await t.ask({ text: HOST });
  await t.pause(UNLOCK);
  await t.press("예");
  await t.pause(200);
  check("호스트 키에 답한다", await t.git(), YES);
});
scenario("창에 다녀온 뒤 오래 누른 Space", async (t, check) => {
  await t.ask({ text: HOST });
  await t.pause(UNLOCK);
  await t.page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await t.button("취소").focus();
  await t.page.keyboard.down("Space");
  await t.pause(1400);
  await t.page.keyboard.up("Space");
  await t.pause(200);
  check("뗀 순간", await t.git(), []);
});
for (const [how, answer] of [
  ["마우스", (t) => t.press("예")],
  ["Enter", (t) => t.button("예").press("Enter")],
  ["Space", (t) => t.button("예").press("Space")],
  ["낭독기의 click()", (t) => t.button("예").evaluate((el) => el.click())],
])
  scenario("보통의 답하기", async (t, check) => {
    await t.ask({ text: HOST });
    await t.pause(UNLOCK);
    await answer(t);
    await t.pause(200);
    check(how, await t.git(), YES);
  });

const queue = jobs.filter(([what]) => what.includes(only));
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await play(...job);
  }),
);
await browser.close();
server.close();
console.log(engine, `${ran}개 확인, 틀림 ${failed}`);
process.exit(failed > 0 || ran === 0 ? 1 : 0);
