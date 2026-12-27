// 흐름 하나를 가진 가짜 Host(flow.mjs · tab-window-back.mjs).

export const FLOW = {
  schema: 1,
  name: "실패한 청구서 다시 만들기",
  steps: [
    { id: "failed", type: "query", name: "실패한 청구서", connection: "main", sql: "select 1" },
    { id: "render", type: "command", name: "PDF 만들기", needs: ["failed"], program: "uv" },
    { id: "check", type: "confirm", name: "결과 확인", needs: ["render"], message: "계속할까요?" },
  ],
};

/** 페이지 안의 가짜 Host. 글은 JSON 이다. 부른 고침과 옮긴 자리를 `__edits` · `__layouts` 에 남긴다. */
export function installFlow(flow) {
  let text = JSON.stringify(flow);
  window.__edits = [];
  window.__layouts = [];
  const summary = { description: null, problem: null, problemCode: null, problemLine: null };
  window.__answer = (method, p) => {
    switch (method) {
      case "flow.list": {
        const counts = { steps: flow.steps.length, writes: false, commands: true };
        return {
          trusted: true,
          flows: [
            { id: "reissue", name: flow.name, ...counts, ...summary },
            { id: "monthly", name: "월말 보고서", ...counts, ...summary },
          ],
          queries: [],
        };
      }
      case "flow.get":
        return { id: p.id, text, hash: "h", layout: null, problems: [] };
      case "flow.edit": {
        const model = JSON.parse(p.text);
        window.__edits.push(...p.edits);
        for (const e of p.edits) {
          if (e.op === "addStep") model.steps.push(e.step);
          if (e.op === "removeStep") model.steps = model.steps.filter((s) => s.id !== e.id);
        }
        return { text: JSON.stringify(model), model, problems: [], editable: true };
      }
      case "flow.save":
        text = p.text;
        return { hash: "h2" };
      case "flow.saveLayout":
        window.__layouts.push(p.places);
        return null;
      case "flow.plan":
        return { hash: "p", changes: [], writes: true, known: false, typeNames: [], problems: [] };
    }
  };
}
