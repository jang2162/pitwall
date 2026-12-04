//! 승인 화면에 보일 unified diff. 등록 · 해제는 파일의 한 자리만 바꾸므로 앞뒤의 같은 줄을 걷은 가운데를 덩어리 하나로 보인다
//! (줄 단위 LCS 는 필요 없다 — 바뀐 자리가 하나다).

const CONTEXT: usize = 3;

/// `before` → `after` 의 diff. 같으면 빈 글.
pub fn unified(path: &str, before: &str, after: &str) -> String {
    if before == after {
        return String::new();
    }
    let a: Vec<&str> = before.split_inclusive('\n').collect();
    let b: Vec<&str> = after.split_inclusive('\n').collect();
    let prefix = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let suffix = a[prefix..]
        .iter()
        .rev()
        .zip(b[prefix..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let start = prefix.saturating_sub(CONTEXT);
    let a_end = (a.len() - suffix + CONTEXT).min(a.len());
    let b_end = (b.len() - suffix + CONTEXT).min(b.len());
    let mut out = format!(
        "--- {path}\n+++ {path}\n@@ -{} +{} @@\n",
        range(start, a_end),
        range(start, b_end)
    );
    for line in &a[start..prefix] {
        push(&mut out, ' ', line);
    }
    for line in &a[prefix..a.len() - suffix] {
        push(&mut out, '-', line);
    }
    for line in &b[prefix..b.len() - suffix] {
        push(&mut out, '+', line);
    }
    for line in &a[a.len() - suffix..a_end] {
        push(&mut out, ' ', line);
    }
    out
}

fn range(start: usize, end: usize) -> String {
    let len = end - start;
    // unified diff 는 줄을 1 부터 센다. 빈 범위는 그 앞 줄을 가리킨다.
    let first = if len == 0 { start } else { start + 1 };
    format!("{first},{len}")
}

fn push(out: &mut String, mark: char, line: &str) {
    out.push(mark);
    out.push_str(line);
    if !line.ends_with('\n') {
        out.push_str("\n\\ No newline at end of file\n");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_hunk_with_three_lines_of_context() {
        let before = "1\n2\n3\n4\n5\n6\n7\n8\n";
        let after = "1\n2\n3\n4\nnew\n5\n6\n7\n8\n";
        assert_eq!(
            unified("f", before, after),
            "--- f\n+++ f\n@@ -2,6 +2,7 @@\n 2\n 3\n 4\n+new\n 5\n 6\n 7\n"
        );
    }

    #[test]
    fn a_new_file_is_all_additions() {
        assert_eq!(
            unified("f", "", "a\nb\n"),
            "--- f\n+++ f\n@@ -0,0 +1,2 @@\n+a\n+b\n"
        );
        assert_eq!(unified("f", "x\n", "x\n"), "");
    }
}
