// 저절로 뜨는 보안 창 둘(git 암호 · 호스트 키와 MCP 승인)이 서로 가렸다 드러날 때의 잠금을 실제 브라우저에서 본다. 드러난 순간의
// 누름 · 키는 답이 되지 않고, 풀린 뒤의 보통 답하기는 그대로여야 한다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/covered.mjs <지은 앱 폴더> [webkit|chromium|firefox]

import { openWindow, playwright, serve } from "./browser.mjs";
import { APPROVAL } from "./data.mjs";

const [dir, engine = "webkit"] = process.argv.slice(2);
const server = await serve(dir);
const browser = await playwright()[engine].launch({ headless: true });
const HOST = "The authenticity of host 'mini (10.0.0.1)' can't be established.\nContinue?";
const YES = [{ kind: "askpass", value: "yes" }];
/** 잠금(1초)이 풀리고도 남는 시간. */
const UNLOCK = 1300;
let failed = 0;
let ran = 0;

async function scenario(what, run) {
  const page = await openWindow(browser, server.url, "project");
  page.setDefaultTimeout(5000);
  await page.getByRole("treeitem", { name: /README/ }).click();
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
    pause: (ms) => page.waitForTimeout(ms),
    /** 자리를 바로 누른다 — `locator.click` 은 꺼진 단추가 풀리기를 기다린다. */
    async press(name) {
      const box = await button(name).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    },
    async ask(request) {
      await stream("git.prompts", {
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
    closeApproval: () => stream("mcp.approvals", { kind: "closed", id: 1 }),
  };
  const check = (part, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ran += 1;
    if (!ok) failed += 1;
    const tail = ok ? "" : JSON.stringify(want);
    console.log(engine, ok ? "맞음" : "틀림", `${what}: ${part}`, JSON.stringify(got), tail);
  };
  try {
    await run(t, check);
  } catch (e) {
    check(String(e.message).split("\n")[0], "오류", "끝까지 돔");
  }
  await page.context().close();
}

await Promise.all([
  scenario("가려진 채 1초가 지난 호스트 키", async (t, check) => {
    await t.ask({ text: HOST });
    await t.approve();
    await t.pause(1800);
    await t.press("거절");
    await t.button("거절").waitFor({ state: "detached" });
    await t.press("예");
    await t.page.keyboard.press("Enter");
    await t.page.keyboard.press("Space");
    check("드러난 순간의 누름", await t.git(), []);
    await t.pause(UNLOCK);
    await t.press("예");
    await t.pause(200);
    check("풀린 뒤 [예]", await t.git(), YES);
  }),
  scenario("풀린 뒤 가려진 호스트 키", async (t, check) => {
    await t.ask({ text: HOST });
    await t.pause(UNLOCK);
    await t.approve();
    await t.press("거절");
    await t.button("거절").waitFor({ state: "detached" });
    await t.press("예");
    check("드러난 순간의 누름", await t.git(), []);
  }),
  scenario("가려진 채 뜬 암호 칸", async (t, check) => {
    await t.ask({ text: "me@mini's password: " });
    await t.approve();
    await t.pause(1800);
    await t.page.keyboard.press("Enter");
    await t.button("거절").waitFor({ state: "detached" });
    await t.page.locator("input[type=password]").evaluate((el) => el.focus());
    await t.page.keyboard.type("ls");
    await t.page.keyboard.press("Enter");
    check("드러난 직후 치던 글과 Enter", await t.git(), []);
    await t.pause(UNLOCK);
    await t.page.locator("input[type=password]").focus();
    await t.page.keyboard.type("pw");
    await t.page.keyboard.press("Enter");
    await t.pause(200);
    check("풀린 뒤의 암호", await t.git(), [{ kind: "askpass", value: "pw" }]);
  }),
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
  }),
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
  }),
  scenario("호스트 키가 가린 승인 창", async (t, check) => {
    await t.approve();
    await t.pause(UNLOCK);
    await t.ask({ text: HOST });
    await t.pause(1800);
    await t.press("취소");
    await t.button("취소").waitFor({ state: "detached" });
    const allow = await t.button("이번만 허용").boundingBox();
    await t.page.mouse.click(allow.x + allow.width / 2, allow.y + allow.height / 2);
    check("드러난 순간의 [이번만 허용]", await t.mcp(), []);
    await t.pause(UNLOCK);
    await t.press("이번만 허용");
    await t.pause(200);
    check("풀린 뒤", await t.mcp(), ["once"]);
  }),
  scenario("암호에 두 번 친 Enter 와 가려진 승인", async (t, check) => {
    await t.approve();
    await t.ask({ text: "me@mini's password: " });
    await t.pause(UNLOCK);
    await t.page.locator("input[type=password]").focus();
    await t.page.keyboard.type("pw");
    await t.page.keyboard.press("Enter");
    await t.pause(300);
    await t.page.keyboard.press("Enter");
    await t.pause(200);
    check("둘째 Enter 는 거절이 아니다", await t.mcp(), []);
    await t.pause(UNLOCK);
    await t.button("거절").press("Enter");
    await t.pause(200);
    check("그 뒤의 Enter 는 거절이다", await t.mcp(), ["deny"]);
  }),
  scenario("같은 id 로 내용이 바뀐 승인", async (t, check) => {
    await t.approve();
    await t.pause(UNLOCK);
    const allow = await t.button("이번만 허용").boundingBox();
    const [x, y] = [allow.x + allow.width / 2, allow.y + allow.height / 2];
    await t.page.mouse.move(x, y);
    await t.page.mouse.down();
    await t.approve({ tool: "other_tool" });
    await t.page.getByText("other_tool").first().waitFor();
    await t.page.mouse.up();
    await t.page.mouse.click(x, y);
    await t.pause(200);
    check("바뀌기 전에 누르던 것과 바뀐 순간의 누름", await t.mcp(), []);
    await t.pause(UNLOCK);
    await t.press("이번만 허용");
    await t.pause(200);
    check("다시 풀린 뒤", await t.mcp(), ["once"]);
  }),
  ...[
    ["마우스", (t) => t.page.mouse.dblclick(...t.at, { delay: 40 })],
    [
      "Enter",
      async (t) => {
        await t.page.keyboard.press("Enter");
        await t.pause(120);
        await t.page.keyboard.press("Enter");
      },
    ],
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
  ].map(([how, twice]) =>
    scenario("[거절] 을 두 번", async (t, check) => {
      await t.approve({ id: 1 });
      await t.approve({ id: 2 });
      await t.pause(300);
      const box = await t.button("거절").boundingBox();
      t.at = [box.x + box.width / 2, box.y + box.height / 2];
      await twice(t);
      await t.pause(300);
      check(`${how}: 다음 요청은 남는다`, await t.mcp(), ["deny"]);
      await t.pause(600);
      await t.press("거절");
      await t.pause(200);
      check(`${how}: 사이를 두면 바로 거절한다`, await t.mcp(), ["deny", "deny"]);
    }),
  ),
  scenario("허용한 자리에 온 다음 요청의 [거절]", async (t, check) => {
    // 단추 수와 글의 길이가 요청마다 달라 자리가 겹친다. 겹치는 짝을 먼저 찾는다.
    const next = { id: 2, tier: "dangerous", answers: ["deny", "once"] };
    await t.approve(next);
    const deny = await t.button("거절").boundingBox();
    await t.page.evaluate(() => window.__stream("mcp.approvals", { kind: "closed", id: 2 }));
    await t.button("거절").waitFor({ state: "detached" });
    await t.approve({ id: 1 });
    await t.pause(UNLOCK);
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
    await t.page.mouse.click(x, y);
    await t.pause(120);
    const under = () =>
      t.page.evaluate(
        ([px, py]) => document.elementFromPoint(px, py)?.closest("button")?.textContent,
        [x, y],
      );
    check("누른 자리에 [거절] 이 왔다", await under(), "거절");
    await t.page.mouse.click(x, y);
    await t.pause(200);
    check("둘째 누름은 거절이 아니다", await t.mcp(), [["once", "session"][at]]);
  }),
  scenario("토스트가 떠 있는 동안", async (t, check) => {
    // 토스트도 `role=alertdialog` 다. 가린 창으로 세면 잠금이 영영 풀리지 않는다.
    await t.page.evaluate(() =>
      window.__emit("notification.show", {
        level: "error",
        message: "notification-dropped-too-large",
      }),
    );
    await t.page.getByText("너무 커서 빠졌다 (×2)").waitFor();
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
  }),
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
  }),
  ...[
    ["마우스", (t) => t.press("예")],
    ["Enter", (t) => t.button("예").press("Enter")],
    ["Space", (t) => t.button("예").press("Space")],
    ["낭독기의 click()", (t) => t.button("예").evaluate((el) => el.click())],
  ].map(([how, answer]) =>
    scenario("보통의 답하기", async (t, check) => {
      await t.ask({ text: HOST });
      await t.pause(UNLOCK);
      await answer(t);
      await t.pause(200);
      check(how, await t.git(), YES);
    }),
  ),
]);
await browser.close();
server.close();
console.log(engine, `${ran}개 확인, 틀림 ${failed}`);
process.exit(failed > 0 || ran === 0 ? 1 : 0);
