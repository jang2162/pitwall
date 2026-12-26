/** 이름에서 파일 이름을 만든다. 쓸 글자가 없으면(한글 이름) 비운다 — 사람이 적는다. */
export const fileFrom = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
