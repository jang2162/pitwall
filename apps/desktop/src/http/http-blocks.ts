// `.http` 문서의 요청 줄(19-v1-plan V1-26 — 거터 ▶ 을 그릴 줄). 규칙은 Host 의 파서(crates/pw-http/src/parse.rs)와 같다: `###` 로
// 시작하는 줄이 블록을 나누고, 블록 안에서 빈 줄 · 주석(`#` · `//`) · 파일 변수(`@name = value`)가 아닌 첫 줄이 요청 줄이다. ▶ 을
// 누르면 그 줄을 Host 에 보내고 Host 가 그 줄이 든 블록 하나만 보낸다 — 여기서 요청을 해석하지 않는다(줄만 고른다).

const FILE_VAR = /^@[A-Za-z_][A-Za-z0-9_.-]*\s*=/;

/** 요청 줄 번호(1부터, 차례대로). */
export function requestLines(text: string): number[] {
  const lines = text.split("\n");
  const out: number[] = [];
  let found = false;
  lines.forEach((raw, i) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("###")) {
      found = false;
      return;
    }
    if (found) return;
    const t = line.trim();
    if (t === "" || t.startsWith("#") || t.startsWith("//") || FILE_VAR.test(t)) return;
    found = true;
    out.push(i + 1);
  });
  return out;
}
