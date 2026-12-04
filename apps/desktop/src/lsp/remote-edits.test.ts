// @vitest-environment happy-dom
// 다른 머신 탭의 여러 파일 편집 · 외부 소스 탭(19-v1-plan V1-05). rename(⇧F6) · 코드 액션의 편집은 그 문서의 머신 연결로만 쓴다 —
// 파일마다 그 머신의 `fs.*`, 열린 문서는 창의 문서 모델(머신을 붙인 열쇠). 두 머신에 걸친 편집 · 그 체크아웃 밖 파일은 아무것도 쓰지
// 않고 까닭을 보인다. 편집을 고른 뒤 그 머신의 연결이 바뀌면 새 연결로도, 이 머신으로도 쓰지 않는다.
//
// 이 머신 디스크와 그 머신 디스크에 **같은 경로** 파일을 두어 엉뚱한 머신으로 새면 드러나게 했다. 그 머신 연결은 진짜 길
// (machine-routes.ts `machineLspRoutes` — `pin` 포함)이고, 연결마다 부른 것을 적는다.

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  ERROR_CODE,
  type EventMessage,
  type FsContent,
  type LspWorkspaceEdit,
  type RpcClient,
  RpcCallError,
} from "@pitwall/rpc-client";
import { describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { checkoutKey, LOCAL_MACHINE, qualify, unqualify } from "../checkout/checkout";
import { createDocumentStore, type DocumentSource } from "../editor/documents";
import { editorContext } from "../editor/extensions/context";
import { runCodeAction } from "./code-actions";
import { fakeDisk } from "./edit-testing";
import {
  createEditWindow,
  editFs,
  editWindowOf,
  inCheckout,
  insideCheckout,
  LSP_APPLY_EDIT_TOPIC,
} from "./edit-window";
import { createLspSessions, type LspDocument } from "./lsp-sessions";
import { fakeLspDocuments, fakeLspServer } from "./lsp-testing";
import { machineLspRoutes, type MachineHosts } from "./machine-routes";
import { createOutsideSources } from "./outside-sources";
import { renameAt, renameInputField } from "./rename";
import type { PreviewFile } from "./workspace-edit";

const MINI = "SHA256:mini/fingerprint";
const OTHER = "SHA256:other/fingerprint";
const WT = "/work/demo-wt";
const A = `${WT}/src/a.rs`;
const B = `${WT}/src/b.rs`;
/** 그 머신의 메인 체크아웃 파일 — Host 의 루트(프로젝트 루트 + 워크트리)에는 들지만 그 문서의 체크아웃 밖이다. */
const MAIN_B = "/work/demo/src/b.rs";
/** 체크아웃 안의 심볼릭 링크 — 실제 경로는 `MAIN_B`. */
const LINK = `${WT}/src/link.rs`;
/** 체크아웃 안의 심볼릭 링크 폴더 — 실제 경로는 그 머신 메인 체크아웃의 `src`. */
const LINKDIR = `${WT}/src/linkdir`;
/** 그 머신 메인 체크아웃 문서와, 메인 체크아웃 안에 든 연결 워크트리의 파일(메인 체크아웃 문서에는 밖이다). */
const MAIN_A = "/work/demo/src/a.rs";
const NESTED = "/work/demo/.worktrees/x";
const NESTED_B = `${NESTED}/src/b.rs`;
const FILES = {
  [A]: "fn old() {}",
  [B]: "old();",
  [MAIN_A]: "fn old() {}",
  [MAIN_B]: "old();",
  [NESTED_B]: "old();",
};
const CAP = { server: "rust-analyzer", options: true, optionsTruncated: false };
const settle = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

const renameTo = (path: string, line = 0, from = 3, to = 6) => ({
  kind: "text" as const,
  path,
  version: null,
  foreign: false,
  edits: [
    {
      range: { start: { line, character: from }, end: { line, character: to } },
      newText: "neo",
    },
  ],
});
const renameEdit = (...paths: string[]): LspWorkspaceEdit => ({
  changes: paths.map((p) => renameTo(p, 0, p === A ? 3 : 0, p === A ? 6 : 3)),
});

/** 파일 RPC 를 디스크에 잇는다(연결 하나의 `fs.*`). */
interface FsParams {
  path: string;
  from: string;
  to: string;
  content: FsContent;
  bom: boolean;
  expectedVersion: string | null;
  paths: string[];
}
function fsCall(disk: ReturnType<typeof fakeDisk>, method: string, p: FsParams) {
  switch (method) {
    case "fs.stat":
      return disk.fs.stat(p.path);
    case "fs.read":
      return disk.fs.read(p.path);
    case "fs.write":
      return disk.fs.write(p.path, p.content, p.bom, p.expectedVersion);
    case "fs.create":
      return disk.fs.create(p.path);
    case "fs.rename":
      return disk.fs.rename(p.from, p.to);
    case "fs.trash":
      return disk.fs.trash(p.paths[0]!);
  }
  return undefined;
}

async function setup() {
  // 이 머신: 창의 길(fakeLspServer) — `fs.*` 는 이 머신 디스크로.
  const here = fakeLspServer();
  here.setFeatures({ rename: CAP, code_action: CAP } as never);
  const hereDisk = fakeDisk("/work", FILES);
  for (const m of ["fs.stat", "fs.read", "fs.write", "fs.create", "fs.rename", "fs.trash"])
    here.handle(m, async (p) => fsCall(hereDisk, m, p as never));

  // 그 머신: 연결(RpcClient)마다 부른 것을 적는다. 같은 머신 · 같은 디스크 · 같은 언어 서버.
  const mini = fakeLspServer();
  mini.setFeatures({ rename: CAP, code_action: CAP } as never);
  const miniDisk = fakeDisk("/work", FILES);
  const sent: { conn: string; method: string; params: Record<string, unknown> }[] = [];
  const handlers = new Map<string, (params: Record<string, unknown>) => Promise<unknown>>();
  const listeners = new Set<{ topics: string[]; listener: (e: EventMessage) => void }>();
  const clientOf = (conn: string) =>
    ({
      call: async (method: string, params: Record<string, unknown>) => {
        sent.push({ conn, method, params });
        // 체크아웃 안의 심볼릭 링크가 그 머신의 메인 체크아웃 파일로 풀린다(실제 경로가 밖).
        const link = { [LINK]: MAIN_B, [LINKDIR]: "/work/demo/src" }[params["path"] as string];
        if (method === "fs.stat" && link !== undefined)
          return { ...(await miniDisk.fs.stat(link)), path: link };
        if (method.startsWith("fs.")) return fsCall(miniDisk, method, params as never);
        const doc = method.match(/^lsp\.document\.(open|change|save|close|capabilities)$/)?.[1];
        if (doc)
          return (mini.source as never as Record<string, (p: unknown) => unknown>)[doc]!(params);
        const handler = handlers.get(method);
        if (!handler)
          throw new RpcCallError({ code: ERROR_CODE.METHOD_NOT_FOUND, message: `no ${method}` });
        return handler(params);
      },
      subscribe: async (params: { topics: string[] }, listener: (e: EventMessage) => void) => {
        const entry = { topics: params.topics, listener };
        listeners.add(entry);
        return { unsubscribe: async () => void listeners.delete(entry) };
      },
    }) as unknown as RpcClient;
  const store = createStore(() => ({ seq: 0 }));
  let client: RpcClient | undefined;
  const connect = (conn: string) => {
    client = clientOf(conn);
    store.setState({ seq: store.getState().seq + 1 });
  };
  connect("mini-1");
  /** 그 머신 연결이 보는 프로젝트(같은 연결에서 바뀌는 경우 — `pin` 의 프로젝트 판정). */
  let projectId = "r1";
  const hosts: MachineHosts = {
    store,
    connection: (machine) =>
      machine === MINI ? { client, projectId } : { client: undefined, projectId: undefined },
    client: async () => ({ client: client!, projectId: "r1" }),
  };

  // 창의 문서 모델: 열쇠가 머신을 붙인 경로다 — 그 머신의 것은 그 머신 디스크에서.
  const routed = (path: string) => {
    const { machine, path: at } = unqualify(path);
    return {
      disk: machine === MINI ? miniDisk : hereDisk,
      at,
      back: (p: string) => qualify(machine, p),
    };
  };
  const source: DocumentSource = {
    stat: async (path) => {
      const r = routed(path);
      const s = await r.disk.source.stat(r.at, undefined);
      return { ...s, path: r.back(s.path) };
    },
    read: async (params) => {
      const r = routed(params.path);
      const read = await r.disk.source.read({ ...params, path: r.at }, undefined);
      return { ...read, path: r.back(read.path) };
    },
    write: async (params) => {
      const r = routed(params.path);
      const w = await r.disk.source.write!({ ...params, path: r.at }, undefined);
      return { ...w, path: r.back(w.path) };
    },
  };
  const documents = createDocumentStore(source);
  documents.acquire(qualify(MINI, A), checkoutKey({ machine: MINI, worktree: WT }));
  for (let i = 0; i < 50 && documents.get(qualify(MINI, A))?.status !== "text"; i++)
    await settle(1);

  const sessions = createLspSessions({
    source: here.source,
    services: here.services,
    documents: fakeLspDocuments({
      [qualify(MINI, A)]: FILES[A],
      [qualify(MINI, MAIN_A)]: FILES[MAIN_A],
      [A]: FILES[A],
      [MAIN_A]: FILES[MAIN_A],
    }),
    projectId: "p1",
    machine: machineLspRoutes(() => hosts, {}),
  });
  const remote = sessions.acquire(
    qualify(MINI, A),
    "Rust",
    checkoutKey({ machine: MINI, worktree: WT }),
  ).document;
  const local = sessions.acquire(A, "Rust").document;
  await settle();

  const previews: (readonly PreviewFile[])[] = [];
  const notify = vi.fn((_input: { level: string; title: string; body?: string }) => ({
    retire() {},
    close() {},
    update() {},
  }));
  const strings = new Proxy({} as Record<string, unknown>, {
    get: (_t, key) =>
      typeof key === "string" && /^(machines|outsideCheckout|stale|undo)$/.test(key)
        ? key
        : (m?: unknown) => `${String(key)}:${String(m)}`,
  });
  /** 미리보기가 떠 있는 동안 할 일. */
  let onPreview: (() => void) | undefined;
  const win = createEditWindow({
    services: here.services,
    fs: editFs(here.services, "p1", () => undefined),
    workspace: { documents, moved: vi.fn(), deleted: vi.fn() },
    preview: async (files) => {
      previews.push(files);
      onPreview?.();
      return true;
    },
    strings: () => strings as never,
    notify: notify as never,
    lightbulb: () => true,
    route: (machine) => sessions.route(machine),
  });
  const off = editWindowOf(remote)?.register(remote);
  const handle = (method: string, run: (params: Record<string, unknown>) => Promise<unknown>) =>
    handlers.set(method, run);
  const writes = (conn: string) =>
    sent.filter((s) => s.conn === conn && /^fs\.(write|create|rename|trash)$/.test(s.method));
  const hereWrites = () =>
    ["fs.write", "fs.create", "fs.rename", "fs.trash"].flatMap((m) => here.called(`call:${m}`));
  return {
    here,
    hereDisk,
    miniDisk,
    sent,
    writes,
    hereWrites,
    connect,
    handle,
    set projectId(next: string) {
      projectId = next;
      store.setState({ seq: store.getState().seq + 1 });
    },
    set onPreview(hook: (() => void) | undefined) {
      onPreview = hook;
    },
    /** 그 머신 연결에 걸린 구독 중 `topic` 을 받는 것의 수. */
    subscribed: (topic: string) => [...listeners].filter((l) => l.topics.includes(topic)).length,
    emit: (topic: string, payload: unknown) => {
      for (const l of listeners)
        if (l.topics.includes(topic))
          l.listener({ subscriptionId: 0, projectId: "r1", topic, payload: payload as never });
    },
    documents,
    sessions,
    remote,
    local,
    win,
    notify,
    previews,
    off,
  };
}

const viewOf = (doc: LspDocument, text: string) =>
  new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text,
      extensions: [editorContext.of({ lsp: doc } as never), renameInputField],
    }),
  });

/** ⇧F6 → 이름 입력에 `name` · ↩. */
async function rename(doc: LspDocument, win: Parameters<typeof renameAt>[1], name: string) {
  const view = viewOf(doc, FILES[A]);
  view.dispatch({ selection: { anchor: 4 } });
  const done = renameAt(view, win);
  let input: HTMLInputElement | null = null;
  for (let i = 0; i < 50 && !(input = view.dom.querySelector(".cm-lsp-rename-input")); i++)
    await settle(1);
  if (!input) throw new Error("no rename input");
  input.value = name;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await done;
  view.destroy();
}

const prepared = async () => ({
  server: "rust-analyzer",
  target: { kind: "range", from: 3, to: 6, placeholder: null },
  staleVersion: false,
});

describe("a multi-file edit of another machine's document", () => {
  it("renames through that machine's connection only — files on its disk, the open document in the window's model", async () => {
    const fx = await setup();
    fx.handle("lsp.rename.prepare", prepared);
    fx.handle("lsp.rename", async () => ({
      server: "rust-analyzer",
      edit: renameEdit(A, B),
      staleVersion: false,
    }));
    await rename(fx.remote, fx.win, "neo");
    // 그 머신 언어 서버에 물었다 — 이 머신 서버에는 묻지 않았다.
    expect(fx.sent.filter((s) => s.method === "lsp.rename")).toHaveLength(1);
    expect(fx.here.called("call:lsp.rename")).toEqual([]);
    // 미리보기는 어느 머신의 어느 파일인지 보인다.
    expect(fx.previews).toHaveLength(1);
    expect(fx.previews[0]!.map((f) => [f.machine, f.path]).sort()).toEqual([
      [MINI, A],
      [MINI, B],
    ]);
    // 그 머신 디스크: 닫힌 파일은 `fs.write`, 열린 문서는 창의 문서 모델(머신을 붙인 열쇠)로 넣고 저장했다.
    expect(fx.miniDisk.text(B)).toBe("neo();");
    expect(fx.miniDisk.text(A)).toBe("fn neo() {}");
    const open = fx.documents.get(qualify(MINI, A));
    expect(open?.status === "text" && open.live.text.toString()).toBe("fn neo() {}");
    expect(fx.writes("mini-1").map((w) => w.params["path"])).toEqual([B]);
    expect(fx.writes("mini-1")[0]!.params).toMatchObject({ projectId: "r1", worktree: WT });
    // 이 머신: 같은 경로 파일이 있어도 하나도 쓰지 않았다(이 머신 연결 0).
    expect(fx.hereWrites()).toEqual([]);
    expect(fx.here.called("call:fs.stat")).toEqual([]);
    expect([fx.hereDisk.text(A), fx.hereDisk.text(B)]).toEqual([FILES[A], FILES[B]]);
    // 되돌리기도 그 머신으로 간다.
    await fx.win.undoLast();
    expect(fx.miniDisk.text(B)).toBe("old();");
    expect(fx.hereWrites()).toEqual([]);
  });

  it("refuses an edit that spans two machines and writes nothing anywhere", async () => {
    const fx = await setup();
    const spans = { changes: [renameTo(B, 0, 0, 3), renameTo(qualify(OTHER, B), 0, 0, 3)] };
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: spans,
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.remote, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    // 이 머신 문서의 편집에 다른 머신 경로가 끼어도 같다.
    fx.here.handle("lsp.codeAction.resolve", async () => ({
      edit: { changes: [renameTo(B, 0, 0, 3), renameTo(qualify(MINI, B), 0, 0, 3)] },
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.local, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify.mock.calls.filter(([n]) => n.title === "machines")).toHaveLength(2);
    expect(fx.sent.filter((s) => s.method.startsWith("fs."))).toEqual([]);
    expect(fx.here.called("call:fs.stat")).toEqual([]);
    expect(fx.hereWrites()).toEqual([]);
    expect([fx.miniDisk.text(B), fx.hereDisk.text(B)]).toEqual([FILES[B], FILES[B]]);
    expect(fx.previews).toEqual([]);
  });

  it("refuses an edit with a file outside that document's checkout and writes nothing", async () => {
    const fx = await setup();
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(B, MAIN_B),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.remote, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", title: "outsideCheckout", body: MAIN_B }),
    );
    expect(fx.writes("mini-1")).toEqual([]);
    expect([fx.miniDisk.text(B), fx.miniDisk.text(MAIN_B)]).toEqual([FILES[B], FILES[MAIN_B]]);
    expect(fx.hereWrites()).toEqual([]);
  });

  it("refuses a file whose real path leads outside the checkout and writes nothing", async () => {
    const fx = await setup();
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(B, LINK),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.remote, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
    expect(fx.writes("mini-1")).toEqual([]);
    expect(fx.sent.some((s) => s.method === "fs.read" && s.params["path"] === MAIN_B)).toBe(false);
    expect([fx.miniDisk.text(B), fx.miniDisk.text(MAIN_B)]).toEqual([FILES[B], FILES[MAIN_B]]);
    expect(fx.hereWrites()).toEqual([]);
  });

  it("refuses a new file or a rename target under a link folder that leads outside the checkout", async () => {
    const fx = await setup();
    // 글자 경로는 체크아웃 안이다 — 부모 폴더의 `fs.stat` 이 준 실제 경로만 밖을 드러낸다.
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: {
        changes: [
          { kind: "create", path: `${LINKDIR}/new.rs`, overwrite: false, ignoreIfExists: false },
        ],
      },
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.remote, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: {
        changes: [
          {
            kind: "rename",
            from: B,
            to: `${LINKDIR}/b2.rs`,
            overwrite: false,
            ignoreIfExists: false,
          },
        ],
      },
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(fx.remote, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.writes("mini-1")).toEqual([]);
    expect(fx.miniDisk.has("/work/demo/src/new.rs")).toBe(false);
    expect(fx.miniDisk.has(B)).toBe(true);
    expect(fx.hereWrites()).toEqual([]);
    expect(fx.notify.mock.calls.filter(([n]) => n.level === "error")).toHaveLength(2);
  });

  it("holds a main-checkout document to its checkout — not the worktree inside it, not the Host roots", async () => {
    const fx = await setup();
    fx.handle("project.get", async () => ({ id: "r1", roots: ["/work/demo"] }));
    fx.handle("git.worktrees", async () => ({
      workTree: "/work/demo",
      worktrees: [
        { path: "/work/demo", main: true },
        { path: NESTED, main: false },
        { path: WT, main: false },
      ],
    }));
    const main = fx.sessions.acquire(
      qualify(MINI, MAIN_A),
      "Rust",
      checkoutKey({ machine: MINI }),
    ).document;
    await settle();
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(MAIN_B, NESTED_B),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", title: "outsideCheckout", body: NESTED_B }),
    );
    expect(fx.writes("mini-1")).toEqual([]);
    expect([fx.miniDisk.text(MAIN_B), fx.miniDisk.text(NESTED_B)]).toEqual([
      FILES[MAIN_B],
      FILES[NESTED_B],
    ]);
    // 대조: 그 체크아웃 안만 바꾸면 그 머신 연결로 쓴다(메인 체크아웃 범위 — 워크트리 없이).
    fx.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(MAIN_B),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.miniDisk.text(MAIN_B)).toBe("neo();");
    expect(fx.writes("mini-1")[0]!.params).toMatchObject({ projectId: "r1", worktree: null });
    expect(fx.hereWrites()).toEqual([]);
  });

  it("holds this machine's document to its checkout too — one file outside and nothing is written", async () => {
    const fx = await setup();
    fx.here.handle("project.get", async () => ({ id: "p1", roots: ["/work/demo"] }));
    fx.here.handle("git.worktrees", async () => ({
      workTree: "/work/demo",
      worktrees: [
        { path: "/work/demo", main: true },
        { path: NESTED, main: false },
      ],
    }));
    const main = fx.sessions.acquire(MAIN_A, "Rust").document;
    await settle();
    // 이 머신 Host 도 이 쓰기(범위를 밝히지 않은 편집 길)를 파일마다 거절하지만, 그러면 앞 파일이 쓰인 채 남는다 — 먼저 전체를 본다.
    fx.here.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(MAIN_B, NESTED_B),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify).toHaveBeenCalledWith(
      expect.objectContaining({ level: "error", title: "outsideCheckout", body: NESTED_B }),
    );
    expect(fx.hereWrites()).toEqual([]);
    expect([fx.hereDisk.text(MAIN_B), fx.hereDisk.text(NESTED_B)]).toEqual([
      FILES[MAIN_B],
      FILES[NESTED_B],
    ]);
    // 대조: 그 체크아웃 안만 바꾸면 이 머신 연결로 쓴다.
    fx.here.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(MAIN_B),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.hereDisk.text(MAIN_B)).toBe("neo();");
    expect(fx.writes("mini-1")).toEqual([]);
    // 편집 길은 쓰기 범위를 밝히지 않는다 — Host 가 체크아웃 범위(좁은 쪽)로 판정한다(사람의 파일 작업만 `reach: "project"`).
    const written = fx.hereWrites();
    expect(written.length).toBeGreaterThan(0);
    for (const params of written) expect(params).not.toHaveProperty("reach");
  });

  it("refuses moving or deleting a folder that holds a linked worktree from a main-checkout document and writes nothing", async () => {
    const fx = await setup();
    fx.here.handle("project.get", async () => ({ id: "p1", roots: ["/work/demo"] }));
    fx.here.handle("git.worktrees", async () => ({
      workTree: "/work/demo",
      worktrees: [
        { path: "/work/demo", main: true },
        { path: NESTED, main: false },
      ],
    }));
    const main = fx.sessions.acquire(MAIN_A, "Rust").document;
    await settle();
    const holder = "/work/demo/.worktrees";
    // 폴더 자체는 메인 체크아웃 안이지만 지우거나 옮기면 그 안의 연결 워크트리가 함께 간다(V1-38 리뷰 B1 — Host 도 같은 판정이다).
    for (const change of [
      { kind: "delete" as const, path: holder, recursive: true, ignoreIfNotExists: false },
      {
        kind: "rename" as const,
        from: holder,
        to: "/work/demo/moved",
        overwrite: false,
        ignoreIfExists: false,
      },
    ]) {
      fx.notify.mockClear();
      fx.here.handle("lsp.codeAction.resolve", async () => ({
        edit: { changes: [renameTo(MAIN_B, 0, 0, 3), change] },
        command: null,
        staleVersion: false,
      }));
      await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
      expect(fx.notify).toHaveBeenCalledWith(
        expect.objectContaining({ level: "error", title: "outsideCheckout", body: holder }),
      );
      expect(fx.hereWrites()).toEqual([]);
      expect([fx.hereDisk.text(MAIN_B), fx.hereDisk.text(NESTED_B)]).toEqual([
        FILES[MAIN_B],
        FILES[NESTED_B],
      ]);
    }
  });

  it("takes a lower-case drive letter from the language server as inside a Windows checkout", async () => {
    const fx = await setup();
    // 언어 서버가 `file:///c%3A/…` 처럼 소문자 드라이브로 보내면 경로가 `c:` 로 온다 — 루트(`C:`)와 같은 드라이브다.
    const file = "c:/work/demo/src/b.rs";
    const disk = fakeDisk("c:/work", { [file]: "old();" });
    for (const m of ["fs.stat", "fs.read", "fs.write", "fs.create", "fs.rename", "fs.trash"])
      fx.here.handle(m, async (p) => fsCall(disk, m, p as never));
    fx.here.handle("project.get", async () => ({ id: "p1", roots: ["C:/work/demo"] }));
    fx.here.handle("git.worktrees", async () => ({
      workTree: "C:/work/demo",
      worktrees: [{ path: "C:/work/demo", main: true }],
    }));
    const main = fx.sessions.acquire(MAIN_A, "Rust").document;
    await settle();
    fx.here.handle("lsp.codeAction.resolve", async () => ({
      edit: renameEdit(file),
      command: null,
      staleVersion: false,
    }));
    await runCodeAction(main, fx.win, { title: "fix", raw: {} } as never, "rust-analyzer");
    expect(fx.notify).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "outsideCheckout" }),
    );
    expect(disk.text(file)).toBe("neo();");
  });

  it("writes nothing when that machine's connection moves to another project — after the choice, or before it and back", async () => {
    const fx = await setup();
    let answer!: (value: unknown) => void;
    fx.handle("lsp.codeAction.resolve", () => new Promise((resolve) => (answer = resolve)));
    // 고른 뒤 같은 연결이 다른 프로젝트를 보게 됐다.
    const first = runCodeAction(
      fx.remote,
      fx.win,
      { title: "fix", raw: {} } as never,
      "rust-analyzer",
    );
    await settle();
    fx.projectId = "r2";
    answer({ edit: renameEdit(B), command: null, staleVersion: false });
    await first;
    // 고를 때 이미 다른 프로젝트였다가, 답이 오기 전에 돌아왔다.
    const second = runCodeAction(
      fx.remote,
      fx.win,
      { title: "fix", raw: {} } as never,
      "rust-analyzer",
    );
    await settle();
    fx.projectId = "r1";
    answer({ edit: renameEdit(B), command: null, staleVersion: false });
    await second;
    expect(fx.writes("mini-1")).toEqual([]);
    expect(fx.miniDisk.text(B)).toBe(FILES[B]);
    expect(fx.hereWrites()).toEqual([]);
  });

  it("leaves no half-applied edit when that machine reconnects while the preview is open", async () => {
    const fx = await setup();
    fx.handle("lsp.rename.prepare", prepared);
    fx.handle("lsp.rename", async () => ({
      server: "rust-analyzer",
      edit: renameEdit(A, B),
      staleVersion: false,
    }));
    // 열린 문서(A — 문서 모델로 저장)와 닫힌 파일(B — 고른 연결의 `fs.write`)이 함께 바뀌는 편집.
    fx.onPreview = () => fx.connect("mini-2");
    await rename(fx.remote, fx.win, "neo");
    expect(fx.previews).toHaveLength(1);
    const open = fx.documents.get(qualify(MINI, A));
    expect(open?.status === "text" && open.live.text.toString()).toBe(FILES[A]);
    expect([fx.miniDisk.text(A), fx.miniDisk.text(B)]).toEqual([FILES[A], FILES[B]]);
    expect([...fx.writes("mini-1"), ...fx.writes("mini-2")]).toEqual([]);
    expect(fx.hereWrites()).toEqual([]);
    expect(fx.notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
    expect(fx.win.last).toBeUndefined();
  });

  it("keeps the connection chosen with the edit: a new connection to that machine before the answer gets no write, nor does this machine", async () => {
    const fx = await setup();
    let answer!: (value: unknown) => void;
    fx.handle("lsp.codeAction.resolve", () => new Promise((resolve) => (answer = resolve)));
    const running = runCodeAction(
      fx.remote,
      fx.win,
      { title: "fix", raw: {} } as never,
      "rust-analyzer",
    );
    await settle();
    // 편집을 고른 뒤 그 머신의 링크가 새로 붙었다(또는 사람이 체크아웃을 바꿔 그 머신 연결이 바뀌었다).
    fx.connect("mini-2");
    answer({ edit: renameEdit(B), command: null, staleVersion: false });
    await running;
    expect(fx.writes("mini-1")).toEqual([]);
    expect(fx.writes("mini-2")).toEqual([]);
    expect(fx.sent.filter((s) => s.conn === "mini-2" && s.method.startsWith("fs."))).toEqual([]);
    expect(fx.hereWrites()).toEqual([]);
    expect(fx.miniDisk.text(B)).toBe(FILES[B]);
    expect(fx.notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
  });

  it("applies an edit the server asks for during a command on that machine's connection", async () => {
    const fx = await setup();
    fx.handle("lsp.command.execute", async (params) => {
      fx.emit("lsp.applyEdit", {
        flowId: params["flowId"],
        requestId: 1,
        server: "rust-analyzer",
        label: null,
        edit: renameEdit(B),
      });
      await settle(8);
      return { staleVersion: false };
    });
    fx.handle("lsp.applyEdit.answer", async () => null);
    await fx.win.execute(fx.remote, { command: "x" }, "rust-analyzer");
    expect(fx.here.called("call:lsp.command.execute")).toEqual([]);
    expect(fx.miniDisk.text(B)).toBe("neo();");
    expect(fx.sent.filter((s) => s.method === "lsp.applyEdit.answer")[0]?.params).toMatchObject({
      applied: true,
    });
    expect(fx.hereWrites()).toEqual([]);
  });

  it("lets go of the old lane's subscriptions once that machine is back in the bundle and the old document is gone", async () => {
    const fx = await setup();
    const edits = () => fx.subscribed(LSP_APPLY_EDIT_TOPIC);
    await settle();
    const before = edits();
    expect(before).toBeGreaterThan(0);
    // 그 머신이 묶음에서 빠졌다 다시 들어온다(다른 프로젝트 id) — 그 머신 길의 `services` 가 새로 생기고, 그 문서는 새 길에 붙는다.
    fx.projectId = "r2";
    const again = fx.sessions.route(MINI)!;
    expect(again.services).not.toBe(fx.remote.services);
    const doc = { services: again.services, machine: MINI, path: B } as unknown as LspDocument;
    const off = editWindowOf(doc)!.register(doc);
    await settle();
    // 옛 문서가 남은 동안 옛 길도 남는다(그 문서의 편집이 아직 그 길로 간다).
    expect(edits()).toBe(before + 1);
    fx.off?.();
    await settle();
    expect(edits()).toBe(before);
    // 새 길은 그대로 받는다 — 문서가 닫혀도 같은 머신의 가장 새 길은 걷지 않는다.
    off();
    await settle();
    expect(edits()).toBe(before);
    expect(editWindowOf(doc)).toBe(fx.win);
  });

  it("lets go of the old lane when that machine's documents closed before it came back", async () => {
    const fx = await setup();
    const edits = () => fx.subscribed(LSP_APPLY_EDIT_TOPIC);
    await settle();
    const before = edits();
    // 묶음에서 빠지며 그 머신의 문서가 먼저 닫힌다 — 그때는 옛 길이 그 머신의 가장 새 길이라 남는다.
    fx.off?.();
    await settle();
    expect(edits()).toBe(before);
    fx.projectId = "r2";
    const again = fx.sessions.route(MINI)!;
    const doc = { services: again.services, machine: MINI, path: B } as unknown as LspDocument;
    const off = editWindowOf(doc)!.register(doc);
    await settle();
    // 새 길이 생기면 빈 옛 길은 걷힌다.
    expect(edits()).toBe(before);
    off();
  });

  it("keeps an old lane while a command runs on it — the server's edit request after its document closed and a new lane came still gets an answer", async () => {
    const fx = await setup();
    const edits = () => fx.subscribed(LSP_APPLY_EDIT_TOPIC);
    await settle();
    const before = edits();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    fx.handle("lsp.command.execute", async (params) => {
      started();
      await gate;
      fx.emit("lsp.applyEdit", {
        flowId: params["flowId"],
        requestId: 1,
        server: "rust-analyzer",
        label: null,
        edit: renameEdit(B),
      });
      await settle(8);
      return { staleVersion: false };
    });
    fx.handle("lsp.applyEdit.answer", async () => null);
    const done = fx.win.execute(fx.remote, { command: "x" }, "rust-analyzer");
    await running;
    // 명령이 도는 사이 그 길의 마지막 문서가 닫히고, 그 머신이 묶음에 다시 들어와 새 길이 생긴다(둘 다 빈 옛 길을 걷는 때다).
    fx.off?.();
    fx.projectId = "r2";
    const again = fx.sessions.route(MINI)!;
    const doc = { services: again.services, machine: MINI, path: B } as unknown as LspDocument;
    const off = editWindowOf(doc)!.register(doc);
    await settle();
    // 흐름이 남은 옛 길은 남는다 — 그 명령이 거는 편집 요청을 받아 답한다(걷혔으면 아무도 답하지 않아 서버가 시한까지 기다린다).
    expect(edits()).toBe(before + 1);
    release();
    await done;
    const answers = fx.sent.filter((s) => s.method === "lsp.applyEdit.answer");
    expect(answers).toHaveLength(1);
    // 그 머신 연결이 다른 프로젝트로 옮겼으므로 쓰지 않고 그렇다고 답한다(고른 연결에 묶음 — 위 시험).
    expect(answers[0]?.params).toMatchObject({ requestId: 1, applied: false });
    expect(fx.miniDisk.text(B)).toBe(FILES[B]);
    // 명령이 끝나면 옛 길도 걷힌다.
    expect(edits()).toBe(before);
    off();
  });

  it("finds the window from that machine's document services (light bulb · quick fix · completion commands)", async () => {
    const fx = await setup();
    expect(editWindowOf(fx.remote)).toBe(fx.win);
    expect(editWindowOf(fx.local)).toBe(fx.win);
    fx.win.dispose();
    expect(editWindowOf(fx.remote)).toBeUndefined();
  });
});

describe("insideCheckout", () => {
  it("takes only paths under the checkout", () => {
    expect(insideCheckout(WT, A)).toBe(true);
    expect(insideCheckout(`${WT}/`, A)).toBe(true);
    expect(insideCheckout(WT, `${WT}-other/a.rs`)).toBe(false);
    expect(insideCheckout(WT, `${WT}/../demo/a.rs`)).toBe(false);
    expect(insideCheckout("C:\\w\\t", "C:\\w\\t\\a.rs")).toBe(true);
    // Windows 드라이브 글자는 대소문자를 가리지 않는다(나머지 마디는 가린다 — Host 가 실제 경로로 다시 본다).
    expect(insideCheckout("C:\\w\\t", "c:\\w\\t\\a.rs")).toBe(true);
    expect(insideCheckout("c:/w/t", "C:/w/t/a.rs")).toBe(true);
    expect(insideCheckout("C:\\w\\t", "D:\\w\\t\\a.rs")).toBe(false);
  });

  it("counts a moved or deleted folder that holds another checkout as outside", () => {
    const scope = { root: "/r", others: ["/r/.worktrees/x"] };
    expect(inCheckout(scope, "/r/.worktrees")).toBe(true);
    expect(inCheckout(scope, "/r/.worktrees", true)).toBe(false);
    expect(inCheckout(scope, "/r", true)).toBe(false);
    expect(inCheckout(scope, "/r/.worktrees/plain", true)).toBe(true);
    expect(inCheckout(scope, "/r/.worktrees/x/a.rs")).toBe(false);
  });
});

describe("an outside source tab of another machine's language server", () => {
  it("reads the token on that machine's connection", async () => {
    const fx = await setup();
    fx.handle("lsp.document.read", async () => ({
      text: "pub fn x() {}",
      path: "/home/me/.cargo/registry/x.rs",
      server: "rust-analyzer",
    }));
    const outside = createOutsideSources();
    const added: unknown[] = [];
    const api = {
      panels: [],
      groups: [],
      activeGroup: undefined,
      getPanel: () => undefined,
      addGroup: () => ({ id: "g" }),
      addPanel: (options: { id: string; params: unknown }) => {
        added.push(options.params);
        return { id: options.id, params: options.params };
      },
    };
    outside.bind({
      workspace: { api: () => api, recent: () => [], view: () => undefined } as never,
      services: fx.here.services,
      projectId: "p1",
      route: (machine) => fx.sessions.route(machine),
    });
    const panel = await outside.open(
      { path: "/home/me/.cargo/registry/x.rs", machine: MINI, token: "t1", line: 1, column: 1 },
      { travel: false },
    );
    expect(panel).toBeDefined();
    expect(fx.sent.filter((s) => s.method === "lsp.document.read")[0]?.params).toEqual({
      token: "t1",
    });
    expect(fx.here.called("call:lsp.document.read")).toEqual([]);
    expect(added[0]).toMatchObject({ outside: { token: "t1", machine: MINI } });
    expect(outside.text("t1")).toBe("pub fn x() {}");
    // 이 머신의 토큰은 이 머신 연결로(대조).
    fx.here.handle("lsp.document.read", async () => ({ text: "", path: "/x", server: "s" }));
    await outside.open(
      { path: "/x", machine: LOCAL_MACHINE, token: "t2", line: 1, column: 1 },
      { travel: false },
    );
    expect(fx.here.called("call:lsp.document.read")).toEqual([{ token: "t2" }]);
  });
});
