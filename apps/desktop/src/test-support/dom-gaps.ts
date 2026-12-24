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

// 모듈로 둔다.
export {};
