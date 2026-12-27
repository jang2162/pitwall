// 편집 중인 흐름 하나(docs/design/25-flow-plan.md 「편집」). 파일의 글이 정본이다: 화면은 칸 하나의 고침을 Host(`flow.edit`)에 보내 고친 글을
// 받고, 주석 · 차례 · 모르는 칸은 화면이 다루지 않는다.
//
// - 고침은 한 줄로 세운다. 앞 고침의 글 위에 다음 고침이 얹혀야 하고, 저장은 줄의 끝에서 한다.
// - 저장은 읽었던 지문(`hash`)을 싣는다. 그사이 파일이 바뀌었으면 Host 가 쓰지 않고, 화면은 어느 쪽을 쓸지 묻는다.
// - 단계의 자리는 다른 파일이다. 옮기는 것은 편집이 아니라서 「저장하지 않음」 이 되지 않고 되돌리기에도 들지 않는다.

import {
  ERROR_CODE,
  type FlowDraft as Drafted,
  type FlowEdit,
  type FlowFile,
  type JsonValue,
  type NodePlace,
  type Problem,
  RpcCallError,
  type RpcClient,
} from "@pitwall/rpc-client";
import { createStore, type StoreApi } from "zustand/vanilla";

export type Places = Record<string, { x: number; y: number }>;

export interface FlowDraftState {
  /** `missing`: 파일이 없다. `failed`: 읽지 못했다(`error`). */
  status: "loading" | "ready" | "missing" | "failed";
  error: string | undefined;
  text: string;
  /** 글을 JSON 으로 읽은 것. 문법이 깨진 글이면 없다. */
  model: JsonValue | null;
  problems: readonly Problem[];
  /** 거짓: 이 판이 모르는 것이 있어 고쳐 쓰지 않는다. */
  editable: boolean;
  /** 저장된 글. 아직 파일이 없으면 없다. */
  savedText: string | undefined;
  places: Places;
  canUndo: boolean;
  canRedo: boolean;
  /** 저장하지 않은 편집이 있는 동안 파일이 밖에서 바뀌었거나 지워졌다. */
  disk: "same" | "changed" | "removed";
  saving: boolean;
}

/** 이어서 친 글자를 되돌리기 하나로 묶는 사이(밀리초). */
const MERGE_MS = 1000;
/** 되돌리기의 수. */
const MAX_UNDO = 200;

export interface FlowDraftOptions {
  calls: Pick<RpcClient, "call">;
  projectId: string;
  worktree?: string;
  flowId: string;
  /** 아직 파일이 없는 새 흐름의 글. */
  initial?: string;
  now?: () => number;
}

export const isCode = (e: unknown, code: number) => e instanceof RpcCallError && e.code === code;

export const errorText = (e: unknown): string => {
  if (e instanceof RpcCallError && typeof e.data === "string") return e.data;
  return e instanceof Error ? e.message : String(e);
};

const placesOf = (layout: Record<string, NodePlace> | null): Places =>
  Object.fromEntries(
    Object.entries(layout ?? {}).flatMap(([id, p]) =>
      p.x === null || p.y === null ? [] : [[id, { x: p.x, y: p.y }]],
    ),
  );

export class FlowDraft {
  readonly store: StoreApi<FlowDraftState>;
  private readonly target: { projectId: string; worktree: string | null };
  private hash: string | undefined;
  /** 디스크에서 읽었지만 받지 않은 것(`disk` 가 `changed`). */
  private onDisk: FlowFile | undefined;
  private past: string[] = [];
  private future: string[] = [];
  private merge: { key: string; at: number } | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  /** 화면에는 있고 아직 저장하지 않은 옮김. */
  private moved: Places = {};
  private readonly now: () => number;

  constructor(private readonly options: FlowDraftOptions) {
    this.target = { projectId: options.projectId, worktree: options.worktree ?? null };
    this.now = options.now ?? (() => performance.now());
    this.store = createStore<FlowDraftState>()(() => ({
      status: "loading",
      error: undefined,
      text: options.initial ?? "",
      model: null,
      problems: [],
      editable: true,
      savedText: undefined,
      places: {},
      canUndo: false,
      canRedo: false,
      disk: "same",
      saving: false,
    }));
  }

  get dirty(): boolean {
    const { status, text, savedText } = this.store.getState();
    return status === "ready" && text !== savedText;
  }

  /** 앞의 일이 끝난 뒤에 한다. 하나가 실패해도 줄은 이어진다. */
  private inLine<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** 줄에 선 고침이 모두 끝나면 풀린다. */
  settled(): Promise<void> {
    return this.inLine(async () => undefined);
  }

  private drafted(text: string, edits: FlowEdit[]): Promise<Drafted> {
    return this.options.calls.call("flow.edit", { ...this.target, text, edits });
  }

  private show(draft: Drafted, more: Partial<FlowDraftState> = {}) {
    this.store.setState({
      status: "ready",
      error: undefined,
      text: draft.text,
      model: draft.model,
      problems: draft.problems,
      editable: draft.editable,
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      ...more,
    });
  }

  private read(): Promise<FlowFile> {
    return this.options.calls.call("flow.get", { ...this.target, id: this.options.flowId });
  }

  private async take(file: FlowFile) {
    const draft = await this.drafted(file.text, []);
    this.hash = file.hash;
    this.onDisk = undefined;
    this.past = [];
    this.future = [];
    this.merge = undefined;
    this.show(draft, { savedText: file.text, places: this.placesIn(file), disk: "same" });
  }

  load(): Promise<void> {
    return this.inLine(async () => {
      try {
        if (this.options.initial !== undefined && this.hash === undefined) {
          this.show(await this.drafted(this.options.initial, []));
          return;
        }
        await this.take(await this.read());
      } catch (e) {
        const status = isCode(e, ERROR_CODE.NOT_FOUND) ? "missing" : "failed";
        this.store.setState({ status, error: errorText(e) });
      }
    });
  }

  /**
   * 글을 고친다. `merge` 가 같은 고침이 잇달아 오면(같은 칸에 치는 글자) 되돌리기 하나가 된다. Host 가 거절하면 글은 그대로이고 오류를 던진다.
   */
  edit(edits: FlowEdit[], merge?: string): Promise<void> {
    return this.inLine(async () => {
      const { status, editable, text } = this.store.getState();
      if (status !== "ready" || !editable) return;
      const draft = await this.drafted(text, edits);
      if (draft.text === text) return;
      const at = this.now();
      const joined =
        merge !== undefined && this.merge?.key === merge && at - this.merge.at < MERGE_MS;
      if (!joined) {
        this.past.push(text);
        if (this.past.length > MAX_UNDO) this.past.shift();
      }
      this.merge = merge === undefined ? undefined : { key: merge, at };
      this.future = [];
      this.show(draft);
    });
  }

  private step(from: string[], to: string[]): Promise<void> {
    return this.inLine(async () => {
      const next = from.at(-1);
      if (next === undefined) return;
      const draft = await this.drafted(next, []);
      from.pop();
      to.push(this.store.getState().text);
      this.merge = undefined;
      this.show(draft);
    });
  }

  undo(): Promise<void> {
    return this.step(this.past, this.future);
  }

  redo(): Promise<void> {
    return this.step(this.future, this.past);
  }

  /** 저장했으면 참. 파일이 그사이 바뀌었으면 쓰지 않고 `disk` 로 알린다. 다른 실패는 던진다. */
  save(): Promise<boolean> {
    return this.inLine(async () => {
      const { text, editable, status, disk } = this.store.getState();
      if (status !== "ready" || !editable || disk !== "same") return false;
      this.store.setState({ saving: true });
      try {
        const fresh = this.hash === undefined;
        const saved = await this.options.calls.call("flow.save", {
          ...this.target,
          id: this.options.flowId,
          text,
          before: this.hash ?? null,
        });
        this.hash = saved.hash ?? undefined;
        this.merge = undefined;
        this.store.setState({ savedText: text });
        if (fresh) await this.savePlaces();
        return true;
      } catch (e) {
        if (!isCode(e, ERROR_CODE.CONFLICT)) throw e;
        await this.compare(true);
        return false;
      } finally {
        this.store.setState({ saving: false });
      }
    });
  }

  /** 디스크를 다시 읽는다. 저장하지 않은 편집이 없으면 받고, 있으면 그대로 두고 알린다. */
  private async compare(conflicted = false) {
    let file: FlowFile;
    try {
      file = await this.read();
    } catch (e) {
      if (!isCode(e, ERROR_CODE.NOT_FOUND)) throw e;
      // 아직 저장한 적 없는 새 흐름이면 파일이 없는 것이 맞다.
      if (this.hash !== undefined) this.store.setState({ disk: "removed" });
      return;
    }
    if (file.hash === this.hash) {
      this.onDisk = undefined;
      this.store.setState({ disk: "same", places: this.placesIn(file) });
      return;
    }
    if (!conflicted && !this.dirty) return this.take(file);
    this.onDisk = file;
    this.store.setState({ disk: "changed" });
  }

  /** 이 흐름의 파일이 밖에서 바뀌었을 수 있다. */
  diskChanged(): Promise<void> {
    return this.inLine(async () => {
      if (this.store.getState().status === "loading") return;
      if (this.store.getState().status !== "ready") {
        try {
          await this.take(await this.read());
        } catch {
          // 아직 없다.
        }
        return;
      }
      await this.compare();
    });
  }

  /** 편집을 버리고 파일의 내용을 쓴다. 버린 글은 되돌리기로 되찾는다. */
  takeDisk(): Promise<void> {
    return this.inLine(async () => {
      const file = this.onDisk;
      if (!file) return;
      const mine = this.store.getState().text;
      await this.take(file);
      this.past = [mine];
      this.store.setState({ canUndo: true });
    });
  }

  /** 내 편집을 둔다. 다음 저장이 지금 디스크의 내용을 덮는다. */
  keepMine(): void {
    this.hash = this.onDisk?.hash;
    const removed = this.store.getState().disk === "removed";
    this.store.setState({
      disk: "same",
      savedText: removed ? undefined : this.onDisk?.text,
    });
    this.onDisk = undefined;
  }

  /** 단계를 옮겼다. 흐름 파일은 건드리지 않는다. */
  move(places: Places): Promise<void> {
    this.moved = { ...this.moved, ...places };
    this.store.setState((s) => ({ places: { ...s.places, ...places } }));
    return this.inLine(async () => {
      const { moved } = this;
      // 앞 차례가 함께 저장했다.
      if (Object.keys(moved).length === 0) return;
      try {
        // 파일이 없는 흐름의 자리는 첫 저장 때 함께 적는다.
        if (this.hash !== undefined) await this.savePlaces();
      } finally {
        // 저장하는 사이 또 옮겼으면 그 차례가 저장한다.
        if (this.moved === moved) this.moved = {};
      }
    });
  }

  /** 디스크의 자리에 아직 저장하지 않은 옮김을 겹친 것. 옮기는 사이에 읽은 옛 자리가 옮긴 것을 덮지 않는다. */
  private placesIn(file: FlowFile): Places {
    return { ...placesOf(file.layout), ...this.moved };
  }

  private async savePlaces() {
    const { places } = this.store.getState();
    if (Object.keys(places).length === 0) return;
    await this.options.calls.call("flow.saveLayout", {
      ...this.target,
      id: this.options.flowId,
      places,
    });
  }
}
