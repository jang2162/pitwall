//! 에이전트용 읽기 전용 DB 사용자 `.pitwall/db-agent/<연결 id>.toml`(25-flow-plan.md 「에이전트용 읽기 전용 DB 사용자」).
//!
//! 에이전트의 읽기와 흐름의 읽기 단계가 이 사용자로 붙는다. **파일이 있으면 원래 사용자로 돌아가는 길이 없다** — 읽지 못한 파일, 틀린
//! 칸, 없는 비밀번호, 실패한 접속은 모두 그 읽기의 실패다. 파일이 아예 없을 때만 원래 사용자의 읽기 전용 트랜잭션으로 돈다.
//!
//! - 연결 파일과 따로 둔다: 0.2.0 · 0.3.0 은 연결 파일의 모르는 칸을 설정 오류로 본다.
//! - 읽기는 설정 계층의 것 그대로다(개인 파일로 덮기, 워크트리의 폴백, git 이 추적하는 개인 파일은 받지 않기). 다만 파일 하나씩 읽는다 —
//!   한 파일이 깨져도 다른 연결을 막지 않는다.
//! - 키체인 항목([`DbSecretKey::AgentPassword`])과 `env` 확인은 원래 사용자의 것과 나눈다. 대상 묶기는 같다: 사용자 이름이 대상에 들어
//!   있어 이름을 바꾸면 비밀번호를 다시 묻는다.
//! - **쓰는 길은 그 프로젝트 창의 메서드뿐이다**([`require_project_window`]). MCP 툴에는 없다 — 지우면 권한이 넓은 사용자로 돌아간다.
//!   저장소의 파일을 직접 지운 것은 막지 못하고, 전에 있던 것이면 [`DbAgentUserState::Gone`] 으로 알린다.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use pw_core::config::{ConfigSource, LayerOrigin};
use pw_db_driver::budget::within;
use pw_db_driver::{Budget, DbConnection, SqlConnection};
use pw_db_types::{
    BeginOptions, DbError, DriverKind, ExecuteRequest, FetchLimit, RiskGrade, Secret, ServerInfo,
};
use pw_rpc::{ConnectionScope, Router, RpcError, code as rpc_code, rpc_method};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::{
    Connections, DbConfigLocation, DbConnectionConfig, DbPasswordRef, Loaded, check_connection_id,
    lock, require_project_window, write_file_with,
};
use crate::gate::{DbGrant, db_grant};
use crate::secret::{DbSecretKey, DbSecretTarget, SecretMissing, Stored};
use crate::session::{DbSessions, blocking, db_error};
use crate::trust::{Approvals, DbApprovalRequest, DbEnvBinding};

/// 설정 폴더 안의 폴더 이름.
pub const FOLDER: &str = "db-agent";
const SCHEMA: i64 = 1;

/// The database user agents read with.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbAgentUser {
    pub user: String,
    /// Without it the user connects without a password.
    #[serde(default)]
    pub password: Option<DbPasswordRef>,
}

/// Whether agents can read with their own database user.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DbAgentUserState {
    Ready {
        config: DbAgentUser,
    },
    /// The keychain has no password for this user and target.
    SecretRequired {
        config: DbAgentUser,
        reason: SecretMissing,
        target: Box<DbSecretTarget>,
    },
    /// The person has not approved the environment variable yet.
    ApprovalRequired {
        config: DbAgentUser,
        request: DbApprovalRequest,
    },
    /// The file is wrong, or no connection has its name. Agents cannot read with this connection until it is fixed.
    Invalid {
        message: String,
    },
    /// The file was there before and is gone. Agents read with the connection's own user now.
    Gone {
        user: String,
    },
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbAgentUserEntry {
    /// The connection id (the file's name).
    pub connection_id: String,
    pub state: DbAgentUserState,
    /// Files the values came from.
    pub layers: Vec<LayerOrigin>,
}

/// 확인 기록(`db.json`)에서 에이전트 사용자의 열쇠. 연결 id 에는 `/` 가 없어 원래 사용자의 것과 겹치지 않는다.
pub(crate) fn approval_key(connection_id: &str) -> String {
    format!("{connection_id}/agent")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    user: String,
    #[serde(default)]
    password: Option<FilePassword>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilePassword {
    #[serde(default)]
    secret_ref: Option<String>,
    #[serde(default)]
    env: Option<String>,
}

fn from_file(value: &Value) -> Result<DbAgentUser, String> {
    // serde 의 글은 틀린 값을 인용한다 — 비밀번호를 파일에 바로 적은 것일 수 있다.
    let file: File = serde_json::from_value(value.clone()).map_err(|_| {
        "the file may have only `user` (text) and `password` (`{ secret_ref = \"keychain\" }` or `{ env = \"<NAME>\" }`)"
            .to_owned()
    })?;
    let password = match file.password {
        None => None,
        Some(FilePassword {
            secret_ref: Some(r),
            env: None,
        }) if r == "keychain" => Some(DbPasswordRef::Keychain),
        Some(FilePassword {
            secret_ref: None,
            env: Some(variable),
        }) => Some(DbPasswordRef::Env { variable }),
        Some(_) => {
            return Err(
                "password must be `{ secret_ref = \"keychain\" }` or `{ env = \"<NAME>\" }`"
                    .to_owned(),
            );
        }
    };
    let user = DbAgentUser {
        user: file.user,
        password,
    };
    validate(&user)?;
    Ok(user)
}

fn validate(user: &DbAgentUser) -> Result<(), String> {
    if user.user.trim().is_empty() || user.user.chars().any(char::is_control) {
        return Err("user is empty or has control characters".to_owned());
    }
    if let Some(DbPasswordRef::Env { variable }) = &user.password
        && !crate::config::valid_env_name(variable)
    {
        return Err(format!(
            "password.env `{variable}` is not an environment variable name"
        ));
    }
    Ok(())
}

/// 그 연결의 설정에 에이전트 사용자를 끼운 것. 대상(호스트 · 터널 · TLS)은 그대로다.
fn as_agent(config: &DbConnectionConfig, user: &DbAgentUser) -> DbConnectionConfig {
    DbConnectionConfig {
        user: Some(user.user.clone()),
        password: user.password.clone(),
        ..config.clone()
    }
}

/// `source` 의 그 파일 하나. 없으면 `None`.
fn read(
    source: &ConfigSource,
    id: &str,
) -> Result<Option<(DbAgentUser, Vec<LayerOrigin>)>, String> {
    let loaded = source
        .clone()
        .without_writes()
        .load_one(&[FOLDER], id)
        .map_err(|e| e.to_string())?;
    let Some(file) = loaded else {
        // 목록에 들지 않는데 그 자리에 무엇이 있다(폴더, 끊긴 링크, 대소문자만 다른 이름). 없는 것으로 보면 원래 사용자로 돌아간다.
        let there = [Some(source.dir()), source.local_fallback_dir()]
            .into_iter()
            .flatten()
            .enumerate()
            .flat_map(|(i, dir)| {
                [
                    (i == 0).then(|| dir.join(FOLDER).join(format!("{id}.toml"))),
                    Some(dir.join(FOLDER).join(format!("{id}.local.toml"))),
                ]
            })
            .flatten()
            .find(|p| fs::symlink_metadata(p).is_ok());
        return match there {
            Some(path) => Err(format!(
                "{} cannot be read as a settings file",
                path.display()
            )),
            None => Ok(None),
        };
    };
    if file.layers.iter().any(|l| l.schema > SCHEMA as u32) {
        return Err("the file was made by a newer Pitwall".to_owned());
    }
    let layers = file.layers.iter().map(|l| l.origin).collect();
    from_file(&file.value).map(|user| Some((user, layers)))
}

/// 에이전트에게는 파일의 글을 인용하지 않는다(파싱 오류는 그 줄을 보인다). 자세한 까닭은 사람의 연결 목록에 있다.
const WRONG_FILE: &str = "its settings file is wrong";

/// 읽기가 실패하는 까닭. 에이전트도 읽는다 — 무엇이 틀렸는지와 사람이 할 일만 적는다.
fn refused(connection_id: &str, why: &str) -> RpcError {
    RpcError::new(
        rpc_code::PERMISSION_DENIED,
        format!(
            "`{connection_id}` has a separate database user for agents (.pitwall/{FOLDER}/{connection_id}.toml), but it \
             cannot be used: {why}. Pitwall does not fall back to the connection's own user; the person has to fix it in \
             Pitwall"
        ),
    )
    .with_data(serde_json::json!({ "reason": "agentUserUnusable", "connectionId": connection_id }))
}

/// 읽기에 쓸 사용자와 그 비밀번호.
pub(crate) struct Reader {
    pub config: DbConnectionConfig,
    pub password: Option<Secret>,
}

impl Connections {
    /// 그 연결의 에이전트 사용자 이름. 파일이 없으면 `None`, 쓸 수 없으면 오류.
    pub(crate) fn agent_user_name(
        &self,
        loaded: &Loaded,
        connection_id: &str,
    ) -> Result<Option<String>, RpcError> {
        read(&loaded.source, connection_id)
            .map(|found| found.map(|(user, _)| user.user))
            .map_err(|_| refused(connection_id, WRONG_FILE))
    }

    /// 읽기에 쓸 사용자. 비밀번호까지 읽는다(블로킹). 파일이 없으면 `None`.
    pub(crate) fn reader(
        &self,
        loaded: &Loaded,
        connection_id: &str,
        config: &DbConnectionConfig,
        approvals: &Approvals,
    ) -> Result<Option<Reader>, RpcError> {
        let refuse = |why: &str| refused(connection_id, why);
        let Some((user, _)) =
            read(&loaded.source, connection_id).map_err(|_| refuse(WRONG_FILE))?
        else {
            return Ok(None);
        };
        if config.driver == DriverKind::Sqlite {
            return Err(refuse("a sqlite connection has no users"));
        }
        let config = as_agent(config, &user);
        let password = match &config.password {
            None => None,
            Some(DbPasswordRef::Keychain) => {
                match self.stored_secret(
                    &loaded.project.id,
                    connection_id,
                    DbSecretKey::AgentPassword,
                    &config,
                ) {
                    Stored::Usable(secret) => Some(secret),
                    Stored::Unusable(reason, _) => {
                        return Err(refuse(match reason {
                            SecretMissing::Missing => "its password is not saved",
                            SecretMissing::TargetChanged => {
                                "the connection's target changed since its password was saved"
                            }
                            SecretMissing::Unavailable => "the keychain cannot be read",
                        }));
                    }
                }
            }
            Some(DbPasswordRef::Env { variable }) => {
                if approvals.env.get(&approval_key(connection_id))
                    != Some(&binding(variable, &config))
                {
                    return Err(refuse(
                        "the person has not approved its environment variable",
                    ));
                }
                Some(
                    self.env
                        .var(&loaded.project.id, &loaded.root, variable)
                        .ok_or_else(|| refuse("its environment variable is not set"))?,
                )
            }
        };
        Ok(Some(Reader { config, password }))
    }

    /// 에이전트 사용자의 비밀번호가 묶일 설정(`db.secret.set` · `db.connection.approve` 가 쓴다).
    pub(crate) fn agent_config(
        &self,
        loaded: &Loaded,
        connection_id: &str,
        config: &DbConnectionConfig,
    ) -> Result<DbConnectionConfig, RpcError> {
        match read(&loaded.source, connection_id) {
            Ok(Some((user, _))) => Ok(as_agent(config, &user)),
            Ok(None) => Err(RpcError::new(
                rpc_code::NOT_FOUND,
                format!("db connection `{connection_id}` has no separate user for agents"),
            )),
            Err(why) => Err(RpcError::invalid_params(why)),
        }
    }

    /// 목록에 보일 상태(값을 읽지 않는다). 연결이 없는 파일과 없어진 파일도 든다. `approvals` 가 없으면(신뢰하지 않은 프로젝트) 빈
    /// 목록이다.
    pub(crate) fn agent_users(
        &self,
        loaded: &Loaded,
        approvals: Option<&Approvals>,
    ) -> Vec<DbAgentUserEntry> {
        let (Some(approvals), Ok(connections)) = (approvals, &loaded.connections) else {
            return Vec::new();
        };
        let mut ids = loaded.source.ids_in(FOLDER);
        ids.extend(approvals.agent_users.keys().cloned());
        ids.into_iter()
            .filter_map(|id| {
                let found = read(&loaded.source, &id);
                let connection = connections.iter().find(|c| c.id == id);
                let (state, layers) = match found {
                    Ok(None) => {
                        // 연결까지 지워졌으면 알릴 것이 없다.
                        connection?;
                        let user = approvals.agent_users.get(&id)?.clone();
                        (DbAgentUserState::Gone { user }, Vec::new())
                    }
                    Err(message) => (DbAgentUserState::Invalid { message }, Vec::new()),
                    Ok(Some((user, layers))) => {
                        (self.agent_state(&id, user, connection, approvals), layers)
                    }
                };
                Some(DbAgentUserEntry {
                    connection_id: id,
                    state,
                    layers,
                })
            })
            .collect()
    }

    fn agent_state(
        &self,
        id: &str,
        user: DbAgentUser,
        connection: Option<&crate::config::LoadedConnection>,
        approvals: &Approvals,
    ) -> DbAgentUserState {
        let invalid = |message: String| DbAgentUserState::Invalid { message };
        let config = match connection.map(|c| &c.config) {
            None => return invalid(format!("there is no db connection `{id}`")),
            Some(Err(_)) => return invalid("the connection's own settings are wrong".to_owned()),
            Some(Ok(config)) if config.driver == DriverKind::Sqlite => {
                return invalid("a sqlite connection has no users".to_owned());
            }
            Some(Ok(config)) => as_agent(config, &user),
        };
        let target = DbSecretTarget::of(&config);
        match &user.password {
            Some(DbPasswordRef::Keychain) => {
                let saved = approvals.secrets.get(&approval_key(id));
                if saved != Some(&target) {
                    return DbAgentUserState::SecretRequired {
                        config: user,
                        reason: if saved.is_some() {
                            SecretMissing::TargetChanged
                        } else {
                            SecretMissing::Missing
                        },
                        target: Box::new(target),
                    };
                }
            }
            Some(DbPasswordRef::Env { variable }) => {
                let previous = approvals.env.get(&approval_key(id));
                if previous != Some(&binding(variable, &config)) {
                    return DbAgentUserState::ApprovalRequired {
                        request: DbApprovalRequest::Env {
                            variable: variable.clone(),
                            target: Box::new(target),
                            previous: previous.cloned().map(Box::new),
                        },
                        config: user,
                    };
                }
            }
            None => {}
        }
        DbAgentUserState::Ready { config: user }
    }

    /// 있는 것을 본 사용자를 적어 둔다 — 파일이 없어지면 알린다. 적지 못해도 읽기를 막지 않는다.
    pub(crate) fn remember_agent_user(&self, project_id: &str, connection_id: &str, user: &str) {
        let _writing = lock(&self.writing);
        let known = self
            .approvals(project_id)
            .is_ok_and(|(a, _)| a.agent_users.get(connection_id).is_some_and(|u| u == user));
        if known {
            return;
        }
        let (id, user) = (connection_id.to_owned(), user.to_owned());
        if let Err(e) = self.update_approvals(project_id, move |a| {
            a.agent_users.insert(id, user);
        }) {
            tracing::warn!(target: "pw_db", project = project_id, connection = connection_id, code = e.code, "cannot remember the db user for agents");
        }
    }

    /// `db.agentUser.save`.
    pub fn save_agent_user(
        &self,
        scope: &ConnectionScope,
        params: &DbAgentUserSaveParams,
    ) -> Result<(), RpcError> {
        require_project_window(scope, &params.project_id)?;
        let trusted = self.trust_gate(&params.project_id, params.worktree.as_deref())?;
        check_connection_id(&params.connection_id)?;
        validate(&params.config).map_err(RpcError::invalid_params)?;
        {
            let _writing = lock(&self.writing);
            let loaded = self.load(trusted.id(), params.worktree.as_deref())?;
            let connection = loaded
                .get(&params.connection_id)
                .ok_or_else(|| crate::config::not_found(&params.connection_id))?;
            if connection
                .config
                .as_ref()
                .is_ok_and(|c| c.driver == DriverKind::Sqlite)
            {
                return Err(RpcError::invalid_params("a sqlite connection has no users"));
            }
            let source = match params.location {
                DbConfigLocation::Shared => &loaded.source,
                DbConfigLocation::Local => &loaded.local_source,
            };
            let file = file_of(source.dir(), &params.connection_id, params.location);
            let links = match params.location {
                DbConfigLocation::Shared => pw_core::config::write::Links::Follow,
                DbConfigLocation::Local => source
                    .prepare_local_write(&file)
                    .map_err(|e| RpcError::new(rpc_code::CONFLICT, e.to_string()))?,
            };
            let before = match fs::read_to_string(&file) {
                Ok(text) => text,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(e) => {
                    return Err(RpcError::internal(format!(
                        "cannot read {}: {e}",
                        file.display()
                    )));
                }
            };
            let after = document(&before, &params.config).map_err(|why| {
                RpcError::new(rpc_code::CONFLICT, format!("{}: {why}", file.display()))
            })?;
            write_file_with(&file, &after, links)?;
        }
        self.remember_agent_user(trusted.id(), &params.connection_id, &params.config.user);
        self.refresh(&params.project_id, params.worktree.as_deref());
        Ok(())
    }

    /// `db.agentUser.delete`. 저장한 비밀번호와 「전에 있었다」 는 기억도 지운다.
    pub fn delete_agent_user(
        &self,
        scope: &ConnectionScope,
        params: &DbAgentUserParams,
    ) -> Result<(), RpcError> {
        require_project_window(scope, &params.project_id)?;
        check_connection_id(&params.connection_id)?;
        {
            let _writing = lock(&self.writing);
            let loaded = self.load(&params.project_id, params.worktree.as_deref())?;
            remove_files(&loaded, &params.connection_id)?;
            self.forget_agent_user(&params.project_id, &params.connection_id)?;
        }
        self.refresh(&params.project_id, params.worktree.as_deref());
        Ok(())
    }

    /// 비밀번호 · 확인 · 기억을 지운다. 부르는 쪽이 `writing` 잠금을 쥔다.
    fn forget_agent_user(&self, project_id: &str, connection_id: &str) -> Result<(), RpcError> {
        let account = crate::secret::account(project_id, connection_id, DbSecretKey::AgentPassword);
        if let Err(e) = self.secrets.delete(&account) {
            tracing::warn!(target: "pw_db", %account, %e, "cannot remove a db secret");
        }
        let id = connection_id.to_owned();
        self.update_approvals(project_id, move |a| {
            a.env.remove(&approval_key(&id));
            a.secrets.remove(&approval_key(&id));
            a.agent_users.remove(&id);
        })
    }
}

fn binding(variable: &str, config: &DbConnectionConfig) -> DbEnvBinding {
    DbEnvBinding {
        variable: variable.to_owned(),
        target: DbSecretTarget::of(config),
    }
}

fn file_of(dir: &Path, connection_id: &str, location: DbConfigLocation) -> std::path::PathBuf {
    dir.join(FOLDER).join(match location {
        DbConfigLocation::Shared => format!("{connection_id}.toml"),
        DbConfigLocation::Local => format!("{connection_id}.local.toml"),
    })
}

/// 연결을 지울 때도 부른다 — 이름만 남은 파일이 설정 오류로 남지 않게.
pub(crate) fn remove_files(loaded: &Loaded, connection_id: &str) -> Result<(), RpcError> {
    for file in [
        file_of(loaded.source.dir(), connection_id, DbConfigLocation::Shared),
        file_of(loaded.source.dir(), connection_id, DbConfigLocation::Local),
        file_of(&loaded.local_dir, connection_id, DbConfigLocation::Local),
    ] {
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(RpcError::internal(format!(
                    "cannot remove {}: {e}",
                    file.display()
                )));
            }
        }
    }
    Ok(())
}

/// 파일의 글을 고친다. 주석은 두고, 모르는 칸이 있으면 고치지 않는다.
fn document(before: &str, user: &DbAgentUser) -> Result<String, String> {
    use toml_edit::{DocumentMut, InlineTable, value};
    let mut doc: DocumentMut = before.parse().map_err(|e| format!("{e}"))?;
    let schema = doc.get("schema").and_then(toml_edit::Item::as_integer);
    if schema.is_some_and(|v| v > SCHEMA) {
        return Err("the file was made by a newer Pitwall; it is not rewritten".to_owned());
    }
    if let Some((key, _)) = doc
        .iter()
        .find(|(k, _)| !["schema", "user", "password"].contains(k))
    {
        return Err(format!(
            "the file has `{key}`, which Pitwall does not know; it is not rewritten"
        ));
    }
    doc["schema"] = value(SCHEMA);
    doc["user"] = value(user.user.as_str());
    match &user.password {
        None => {
            doc.remove("password");
        }
        Some(password) => {
            let mut table = InlineTable::new();
            match password {
                DbPasswordRef::Keychain => table.insert("secret_ref", "keychain".into()),
                DbPasswordRef::Env { variable } => table.insert("env", variable.as_str().into()),
            };
            doc["password"] = value(table);
        }
    }
    Ok(doc.to_string())
}

// --- 접속 시험 ---------------------------------------------------------------------------------------------------------

/// 그 사용자가 가진 쓰기 권한을 보이는 만큼만 찾는다. 권한을 묻는 문장이고 아무것도 쓰지 않는다.
const PG_WRITES: &str = "select 'superuser' as what where (select rolsuper from pg_roles where rolname = current_user)
union all select 'create in database ' || current_database() where has_database_privilege(current_database(), 'CREATE')
union all (select 'create in schema ' || nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema'
  and has_schema_privilege(oid, 'CREATE') order by nspname limit 20)
union all (select 'write to ' || n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'f') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  and has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') order by 1 limit 20)";

const MYSQL_WRITES: [&str; 13] = [
    "ALL PRIVILEGES",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "TRIGGER",
    "EXECUTE",
    "FILE",
    "SUPER",
    "REPLACE",
];

/// `GRANT … ON …` 한 줄에서 쓰기 권한.
fn mysql_writes(grant: &str) -> Option<String> {
    let (rights, on) = grant.strip_prefix("GRANT ")?.split_once(" ON ")?;
    let found: Vec<&str> = MYSQL_WRITES
        .into_iter()
        .filter(|w| {
            rights
                .split(',')
                .any(|r| r.trim() == *w || r.trim().starts_with(&format!("{w} ")))
        })
        .collect();
    let object = on.split(" TO ").next().unwrap_or(on);
    (!found.is_empty()).then(|| format!("{} on {object}", found.join(", ")))
}

async fn writes_of(
    conn: &mut dyn SqlConnection,
    driver: DriverKind,
) -> Result<Vec<String>, DbError> {
    let sql = match driver {
        DriverKind::Postgres => PG_WRITES,
        _ => "SHOW GRANTS",
    };
    conn.begin(BeginOptions { read_only: true }).await?;
    conn.execute(ExecuteRequest::new(sql, RiskGrade::Read))
        .await?;
    let batch = conn
        .fetch(FetchLimit {
            max_rows: 200,
            max_bytes: 256 * 1024,
        })
        .await;
    let _ = conn.discard_cursor().await;
    let _ = conn.rollback().await;
    let lines = batch?.rows.into_iter().filter_map(|mut row| {
        match (!row.is_empty()).then(|| row.swap_remove(0)) {
            Some(pw_db_types::DbValue::Text(text)) => Some(text),
            _ => None,
        }
    });
    Ok(match driver {
        DriverKind::Postgres => lines.collect(),
        _ => lines.filter_map(|l| mysql_writes(&l)).collect(),
    })
}

/// What connecting as the user for agents showed.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbAgentUserTest {
    pub user: String,
    pub server: ServerInfo,
    /// Rights this user has to change something. It should have none. `null` if the rights could not be read.
    pub writes: Option<Vec<String>>,
}

impl DbSessions {
    /// `db.agentUser.test`.
    pub async fn test_agent_user(
        self: &Arc<Self>,
        grant: &DbGrant,
        params: DbAgentUserParams,
    ) -> Result<DbAgentUserTest, RpcError> {
        let opened = crate::connection::connect_with(
            self,
            grant,
            params.worktree.as_deref(),
            &params.connection_id,
            crate::connection::Choice {
                user: crate::connection::ConnectAs::Reader,
                ..Default::default()
            },
        )
        .await?;
        let Some(user) = opened.agent_user else {
            let _ = opened.connection.close().await;
            return Err(RpcError::new(
                rpc_code::NOT_FOUND,
                format!(
                    "db connection `{}` has no separate user for agents",
                    params.connection_id
                ),
            ));
        };
        let writes = match opened.connection {
            DbConnection::Sql(mut conn) => {
                let found = within(
                    Budget::PAGE.connect,
                    "privileges",
                    writes_of(conn.as_mut(), opened.config.driver),
                )
                .await;
                let _ = within(Budget::PAGE.connect, "close", conn.close()).await;
                found
                    .inspect_err(|e| tracing::info!(target: "pw_db", %e, "cannot read the rights of the db user for agents"))
                    .ok()
            }
            other => {
                other.close().await.map_err(db_error)?;
                None
            }
        };
        drop(opened.tunnel);
        Ok(DbAgentUserTest {
            user,
            server: opened.server,
            writes,
        })
    }
}

// --- RPC ---------------------------------------------------------------------------------------------------------------

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbAgentUserParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub connection_id: String,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub struct DbAgentUserSaveParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree: Option<String>,
    pub connection_id: String,
    pub config: DbAgentUser,
    #[serde(default)]
    pub location: DbConfigLocation,
}

rpc_method! {
    /// 에이전트가 읽을 때 쓸 DB 사용자를 저장한다. 비밀번호는 `db.secret.set`(`agentPassword`)으로 넣는다. 그 프로젝트 창만.
    pub DbAgentUserSave: "db.agentUser.save" {
        params: DbAgentUserSaveParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }

    /// 그 사용자를 지운다. 에이전트는 다시 원래 사용자의 읽기 전용으로 읽는다. 그 프로젝트 창만.
    pub DbAgentUserDelete: "db.agentUser.delete" {
        params: DbAgentUserParams,
        result: (),
        tier: Write,
        roles: [Owner],
    }

    /// 그 사용자로 붙어 보고 쓰기 권한이 있는지 본다. 아무것도 쓰지 않는다. 그 프로젝트 창만.
    pub DbAgentUserTestMethod: "db.agentUser.test" {
        params: DbAgentUserParams,
        result: DbAgentUserTest,
        tier: Exec,
        roles: [Owner],
    }
}

pub(crate) fn register(router: &mut Router, sessions: Arc<DbSessions>) {
    let (save, delete) = (Arc::clone(&sessions), Arc::clone(&sessions));
    router
        .unary(
            DbAgentUserSave,
            move |ctx, params: DbAgentUserSaveParams| {
                let (s, scope) = (Arc::clone(&save), ctx.scope().clone());
                blocking(move || s.connections.save_agent_user(&scope, &params))
            },
        )
        .unary(DbAgentUserDelete, move |ctx, params: DbAgentUserParams| {
            let (s, scope) = (Arc::clone(&delete), ctx.scope().clone());
            blocking(move || s.connections.delete_agent_user(&scope, &params))
        })
        .unary(
            DbAgentUserTestMethod,
            move |ctx, params: DbAgentUserParams| {
                let s = Arc::clone(&sessions);
                async move {
                    let grant = db_grant(ctx.scope(), &params.project_id)?;
                    s.test_agent_user(&grant, params).await
                }
            },
        );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_password_written_in_the_file_and_unknown_fields_are_refused() {
        assert!(from_file(&json!({ "user": "ro" })).is_ok());
        for bad in [
            json!({ "user": "ro", "password": "hunter2" }),
            json!({ "user": "ro", "password": { "value": "hunter2" } }),
            json!({ "user": "ro", "password": { "secret_ref": "keychain", "env": "X" } }),
            json!({ "user": "ro", "host": "other" }),
            json!({ "user": " " }),
            json!({}),
        ] {
            assert!(from_file(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_file_with_fields_from_a_newer_version_is_not_rewritten() {
        let user = DbAgentUser {
            user: "ro".into(),
            password: None,
        };
        assert_eq!(
            document("# 팀\nuser = \"a\"\n", &user).unwrap(),
            "# 팀\nuser = \"ro\"\nschema = 1\n"
        );
        assert!(document("schema = 2\n", &user).is_err());
        assert!(document("schema = 1\nrole = \"x\"\n", &user).is_err());
    }

    #[test]
    fn mysql_rights_that_change_something_are_found() {
        assert_eq!(mysql_writes("GRANT SELECT ON `app`.* TO `ro`@`%`"), None);
        assert_eq!(mysql_writes("GRANT USAGE ON *.* TO `ro`@`%`"), None);
        assert_eq!(
            mysql_writes("GRANT SELECT, INSERT, UPDATE (`a`) ON `app`.`t` TO `x`@`%`").unwrap(),
            "INSERT, UPDATE on `app`.`t`"
        );
        assert!(
            mysql_writes("GRANT ALL PRIVILEGES ON *.* TO `root`@`%` WITH GRANT OPTION").is_some()
        );
    }
}
