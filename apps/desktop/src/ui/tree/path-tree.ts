// `/` 로 나뉜 이름(파일 경로 · 브랜치)을 폴더로 묶은 트리. 폴더 먼저, 이름순이다. 폴더는 제 안의 잎이 `leaves` 의 어디부터 어디까지인지
// 안다 — 접혀 있어도 그 안의 것을 차례대로 얻는다.

export interface FolderNode {
  readonly kind: "folder";
  /** 처음부터 이 폴더까지의 이름(`src/git`). */
  readonly path: string;
  /** 줄에 적는 이름. 이어 붙인 폴더면 `src/git` 처럼 여럿이다. */
  readonly name: string;
  readonly depth: number;
  /** 안의 잎: `leaves.slice(start, end)`. */
  readonly start: number;
  readonly end: number;
}

export interface LeafNode<T> {
  readonly kind: "leaf";
  readonly item: T;
  readonly name: string;
  readonly depth: number;
  /** `leaves` 안의 자리. */
  readonly index: number;
}

export type PathNode<T> = FolderNode | LeafNode<T>;

export interface PathTree<T> {
  /** 모두 펼쳤을 때 보이는 차례의 잎. */
  readonly leaves: readonly T[];
  /** 보이는 줄. 접은 폴더(`collapsed` 의 경로)의 안은 뺀다. */
  rows(collapsed: ReadonlySet<string>): PathNode<T>[];
}

interface Dir<T> {
  dirs: Map<string, Dir<T>>;
  leaves: { item: T; name: string }[];
}

type Built<T> = FolderNode & { readonly inside: readonly (Built<T> | LeafNode<T>)[] };

// 이름이 수천 개면 `localeCompare` 는 부를 때마다 규칙을 다시 찾아 느리다.
const { compare } = new Intl.Collator();

/** `join` 이면 하나뿐인 하위 폴더를 한 줄로 이어 붙인다. */
export function pathTree<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  { join = true }: { join?: boolean } = {},
): PathTree<T> {
  const root: Dir<T> = { dirs: new Map(), leaves: [] };
  for (const item of items) {
    const parts = pathOf(item).split("/");
    const name = parts.pop()!;
    let dir = root;
    for (const part of parts) {
      let next = dir.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), leaves: [] };
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.leaves.push({ item, name });
  }
  const leaves: T[] = [];
  const build = (dir: Dir<T>, prefix: string, depth: number): (Built<T> | LeafNode<T>)[] => {
    const out: (Built<T> | LeafNode<T>)[] = [];
    for (const first of [...dir.dirs.keys()].sort(compare)) {
      let child = dir.dirs.get(first)!;
      let name = first;
      while (join && child.leaves.length === 0 && child.dirs.size === 1) {
        const [only, next] = [...child.dirs][0]!;
        name = `${name}/${only}`;
        child = next;
      }
      const path = prefix ? `${prefix}/${name}` : name;
      const start = leaves.length;
      const inside = build(child, path, depth + 1);
      out.push({ kind: "folder", path, name, depth, start, end: leaves.length, inside });
    }
    for (const { item, name } of dir.leaves.sort((a, b) => compare(a.name, b.name))) {
      out.push({ kind: "leaf", item, name, depth, index: leaves.length });
      leaves.push(item);
    }
    return out;
  };
  const top = build(root, "", 0);
  return {
    leaves,
    rows(collapsed) {
      const rows: PathNode<T>[] = [];
      const walk = (nodes: readonly (Built<T> | LeafNode<T>)[]) => {
        for (const node of nodes) {
          rows.push(node);
          if (node.kind === "folder" && !collapsed.has(node.path)) walk((node as Built<T>).inside);
        }
      };
      walk(top);
      return rows;
    },
  };
}
