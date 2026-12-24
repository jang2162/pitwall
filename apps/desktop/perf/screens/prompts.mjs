// 저절로 뜨는 보안 창(git 암호 · 호스트 키)의 잠금과 첫 포커스를 실제 브라우저에서 본다. 뜬 순간의 키 · 누름은 답이 되지 않아야 한다.
//
//   PLAYWRIGHT=<playwright-core 폴더> node apps/desktop/perf/screens/prompts.mjs <지은 앱 폴더> [webkit|chromium|firefox]

import { openWindow, playwright, serve } from "./browser.mjs";

const [dir, engine = "webkit"] = process.argv.slice(2);
const server = await serve(dir);
const browser = await playwright()[engine].launch({ headless: true });
const HOST = "The authenticity of host 'mini (10.0.0.1)' can't be established.\nContinue?";
let failed = 0;

const check = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(
    engine,
    ok ? "맞음" : "틀림",
    what,
    JSON.stringify(got),
    ok ? "" : JSON.stringify(want),
  );
};

/** 자리를 바로 누른다 — `locator.click` 은 `aria-disabled` 인 단추가 풀리기를 기다린다. */
async function pressAt(page, name, clickCount = 1) {
  const box = await page.getByRole("button", { name }).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount });
}

async function ask(request) {
  const page = await openWindow(browser, server.url, "project");
  page.setDefaultTimeout(5000);
  await page.getByRole("treeitem", { name: /README/ }).click();
  await page.evaluate(
    (r) => window.__stream("git.prompts", { kind: "open", prompt: { promptId: 7, request: r } }),
    { kind: "askpass", ...request },
  );
  await page.getByText(request.text.split("\n")[0].slice(0, 20)).first().waitFor();
  return {
    page,
    answers: () =>
      page.evaluate(() =>
        window.__calls.filter((c) => c.method === "git.prompt.answer").map((c) => c.params.answer),
      ),
    focus: () =>
      page.evaluate(() => {
        const a = document.activeElement;
        return a.tagName === "INPUT" ? "칸" : a.textContent;
      }),
  };
}

{
  const { page, answers, focus } = await ask({ text: "me@mini's password: ", hint: "secret" });
  check("암호: 첫 포커스", await focus(), "칸");
  await page.keyboard.type("ls");
  await page.keyboard.press("Tab");
  check("암호: 뜬 순간의 Tab 뒤 포커스", await focus(), "칸");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 500);
  await pressAt(page, "취소");
  check("암호: 뜬 순간의 글 · Enter · Esc · 바깥 · 단추", await answers(), []);
  await page.waitForTimeout(1300);
  await page.locator("input[type=password]").focus();
  await page.keyboard.type("pw");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  check("암호: 풀린 뒤 Enter", await answers(), [{ kind: "askpass", value: "pw" }]);
  await page.context().close();
}
{
  const { page, answers, focus } = await ask({ text: HOST, hint: "secret" });
  check("호스트 키: 첫 포커스", await focus(), "취소");
  const names = await page.getByRole("dialog").getByRole("button").allTextContents();
  check("호스트 키: 단추 차례", names, ["예", "취소"]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await pressAt(page, "예", 2);
  check("호스트 키: 뜬 순간의 Enter · Space · 두 번 누름", await answers(), []);
  await page.waitForTimeout(1300);
  await page.getByRole("button", { name: "예" }).click();
  await page.waitForTimeout(200);
  check("호스트 키: 풀린 뒤 [예]", await answers(), [{ kind: "askpass", value: "yes" }]);
  await page.context().close();
}
{
  const { page, answers } = await ask({ text: HOST, hint: "secret" });
  await page.waitForTimeout(1300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  check("호스트 키: 풀린 뒤 Enter 는 취소", await answers(), [{ kind: "cancel" }]);
  await page.context().close();
}
{
  // 앞 질문의 [예] 를 두 번 누른 둘째 누름. 포커스가 [예] 로 가면 풀린 뒤의 Enter 가 받아들인다.
  const { page, answers, focus } = await ask({ text: HOST, hint: "secret" });
  await pressAt(page, "예", 2);
  check("호스트 키: 잠긴 [예] 를 누른 뒤 포커스", await focus(), "취소");
  await page.getByText("Continue?").click();
  await page.getByRole("heading").first().click();
  await page.keyboard.press("Tab");
  check("호스트 키: 잠긴 동안 글 · 제목을 누르고 Tab", await focus(), "취소");
  await page.waitForTimeout(1300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  check("호스트 키: 그 뒤 풀리고 Enter 는 취소", await answers(), [{ kind: "cancel" }]);
  await page.context().close();
}
for (const [request, name] of [
  [{ text: "me@mini's password: ", hint: "secret" }, "확인"],
  [{ text: HOST, hint: "secret" }, "취소"],
  [{ text: HOST, hint: "secret" }, "예"],
]) {
  // 사라지는 자물쇠 위를 누른 채 풀린 뒤, 그 단추 위에서 뗀다.
  const { page, answers } = await ask(request);
  const button = page.getByRole("button", { name });
  const icon = await button.locator("svg").boundingBox();
  await page.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1400);
  const box = await button.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up();
  await page.waitForTimeout(300);
  check(`잠긴 동안 누르기 시작한 [${name}]`, await answers(), []);
  await page.context().close();
}
{
  // 찾기 팝업이 떠 있어도 그 위에 뜬다.
  const page = await openWindow(browser, server.url, "project");
  await page.getByRole("treeitem", { name: /README/ }).click();
  await page.evaluate(() => window.__native("keymap://run-action", "action.find"));
  await page.locator("[cmdk-input]").waitFor();
  await page.evaluate(
    (r) => window.__stream("git.prompts", { kind: "open", prompt: { promptId: 8, request: r } }),
    { kind: "askpass", text: "me@mini's password: ", hint: "secret" },
  );
  await page.waitForTimeout(400);
  check(
    "찾기 팝업 위의 암호 창",
    await page.evaluate(() => document.activeElement.type),
    "password",
  );
  await page.context().close();
}
await browser.close();
server.close();
process.exit(failed > 0 ? 1 : 0);
