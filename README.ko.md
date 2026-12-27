<!-- source: README.md @ v0.5.0-preview.2 -->
<p align="center"><a href="README.md">English</a> | <b>한국어</b></p>

<p align="center">
  <img src="docs/manual/images/logo.png" width="120" alt="Pitwall 로고">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">에이전트 시대를 위한 가벼운 프로젝트 중심 개발 허브입니다. Git 그래프, DB 탐색기, 실행/디버그, LSP 인덱싱을 빠른 앱 하나에 담고, 에이전트가 MCP 로 프로젝트를 구성할 수 있습니다.</p>

<p align="center">
  <img src="https://img.shields.io/github/actions/workflow/status/jang2162/pitwall/ci.yml?branch=main" alt="빌드 상태">
  <img src="https://img.shields.io/github/license/jang2162/pitwall" alt="라이선스">
  <img src="https://img.shields.io/badge/macOS-14%2B-black" alt="macOS 14 이상">
</p>

<p align="center">
  <img src="docs/manual/images/project-window.png" width="800" alt="파일 트리, 소스 파일, Git 커밋 그래프가 보이는 Pitwall 의 프로젝트">
</p>

## 소개

이제 코드의 많은 부분을 코딩 에이전트가 쓰지만, 코드를 읽고 데이터를 조회하고 실행하고 디버그하고 Git 을 다루는 일은 여전히 사람이 합니다. 그 일에 전체 IDE 는 무겁고, 따로 떨어진 도구들은 프로젝트를 함께 알지 못합니다.
Pitwall 은 그 일을 앱 하나에 모으고, 프로젝트마다 탭을 하나씩 둡니다. 에이전트에게도 같은 툴을 MCP(Model Context Protocol)로 주고, 사람의 승인을 거치게 합니다.
macOS 에서 Claude Code, Codex, Cursor 같은 에이전트와 함께 일하는 개발자를 위한 앱입니다.

> [!NOTE]
> 정식으로 지원하는 플랫폼은 macOS 입니다. Linux 와 Windows 빌드도 릴리스마다 함께 올라가지만 아직 정식으로 지원하지 않습니다.

## 주요 기능

- 커밋 그래프로 기록을 살펴보고 스테이징, 커밋, 병합, 충돌 해결을 합니다.
- PostgreSQL, MySQL, SQLite, Redis 를 조회하고, 파괴적인 문장은 실행하기 전에 확인합니다.
- `package.json` 스크립트와 mise 태스크처럼 프로젝트에서 감지한 태스크를 실행하고 디버그하며, 지난 실행의 로그를 다시 봅니다.
- 모든 프로젝트의 승인 요청, 실행, Git 상태를 한 탭에서 봅니다.
- 쿼리와 명령을 흐름으로 이어 차례로 실행하고, 단계마다 결과를 그래프 옆에서 봅니다.
- Rust, TypeScript, JavaScript, Python, Java, Kotlin 언어 서버로 코드를 이동합니다.
- `.http` 파일에서 요청을 보내고 코드 옆에서 응답을 읽습니다.
- SSH 로 연결한 Linux 나 macOS 원격 머신에서 같은 프로젝트 탭으로 작업하거나, 서버에 명령 하나를 보냅니다.
- 에이전트가 쓸 툴을 정하고, 변경을 승인하고, 모든 호출의 기록을 봅니다.

## 설치

요구 사항: macOS 14 이상(Apple Silicon 또는 Intel).

1. [최신 릴리스](https://github.com/jang2162/pitwall/releases/latest)에서 `Pitwall_<version>_universal.dmg` 를 받으세요.
2. 디스크 이미지를 열고 **Pitwall** 을 응용 프로그램 폴더로 끌어다 놓으세요.
3. 응용 프로그램 폴더에서 Pitwall 을 여세요.

앱은 Apple 의 서명과 공증을 받았습니다. 시작할 때 업데이트를 확인합니다.

### 소스에서 빌드하기

요구 사항: macOS 14 이상, Xcode Command Line Tools, Git, [mise](https://mise.jdx.dev).
Node.js, pnpm, Rust 는 mise 가 고정한 버전으로 설치합니다.

```bash
git clone https://github.com/jang2162/pitwall.git
cd pitwall
mise trust && mise install && mise exec -- pnpm install
mise exec -- pnpm --filter @pitwall/desktop tauri build --bundles app
```

앱은 `target/release/bundle/macos/` 에 있습니다. 응용 프로그램 폴더로 옮겨 여세요.

```bash
mv target/release/bundle/macos/Pitwall.app /Applications/
open /Applications/Pitwall.app
```

## 빠른 시작

1. 새 탭에서 **폴더 열기…** 를 눌러 프로젝트를 고르고 **만들기** 를 누르세요.
2. **Pitwall** 메뉴에서 **Shell 명령 설치** 를 누르세요.
3. 프로젝트 폴더에서 에이전트처럼 툴을 실행하세요.

   ```bash
   pitwall tool git_log --limit 1
   ```

   결과는 JSON 문서 하나입니다.

   ```json
   {
     "commits": [
       {
         "authorEmail": "robin@example.com",
         "authorName": "Robin Park",
         "authorTime": 1794392400,
         "body": null,
         "hash": "4c28819996754dc547406fc5ddc61c79e20551b5",
         "parents": ["2a48e16f81b89a19849aafc5369759a19f70c3f3"],
         "refs": ["main"],
         "subject": "docs: describe the demo"
       }
     ],
     "nextCursor": "4c28819996754dc547406fc5ddc61c79e20551b5"
   }
   ```

에이전트가 이 툴을 쓰게 하려면 [에이전트 연결하기](docs/manual/ko/how-to/connect-an-agent.md)를 보세요.

## 문서

- [시작하기](docs/manual/ko/getting-started.md)
- [에이전트 연결하기](docs/manual/ko/how-to/connect-an-agent.md)
- [여러 곳을 한 번에 고치기](docs/manual/ko/how-to/edit-in-several-places.md)
- [원격 머신에서 작업하기](docs/manual/ko/how-to/work-on-a-remote-machine.md)
- [쿼리와 명령을 흐름으로 실행하기](docs/manual/ko/how-to/run-a-flow.md)
- [설정](docs/manual/ko/configuration.md)
- [명령 참조](docs/manual/ko/reference.md)
- [문제 해결](docs/manual/ko/troubleshooting.md)

## 기여하기

이슈와 풀 리퀘스트를 환영합니다. 세팅, 검사, 커밋 규칙은 [CONTRIBUTING.md](CONTRIBUTING.md) 에 있습니다.

## 라이선스

MIT License 입니다. 자세한 내용은 [LICENSE](LICENSE) 를 보세요.
제3자 라이선스는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 에 있고, 앱 번들에도 들어 있습니다.
