//! 이름 붙은 매개변수(`:month`)를 방언의 자리 표시로 바꾼다(25-flow-plan.md 「값」). **값은 SQL 글에 들어가지 않는다** — 드라이버의 바인드
//! 값으로만 간다.
//!
//! - 문자열 · 인용한 식별자 · 주석 · 달러 인용 안의 콜론과 `::`(형 변환)은 매개변수가 아니다([`crate::split`] 의 렉서). PG 배열 조각
//!   `a[:n]` 의 `:n` 은 매개변수로 읽힌다 — `a[1:n]` 처럼 앞을 적으면 아니다.
//! - 자리 표시는 문장마다 새로 센다 — 문장 하나가 서버의 문장 하나다. PG `$1` 과 SQLite `?1` 은 같은 이름이 같은 번호를 쓰고, MySQL 은
//!   `?` 를 나온 만큼 쓴다.
//! - 이름과 방언 자신의 자리 표시를 섞지 못한다 — 번호가 겹치면 다른 값이 들어간다.

use std::collections::BTreeSet;

use pw_db_types::SqlDialect;

use crate::split::{param_marks, split};

/// 자리 표시로 바꾼 글.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamedSql {
    /// 보낼 글. 줄 수는 원래 글과 같다.
    pub text: String,
    /// 문장마다, 자리 표시의 차례로 넣을 이름.
    pub statements: Vec<Vec<String>>,
}

impl NamedSql {
    /// 쓰인 이름 전부.
    pub fn names(&self) -> BTreeSet<&str> {
        self.statements
            .iter()
            .flatten()
            .map(String::as_str)
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParamError {
    /// 방언 자신의 자리 표시(`$1` · `?`)가 이름과 섞였다.
    Mixed { byte: usize },
    /// 나누기가 글자를 문장 밖으로 뺐다(MySQL `DELIMITER` 줄의 콜론 등).
    OutsideStatement { byte: usize },
}

impl std::fmt::Display for ParamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Mixed { .. } => f.write_str(
                "the SQL mixes named parameters (`:name`) with the database's own placeholders (`$1`, `?`); use only names",
            ),
            Self::OutsideStatement { .. } => {
                f.write_str("a named parameter (`:name`) is outside a statement")
            }
        }
    }
}

/// `sql` 의 이름 붙은 매개변수를 자리 표시로 바꾼다. 이름이 없으면 글 그대로다(방언의 자리 표시도 그대로 둔다).
pub fn named(dialect: SqlDialect, sql: &str) -> Result<NamedSql, ParamError> {
    let marks = param_marks(dialect, sql);
    let statements = split(dialect, sql);
    let mut out = NamedSql {
        text: String::with_capacity(sql.len()),
        statements: vec![Vec::new(); statements.len()],
    };
    if marks.named.is_empty() {
        sql.clone_into(&mut out.text);
        return Ok(out);
    }
    if let Some(byte) = marks.native {
        return Err(ParamError::Mixed { byte });
    }
    let mut copied = 0;
    let mut at = 0;
    for mark in marks.named {
        while statements
            .get(at)
            .is_some_and(|s| s.bytes.end <= mark.start)
        {
            at += 1;
        }
        if !statements
            .get(at)
            .is_some_and(|s| s.bytes.start <= mark.start)
        {
            return Err(ParamError::OutsideStatement { byte: mark.start });
        }
        let name = &sql[mark.start + 1..mark.end];
        let names = &mut out.statements[at];
        let number = match names.iter().position(|n| n == name) {
            Some(i) if dialect != SqlDialect::Mysql => i + 1,
            _ => {
                names.push(name.to_owned());
                names.len()
            }
        };
        out.text.push_str(&sql[copied..mark.start]);
        match dialect {
            SqlDialect::Postgres => out.text.push_str(&format!("${number}")),
            SqlDialect::Sqlite => out.text.push_str(&format!("?{number}")),
            SqlDialect::Mysql => out.text.push('?'),
        }
        copied = mark.end;
    }
    out.text.push_str(&sql[copied..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use SqlDialect::{Mysql, Postgres, Sqlite};

    fn ok(dialect: SqlDialect, sql: &str) -> (String, Vec<Vec<String>>) {
        let n = named(dialect, sql).unwrap();
        (n.text, n.statements)
    }

    #[test]
    fn a_name_used_twice_is_one_value_where_the_database_numbers_them() {
        let sql = "select :a, :b, :a";
        assert_eq!(
            ok(Postgres, sql),
            (
                "select $1, $2, $1".into(),
                vec![vec!["a".into(), "b".into()]]
            )
        );
        assert_eq!(ok(Sqlite, sql).0, "select ?1, ?2, ?1");
        assert_eq!(
            ok(Mysql, sql),
            (
                "select ?, ?, ?".into(),
                vec![vec!["a".into(), "b".into(), "a".into()]]
            )
        );
    }

    #[test]
    fn each_statement_counts_from_one() {
        let (text, names) = ok(
            Postgres,
            "update t set a = :x;\nselect 1;\ndelete from t where b = :y and a = :x;",
        );
        assert_eq!(
            text,
            "update t set a = $1;\nselect 1;\ndelete from t where b = $1 and a = $2;"
        );
        assert_eq!(
            names,
            vec![vec!["x".to_owned()], vec![], vec!["y".into(), "x".into()]]
        );
    }

    #[test]
    fn quotes_comments_casts_and_slices_are_not_parameters() {
        for sql in [
            "select ':a', \":a\", now()::date, x::text -- :a",
            "select /* :a /* :b */ :c */ $q$ :a $q$, E'\\':a', a[1:n], a[i:j]",
            "select '09:30:00'",
        ] {
            assert_eq!(ok(Postgres, sql).0, sql, "{sql}");
        }
        assert_eq!(
            ok(Mysql, "select `:a`, '\\':a' # :a").0,
            "select `:a`, '\\':a' # :a"
        );
        assert_eq!(ok(Sqlite, "select [:a], ':a'").0, "select [:a], ':a'");
        assert_eq!(ok(Postgres, "select :a::date").0, "select $1::date");
    }

    #[test]
    fn names_do_not_mix_with_the_databases_own_placeholders() {
        assert!(matches!(
            named(Postgres, "select $1, :a"),
            Err(ParamError::Mixed { byte: 7 })
        ));
        assert!(matches!(
            named(Mysql, "select ?, :a"),
            Err(ParamError::Mixed { .. })
        ));
        assert!(matches!(
            named(Sqlite, "select :a, ?2"),
            Err(ParamError::Mixed { .. })
        ));
        // PG 의 `?` 는 jsonb 연산자다. 문자열 속의 자리 표시는 섞인 것이 아니다.
        assert_eq!(
            ok(Postgres, "select j ? 'k' where a = :a").0,
            "select j ? 'k' where a = $1"
        );
        assert_eq!(ok(Postgres, "select '$1', :a").0, "select '$1', $1");
    }

    #[test]
    fn a_text_without_names_is_kept_as_it_is() {
        assert_eq!(ok(Postgres, "select $1").0, "select $1");
        assert_eq!(ok(Mysql, "").1, Vec::<Vec<String>>::new());
    }

    #[test]
    fn korean_around_a_name_is_kept() {
        assert_eq!(
            ok(Postgres, "select '한글', :이름, :a, '끝'").0,
            "select '한글', :이름, $1, '끝'"
        );
    }
}
