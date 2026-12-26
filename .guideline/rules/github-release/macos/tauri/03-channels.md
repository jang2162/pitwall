---
load: reference
when: "Tauri 앱에 업데이트 채널(정식, 시험)을 넣거나 고칠 때"
---

# Tauri 의 업데이트 채널

채널의 이름과 뜻, 시험 버전을 내고 확인받는 순서, 자료 복사, 되돌리기는 `github-release/macos` 의 「시험 버전과 업데이트 채널」 을 따른다. 여기에는 `tauri-plugin-updater` 로 만들 때 필요한 것만 적는다.

## preview 의 주소는 릴리스 목록에서 고른다

`stable` 은 `tauri.conf.json` 의 `endpoints` 를 그대로 쓴다. `preview` 는 GitHub API 의 릴리스 목록(`/repos/<owner>/<repo>/releases?per_page=30`)에서 `latest.json` 을 가진 가장 높은 버전의 그 파일을 고른다.

```rust
fn newest_manifest(releases: &[GithubRelease]) -> Option<(Version, &str)> {
    releases.iter()
        .filter(|r| !r.draft)
        .filter_map(|r| {
            let version = Version::parse(r.tag_name.strip_prefix("v")?).ok()?;   // 여러 제품을 내면 "<앱>-v"
            let asset = r.assets.iter().find(|a| a.name == "latest.json")?;
            Some((version, asset.browser_download_url.as_str()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}

app.updater_builder().endpoints(vec![url])?   // 시간 제한은 「앱 안의 업데이트」 대로 함께 건다
```

- **Why:** 버전 비교를 목록의 순서나 문자열로 하면 `preview.10` 이 `preview.9` 보다 낮아진다. preview 용 고정 주소를 따로 두면 갈아 끼울 자리가 하나 늘고, 그 잡이 실패하면 정식 채널과 어긋난다.
- **How to apply:**
  - draft, 버전으로 읽히지 않는 태그, `latest.json` 이 없는 릴리스(올리는 중)는 건너뛴다.
  - API 는 로그인하지 않으면 IP 마다 시간당 60회다. 넘으면 그 확인만 실패로 알린다.
  - `stable` 이 고정 릴리스(`<앱>-latest`)를 보는 저장소는, preview 를 낼 때 그 고정 릴리스를 갈아 끼우지 않는지 시험으로 지킨다.

## 받은 업데이트에 채널을 붙여 두고, 설치 직전에 견준다

받은 묶음을 그것을 찾은 채널과 함께 들고 있는다. 채널이 바뀌면 버리고, 메뉴와 화면에 남은 새 버전 표시도 지운 뒤 새 채널로 다시 확인한다. 받는 도중에 바뀌었으면 받은 뒤 들지 않고 버린다.

- **Why:** `RunEvent::Exit` 에서 설치하는 앱은 사람이 정식으로 되돌리고 끈 뒤에 설치가 일어난다. 그때 견주지 않으면 거절한 시험 버전이 설치된다.
- **How to apply:** 종료할 때는 메모리의 설정이 아니라 설정 파일을 다시 읽어 견준다. 파일을 고치고 바로 끈 것도 지킨다. 단위 시험으로 셋을 본다: 받아 둔 뒤에 바꾸기, 받는 도중에 바꾸기, 바꾸고 바로 끄기.

## `version_comparator` 로 낮은 버전을 받게 하지 않는다

플러그인의 기본 비교(지금보다 높을 때만)를 그대로 쓴다.

- **Why:** 정식으로 되돌린 앱에 낮은 버전을 설치하면, 새 구조로 바뀐 자료를 열지 못할 수 있다.
- **How to apply:** 바로 돌아가야 하는 사람에게는 정식 버전의 DMG 로 덮어 설치하게 한다.
