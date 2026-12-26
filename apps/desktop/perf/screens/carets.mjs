// 커서가 여럿일 때 실제 엔진에서 본다: 한글 입력(조합 이벤트로 오는 것과, 앱의 WebKit 처럼 조합 이벤트 없이 앞 글자를 바꾸는 것), 이동 ·
// 선택 · 복사와 붙여넣기, 되돌리기, 커서 수에 따른 글자 하나의 시간.
//
//   node apps/desktop/perf/screens/carets.mjs <지은 폴더> [--engine chromium] [--shots <폴더>]
//
// 진짜 입력기는 아니다. 조합 이벤트와 글자 노드의 바뀜을 입력기가 내는 차례로 낸다(Chromium 은 CDP 로 엔진의 조합을 그대로 돌린다).

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { openWindow, playwright, serve } from "./browser.mjs";

const [dir, ...rest] = process.argv.slice(2);
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const engine = flag("--engine") ?? "webkit";
const shots = flag("--shots");
if (shots) mkdirSync(shots, { recursive: true });

const server = await serve(dir);
const browser = await playwright()[engine].launch();
const page = await openWindow(browser, server.url, "project");
await page.getByRole("treeitem", { name: /README\.md/ }).dblclick();
const content = page.locator(`.cm-content`).first();
await content.waitFor();
await content.click();

/** 글을 통째로 갈고 커서(숫자)나 선택(`[anchor, head]`)을 둔다. 마지막이 주 커서다. */
const set = (doc, at) =>
  page.evaluate(
    ([doc, at]) => {
      const view = window.__view ?? find();
      window.__view = view;
      function find() {
        const el = document.querySelector(".cm-content");
        return (el.cmTile ?? el.cmView).view;
      }
      const S = view.state.selection.constructor;
      if (doc !== null)
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
      const ranges = at.map((a) => (Array.isArray(a) ? S.range(a[0], a[1]) : S.cursor(a)));
      view.dispatch({ selection: S.create(ranges, ranges.length - 1) });
      view.focus();
    },
    [doc, at],
  );
const get = () =>
  page.evaluate(() => {
    const { state } = window.__view;
    return {
      doc: state.doc.toString(),
      at: state.selection.ranges.map((r) => (r.empty ? r.head : [r.anchor, r.head])),
    };
  });
const wait = (ms) => page.waitForTimeout(ms);

/** 조합 이벤트로: `steps` 는 조합 중의 글, 마지막이 확정된다. */
async function compose(steps, { commit = true } = {}) {
  if (engine === "chromium") {
    const cdp = (page.__cdp ??= await page.context().newCDPSession(page));
    for (const text of steps) {
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await wait(20);
    }
    if (commit) await cdp.send("Input.insertText", { text: steps.at(-1) });
  } else {
    await page.evaluate(() => {
      const el = window.__view.contentDOM;
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      window.__marked = 0;
    });
    for (const text of steps) {
      await page.evaluate(replaceBefore, [text, "insertCompositionText"]);
      await wait(20);
    }
    if (commit)
      await page.evaluate(
        (data) =>
          window.__view.contentDOM.dispatchEvent(
            new CompositionEvent("compositionend", { bubbles: true, data }),
          ),
        steps.at(-1),
      );
  }
  await wait(80);
}

/** 앱의 WebKit 처럼: 첫 자모는 `insertText`, 그 뒤는 앞 글자를 바꾼다(terminal/xterm-ime.ts 머리 주석). */
async function replaceTyping(steps) {
  await page.evaluate(() => (window.__marked = 0));
  for (const text of steps) {
    await page.evaluate(replaceBefore, [text, "insertReplacementText"]);
    await wait(20);
  }
  await wait(60);
}

/** 페이지 안에서: 커서 바로 앞의 `__marked` 글자를 `text` 로 바꾼다. 고른 글이 있으면 그것을 바꾼다. */
function replaceBefore([text, inputType]) {
  const el = window.__view.contentDOM;
  const selection = getSelection();
  if (window.__marked > 0)
    for (let i = 0; i < window.__marked; i++) selection.modify("extend", "backward", "character");
  if (!selection.isCollapsed) selection.getRangeAt(0).deleteContents();
  let { focusNode: node, focusOffset: offset } = selection;
  if (node.nodeType !== 3) {
    const made = document.createTextNode("");
    node.insertBefore(made, node.childNodes[offset] ?? null);
    [node, offset] = [made, 0];
  }
  node.insertData(offset, text);
  selection.collapse(node, offset + text.length);
  window.__marked = text.length;
  el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType }));
}

const problems = [];
function check(name, got, doc, at) {
  const ok = got.doc === doc && (at === undefined || JSON.stringify(got.at) === JSON.stringify(at));
  if (!ok) problems.push(name);
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got.doc)} ${JSON.stringify(got.at)}${ok ? "" : ` (바란 것 ${JSON.stringify(doc)} ${JSON.stringify(at ?? "")})`}`,
  );
}

const SYLLABLES = ["ㄱ", "가", "간", "가나"];
for (const [how, type] of [
  ["조합", compose],
  ["바꾸기", replaceTyping],
]) {
  await set("a\nb\nc\n", [1, 3, 5]);
  await type(SYLLABLES);
  check(`${how}: 줄마다`, await get(), "a가나\nb가나\nc가나\n", [3, 7, 11]);
  await set("a, b, c", [1, 4, 7]);
  await type(SYLLABLES);
  check(`${how}: 같은 줄`, await get(), "a가나, b가나, c가나", [3, 8, 13]);
  await set("foo foo\nfoo\n", [
    [0, 3],
    [4, 7],
    [8, 11],
  ]);
  await type(SYLLABLES);
  check(`${how}: 고른 글`, await get(), "가나 가나\n가나\n", [2, 5, 8]);
  await type(["ㄷ", "다"]);
  check(`${how}: 이어서`, await get(), "가나다 가나다\n가나다\n", [3, 7, 11]);
  await page.keyboard.type("x");
  await wait(40);
  check(`${how}: 그 뒤 영문`, await get(), "가나다x 가나다x\n가나다x\n", [4, 9, 14]);
}

// 조합하는 중에: 다른 곳에 커서 더하기, 옮기기, Esc.
const during = async (name, act, doc, at) => {
  await set("a, b\nc\n", [1, 4]);
  await compose(["ㄱ", "가"], { commit: false });
  await act();
  await wait(120);
  check(`조합 중 ${name}`, await get(), doc, at);
};
const settleIme = async () => {
  if (engine === "webkit")
    await page.evaluate(() =>
      window.__view.contentDOM.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "가" }),
      ),
    );
};
await during(
  "⌥⇧클릭",
  async () => {
    const box = await page.evaluate(() => {
      const v = window.__view;
      const r = v.coordsAtPos(v.state.doc.line(2).to);
      return { x: r.left, y: (r.top + r.bottom) / 2 };
    });
    await settleIme();
    await page.keyboard.down("Alt");
    await page.keyboard.down("Shift");
    await page.mouse.click(box.x, box.y);
    await page.keyboard.up("Shift");
    await page.keyboard.up("Alt");
  },
  "a가, b가\nc\n",
  [2, 6, 8],
);
await during(
  "선택을 옮김",
  () =>
    page.evaluate(() => window.__view.dispatch({ selection: { anchor: 0 }, userEvent: "select" })),
  "a가, b가\nc\n",
  [0],
);

// 앞의 시험이 남긴 조합을 끝낸다 — 조합 중에는 CodeMirror 가 키를 받지 않는다.
await settleIme();
await wait(100);

// 마우스.
const spot = (pos) =>
  page.evaluate((pos) => {
    const r = window.__view.coordsAtPos(pos);
    return { x: r.left, y: (r.top + r.bottom) / 2 };
  }, pos);
const hold = async (keys, act) => {
  for (const key of keys) await page.keyboard.down(key);
  await act();
  for (const key of keys.toReversed()) await page.keyboard.up(key);
  await wait(60);
};
const clickAt = async (pos, options) => {
  const at = await spot(pos);
  await page.mouse.click(at.x, at.y, options);
};
const drag = async (from, to) => {
  const [a, b] = [await spot(from), await spot(to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
};
const LINES = "alpha beta\ngamma delta\nx\nepsilon zeta\n";
await set(LINES, [2]);
await hold(["Alt", "Shift"], () => clickAt(14));
check("⌥⇧클릭으로 더하기", await get(), LINES, [2, 14]);
await hold(["Alt", "Shift"], () => clickAt(2));
check("⌥⇧클릭으로 빼기", await get(), LINES, [14]);
await hold(["Alt", "Shift"], () => drag(0, 5));
check("⌥⇧끌기", await get(), LINES, [[0, 5], 14]);
await wait(500);
await hold(["Alt", "Shift"], () => clickAt(19, { clickCount: 2 }));
check("⌥⇧두 번 누르기", await get(), LINES, [[0, 5], 14, [17, 22]]);
await set(LINES, [0]);
await hold(["Alt"], () => drag(1, 29));
check("⌥끌기(사각)", await get(), LINES, [[1, 4], [12, 15], 24, [26, 29]]);

// 이동 · 선택 · 합치기.
const press = async (...keys) => {
  for (const key of keys) await page.keyboard.press(key);
  await wait(40);
};
// 헤드리스 Chromium 의 CodeMirror 는 이 user agent 에서 Mac 의 키를 쓰지 않는다. 앱은 WebKit 이다.
const mac = engine === "webkit";
if (mac) {
  await set(LINES, [0, 11]);
  await press("Alt+ArrowRight");
  check("낱말 이동", await get(), LINES, [5, 16]);
  await press("Alt+Shift+ArrowRight");
  check("낱말 선택", await get(), LINES, [
    [5, 10],
    [16, 22],
  ]);
  await press("Meta+ArrowLeft");
  check("줄 처음", await get(), LINES, [0, 11]);
  await press("Meta+Shift+ArrowRight");
  check("줄 끝까지 선택", await get(), LINES, [
    [0, 10],
    [11, 22],
  ]);
  await set(LINES, [2, 5]);
  await press("Meta+ArrowRight");
  check("만난 커서는 하나", await get(), LINES, [10]);
}

// 복사 · 붙여넣기: 커서마다 자기 것을 붙인다.
await set("a1 b2\n[] []\n", [
  [0, 2],
  [3, 5],
]);
const copied = await page.evaluate(() => {
  const data = new DataTransfer();
  const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  window.__view.contentDOM.dispatchEvent(event);
  return data.getData("text/plain");
});
await set(null, [7, 10]);
await page.evaluate((text) => {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  window.__view.contentDOM.dispatchEvent(event);
}, copied);
await wait(60);
check(`복사(${JSON.stringify(copied)}) · 붙여넣기`, await get(), "a1 b2\n[a1] [b2]\n", [9, 14]);
if (mac) {
  await press("Meta+z");
  check("되돌리기", await get(), "a1 b2\n[] []\n", [7, 10]);
}

// 고른 글이 보이는가: 테마의 색이고, 현재 줄의 바탕이 덮지 않는다. 글자 사이의 빈칸 하나를 실제로 찍어 본다.
await set("a   b\nc   d\n", [
  [0, 5],
  [6, 11],
]);
await wait(200);
const wanted = await page.evaluate(() => {
  const probe = document.body.appendChild(document.createElement("div"));
  probe.style.backgroundColor = "var(--pw-editor-selectionBackground)";
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
});
for (const pos of [2, 8]) {
  const at = await spot(pos);
  const png = await page.screenshot({
    clip: { x: Math.round(at.x), y: Math.round(at.y), width: 2, height: 2 },
  });
  const painted = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(2, 2).getContext("2d");
    canvas.drawImage(image, 0, 0);
    return `rgb(${canvas.getImageData(0, 0, 1, 1).data.slice(0, 3).join(", ")})`;
  }, png.toString("base64"));
  // 색 공간을 거치며 1 ~ 2 씩 달라진다.
  const numbers = (color) => color.match(/\d+/g).map(Number);
  const near = numbers(painted).every((v, i) => Math.abs(v - numbers(wanted)[i]) <= 3);
  if (!near) problems.push("고른 글의 색");
  console.log(`${near ? "ok  " : "FAIL"} 고른 글의 색: ${painted} (테마 ${wanted})`);
}

// 화면 밖의 커서로 가기.
await set("line\n".repeat(300), [2, 1402]);
await page.evaluate(() => window.__native("keymap://run-action", "editor.nextCursor"));
await wait(150);
const seen = await page.evaluate(() => {
  const view = window.__view;
  const box = view.scrollDOM.getBoundingClientRect();
  const at = view.coordsAtPos(view.state.selection.main.head);
  return at !== null && at.top >= box.top && at.bottom <= box.bottom;
});
console.log(`${seen ? "ok  " : "FAIL"} 다음 커서로 이동: 보이는가 ${seen}`);
if (!seen) problems.push("다음 커서로 이동");
if (shots) {
  await set(LINES, [[0, 5], [17, 22], 24, [25, 32]]);
  await wait(200);
  await page.screenshot({ path: join(shots, `${engine}-carets.png`) });
}

// 글자 하나를 넣는 시간.
for (const n of [100, 300, 500, 1000]) {
  await set(
    "word word\n".repeat(n),
    Array.from({ length: n }, (_, i) => i * 10 + 4),
  );
  await wait(100);
  const ms = await page.evaluate(async () => {
    const view = window.__view;
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      document.execCommand("insertText", false, "x");
      view.observer.flush?.();
      view.contentDOM.getBoundingClientRect();
      times.push(performance.now() - t);
      await new Promise((r) => setTimeout(r, 30));
    }
    return times.toSorted((a, b) => a - b)[2];
  });
  const typed = (await get()).doc.split("\n")[0];
  if (typed !== "wordxxxxx word") problems.push(`커서 ${n}개 입력`);
  const keys = {};
  for (const key of ["Backspace", "Enter", "ArrowLeft"])
    keys[key] = await page.evaluate(async (key) => {
      const view = window.__view;
      const times = [];
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const keyCode = { Backspace: 8, Enter: 13, ArrowLeft: 37 }[key];
        view.contentDOM.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            keyCode,
            code: key,
            bubbles: true,
            cancelable: true,
          }),
        );
        view.contentDOM.getBoundingClientRect();
        times.push(performance.now() - t);
        await new Promise((r) => setTimeout(r, 30));
      }
      return Math.round(times.toSorted((a, b) => a - b)[1]);
    }, key);
  console.log(`커서 ${n}개: 글자 하나 ${ms.toFixed(1)} ms, ${JSON.stringify(keys)} (${typed})`);
}
console.log("콘솔 오류:", page.problems.length, page.problems.slice(0, 3));
await browser.close();
server.close();
if (problems.length > 0) {
  console.error(`${problems.length}곳이 다르다: ${problems.join(", ")}`);
  process.exitCode = 1;
}
