// 파일 트리의 상태(docs/design/12-m1-plan.md M1-14): 루트 아래 펼친 폴더의 목록과 펼침 · 선택. 화면(file-tree.tsx)과 떨어진 순수 모델이라
// 가짜 `list` 로 시험한다.
//
// - 폴더는 펼칠 때 `fs.list` 로 읽는다. 읽은 목록은 접어도 기억하고, 바뀌었다는 소식(`fs.changed`)이 오면 펼친 것만 다시 읽고 접힌
//   것은 낡았다고 표시해 다음에 펼칠 때 읽는다.
// - `fs.changed` 의 규칙은 crates/pw-fs/src/watch/mod.rs 의 `FsChanged`: 만들어지거나 지워진 경로는 그 부모를, 폴더 경로의 `modified`
//   는 「그 아래를 다시 읽어라」(ignore 된 폴더 안의 변경이 그 폴더 하나로 접혀 온다)다. `rescan` 이면 펼친 폴더를 모두 다시 읽는다.
//   `modified` 도 처음 보는 새 경로일 수 있다 — rename 으로 들어온 경로(다른 폴더 · 루트 밖에서 옮겨 온 항목, 원자 쓰기로 새로 만든
//   파일)는 `modified` 로 온다(crates/pw-fs/src/watch/batch.rs). 그래서 부모 목록에 없는 경로의 `modified` 는 생성으로 다룬다.
// - 경로는 화면에 보이는 논리 경로(루트 + 이름들)다. 루트 안 심링크 폴더(pnpm 의 `node_modules/x` 등)를 펼치면 `fs.list` 가 실제
//   경로를 돌려주는데, 감시는 실제 경로로 알리므로 그 짝(`aliases`)을 기억해 같은 변경을 논리 경로에도 맞춘다.
// - 루트 밖을 가리키는 심링크(`outside`, 결정 M1-D8)는 펼치지 않는다 — Host 가 그 아래 읽기를 거절한다.

import type { EntryKind, FsList } from "@pitwall/rpc-client";

import { collapseInto, keep, NOTHING, type Picked } from "../ui/tree/selection";

/** `fs.changed` 의 내용(crates/pw-fs/src/watch/mod.rs 의 `FsChanged`). 이벤트 타입이라 RPC 생성물에 없다. */
export interface FsChanged {
  root: string;
  worktree: string | null;
  paths: string[];
  kinds: ("created" | "modified" | "removed")[];
  rescan: boolean;
}

export interface TreeEntry {
  /** 논리 경로(부모 경로 + 이름). */
  path: string;
  name: string;
  /** 펼칠 수 있다: 폴더이거나 루트 안 폴더를 가리키는 심링크. */
  dir: boolean;
  symlink: boolean;
  /** 루트 밖을 가리키는 심링크. 펼치거나 열지 않는다. */
  outside: boolean;
  /** `.gitignore` 등으로 무시된다(무시된 폴더 안 포함). */
  ignored: boolean;
  /** 벤더 · 생성 · 문서 파일(M1-02 `lang.detect`). 목록을 받은 뒤 채운다. */
  dim: boolean;
}

export interface TreeRow {
  /** 합친 줄이면 맨 안쪽 폴더다 — 동작은 그 폴더에 한다. */
  entry: TreeEntry;
  /** 보이는 이름. 합친 줄이면 `docs/guides` 처럼 잇는다. */
  name: string;
  /** 합친 줄의 바깥 폴더들(바깥부터). 보통은 비었다. */
  through: readonly string[];
  /** 루트가 0. */
  depth: number;
  expanded: boolean;
  /** 펼쳤는데 아직 목록이 없다. */
  loading: boolean;
  /** 펼쳤는데 읽지 못했다. */
  error?: string;
}

export type IgnoredMode = "dim" | "hide";

export interface TreeDeps {
  list(path: string): Promise<FsList>;
  /** 파일들의 벤더 · 생성 · 문서 여부(같은 순서). 없으면 흐리게 하지 않는다. */
  dimmed?(paths: string[]): Promise<boolean[]>;
}

interface Listing {
  entries: TreeEntry[];
  /** 바뀌었다는 소식이 왔다 — 다음에 펼칠 때 다시 읽는다. */
  stale: boolean;
}

/** Host 경로의 구분자. Windows 의 Host 는 `\` 로 준다. */
export function separatorOf(root: string): string {
  return root.includes("\\") && !root.includes("/") ? "\\" : "/";
}

export function joinPath(dir: string, name: string, sep = separatorOf(dir)): string {
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

/** `path` 가 `dir` 이거나 그 아래다. */
export function isWithin(path: string, dir: string, sep = separatorOf(dir)): boolean {
  if (path === dir) return true;
  return path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

export function parentOf(path: string, sep = separatorOf(path)): string | undefined {
  const at = path.lastIndexOf(sep);
  if (at <= 0) return at === 0 && path.length > 1 ? sep : undefined;
  return path.slice(0, at);
}

function entryKind(kind: EntryKind, target: EntryKind | null): boolean {
  return kind === "dir" || (kind === "symlink" && target === "dir");
}

/** 폴더 먼저, 그 안은 Host 의 순서(이름순). */
function sortEntries(entries: TreeEntry[]): TreeEntry[] {
  return [...entries.filter((e) => e.dir), ...entries.filter((e) => !e.dir)];
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class FileTreeModel {
  private root: string | undefined;
  private sep = "/";
  private rootEntry: TreeEntry | undefined;
  private readonly listings = new Map<string, Listing>();
  private readonly expanded = new Set<string>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly errors = new Map<string, string>();
  /** 실제 경로 → 그것을 보인 논리 경로들. */
  private readonly aliases = new Map<string, Set<string>>();
  /** 경로마다 마지막으로 보낸 읽기 번호. 늦게 온 옛 응답을 버린다. */
  private readonly requests = new Map<string, number>();
  private nextRequest = 1;
  /** 루트를 바꿀 때마다 오른다. 옛 루트의 응답을 버린다. */
  private generation = 0;
  /** 고른 것과 지금 줄(경로). 화면이 바꾸고(`pick`), 여기서는 옮기거나 사라진 경로를 따라간다. */
  private now: Picked = NOTHING;
  /** 되살릴 펼침(`restoreExpanded`). 루트가 `root` 가 되면 편다. */
  private wanted: { root: string; paths: string[] } | undefined;
  private mode: IgnoredMode = "dim";
  /** 하위 폴더 하나만 든 폴더를 그 폴더와 한 줄로 잇는가. */
  private joined = false;
  private version = 0;
  private cachedRows: { version: number; rows: TreeRow[] } | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: TreeDeps) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 바뀔 때마다 오른다(`useSyncExternalStore` 의 스냅숏). */
  getVersion(): number {
    return this.version;
  }

  private changed() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  getRoot(): string | undefined {
    return this.root;
  }

  /** 한 항목에 하는 일의 대상: 지금 줄. 고른 것이 아니면(⌘클릭으로 뺐다) 고른 것의 마지막. */
  selected(): string | undefined {
    const { selected, lead } = this.now;
    return lead !== undefined && selected.includes(lead) ? lead : selected.at(-1);
  }

  picked(): Picked {
    return this.now;
  }

  pick(next: Picked) {
    if (next === this.now) return;
    this.now = next;
    this.changed();
  }

  /** 여러 항목에 하는 일의 대상(루트는 뺀다). 고른 폴더 안의 것은 그 폴더에 든다 — 같은 것을 두 번 지우거나 옮기지 않게. */
  targets(): string[] {
    const paths = this.now.selected.filter((p) => p !== this.root);
    return paths.filter((p) => !paths.some((other) => other !== p && isWithin(p, other, this.sep)));
  }

  ignoredMode(): IgnoredMode {
    return this.mode;
  }

  isExpanded(path: string): boolean {
    return this.expanded.has(path);
  }

  /** 루트를 바꾼다(활성 워크트리가 바뀌었다). 펼침 · 선택은 버린다. `undefined` 면 비운다. */
  setRoot(root: string | undefined): Promise<void> {
    if (root === this.root) return this.loading.get(root ?? "") ?? Promise.resolve();
    this.generation++;
    this.root = root;
    this.listings.clear();
    this.expanded.clear();
    this.loading.clear();
    this.errors.clear();
    this.aliases.clear();
    this.requests.clear();
    this.now = NOTHING;
    if (root === undefined) {
      this.rootEntry = undefined;
      this.changed();
      return Promise.resolve();
    }
    this.sep = separatorOf(root);
    const name = root.slice(root.lastIndexOf(this.sep) + 1) || root;
    this.rootEntry = {
      path: root,
      name,
      dir: true,
      symlink: false,
      outside: false,
      ignored: false,
      dim: false,
    };
    this.expanded.add(root);
    this.changed();
    return this.load(root).then(() => this.applyWanted());
  }

  /** 펼친 폴더(루트는 빼고, 펼친 순서). 프로젝트 상태(layout/project-state.ts)가 워크트리마다 남긴다. */
  expandedPaths(): string[] {
    return [...this.expanded].filter((path) => path !== this.root);
  }

  /**
   * 저장해 둔 펼침을 되살린다. 루트가 `root` 일 때만 편다 — 아직 다른 루트면(활성 워크트리를 바꾸는 중이라 새 루트가 나중에 온다)
   * 그 루트로 바뀐 뒤 편다. 얕은 폴더부터 펴고, 사라졌거나 펼 수 없는 폴더는 건너뛴다. 다 펴면 풀린다.
   */
  restoreExpanded(root: string, paths: readonly string[]): Promise<void> {
    this.wanted = { root, paths: [...paths] };
    return this.root === root ? this.applyWanted() : Promise.resolve();
  }

  private async applyWanted(): Promise<void> {
    const wanted = this.wanted;
    const root = this.root;
    if (!wanted || root === undefined || wanted.root !== root) return;
    this.wanted = undefined;
    const generation = this.generation;
    await this.loading.get(root);
    const depth = (path: string) => path.split(this.sep).length;
    const levels = new Map<number, string[]>();
    for (const path of wanted.paths) {
      if (path === root || !isWithin(path, root, this.sep)) continue;
      levels.set(depth(path), [...(levels.get(depth(path)) ?? []), path]);
    }
    for (const level of [...levels.keys()].sort((a, b) => a - b)) {
      if (generation !== this.generation) return;
      await Promise.all(levels.get(level)!.map((path) => this.expand(path)));
    }
  }

  setIgnoredMode(mode: IgnoredMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    // 숨긴 행이 선택돼 있었으면 선택을 그대로 두되 화면에서는 사라진다 — 다시 보이면 돌아온다.
    this.changed();
  }

  joinsFolders(): boolean {
    return this.joined;
  }

  setJoinsFolders(joined: boolean) {
    if (joined === this.joined) return;
    this.joined = joined;
    this.changed();
  }

  /** 이 폴더에 보이는 것이 폴더 하나뿐이면 그 폴더. 목록을 읽은 폴더만 안다. */
  private onlyFolder(path: string): TreeEntry | undefined {
    if (!this.joined || path === this.root) return undefined;
    const shown = this.listings
      .get(path)
      ?.entries.filter((e) => this.mode !== "hide" || !e.ignored || this.leadsToSelection(e.path));
    const only = shown?.length === 1 ? shown[0]! : undefined;
    return only?.dir && !only.symlink ? only : undefined;
  }

  select(path: string | undefined) {
    if (path === undefined) return this.pick(NOTHING);
    const { selected, lead } = this.now;
    if (selected.length === 1 && selected[0] === path && lead === path) return;
    this.pick({ selected: [path], anchor: path, lead: path });
  }

  private entry(path: string): TreeEntry | undefined {
    if (path === this.root) return this.rootEntry;
    const parent = parentOf(path, this.sep);
    return parent === undefined
      ? undefined
      : this.listings.get(parent)?.entries.find((e) => e.path === path);
  }

  /** 펼친다. 목록이 없거나 낡았으면 읽는다 — 읽기가 끝나면 풀린다. */
  expand(path: string): Promise<void> {
    const entry = this.entry(path);
    if (!entry?.dir || entry.outside) return Promise.resolve();
    if (!this.expanded.has(path)) {
      this.expanded.add(path);
      // 한 줄로 이은 폴더는 바깥 폴더가 접힌 채일 수 있다(목록을 읽고 접었다).
      for (let p = parentOf(path, this.sep); p && this.onlyFolder(p); p = parentOf(p, this.sep))
        this.expanded.add(p);
      this.changed();
    }
    const listing = this.listings.get(path);
    const read =
      listing && !listing.stale
        ? this.loadStaleBelow(listing)
        : (this.loading.get(path) ?? this.load(path));
    if (!this.joined) return read;
    return read.then(() => {
      const only = this.expanded.has(path) ? this.onlyFolder(path) : undefined;
      return only && !this.expanded.has(only.path) ? this.expand(only.path) : undefined;
    });
  }

  /**
   * 펼쳐 둔 채 목록이 없거나 낡은 하위 폴더를 읽는다. 접힌 부모 안에서 펼쳐 둔 폴더는 보이지 않는 동안 낡았다고만 표시되므로, 부모가
   * 다시 보일 때(읽었을 때 · 낡지 않은 목록으로 펼쳤을 때) 여기서 따라 읽는다. 낡지 않은 하위 폴더는 그 아래로 내려간다.
   */
  private loadStaleBelow(listing: Listing): Promise<void> {
    return Promise.all(
      listing.entries
        .filter((e) => e.dir && this.expanded.has(e.path))
        .map((e) => {
          const child = this.listings.get(e.path);
          if (child && !child.stale) return this.loadStaleBelow(child);
          return this.loading.get(e.path) ?? this.load(e.path);
        }),
    ).then(() => undefined);
  }

  collapse(path: string) {
    if (!this.expanded.delete(path)) return;
    // 가려지는 것은 고른 것에서 뺀다. 하나만 골랐던 것이면 폴더로 올린다(IntelliJ 와 같다). 여럿이면 올리지 않는다 — 고르지 않은 파일까지
    // 지우기가 닿는다(ui/tree/selection.ts `collapseInto`).
    const inside = (p: string) => p !== path && isWithin(p, path, this.sep);
    const { selected, lead } = this.now;
    if (selected.length === 1 && inside(selected[0]!))
      this.now = { selected: [path], anchor: path, lead: path };
    else if (selected.some(inside) || (lead !== undefined && inside(lead)))
      this.now = collapseInto(this.now, path, new Set([...selected, lead ?? ""].filter(inside)));
    this.changed();
  }

  toggle(path: string): Promise<void> {
    if (this.expanded.has(path)) {
      this.collapse(path);
      return Promise.resolve();
    }
    return this.expand(path);
  }

  private load(path: string): Promise<void> {
    const generation = this.generation;
    const request = this.nextRequest++;
    this.requests.set(path, request);
    const current = () => generation === this.generation && this.requests.get(path) === request;
    const done = this.deps
      .list(path)
      .then(
        (list) => {
          if (!current()) return;
          this.errors.delete(path);
          if (list.path !== path) {
            let logical = this.aliases.get(list.path);
            if (!logical) this.aliases.set(list.path, (logical = new Set()));
            logical.add(path);
          }
          const entries = sortEntries(
            list.entries.map((e) => ({
              path: joinPath(path, e.name, this.sep),
              name: e.name,
              dir: entryKind(e.kind, e.target) && !e.outside,
              symlink: e.kind === "symlink",
              outside: e.outside,
              ignored: e.ignored,
              dim:
                this.listings.get(path)?.entries.find((old) => old.name === e.name)?.dim ?? false,
            })),
          );
          this.forgetMissing(path, entries);
          this.listings.set(path, { entries, stale: false });
          this.changed();
          this.markDimmed(path, entries, generation);
          return this.loadStaleBelow(this.listings.get(path)!);
        },
        (e: unknown) => {
          if (!current()) return;
          this.errors.set(path, errorText(e));
          this.changed();
        },
      )
      .finally(() => {
        if (this.loading.get(path) === done) this.loading.delete(path);
      });
    this.loading.set(path, done);
    return done;
  }

  /** 새 목록에 없는 하위 항목의 기억(펼침 · 목록 · 선택)을 지운다. */
  private forgetMissing(path: string, entries: TreeEntry[]) {
    const old = this.listings.get(path);
    if (!old) return;
    const kept = new Set(entries.filter((e) => e.dir).map((e) => e.path));
    for (const gone of old.entries.filter((e) => e.dir && !kept.has(e.path)))
      this.forgetBelow(gone.path);
    // 고른 것 중 사라진 것을 뺀다. 남은 것이 없으면 그 폴더를 고른다.
    const names = new Set(entries.map((e) => e.path));
    const gone = old.entries.filter((e) => !names.has(e.path));
    if (gone.length === 0) return;
    const left = (p: string) => !gone.some((e) => isWithin(p, e.path, this.sep));
    const next = keep(this.now, left);
    if (next === this.now) return;
    this.now =
      next.selected.length > 0 || this.now.selected.length === 0
        ? next
        : { selected: [path], anchor: path, lead: path };
  }

  // Map · Set 은 돌면서 지금 항목을 지워도 된다(남은 항목은 그대로 돈다).
  private forgetBelow(dir: string) {
    for (const map of [this.listings, this.errors] as Map<string, unknown>[])
      for (const key of map.keys()) if (isWithin(key, dir, this.sep)) map.delete(key);
    for (const key of this.expanded) if (isWithin(key, dir, this.sep)) this.expanded.delete(key);
    for (const [real, logical] of this.aliases) {
      for (const l of logical) if (isWithin(l, dir, this.sep)) logical.delete(l);
      if (logical.size === 0) this.aliases.delete(real);
    }
  }

  private markDimmed(path: string, entries: TreeEntry[], generation: number) {
    const dimmed = this.deps.dimmed;
    const files = entries.filter((e) => !e.dir && !e.outside);
    if (!dimmed || files.length === 0) return;
    dimmed(files.map((f) => f.path))
      .then((flags) => {
        if (generation !== this.generation) return;
        const listing = this.listings.get(path);
        if (!listing) return;
        let any = false;
        const byPath = new Map(files.map((f, i) => [f.path, flags[i] ?? false]));
        listing.entries = listing.entries.map((e) => {
          const dim = byPath.get(e.path);
          if (dim === undefined || dim === e.dim) return e;
          any = true;
          return { ...e, dim };
        });
        if (any) this.changed();
      })
      .catch((e: unknown) => console.warn("[tree] lang.detect failed", path, e));
  }

  /** 실제 경로를 이 트리의 논리 경로들로. 루트 밖이면 빈 목록. */
  private logicalPaths(path: string): string[] {
    const out: string[] = [];
    if (this.root !== undefined && isWithin(path, this.root, this.sep)) out.push(path);
    for (const [real, logical] of this.aliases) {
      if (!isWithin(path, real, this.sep)) continue;
      const rest = path.slice(real.length);
      for (const l of logical) out.push(l + rest);
    }
    return out;
  }

  /**
   * `fs.changed` 를 반영한다. 펼친 폴더는 다시 읽고(끝나면 풀린다), 접힌 폴더의 기억은 낡았다고 표시한다. 이 트리의 루트 밖
   * 경로(다른 워크트리를 연 창의 이벤트)는 무시한다.
   */
  applyChange(change: FsChanged): Promise<void> {
    if (this.root === undefined) return Promise.resolve();
    const dirs = new Set<string>();
    if (change.rescan) {
      for (const dir of this.listings.keys()) dirs.add(dir);
    } else {
      change.paths.forEach((changed, i) => {
        const kind = change.kinds[i];
        for (const path of this.logicalPaths(changed)) {
          const parent = parentOf(path, this.sep);
          const siblings = parent === undefined ? undefined : this.listings.get(parent);
          // `modified` 는 부모 목록에 없는 경로(rename 으로 들어온 새 경로)일 때만 부모를 다시 읽는다. 파일 내용이 바뀌거나 빌드가
          // ignore 된 폴더를 쓸 때마다 부모를 읽지 않게.
          if (siblings && (kind !== "modified" || !siblings.entries.some((e) => e.path === path)))
            dirs.add(parent!);
          // 폴더의 `modified` 는 그 아래를 다시 읽으라는 뜻이다. 그 아래에서 기억하는 목록을 모두 고른다.
          if (kind !== "removed" && this.listings.has(path))
            for (const dir of this.listings.keys())
              if (isWithin(dir, path, this.sep)) dirs.add(dir);
        }
      });
    }
    const reloads: Promise<void>[] = [];
    for (const dir of dirs) {
      const listing = this.listings.get(dir);
      if (!listing) continue;
      if (this.expanded.has(dir) && this.visible(dir))
        reloads.push(this.load(dir).then(() => this.reloadParentIfUnreadable(dir, dirs)));
      else listing.stale = true;
    }
    return Promise.all(reloads).then(() => undefined);
  }

  /**
   * 바뀌었다는 폴더를 다시 읽지 못했으면 파일로 바뀌었을 수 있다(한 디바운스 창 안의 `rm -r a; touch a` 는 `a` 의 `modified` 하나로
   * 온다). 부모를 한 번 다시 읽어 종류를 맞춘다. 부모가 그 폴더를 여전히 폴더로 보이면(권한 등) 남은 목록이 낡지 않아 다시 읽지
   * 않으므로 되풀이되지 않는다.
   */
  private reloadParentIfUnreadable(dir: string, reloaded: Set<string>): Promise<void> | undefined {
    if (!this.errors.has(dir) || dir === this.root) return;
    const parent = parentOf(dir, this.sep);
    if (parent === undefined || reloaded.has(parent) || !this.listings.has(parent)) return;
    if (!this.visible(parent)) return;
    return this.loading.get(parent) ?? this.load(parent);
  }

  /**
   * 이 앱이 `from` 을 `to` 로 옮겼다(M1-21 이름 바꾸기 · 이동). 그 아래의 펼침과 선택을 새 경로로 옮기고 두 부모를 다시 읽는다 —
   * 옮긴 폴더가 펼친 채로 새 자리에 나온다. 읽기가 끝나면 풀린다.
   */
  moved(from: string, to: string): Promise<void> {
    const rebase = (path: string) => to + path.slice(from.length);
    for (const path of Array.from(this.expanded))
      if (isWithin(path, from, this.sep)) {
        this.expanded.delete(path);
        this.expanded.add(rebase(path));
      }
    const follow = (p: string) => (isWithin(p, from, this.sep) ? rebase(p) : p);
    const { selected, anchor, lead } = this.now;
    this.now = {
      selected: selected.map(follow),
      anchor: anchor === undefined ? undefined : follow(anchor),
      lead: lead === undefined ? undefined : follow(lead),
    };
    return this.touched([from, to], ["removed", "created"]);
  }

  /** 이 앱이 만들거나(`created`) 지운(`removed`) 경로의 부모를 감시 이벤트를 기다리지 않고 다시 읽는다. */
  touched(paths: readonly string[], kinds: readonly FsChanged["kinds"][number][]): Promise<void> {
    if (this.root === undefined) return Promise.resolve();
    return this.applyChange({
      root: this.root,
      worktree: null,
      paths: [...paths],
      kinds: [...kinds],
      rescan: false,
    });
  }

  /** 기억하는 목록을 모두 다시 읽는다(펼친 것은 곧바로, 접힌 것은 다음에 펼칠 때). */
  refresh(): Promise<void> {
    return this.applyChange({ root: "", worktree: null, paths: [], kinds: [], rescan: true });
  }

  /** `path`(실제 경로여도 된다)가 이 트리 안에 있다. 루트를 아직 모르면 참 — 고르는 쪽이 알게 된 뒤에 판정한다. */
  contains(path: string): boolean {
    return this.root === undefined || this.logicalPaths(path).length > 0;
  }

  /** 폴더와 그 조상이 모두 펼쳐져 있다(화면에 그 아래가 보인다). */
  private visible(dir: string): boolean {
    for (let p: string | undefined = dir; p !== undefined; p = parentOf(p, this.sep)) {
      if (!this.expanded.has(p)) return false;
      if (p === this.root) return true;
    }
    return false;
  }

  /** `path`(파일 · 폴더, 실제 경로여도 된다)까지 조상을 펼치고 고른다. 루트 밖이거나 가는 길에 없으면(지워졌다) `false`. */
  async reveal(path: string): Promise<boolean> {
    const root = this.root;
    if (root === undefined) return false;
    const logical = this.logicalPaths(path)[0];
    if (logical === undefined) return false;
    if (logical === root) {
      this.select(root);
      return true;
    }
    const chain: string[] = [];
    for (let p = parentOf(logical, this.sep); p !== undefined; p = parentOf(p, this.sep)) {
      chain.unshift(p);
      if (p === root) break;
    }
    if (chain[0] !== root) return false;
    for (const dir of chain) {
      await (this.loading.get(dir) ?? Promise.resolve());
      await this.expand(dir);
      if (this.root !== root || !this.entry(dir)) return false;
    }
    if (!this.entry(logical)) return false;
    this.select(logical);
    return true;
  }

  private leadsToSelection(path: string): boolean {
    return this.now.selected.some((p) => isWithin(p, path, this.sep));
  }

  /**
   * 펼친 순서대로 보이는 행. 바뀌지 않았으면 같은 배열을 돌려준다. 숨김 모드에서도 고른 항목과 그 조상은 보인다 — 「프로젝트 뷰에서
   * 선택」 한 ignore 된 파일이 숨은 채로 남지 않게.
   */
  rows(): TreeRow[] {
    if (this.cachedRows?.version === this.version) return this.cachedRows.rows;
    const rows: TreeRow[] = [];
    const hide = this.mode === "hide";
    const visit = (head: TreeEntry, depth: number) => {
      let entry = head;
      let name = head.name;
      let open = true;
      const through: string[] = [];
      for (let only = this.onlyFolder(entry.path); only; only = this.onlyFolder(entry.path)) {
        open &&= this.expanded.has(entry.path);
        through.push(entry.path);
        name += `/${only.name}`;
        entry = only;
      }
      const expanded = open && entry.dir && this.expanded.has(entry.path);
      const listing = expanded ? this.listings.get(entry.path) : undefined;
      rows.push({
        entry,
        name,
        through,
        depth,
        expanded,
        loading: expanded && !listing && !this.errors.has(entry.path),
        error: expanded ? this.errors.get(entry.path) : undefined,
      });
      if (!listing) return;
      for (const child of listing.entries) {
        if (hide && child.ignored && !this.leadsToSelection(child.path)) continue;
        visit(child, depth + 1);
      }
    };
    if (this.rootEntry) visit(this.rootEntry, 0);
    this.cachedRows = { version: this.version, rows };
    return rows;
  }
}

/** 고른 줄의 경로(보이는 차례). 이어 붙인 줄이면 맨 안 폴더다. */
export function pickedPaths(model: FileTreeModel): string[] {
  const chosen = new Set(model.picked().selected);
  return model
    .rows()
    .filter((r) => chosen.has(r.entry.path) || r.through.some((p) => chosen.has(p)))
    .map((r) => r.entry.path);
}

/** `root` 기준 경로. 밖이면 그대로다. */
export function relativePath(path: string, root: string | undefined): string {
  if (root === undefined || !isWithin(path, root)) return path;
  if (path === root) return ".";
  const sep = separatorOf(root);
  return path.slice(root.endsWith(sep) ? root.length : root.length + 1);
}
