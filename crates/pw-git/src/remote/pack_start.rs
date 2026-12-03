//! push 가 팩을 보내기 시작한 때를 안다 — push 의 「되돌릴 수 없는 지점」(19-v1-plan.md V1-01).
//!
//! `git push` 는 원격에 붙어 ref 광고를 받고(인증 · 연결이 여기서 멈춘다) 바꿀 ref 를 정한 뒤, 바꿀 명령을 보내고 `git
//! pack-objects` 를 띄워 팩을 보낸다. 그 뒤로는 원격이 받았는지를 git 이 끝나기 전에는 모른다 — 그래서 그 전까지만 부른 쪽의
//! 취소가 git 을 끝낸다. 그 때를 사람용 출력(번역 · 버전마다 다름 — `crate::cli` 머리 주석 「출력」)이 아니라 git 의 trace2
//! 이벤트(기계 형식 JSON, 한 줄에 사건 하나)로 본다: `pack-objects` 를 띄우는 `child_start` 사건. trace2 는 하위 git(`remote-https`
//! 가 띄우는 `send-pack` 등)에도 환경으로 이어진다.
//!
//! 이벤트는 임시 디렉터리의 이 push 만의 파일(unix 0600)에 쌓이고 push 가 끝나면 지운다. 사건에는 명령줄이 실린다 — 원격 주소에
//! 사용자 정보가 들어 있으면 그것도(저장소 설정에 이미 평문으로 있는 값이다). 읽는 것은 `child_start` 의 `argv` 뿐이다.

use std::ffi::OsString;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// git 이 trace2 이벤트를 쓰는 곳을 정하는 환경 변수.
pub const TRACE_VAR: &str = "GIT_TRACE2_EVENT";

/// 팩을 보내는 하위 명령.
const PACK_OBJECTS: &str = "pack-objects";

/// push 하나의 trace2 이벤트 파일. 버려지면 지운다.
pub struct PackStart {
    path: PathBuf,
    file: File,
    /// 아직 읽지 않은 줄의 앞부분(쓰는 중에 읽힌 반 줄).
    partial: Vec<u8>,
}

impl PackStart {
    /// 이 프로세스에서 겹치지 않는 이름으로 빈 파일을 만든다.
    pub fn create() -> std::io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "pitwall-push-{}-{}.trace2",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        Self::create_at(&std::env::temp_dir().join(name))
    }

    fn create_at(path: &Path) -> std::io::Result<Self> {
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(path)?;
        Ok(Self {
            path: path.to_path_buf(),
            file,
            partial: Vec::new(),
        })
    }

    /// git 의 환경에 넣을 변수(`GIT_TRACE2_EVENT=<파일>`).
    pub fn env(&self) -> (OsString, OsString) {
        (TRACE_VAR.into(), self.path.clone().into_os_string())
    }

    /// 지난번 뒤로 쌓인 사건을 읽어 `pack-objects` 를 띄웠는지 본다. 읽지 못하면 참 — 판정할 수 없으면 시작한 것으로 본다(멈춤
    /// 판정이 git 을 끄지 않게).
    pub fn started(&mut self) -> bool {
        // 파일 위치는 지난번에 읽은 끝이다 — 그 뒤만 읽는다.
        let mut chunk = Vec::new();
        if self.file.read_to_end(&mut chunk).is_err() {
            return true;
        }
        self.partial.extend_from_slice(&chunk);
        let Some(end) = self.partial.iter().rposition(|b| *b == b'\n') else {
            return false;
        };
        let lines: Vec<u8> = self.partial.drain(..=end).collect();
        lines.split(|b| *b == b'\n').any(launches_pack_objects)
    }
}

impl Drop for PackStart {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// trace2 사건 한 줄이 `pack-objects` 를 띄우는 `child_start` 인가.
fn launches_pack_objects(line: &[u8]) -> bool {
    let Ok(event) = serde_json::from_slice::<serde_json::Value>(line) else {
        return false;
    };
    event.get("event").and_then(serde_json::Value::as_str) == Some("child_start")
        && event
            .get("argv")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|argv| argv.iter().any(|arg| arg.as_str() == Some(PACK_OBJECTS)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_child_start_of_pack_objects_counts() {
        assert!(launches_pack_objects(
            br#"{"event":"child_start","sid":"x","child_id":0,"argv":["git","pack-objects","--all-progress-implied"]}"#
        ));
        assert!(!launches_pack_objects(
            br#"{"event":"child_start","argv":["ssh","host","git-receive-pack 'pack-objects.git'"]}"#
        ));
        assert!(!launches_pack_objects(
            br#"{"event":"start","argv":["git","pack-objects"]}"#
        ));
        assert!(!launches_pack_objects(b"{\"event\":\"child_st"));
    }

    #[test]
    fn a_half_written_line_waits_for_its_end() {
        let dir = std::env::temp_dir().join(format!("pw-pack-start-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.trace2");
        let _ = std::fs::remove_file(&path);
        let mut watch = PackStart::create_at(&path).unwrap();
        let line = br#"{"event":"child_start","argv":["git","pack-objects"]}"#;
        let mut writer = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        std::io::Write::write_all(&mut writer, &line[..20]).unwrap();
        assert!(!watch.started());
        std::io::Write::write_all(&mut writer, &line[20..]).unwrap();
        std::io::Write::write_all(&mut writer, b"\n").unwrap();
        assert!(watch.started());
        drop(watch);
        assert!(!path.exists(), "the trace file is removed");
        let _ = std::fs::remove_dir(&dir);
    }
}
