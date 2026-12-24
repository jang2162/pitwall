// happy-dom 21 에 없는 표준 속성을 채운다(vite.config.ts 의 `test.setupFiles`). 브라우저에는 있어 부품이 그대로 읽는다 — `@develma/ui` 의
// `Table`(`narrow="stack"`)은 칸마다 `table.tHead.rows` 로 제 열의 이름을 찾고, 없으면 그 표가 든 화면을 그리지 못한다.

const section = globalThis.HTMLTableSectionElement as typeof HTMLTableSectionElement | undefined;
if (section && !("rows" in section.prototype))
  Object.defineProperty(section.prototype, "rows", {
    configurable: true,
    get(this: HTMLTableSectionElement) {
      return [...this.children].filter((el) => el.tagName === "TR");
    },
  });

// `document` 가 `window.Document` 의 것이 아니라고 답한다. react-aria 는 창 · 메뉴가 뜰 때 안에 이미 포커스가 있는지 보며 이것을 묻는다 —
// 거짓이면 `autoFocus` 가 선 칸이나 메뉴의 첫 항목에서 포커스를 창으로 빼앗는다. 브라우저에서는 그러지 않는다.
const view = globalThis.document?.defaultView as (Window & { Document: typeof Document }) | null;
if (view && !(document instanceof view.Document))
  Object.defineProperty(view.Document, Symbol.hasInstance, {
    configurable: true,
    value: (node: unknown) => (node as Node | null)?.nodeType === 9,
  });

// `<select>` 의 `size` 와 `<option>` 의 `defaultSelected` 가 없다. react-hook-form 은 창과 함께 처음 그려진 고르기 칸을 사람이 이미 고쳤는지
// 이 둘로 보고, 없으면 고친 것으로 여겨 넘긴 처음 값 대신 첫 항목을 쓴다.
const selectElement = globalThis.HTMLSelectElement as typeof HTMLSelectElement | undefined;
if (selectElement && !("size" in selectElement.prototype))
  Object.defineProperty(selectElement.prototype, "size", {
    configurable: true,
    get(this: HTMLSelectElement) {
      return Number(this.getAttribute("size") ?? 0);
    },
  });
const optionElement = globalThis.HTMLOptionElement as typeof HTMLOptionElement | undefined;
if (optionElement && !("defaultSelected" in optionElement.prototype))
  Object.defineProperty(optionElement.prototype, "defaultSelected", {
    configurable: true,
    get(this: HTMLOptionElement) {
      return this.hasAttribute("selected");
    },
  });

// 모듈로 둔다.
export {};
