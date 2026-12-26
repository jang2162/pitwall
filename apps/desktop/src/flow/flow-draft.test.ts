import { ERROR_CODE, type FlowEdit, RpcCallError, type RpcClient } from "@pitwall/rpc-client";
import { describe, expect, it, vi } from "vitest";

import { FlowDraft } from "./flow-draft";

const refused = (code: number) => new RpcCallError({ code, message: "refused", data: null });

/** 글을 그대로 두고 고침을 한 줄씩 덧붙이는 가짜 Host. 저장은 지문을 견준다. */
function host(disk: string | undefined) {
  const h = {
    disk,
    layout: null as Record<string, { x: number; y: number }> | null,
    calls: [] as string[],
    editable: true,
    fail: undefined as Error | undefined,
  };
  const call = async (method: string, p: Record<string, unknown>) => {
    h.calls.push(method);
    if (h.fail) throw h.fail;
    switch (method) {
      case "flow.get":
        if (h.disk === undefined) throw refused(ERROR_CODE.NOT_FOUND);
        return { id: "f", text: h.disk, hash: `#${h.disk}`, layout: h.layout, problems: [] };
      case "flow.edit": {
        const edits = p.edits as FlowEdit[];
        const text = edits.reduce(
          (t, e) => (e.op === "set" ? `${t}|${String(e.value)}` : t),
          p.text as string,
        );
        return { text, model: {}, problems: [], editable: h.editable };
      }
      case "flow.save": {
        const now = h.disk === undefined ? null : `#${h.disk}`;
        if (p.before !== now) throw refused(ERROR_CODE.CONFLICT);
        h.disk = p.text as string;
        return { hash: `#${h.disk}` };
      }
      case "flow.saveLayout":
        h.layout = p.places as typeof h.layout;
        return null;
    }
    throw new Error(method);
  };
  return Object.assign(h, { client: { call } as unknown as Pick<RpcClient, "call"> });
}
const set = (value: string): FlowEdit => ({ op: "set", step: "a", path: ["name"], value });
async function open(disk: string | undefined, initial?: string) {
  const h = host(disk);
  let clock = 0;
  const draft = new FlowDraft({
    calls: h.client,
    projectId: "p",
    flowId: "f",
    initial,
    now: () => clock,
  });
  await draft.load();
  return { h, draft, state: () => draft.store.getState(), tick: (ms: number) => (clock += ms) };
}

describe("FlowDraft", () => {
  it("applies edits in order on top of each other", async () => {
    const { draft, state } = await open("t");
    void draft.edit([set("1")]);
    void draft.edit([set("2")]);
    await draft.settled();
    expect(state().text).toBe("t|1|2");
    expect(draft.dirty).toBe(true);
  });

  it("undoes typing in one field as one step and other edits one by one", async () => {
    const { draft, state, tick } = await open("t");
    await draft.edit([set("a")], "a.name");
    await draft.edit([set("b")], "a.name");
    tick(2000);
    await draft.edit([set("c")], "a.name");
    await draft.undo();
    expect(state().text).toBe("t|a|b");
    await draft.undo();
    expect(state()).toMatchObject({ text: "t", canUndo: false, canRedo: true });
    expect(draft.dirty).toBe(false);
    await draft.redo();
    expect(state().text).toBe("t|a|b");
    await draft.edit([set("z")]);
    expect(state().canRedo).toBe(false);
  });

  it("saves what was read and then edited", async () => {
    const { h, draft } = await open("t");
    void draft.edit([set("1")]);
    expect(await draft.save()).toBe(true);
    expect(h.disk).toBe("t|1");
    expect(draft.dirty).toBe(false);
  });

  it("does not overwrite a file that changed meanwhile", async () => {
    const { h, draft, state } = await open("t");
    await draft.edit([set("mine")]);
    h.disk = "theirs";
    expect(await draft.save()).toBe(false);
    expect(h.disk).toBe("theirs");
    expect(state()).toMatchObject({ disk: "changed", text: "t|mine", saving: false });
    // 고르기 전에는 다시 눌러도 쓰지 않는다.
    expect(await draft.save()).toBe(false);
    draft.keepMine();
    expect(await draft.save()).toBe(true);
    expect(h.disk).toBe("t|mine");
  });

  it("takes the file's content on request and can bring the edits back", async () => {
    const { h, draft, state } = await open("t");
    await draft.edit([set("mine")]);
    h.disk = "theirs";
    await draft.diskChanged();
    expect(state()).toMatchObject({ disk: "changed", text: "t|mine" });
    await draft.takeDisk();
    expect(state()).toMatchObject({ disk: "same", text: "theirs" });
    expect(draft.dirty).toBe(false);
    await draft.undo();
    expect(state().text).toBe("t|mine");
  });

  it("follows the file while there are no edits", async () => {
    const { h, draft, state } = await open("t");
    h.disk = "new";
    await draft.diskChanged();
    expect(state()).toMatchObject({ disk: "same", text: "new" });
  });

  it("keeps the edits when the file is deleted and can write it again", async () => {
    const { h, draft, state } = await open("t");
    h.disk = undefined;
    await draft.diskChanged();
    expect(state()).toMatchObject({ disk: "removed", text: "t" });
    draft.keepMine();
    expect(draft.dirty).toBe(true);
    expect(await draft.save()).toBe(true);
    expect(h.disk).toBe("t");
  });

  it("moves steps without touching the flow file or its edits", async () => {
    const { h, draft, state } = await open("t");
    h.calls.length = 0;
    await draft.move({ a: { x: 1, y: 2 } });
    expect(h.calls).toEqual(["flow.saveLayout"]);
    expect(h.disk).toBe("t");
    expect(draft.dirty).toBe(false);
    expect(state()).toMatchObject({ canUndo: false, places: { a: { x: 1, y: 2 } } });
  });

  /** 다음 `method` 하나의 답을 `answer` 를 부를 때까지 잡아 둔다. */
  function hold(h: ReturnType<typeof host>, method: string) {
    const call = h.client.call as (m: string, p: unknown) => Promise<unknown>;
    const held = { waiting: false, answer: () => {} };
    h.client.call = (async (m: string, p: unknown) => {
      const result = await call(m, p);
      if (m === method && !held.waiting) {
        held.waiting = true;
        await new Promise<void>((r) => (held.answer = r));
      }
      return result;
    }) as typeof h.client.call;
    return held;
  }

  it.each([
    ["the first places", null],
    ["later places", { a: { x: 9, y: 9 }, b: { x: 5, y: 5 } }],
  ])("keeps a step moved while the file is being read again: %s", async (_, before) => {
    const { h, draft, state } = await open("one");
    h.layout = before;
    // 저장하면 파일이 바뀌었다는 이벤트가 와서 다시 읽는다. 답이 오기 전에 옮긴다.
    const read = hold(h, "flow.get");
    const again = draft.diskChanged();
    await vi.waitFor(() => expect(read.waiting).toBe(true));
    const moved = draft.move({ a: { x: 1, y: 2 } });
    read.answer();
    await Promise.all([again, moved]);
    expect(h.layout).toEqual({ ...before, a: { x: 1, y: 2 } });
    expect(state().places).toEqual(h.layout);
  });

  it.each(["flow.get", "flow.saveLayout"])(
    "never shows or saves an earlier place of a step moved twice during %s",
    async (method) => {
      const { h, draft, state } = await open("one");
      h.layout = { a: { x: 0, y: 0 } };
      const held = hold(h, method);
      const first = method === "flow.get" ? draft.diskChanged() : draft.move({ b: { x: 7, y: 7 } });
      await vi.waitFor(() => expect(held.waiting).toBe(true));
      const saved: unknown[] = [];
      const call = h.client.call as (m: string, p: { places?: unknown }) => Promise<unknown>;
      h.client.call = (async (m: string, p: { places?: { a?: { x: number } } }) => {
        if (m === "flow.saveLayout") saved.push(p.places?.a?.x);
        return call(m, p);
      }) as typeof h.client.call;
      const one = draft.move({ a: { x: 1, y: 0 } });
      const two = draft.move({ a: { x: 2, y: 0 } });
      const seen: (number | undefined)[] = [];
      const stop = draft.store.subscribe((s) => seen.push(s.places.a?.x));
      held.answer();
      await Promise.all([first, one, two]);
      stop();
      expect(new Set(seen)).toEqual(new Set(seen.length ? [2] : []));
      expect(saved).toEqual([2]);
      expect(h.layout?.a).toEqual({ x: 2, y: 0 });
      expect(state().places).toEqual(h.layout);
    },
  );

  it("does not put a saved move over a place changed outside", async () => {
    const { h, draft, state } = await open("one");
    await draft.move({ a: { x: 1, y: 1 } });
    h.layout = { a: { x: 50, y: 50 } };
    await draft.diskChanged();
    expect(state().places).toEqual({ a: { x: 50, y: 50 } });
    await draft.move({ b: { x: 3, y: 3 } });
    expect(h.layout).toEqual({ a: { x: 50, y: 50 }, b: { x: 3, y: 3 } });
  });

  it("does not put a move from before the first save over a place changed outside", async () => {
    const { h, draft } = await open(undefined, "new");
    await draft.move({ a: { x: 1, y: 1 } });
    await draft.save();
    h.layout = { a: { x: 50, y: 50 } };
    await draft.diskChanged();
    await draft.move({ b: { x: 3, y: 3 } });
    expect(h.layout).toEqual({ a: { x: 50, y: 50 }, b: { x: 3, y: 3 } });
  });

  it("saves a move made while the first save is running", async () => {
    const { h, draft, state } = await open(undefined, "new");
    const held = hold(h, "flow.save");
    const saving = draft.save();
    await vi.waitFor(() => expect(held.waiting).toBe(true));
    const moved = draft.move({ a: { x: 1, y: 1 } });
    held.answer();
    await Promise.all([saving, moved]);
    expect(h.layout).toEqual({ a: { x: 1, y: 1 } });
    expect(state().places).toEqual(h.layout);
  });

  it("writes a new flow and its places on the first save", async () => {
    const { h, draft, state } = await open(undefined, "new");
    expect(state().status).toBe("ready");
    expect(draft.dirty).toBe(true);
    await draft.diskChanged();
    expect(state().disk).toBe("same");
    await draft.move({ a: { x: 1, y: 2 } });
    expect(h.layout).toBeNull();
    expect(await draft.save()).toBe(true);
    expect(h).toMatchObject({ disk: "new", layout: { a: { x: 1, y: 2 } } });
  });

  it("does not rewrite a file it does not understand", async () => {
    const h = host("t");
    h.editable = false;
    const draft = new FlowDraft({ calls: h.client, projectId: "p", flowId: "f" });
    await draft.load();
    await draft.edit([set("1")]);
    expect(draft.store.getState().text).toBe("t");
    expect(await draft.save()).toBe(false);
    expect(h.calls).not.toContain("flow.save");
  });

  it("says when a save fails and keeps the edits", async () => {
    const { h, draft, state } = await open("t");
    await draft.edit([set("1")]);
    h.fail = new Error("disk full");
    await expect(draft.save()).rejects.toThrow("disk full");
    expect(state()).toMatchObject({ saving: false, text: "t|1", savedText: "t" });
    expect(draft.dirty).toBe(true);
  });

  it("tells a missing file from one that could not be read", async () => {
    expect((await open(undefined)).state().status).toBe("missing");
    const h = host("t");
    h.fail = new Error("gone");
    const draft = new FlowDraft({ calls: h.client, projectId: "p", flowId: "f" });
    await draft.load();
    expect(draft.store.getState()).toMatchObject({ status: "failed", error: "gone" });
  });
});
