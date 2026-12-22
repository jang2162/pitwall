//! 고정된 시드로 만든 이력(이름 바뀜 · 삭제 · 재추가 · 머지를 섞는다)에서 합친 변경의 성질을 본다.
//!
//! - 이어진 범위(`git rev-list <base>..<tip>`, `base` 는 `tip` 의 첫 부모 줄. 곁가지는 일부만 고른 것도 본다): 목록은 이름 바뀜을
//!   삭제 + 추가로 풀면 `git diff --no-renames <base> <tip>` 과 같다.
//! - 아무렇게나 고른 커밋 · 머지에서부터 띄엄띄엄 이어 고른 커밋: 목록은 만든 트리에서 따로 계산한 것([`expected`])과 같다 — 고른
//!   커밋이 바꾼 파일이 빠지지 않는다.
//! - 모두: 한 경로는 한 줄이고, 줄을 열면 그 줄이 말하는 상태 · 짝이 나온다.
//!
//! 이력은 한 저장소에 `git fast-import` 로 한 번에 만든다(커밋마다 git 을 띄우지 않는다). 셋 가운데 하나는 커밋 시각이 뒤섞인다 —
//! 부모보다 이른 커밋이 생긴다(시계가 틀린 기기 · 날짜를 손댄 커밋).

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt::Write as _;
use std::io::Write as _;

use super::*;

const HISTORIES: u64 = 40;
const COMMITS: usize = 14;
/// 경로가 적어야 같은 자리를 지우고 다시 채우는 일이 잦다.
const PATHS: [&str; 6] = ["a.txt", "b.txt", "c.txt", "d/a.txt", "d/b.txt", "e.txt"];

type Tree = BTreeMap<&'static str, String>;

/// splitmix64.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        usize::try_from((z ^ (z >> 31)) % n as u64).unwrap()
    }

    fn pick<T: Copy>(&mut self, of: &[T]) -> Option<T> {
        (!of.is_empty()).then(|| of[self.below(of.len())])
    }

    fn fresh(&mut self) -> String {
        let tag = self.below(1 << 30);
        (0..12).map(|i| format!("{tag} line {i}\n")).collect()
    }

    /// 열두 줄 가운데 몇 줄을 바꾼다(여러 번 쌓이면 양끝의 닮음이 50% 아래로 간다).
    fn edit(&mut self, text: &str) -> String {
        let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
        for _ in 0..=self.below(4) {
            let at = self.below(lines.len());
            lines[at] = format!("edit {}", self.below(1 << 30));
        }
        lines.join("\n") + "\n"
    }
}

#[derive(Default)]
struct Seen {
    renames: usize,
    refilled: usize,
    merges: usize,
    /// 부모보다 이른 시각의 커밋.
    skewed: usize,
}

/// 트리를 한두 번 바꾼다.
fn change(rng: &mut Rng, tree: &mut Tree, had: &mut HashSet<&'static str>, seen: &mut Seen) {
    for _ in 0..=rng.below(2) {
        let full: Vec<_> = tree.keys().copied().collect();
        let free: Vec<_> = PATHS
            .into_iter()
            .filter(|p| !tree.contains_key(p))
            .collect();
        match (rng.below(5), rng.pick(&full), rng.pick(&free)) {
            (0, Some(from), Some(to)) | (1, Some(from), Some(to)) => {
                let text = tree.remove(from).unwrap();
                let text = if rng.below(2) == 0 {
                    rng.edit(&text)
                } else {
                    text
                };
                tree.insert(to, text);
                seen.renames += 1;
            }
            (2, Some(path), _) => {
                tree.remove(path);
            }
            (3, _, Some(path)) => {
                let text = rng.fresh();
                tree.insert(path, text);
                seen.refilled += usize::from(had.contains(path));
            }
            (_, Some(path), _) => {
                let text = rng.edit(&tree[path]);
                tree.insert(path, text);
            }
            _ => {
                tree.insert(PATHS[0], rng.fresh());
            }
        }
        had.extend(tree.keys());
    }
}

/// 만든 이력: 커밋마다의 부모와 트리.
struct History {
    mark: usize,
    parents: Vec<Vec<usize>>,
    trees: Vec<Tree>,
}

/// 이력 하나를 fast-import 흐름에 적는다. 커밋 `i` 의 표시는 `mark + i` 다.
fn history(rng: &mut Rng, mark: usize, out: &mut String, seen: &mut Seen) -> History {
    let mut trees: Vec<Tree> = Vec::new();
    let mut parents: Vec<Vec<usize>> = Vec::new();
    let mut had = HashSet::new();
    let mut times: Vec<usize> = Vec::new();
    for i in 0..COMMITS {
        let of: Vec<usize> = match i {
            0 => vec![],
            // 마지막은 남은 갈래를 모은 머지, 그 밖에는 가까운 커밋에서 잇거나 갈라지거나 머지한다.
            _ => {
                let near = |rng: &mut Rng| i - 1 - rng.below(i.min(4));
                let first = if rng.below(3) == 0 { near(rng) } else { i - 1 };
                let second = near(rng);
                if second != first && (rng.below(3) == 0 || i == COMMITS - 1) {
                    seen.merges += 1;
                    vec![first, second]
                } else {
                    vec![first]
                }
            }
        };
        let mut tree = Tree::new();
        match of[..] {
            [] => {
                for path in PATHS.into_iter().take(4) {
                    tree.insert(path, rng.fresh());
                }
                had.extend(tree.keys());
            }
            [first] => {
                tree = trees[first].clone();
                change(rng, &mut tree, &mut had, seen);
            }
            // 머지의 경로마다 어느 한쪽의 것을 갖는다(지운 쪽을 고르면 없다). 가끔은 머지에서도 고친다.
            _ => {
                for path in PATHS {
                    let side = &trees[of[usize::from(rng.below(2) == 0)]];
                    if let Some(text) = side.get(path) {
                        tree.insert(path, text.clone());
                    }
                }
                if rng.below(4) == 0 {
                    change(rng, &mut tree, &mut had, seen);
                }
            }
        }
        writeln!(out, "commit refs/heads/h{mark}\nmark :{}", mark + i).unwrap();
        let at = if rng.below(3) == 0 {
            rng.below(COMMITS)
        } else {
            i
        };
        seen.skewed += usize::from(of.iter().any(|p| times[*p] > at));
        times.push(at);
        writeln!(
            out,
            "committer T <t@example.com> {} +0000",
            1_700_000_000 + at
        )
        .unwrap();
        out.push_str("data 1\nx\n");
        for (n, p) in of.iter().enumerate() {
            let word = if n == 0 { "from" } else { "merge" };
            writeln!(out, "{word} :{}", mark + p).unwrap();
        }
        out.push_str("deleteall\n");
        for (path, text) in &tree {
            writeln!(out, "M 100644 inline {path}\ndata {}\n{text}", text.len()).unwrap();
        }
        trees.push(tree);
        parents.push(of);
    }
    History {
        mark,
        parents,
        trees,
    }
}

/// 고른 커밋(새것부터)의 목록이 이름 바뀜을 풀면 무엇이어야 하는가. 제품과 따로, 만든 트리와 부모에서 정의대로 계산한다.
fn expected(h: &History, chosen: &[usize]) -> BTreeSet<(char, String)> {
    let empty = Tree::new();
    let first = |i: usize| h.parents[i].first().copied();
    let before = |i: usize| first(i).map_or(&empty, |p| &h.trees[p]);
    // 경로 → (처음 바꾼 커밋의 앞, 마지막으로 바꾼 커밋의 뒤).
    let mut sides: BTreeMap<&str, (Option<&String>, Option<&String>)> = BTreeMap::new();
    for &i in chosen.iter().rev() {
        for path in PATHS {
            let (old, new) = (before(i).get(path), h.trees[i].get(path));
            if old != new {
                sides.entry(path).or_insert((old, None)).1 = new;
            }
        }
    }
    // 이어진 범위면 양끝의 트리다.
    let tips: Vec<usize> = chosen
        .iter()
        .copied()
        .filter(|i| chosen.iter().all(|c| !h.parents[*c].contains(i)))
        .collect();
    if let [tip] = tips[..] {
        let base = std::iter::successors(Some(tip), |i| first(*i)).find(|i| !chosen.contains(i));
        let older = base.map_or(BTreeSet::new(), |b| ancestors(&h.parents, b));
        if chosen.iter().all(|c| !older.contains(c)) {
            for (path, side) in &mut sides {
                let base = base.map_or(&empty, |b| &h.trees[b]);
                *side = (base.get(path), h.trees[tip].get(path));
            }
        }
    }
    sides
        .into_iter()
        .filter_map(|(path, (old, new))| {
            let letter = match (old, new) {
                (None, Some(_)) => 'A',
                (Some(_), None) => 'D',
                (Some(old), Some(new)) if old != new => 'M',
                _ => return None,
            };
            Some((letter, path.to_owned()))
        })
        .collect()
}

/// `of` 의 조상(자신 포함).
fn ancestors(parents: &[Vec<usize>], of: usize) -> BTreeSet<usize> {
    let mut seen = BTreeSet::new();
    let mut left = vec![of];
    while let Some(i) = left.pop() {
        if seen.insert(i) {
            left.extend(&parents[i]);
        }
    }
    seen
}

/// 이름 바뀜을 삭제 + 추가로 푼 (상태 글자, 경로).
fn flat(files: &[CombinedFile]) -> BTreeSet<(char, String)> {
    let mut out = BTreeSet::new();
    for f in files {
        match f.status {
            FileStatus::Added => out.insert(('A', f.path.clone())),
            FileStatus::Deleted => out.insert(('D', f.path.clone())),
            FileStatus::Renamed => {
                out.insert(('D', f.old_path.clone().unwrap()));
                out.insert(('A', f.path.clone()))
            }
            _ => out.insert(('M', f.path.clone())),
        };
    }
    out
}

/// 한 경로가 한 줄이고, 줄을 열면 그 줄이 말하는 것이 나온다.
fn check_rows(repo: &Repo, files: &[CombinedFile], what: &str) {
    let mut paths = HashSet::new();
    for f in files {
        assert!(
            paths.insert(&f.path),
            "{what}: {} is listed twice: {files:?}",
            f.path
        );
        assert!(
            f.old_path.as_ref().is_none_or(|p| paths.insert(p)),
            "{what}: the old path of {f:?} is listed too: {files:?}"
        );
        let opened = repo.open(f);
        assert_eq!(
            (opened.status, &opened.path, &opened.old_path),
            (f.status, &f.path, &f.old_path),
            "{what}: opening {f:?}"
        );
    }
}

#[test]
fn random_histories_keep_one_row_per_path_and_match_git_on_contiguous_ranges() {
    let r = TestRepo::new();
    let mut rng = Rng(20_261_222);
    let mut stream = String::new();
    let mut seen = Seen::default();
    let histories: Vec<History> = (0..HISTORIES)
        .map(|n| {
            let mark = 1 + usize::try_from(n).unwrap() * COMMITS;
            history(&mut rng, mark, &mut stream, &mut seen)
        })
        .collect();
    assert!(
        seen.renames > 50 && seen.refilled > 20 && seen.merges > 50 && seen.skewed > 50,
        "the histories mix renames, refilled paths, merges and skewed clocks"
    );
    let marks = r.base().join("marks");
    let mut import = r
        .command_in(r.root())
        .args(["fast-import", "--quiet"])
        .arg(format!("--export-marks={}", marks.display()))
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    import
        .stdin
        .take()
        .unwrap()
        .write_all(stream.as_bytes())
        .unwrap();
    assert!(import.wait().unwrap().success());
    let ids: BTreeMap<usize, String> = fs::read_to_string(&marks)
        .unwrap()
        .lines()
        .map(|l| {
            let (mark, id) = l[1..].split_once(' ').unwrap();
            (mark.parse().unwrap(), id.to_owned())
        })
        .collect();
    let repo = Repo::new(r);
    let (mut merged_ranges, mut renamed, mut left_out) = (0, 0, 0);
    for h in &histories {
        let History { mark, parents, .. } = h;
        let id = |i: usize| ids[&(mark + i)].as_str();
        for _ in 0..4 {
            let tip = COMMITS - 1 - rng.below(3);
            let up = ancestors(parents, tip);
            let line: Vec<usize> =
                std::iter::successors(parents[tip].first(), |i| parents[**i].first())
                    .copied()
                    .collect();
            let base = rng.pick(&line).unwrap();
            // 절반은 곁가지를 머지에서부터 몇 개만 고른다 — 머지가 들여오므로 목록은 같아야 한다.
            let partly = rng.below(2) == 0;
            let mut range: Vec<usize> = Vec::new();
            let below = ancestors(parents, base);
            for &i in up.iter().rev().filter(|i| !below.contains(i)) {
                let joined = range.iter().any(|c| parents[*c].contains(&i));
                if i == tip || line.contains(&i) || !partly || (joined && rng.below(2) == 0) {
                    range.push(i);
                } else {
                    left_out += 1;
                }
            }
            // 만든 차례가 위상 차례다 — 로그처럼 새것부터 넘긴다.
            let commits: Vec<&str> = range.iter().map(|i| id(*i)).collect();
            let files = repo.files(&commits);
            let what = format!("history {mark}, {base}..{tip} of {parents:?}");
            check_rows(&repo, &files, &what);
            let git = repo
                .r
                .git(&["diff", "--no-renames", "--name-status", id(base), id(tip)]);
            let want: BTreeSet<(char, String)> = git
                .lines()
                .map(|l| (l.chars().next().unwrap(), l[2..].to_owned()))
                .collect();
            assert_eq!(flat(&files), want, "{what}");
            merged_ranges += usize::from(range.iter().any(|i| parents[*i].len() > 1));
            renamed += files.iter().filter(|f| f.old_path.is_some()).count();
        }
        // 아무렇게나 고른 것과, 한 커밋에서부터 부모를 따라 띄엄띄엄 이어 고른 것(이어진 범위처럼 보이지만 빈틈이 있다).
        for n in 0..6 {
            let mut some: Vec<usize> = Vec::new();
            for i in (0..COMMITS).rev() {
                let joined = some.is_empty() || some.iter().any(|c| parents[*c].contains(&i));
                if (n == 0 || joined) && rng.below(4) != 0 {
                    some.push(i);
                }
            }
            if some.is_empty() {
                continue;
            }
            let what = format!("history {mark}, {some:?} of {parents:?}");
            let files = repo.files(&some.iter().map(|i| id(*i)).collect::<Vec<_>>());
            check_rows(&repo, &files, &what);
            assert_eq!(flat(&files), expected(h, &some), "{what}");
        }
    }
    assert!(
        merged_ranges > 20 && renamed > 20 && left_out > 10,
        "{merged_ranges} {renamed} {left_out}"
    );
}
