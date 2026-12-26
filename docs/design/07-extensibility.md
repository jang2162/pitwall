# 07. 확장성 (테마 · 언어 · 플러그인)

v1부터 마켓플레이스를 열지는 않지만, **내장 기능도 확장 API 위에서 구현**해서 나중에 외부 확장을 열 때 구조를 바꾸지 않게 한다.
(예: 기본 테마, 기본 언어 지원, 기본 DB 드라이버, 기본 외부 도구 목록을 모두 "내장 확장"으로 등록)

## 1. 확장 단위와 계층

| 계층 | 형태 | 할 수 있는 일 | 샌드박스 | 도입 |
|---|---|---|---|---|
| **L1. 선언형 기여** | `extension.toml` + 정적 파일 | 테마, UI 번역, 아이콘 팩, 키맵(베이스 키맵 · 바인딩 묶음), 코드 언어(문법·LSP·DAP 정의), 실행 구성 템플릿, 태스크 감지 규칙, 외부 도구, 스니펫, 실행기(내장 확장만 — 아래) | 실행 코드 없음 | v1.0 |
| **L2. WASM 플러그인** | WebAssembly 컴포넌트 (WIT 인터페이스) | 코어 로직 확장: 커스텀 태스크 감지, 실행 구성 타입, LSP/DAP 바이너리 설치 로직, 커맨드, MCP 툴 추가 | wasmtime + 권한(capability) 기반 | v1.x |
| **L3. UI 패널** | 격리 iframe 웹뷰 | 커스텀 패널/뷰 (예: Kafka 뷰어, API 클라이언트) | 별도 origin + postMessage API, CSP | v2 |
| **L4. 네이티브 드라이버** | Rust 크레이트 (앱에 빌드 포함) | DB 드라이버, VCS 백엔드 | 없음 (내장 전용) | 내부용 |

- Zed 확장 모델(선언형 + WASM)과 같은 방향. VS Code처럼 Node 프로세스에 무제한 권한을 주는 방식은 "가벼움"과 보안 둘 다 해치므로 채택하지 않음
- DB 드라이버는 L4(내장)로 시작하고, 수요가 생기면 L2에서 "JDBC 브리지 플러그인"(로컬 JVM 사이드카) 같은 방식으로 확장
- **실행기 기여는 L1 의 「실행 코드 없음」 의 예외가 아니다 — 코드는 L4 처럼 앱에 들어 있다.** 내장 확장의 `[contributes.runners.<id>]` 는 앱에 링크된 코어 실행기(지금은 `http` — `crates/pw-http`, `.http` 요청 보내기 04 F7-12)를 이름으로 골라 언어에 건다(19-v1-plan V1-26 · §5 Q3 ①). 외부 확장은 실행기를 걸 수 없다 — 외부 확장의 실행 코드는 M8 의 L2(WASM, 권한 승인)로 오고, 그때 실행기를 WASM 으로 옮길 수 있다

## 2. 확장 매니페스트

```toml
# extension.toml
id = "dev.pitwall.lang-kotlin"
name = "Kotlin"
version = "0.3.0"
engines = { pitwall = ">=1.0" }
authors = ["..."]

[contributes.languages.kotlin]
linguist = "Kotlin"                         # GitHub Linguist 언어 이름 (§4.3) — 확장자 · 파일명은 Linguist 데이터 사용
extensions = ["kt", "kts"]                  # (선택) Linguist에 추가로 매핑할 확장자
grammar = "grammars/kotlin.wasm"          # tree-sitter WASM(외부 확장 — M8). 내장 확장은 대신 앱에 링크한 문법의 이름을 쓴다: builtin_grammar = "kotlin"
queries = "queries/kotlin/"                # highlights.scm, outline.scm, tags.scm, injections.scm
line_comment = "//"                         # (선택) 줄 주석 기호 — 에디터의 ⌘/(12-m1-plan.md M1-18). 없으면 그 언어의 ⌘/ 는 아무것도 하지 않는다

[contributes.language_servers.kotlin-lsp]   # 표 이름 = 서버 id = 설정 `[lsp.<id>]` 의 id (03 「`[lsp.<서버 id>]`」). 내장 확장만 (레지스트리 표)
languages = ["kotlin"]                      # 맡는 언어 id — 이 확장이나 다른 확장의 `[contributes.languages.<id>]`
mason = "kotlin-lsp"                        # (선택) Mason registry 패키지 이름 (§4.4) — 설치 정보는 registry(와 Pitwall 의 덮어쓰기 정의)에서
command = "kotlin-lsp"                      # 실행 파일 이름 하나 (registry 의 bin 이름). 경로 · 공백 · 셸 문자열은 오류
args = ["--stdio"]                          # (선택) 인자
env = { KOTLIN_LSP_LOG = "info" }           # (선택) 서버 환경 변수 — 런타임 환경 위에 덮는다
root_markers = ["settings.gradle.kts", "build.gradle.kts"]   # (선택) 작업 공간 루트를 정하는 파일 이름 글롭
initialization_options = { }                # (선택) initialize 의 initializationOptions (TOML 표 → JSON)
settings = { }                              # (선택) workspace/configuration 의 답의 바탕 (TOML 표 → JSON)
features = { disable = ["formatting"] }     # (선택) 이 서버에 맡기지 않을 기능 (15-m4-plan 결정 M4-D12)
requires = { java = ">=21" }                # (선택) 서버를 「돌리는」 런타임과 semver 범위 — node · python · java (결정 M4-D6)
# resolve_hint = "rustup"                   # (선택) PATH 의 rustup 프록시는 컴포넌트가 있을 때만 (결정 M4-D7)
# project_local = "node_modules/.bin/x"     # (선택) 신뢰한 프로젝트 안의 실행 파일 (프로젝트 루트 기준)
# project_local_options = { "tsserver.path" = "node_modules/typescript/lib" }   # (선택) 프로젝트에 있으면 initialization_options 의 그 키에 절대 경로
# format_unreliable_while_progress = ["Roots Scanned"]   # (선택) 이 제목의 $/progress 가 열린 동안의 포맷 답은 버린다 (15-m4-plan M4-13)
# project_jdk_setting = "java.configuration.runtimes"     # (선택) 프로젝트가 쓰는 JDK 를 이 설정 경로로 넘긴다 (결정 M4-D6 · 15-m4-plan M4-18)
# initialize_timeout = 60                    # (선택) initialize 의 답을 기다리는 시한, 정수 초 1 – 600 (기본 10 — JVM 서버만 늘린다)
# expiry = { exit_code = 7, stderr = "has expired" }   # (선택) 배포물의 만료 표지 — 이 종료 코드로 끝나고 stderr 에 이 글이 있었으면 `expired`(다시 띄우지 않고 업데이트를 권한다 — 06-roadmap.md 결정 D86)

[contributes.debug_adapters.java-debug]    # 표 이름 = 어댑터 id = 실행 구성 `[debug] adapter` · 설정 `[dap.<id>]` 의 id (17-m6-plan M6-16 — `pw_ext::DebugAdapterDecl`). 내장 확장만
languages = ["java", "kotlin"]              # 맡는 언어 id — Kotlin 은 JDWP attach 로 확인만 하고 보장하지 않는다(06-roadmap.md 결정 D65)
mason = "java-debug-adapter"                # (선택) Mason registry 패키지 — 이 패키지는 실행 파일 없이 jdtls 의 bundles 로 싣는 jar 다
start = { lsp = "jdtls", command = "vscode.java.startDebugSession", bundles = ["java-debug-adapter/com.microsoft.java.debug.plugin.jar"] }
                                            # 실행 파일 없이 언어 서버가 포트를 여는 어댑터: 떠 있는 `lsp` 에 workspace/executeCommand 의 `command` 를 보내 받은 포트(127.0.0.1)로 붙는다 — 그 서버가 떠 있지 않으면 거절. `bundles` 는 `mason` 패키지의 share 이름 — 설치돼 있으면 그 절대 경로가 그 서버의 initializationOptions.bundles 에 붙는다. `start` 는 `command` · `args` · `env` · `requires` · `project_local` 과 함께 쓰지 않는다
attach = { hostName = "127.0.0.1", port = "{port}" }   # 실행 구성 `[debug]` 를 attach 요청으로 옮기는 틀(TOML 표 → JSON) — 자리 표지 `{이름}` 만, 값은 구성에서(`pw_ext::fill_request`: 글 전체가 자리면 값이 형 그대로 · 없으면 그 키를 뺀다, 글 안의 자리는 글로 잇고 없으면 오류). JVM 은 attach 만(17-m6-plan 결정 M6-P20). `launch` · `attach` 중 하나는 있어야 한다

[contributes.debug_adapters.codelldb]       # 실행 파일이 있는 어댑터 — 언어 서버와 같은 꼴(`command` 는 실행 파일 이름 하나, 해석은 `[dap.<id>] path` → 프로젝트 로컬 → PATH → 설치본, 17-m6-plan 메인 판정 M6-P8)
languages = ["rust"]
mason = "codelldb"
command = "codelldb"
args = ["--port", "{port}"]                 # `args` 의 자리는 `{port}` · `{host}`(늘 127.0.0.1) · `{socket}` 뿐 — tcp 어댑터는 `{port}` 가 있어야 한다
transport = "tcp"                           # stdio(기본) | tcp — stdio 를 먼저 쓰고, tcp 는 127.0.0.1 에만 묶는다. `start` 어댑터는 tcp 다
# transport = "socket"  args = ["--listen", "{socket}"]   # 유닉스 도메인 소켓(Windows 는 named pipe) — `{socket}` 에 Pitwall 이 0700 임시 디렉터리 안 경로(이름)를 채운다, 없으면 거절. `{port}` · `{host}` 는 tcp 만, `{socket}` 은 socket 만(연결은 pw-dap — 17-m6-plan M6-15 리뷰 판정)
# env = { … }  requires = { python = ">=3.9" }  project_local = "…"   # (선택) 언어 서버와 같다 — requires 는 어댑터를 「돌리는」 런타임(node: 위임의 런처가 그 node 를 쓴다)
launch = { type = "lldb", program = "{program}", args = "{args}", cwd = "{cwd}" }
attach = { type = "lldb", pid = "{pid}" }
# attach_connect = true                    # (선택, 기본 거짓) attach 구성이 `[debug] connect = { port }` 로 **디버그 대상이 이미 띄운 어댑터**(debugpy `--listen`)의 loopback 포트에 바로 붙을 수 있다 — 어댑터를 띄우지 않고, 붙은 상대가 이 사용자의 프로세스인지 보며, 그 어댑터의 `runInTerminal` 은 거절한다(17-m6-plan M6-19b). `attach` 틀이 있어야 한다

# 확장의 태스크 감지 규칙은 M8 이후다 — M6 의 내장 감지기(package.json · Makefile · justfile · compose · mise · gradle · maven)는 코어(`pw_run::detect`)에 있다(17-m6-plan 「3」)

[contributes.task_detectors.gradle]
files = ["build.gradle", "build.gradle.kts"]
plugin = "detect_gradle"                    # L2 WASM 함수 (선택)

[wasm]
module = "plugin.wasm"
capabilities = ["fs:read:project", "process:spawn:gradlew", "net:github.com"]
```

테마 · 외부 도구 · UI 번역 기여(키맵은 [10-ui.md §4.6](10-ui.md)):

```toml
[contributes.themes.dusk]                   # 표 이름 = 테마 id = 테마 파일의 `id` (§3)
file = "themes/dusk.json"

[contributes.external_tools.zed]            # 04 F8-1 · F8-2
label = "Zed"
command = ["zed", "{project_root}"]         # argv 배열, 셸 없이 실행. 변수: {project_root} {branch}
file_command = ["zed", "{project_root}", "{file}:{line}:{column}"]   # (선택) 파일까지 열 때. {file} {line} {column} 도 쓴다
platforms = ["macos", "linux"]              # (선택) macos | linux | windows, 없으면 모든 OS

[contributes.translations.ko]               # 표 이름 = BCP 47 언어 태그
dir = "i18n/ko"                             # 그 언어의 Fluent 리소스(.ftl) 폴더 (§4.1)

[contributes.runners.http]                  # 실행기(내장 확장만 — §1, 19-v1-plan V1-26)
language = "http"                           # 맡는 언어 id([contributes.languages.<id>] — 어느 확장의 것이든)
builtin = "http"                            # 앱에 링크된 실행기 이름(지금은 `http` — crates/pw-http)
```

### 레지스트리 (`crates/pw-ext`)

| 항목 | 규칙 |
|---|---|
| 필수 키 | `id`(`.` 로 나눈 소문자 · 숫자 · `-` 마디 둘 이상), `name`, `version`(semver), `engines.pitwall`(semver 범위). `authors` · `description` · `license` 는 선택 |
| 기여 이름 | `[contributes.<종류>.<이름>]` 의 이름은 소문자 · 숫자 · `-`(UI 번역만 언어 태그) |
| 모르는 것 | 모르는 기여 종류 · 모르는 키는 **경고하고 버린다** — 더 새 Pitwall 용 확장도 이 앱이 아는 기여는 쓴다. 앱이 꼭 알아야 하는 변화는 `engines.pitwall` 로 막는다. 아는 키의 형식이 틀리면 오류 |
| 외부 도구 명령 | `command` · `file_command` 는 **문자열 배열**이다. 문자열(셸 명령)이면 형식 오류다. 첫 요소는 실행 파일이라 변수를 쓸 수 없고 비면 오류다. 변수는 요소 안 어디에나 쓸 수 있고(`"{file}:{line}"`) 모르는 변수 · 짝 없는 중괄호는 오류, 중괄호를 글자로 쓰는 문법은 없다. `command` 에 파일 변수(`{file}` · `{line}` · `{column}`)를 쓰면, `file_command` 가 `{file}` 을 쓰지 않으면 오류다. 치환 · 실행 규칙은 04 F8 「기본 템플릿 예」(`crates/pw-ext/src/template.rs`). 사용자 덮어쓰기는 03 「`[open_with]`」, 목록 · 실행 RPC(`openWith.list` · `openWith.run`)는 `crates/pw-open-with` |
| 경로 | 매니페스트의 경로는 확장 폴더 기준 `/` 상대 경로. 절대 경로 · `..` · `\` · `:` 는 오류. 심볼릭 링크로 폴더 밖에 닿는 것도 오류. 가리키는 파일 · 폴더가 없으면 오류 |
| 오류 처리 | 진단에 파일 · 줄 · 열을 붙인다. 오류가 하나라도 있는 확장은 **통째로 등록하지 않는다**(경고만 있으면 등록). 진단은 로그와 `ext.list` 로 나간다 |
| 엔진 버전 | `engines.pitwall` 범위가 앱 버전을 포함하지 않으면 등록하지 않는다. 범위에 prerelease 비교자가 없으면 앱 버전의 prerelease(`1.0.0-preview.1`)는 떼고 `major.minor.patch` 로 본다 — semver 는 prerelease 판을 `"*"` 에도 맞추지 않는다. 범위가 prerelease 비교자(`>=1.0.0-preview.2` · `=1.0.0-preview.1`)를 쓰면 semver 그대로 본다. 내장 확장은 앱과 함께 빌드되므로 `"*"` |
| 겹침 | 내장 → 사용자 확장(폴더 이름순) 순서로 읽고, 확장 id · 테마 id · 키맵 id · 외부 도구 id · 언어 id · 언어 서버 id · 디버그 어댑터 id · 실행기 id · UI 번역 언어 태그(대소문자 무시, 한 매니페스트 안에서도)가 먼저 등록된 것과 겹치면 나중 것(그 확장 전체)을 거절한다. 사용자 확장이 내장 기본값을 말없이 가리지 못한다. UI 번역도 같은 언어 태그를 둘 받지 않는다 — i18n(M0-14)이 확장끼리 번역을 병합해야 하면 그때 이 규칙을 다시 정한다 |
| 내용 | 레지스트리는 기여의 메타데이터와 파일 위치만 검사 · 보관한다. 내용은 지금 소비자가 있는 것만 읽는다: 테마는 시작할 때 읽어 겉모양(`id` · `label` · 변형 하나 이상)을 보고(토큰 검사는 화면의 `parseTheme`), 키맵은 `keymap.get` 이 텍스트로 내준다(형식 검사는 키맵 엔진). UI 번역은 시작할 때 언어 폴더의 `.ftl` 을 읽어 Fluent 문법을 검사한다(규칙은 §4.1 「리소스」). 통째로 읽는 이 파일들과 `extension.toml` 자체는 **1 MiB 를 넘으면 오류**다. 언어의 문법은 둘 중 하나다: `builtin_grammar`(앱에 링크한 tree-sitter 문법의 이름 — `crates/pw-syntax/src/native.rs` 의 표, 내장 확장이 쓴다) 또는 `grammar`(WASM 파일 — 외부 확장, M8). `grammar` · `queries`(폴더)는 있는지만 보고, 구문 분석 서비스(`crates/pw-syntax`)가 그 언어의 문서를 처음 열 때 읽는다 — 강조 쿼리는 그 폴더의 `highlights.scm` 이다(쿼리 1 MiB 상한). WASM 은 `pw-syntax` 의 `wasm` 기능에서만 올리고(앱은 켜지 않는다) 파일 이름(확장자 뺀 것)이 tree-sitter 문법 이름이다(모듈이 `tree_sitter_<이름>` 을 내보낸다, 32 MiB 상한). 없는 내장 문법 이름은 그 언어를 처음 열 때 오류다. **내장이 아닌 확장의 `builtin_grammar` · `grammar` · `queries` 는 등록하지 않는다** — 그 언어 기여(Linguist 이름 · 확장자 · 주석 기호)는 받고 경고 진단을 남긴다(이유는 §4.2 「문법 WASM 의 신뢰 경계」). Linguist 이름이 같은 기여가 여럿이면 먼저 등록된 것을 쓴다. `[wasm]` 은 읽고 검사만 한다 |
| 언어 서버 | `[contributes.language_servers.<id>]`(§2 의 예가 키 전체다). `languages` · `command` 는 필수, `mason` 은 소문자 · 숫자 · `.` · `_` · `-`(소문자나 숫자로 시작, `..` 없음 — 설치본 폴더 이름이 된다), `command` 는 실행 파일 이름 하나(경로 구분자 · 공백 · 제어 문자 · `-` 로 시작은 오류 — 인자는 `args`), `root_markers` 는 파일 이름 글롭(경로면 오류), `requires` 의 런타임은 `node` · `python` · `java` 이고 값은 semver 범위, `resolve_hint` 는 `rustup` 만, `project_local` · `project_local_options` 의 경로는 프로젝트 안 상대 경로(`..` · 절대 경로 오류). `initialization_options` · `settings` 는 JSON 으로 바꾼다(NaN · 무한대는 오류, 날짜는 문자열). `features.disable` 의 모르는 기능 이름은 경고하고 버린다. `format_unreliable_while_progress` 는 문자열 배열(진행 제목 — 정확히 같은 글, 기본은 빈 목록 — 받은 편집을 진행 동안 늦게 반영해 옛 글로 포맷하는 서버만 적는다). `project_jdk_setting` 은 `.` 으로 나눈 설정 경로(빈 마디는 오류) — 서버 관리자가 그 디렉터리의 런타임 환경(정의 · 설정의 `env` 를 덮기 전)에서 `JAVA_HOME` · PATH 의 `java` 를 돌려 판을 읽고 `[{ name = "JavaSE-<판>", path, default = true }]` 를 합친 설정(`workspace/configuration` 의 답)과 `initializationOptions.settings` 의 그 경로에 같은 값으로 넣는다. 못 찾으면 빈 목록(서버를 돌리는 JDK 를 프로젝트 JDK 로 내세우지 않는다), 사람이 `[lsp.<id>] settings` 에 그 경로를 적었으면 그 값(jdtls 만 쓴다 — 15-m4-plan M4-18). `initialize_timeout` 은 정수 초 1 – 600(없으면 10) — 서버 관리자가 `initialize` 를 그만큼 기다리고 넘으면 서버를 트리째 끝내고 시작 실패로 둔다. 첫 답까지 JVM 기동을 기다리는 서버(jdtls · kotlin-lsp — 60)만 적는다 — 그동안 서버는 아무것도 보내지 않아 진행 알림으로 늘릴 수 없다(15-m4-plan §3 「jdtls 첫 기동의 `initialize`」 기록). 정수가 아니거나 범위 밖이면 정의 오류다. 사람 설정 키는 두지 않는다. `languages` 의 언어 id 가 모든 확장을 읽은 뒤에도 없으면 경고하고 그 언어만 뺀다. 한 언어에 서버가 여럿이면 등록 순서(내장 확장 폴더 이름순, 한 확장 안에서는 적힌 순서)가 기능을 맡는 순서다(15-m4-plan 결정 M4-D12). **내장이 아닌 확장의 `language_servers` 는 M8 전까지 등록하지 않는다** — 경고를 남기고 그 기여만 버린다(외부 확장이 아무 실행 파일을 이름으로 골라 띄우게 하지 않는다 — 문법 WASM 과 같은 꼴). 해석 · 설정은 `crates/pw-lsp-servers`(03 「`[lsp.<서버 id>]`」 — 설정 키 `enabled` · `path` · `args` · `env` · `settings` · `features.disable` · `install_prompt`(M4-17). 매니페스트 키와 달리 설정 키는 사람이 쓰므로, 키를 더하면 `crates/pw-lsp-servers/src/settings.rs` 의 파서에도 더한다 — 모르는 키는 경고로 버려져 조용히 안 먹는다) |
| 실행기 | `[contributes.runners.<id>]` — `language`(언어 id) · `builtin`(앱에 링크된 실행기 이름) 둘 다 필수. **내장이 아닌 확장의 `runners` 는 등록하지 않는다**(경고를 남기고 그 기여만 버린다 — 언어 서버와 같은 꼴, §1). 모든 확장을 읽은 뒤 `language` 가 없는 언어면 경고하고 그 실행기를 뺀다. 한 언어에 여럿이면 먼저 등록된 것. 모르는 `builtin` 이름은 레지스트리가 거절하지 않는다 — 그 실행기를 가진 코어가 자기 이름만 고르고(`pw_http::methods::RUNNER`) 다른 이름은 쓰지 않는다. 소비자는 `pw-http` 하나다: 에디터는 `http.runners`(실행기가 걸린 언어의 id · Linguist 이름)로 ▶ 을 그릴 문서를 고르고, `http.send` 는 문서 언어에 이 기여가 없으면 `INVALID_PARAMS`(`data.reason = "noRunner"`)로 보내지 않는다 |
| 내장 확장 | 저장소 `extensions/<폴더>/` 를 **빌드할 때 바이너리에 묶는다**(`crates/pw-ext/build.rs`). Tauri 리소스 폴더처럼 실행 중에 디스크에서 읽지 않는다 — 개발 실행 · 빌드본 · 시험에서 경로가 갈리지 않고, 설치본이 망가져도 기본 테마 · 키맵이 남고, Tauri 가 없는 relay 데몬도 같은 내장 확장을 쓴다. 묶지 않는 것: `.` 으로 시작하는 항목, `~` 로 끝나는 백업, `node_modules`, 심볼릭 링크. 이름이 UTF-8 이 아니면 빌드가 멈춘다. 내장 확장에는 문법 WASM 이 없다(내장 문법은 네이티브 — `mise run lint` 가 `extensions/` 아래의 `.wasm` 을 막는다) |
| 사용자 확장 | `$DATA/extensions/<폴더>/extension.toml`(03 §5-0). 앱 시작 때 한 번 읽는다. `extension.toml` 이 없는 폴더는 경고하고 건너뛴다. 설치 흐름(§6)은 아직 없다 |
| RPC | `ext.list`(확장 · 진단 — 기여 id 에 `languageServers` 포함), `lsp.servers.list { projectId, worktree? }`(언어 서버 정의 · 해석 결과 · 합친 설정 — `crates/pw-lsp-servers`), `theme.list`, `theme.get { id }`(테마 파일 내용), `keymap.list`, `keymap.get { id }`(키맵 파일 텍스트). UI 번역은 `crates/pw-i18n` 의 `i18n.get` 이 내준다(§4.1) |

## 3. 테마

| 항목 | 설계 |
|---|---|
| 구조 | **디자인 토큰** (`ui.background`, `editor.foreground`, `git.added`, `graph.lane.1` ...) → CSS 변수로 주입 |
| git · 그래프 · diff | M2-12 가 한 번에 만들고 나머지 화면은 읽기만 한다(`apps/desktop/src/theme/tokens.ts` 의 `GIT_STATUS_TOKENS` · `GRAPH_TOKENS` · `DIFF_TOKENS`). git 상태 `git.added` · `modified` · `deleted` · `renamed` · `untracked` · `ignored` · `conflicted`(트리 · 탭의 글자 색, 글자와 고르는 규칙은 10-ui.md 「마우스 · 트랙패드」 의 「Git」 절). 그래프 `graph.lane.1` ~ `graph.lane.8` 은 레인 색의 순환이고(레인 번호를 8로 나눈 나머지 — `graphLaneToken`, 레인 수의 상한은 M2-03 이 따로 둔다), `graph.node` 는 커밋 점의 테두리(점을 지나는 레인 선과 떼어 보인다). `graph.lane.folded` 는 레인 상한을 넘은 갈래가 함께 기다리는 「접힌 레인」(13-m2-plan 결정 M2-D2)의 색으로 순환에 들지 않는다 — 렌더러는 색 번호 4294967295 를 나머지를 내기 전에 따로 본다(M2-14 가 더했다, 기본 테마는 두 변형 모두 레인 8색과 다르고 `ui.panelBackground` 위에서 3.5:1 이상). diff 배경 `diff.line.added` · `deleted` · `changed`(줄 전체)와 `diff.char.added` · `deleted` · `changed`(그 줄 안에서 바뀐 글자). 기본 테마는 두 변형 모두 git 상태 7개와 레인 8개가 서로 다른 색이고, git 상태 7개는 글자가 놓이는 배경(트리의 `ui.panelBackground` · `ui.hoverBackground` · 선택 행 `ui.activeBackground`, 탭의 `tab.activeBackground` · `tab.inactiveBackground`) 위에서 본문 대비 4.5:1 이상이다 — `git.ignored` 는 같은 배경의 `ui.mutedForeground` 이상(`tokens.test.ts`) |
| DB 그리드 | M3-16 이 만들고 그리드를 쓰는 화면은 읽기만 한다(`apps/desktop/src/theme/tokens.ts` 의 `GRID_TOKENS`): `grid.background` · `grid.foreground` · `grid.null`(NULL 의 흐린 글자 · 행 번호 — NULL 은 기울임으로도 글자 「NULL」 과 갈린다) · `grid.headerBackground` · `grid.headerForeground` · `grid.headerType`(열 머리의 타입 이름) · `grid.headerHover` · `grid.border` · `grid.selection`(고른 셀 범위의 배경) · `grid.accent`(정렬 화살표 · 커서 · 고른 열 머리의 배경 — 그 위 글자는 `grid.background`). 글자 색은 놓이는 배경(보통 · 고른 셀 · 머리 hover · 고른 열 머리) 위에서 4.5:1 이상이어야 한다(`apps/desktop/src/theme/tokens.test.ts` 의 grid 대비 시험 — `grid.border` 는 글자를 그리지 않는 선이라 빠진다). 그리드는 canvas 라 CSS 변수가 아니라 Glide 의 테마 객체로 칠하고, 외관이 바뀌면 다시 칠한다(`apps/desktop/src/db/grid/grid-theme.ts`) |
| 에디터 팝업 | M4-07 이 만들고 팝업 · 목록을 그리는 기능(M4-06 · 08 · 11 · 12)은 읽기만 한다(`apps/desktop/src/theme/tokens.ts` 의 `POPUP_TOKENS`): `popup.background` · `popup.foreground` · `popup.mutedForeground`(보조 글자) · `popup.border` · `popup.codeBackground`(팝업 안 코드 블록) · `popup.selectionBackground`(목록의 고른 행 — 자동완성). 글자는 팝업 · 코드 블록 배경 위에서, `popup.foreground` 는 고른 행 위에서도 4.5:1 이상이어야 한다(`apps/desktop/src/theme/tokens.test.ts` 의 팝업 대비 시험). 팝업 바탕은 `apps/desktop/src/lsp/popup.ts` |
| 진단 | M4-06 이 만들고 에디터의 밑줄 · 거터 표지, 문제 툴 윈도우 · 상태바의 표지가 읽는다(`apps/desktop/src/theme/tokens.ts` 의 `DIAGNOSTIC_TOKENS`): `diagnostic.error` · `diagnostic.warning` · `diagnostic.info` · `diagnostic.hint`. 글자가 아닌 그래픽이라 `editor.background` · `ui.panelBackground` · `ui.statusBarBackground` · `popup.background` 와 그 위의 고른 · 마우스 올린 행(`ui.activeBackground` · `ui.hoverBackground`)에서 3:1 이상이어야 한다(`apps/desktop/src/theme/tokens.test.ts` 의 진단 대비 시험). 색만으로 가르지 않는다 — 밑줄 모양 · 표지 모양이 심각도마다 다르다 |
| 구문 색상 | tree-sitter 캡처 이름 기준 (`keyword`, `function.method`, `string.special` ...). 구문 분석 서비스가 쿼리의 캡처 이름을 정해진 구문 토큰 목록(`SyntaxToken` — `crates/pw-syntax/src/token.rs`, RPC 생성물의 같은 이름 타입)으로 바꿔 내보내고, 테마 토큰 이름은 `syntax.` + 구문 토큰(`syntax.function.method`)이다. 바꾸는 규칙: `_` 로 시작하는 캡처 · `spell` · `injection.*` · `local.*` 은 버리고, `none` 은 토큰 없이 그 노드를 차지하며, 나머지는 마디를 뒤에서부터 줄여 가며(`function.method.call` → `function.method`) 토큰 이름이나 옛 이름 별칭(`@conditional` → `keyword`, `@text.title` → `markup.heading` 등, 같은 파일의 `ALIASES`)에 처음 맞는 것을 고르고, 맞는 것이 없으면 버린다. 같은 노드를 여러 패턴이 잡으면 쿼리의 뒤 패턴이, 겹치는 노드는 안쪽이 이긴다(tree-sitter 강조기와 같다). 구문 토큰은 모두 앱이 아는 토큰(`TOKENS`)이라 테마 변형은 `syntax.*` 를 전부 정의해야 한다. 에디터는 토큰마다 클래스 `pw-syntax-<토큰>`(`.` → `-`)을 달고 그 색을 CSS 변수로 읽는다(`apps/desktop/src/editor/extensions/highlight.ts`, M1-17). 기본 테마는 두 변형 모두 키워드 · 문자열 · 주석이 서로 다른 색이다(`crates/pw-syntax/tests/highlights.rs` 가 내장 언어마다 확인한다) |
| 형식 | `themes/*.json` — 한 파일에 light/dark 변형 포함 가능. 모양은 `{ id, label, variants: { light: {토큰: 값}, dark: {…} } }`. 토큰 이름은 `.` 로 나눈 영숫자 마디, CSS 변수는 `--pw-` + `.`→`-`(대소문자 유지). 변형은 하나 이상 있어야 하고, 있는 변형은 앱이 아는 토큰을 전부 정의해야 하며 모르는 토큰은 버린다. `ui.windowBorder`(창 사이의 선) · `ui.innerBorder`(창 안의 선)는 없어도 된다 — 그 테마의 `ui.border` · `ui.mutedForeground` 를 섞어 만든다(`tokens.ts` 의 `DERIVED`). 앱이 아는 토큰의 정본은 `TOKENS` 목록(`apps/desktop/src/theme/tokens.ts`). **한쪽 변형만 있는 테마는 어느 외관(시스템 · 라이트 · 다크)을 골라도 그 변형을 칠하고**, 네이티브 창(신호등 · 스크롤바 · 메뉴)도 그 외관으로 고정한다. 고른 외관은 저장된 채 남아 두 변형이 있는 테마로 바꾸면 다시 쓰인다(`resolveAppearance`). 기본 테마로 떨어뜨리지 않는 것은 사용자가 고른 테마가 OS 외관이 바뀔 때 사라지지 않게 하려는 것이다 |
| 기본 테마 | 내장 확장 `extensions/theme-default`(§2 「레지스트리」). 화면은 첫 그림을 번들에 묶은 같은 파일로 칠하고, 확장 레지스트리에서 `theme.get` 으로 받은 테마로 바꾼다(기본 키맵도 같은 방식 — 번들 파일로 첫 입력을 받고 `keymap.get` 응답으로 바꾼다, `apps/desktop/src/keymap/default-keymap.ts`) — RPC 왕복을 기다려 칠하면 첫 그림이 토큰 없이 나가 깜빡인다. 받지 못하면 번들 것을 쓰고 경고를 남긴다. 번들보다 먼저 도는 `theme-boot.js` 는 저장된 선택으로 `color-scheme` 만 정한다. 테마를 고르는 설정이 생기면 boot 도 고른 테마에 있는 변형을 알아야 한다(한쪽 변형 테마에서 반대 외관이 한 번 비친다) |
| 가져오기 | **VS Code 테마 import** (TextMate scope → tree-sitter capture 매핑 테이블), JetBrains `.icls`는 P2 |
| 기타 | OS 다크모드 자동 전환, 아이콘 팩(파일 아이콘), 폰트/밀도(compact/comfortable), 고대비 |
| 일관성 | 커밋 그래프 · DB 그리드 · 터미널(ANSI 16색)까지 같은 토큰을 사용 — canvas 렌더러도 토큰을 구독. 터미널은 `terminal.background` · `terminal.foreground` · `terminal.cursor` · `terminal.selectionBackground` · `terminal.ansi.<색>`(`black` · `red` · `green` · `yellow` · `blue` · `magenta` · `cyan` · `white` 와 각각의 `bright…`, 16개)이고, CSS 변수가 아니라 xterm.js 의 테마 객체로 칠하며 외관이 바뀌면 열린 터미널도 다시 칠한다(`apps/desktop/src/terminal/terminal-theme.ts`, M1-15) |

## 4. 언어

### 4.1 UI 언어 (i18n)
- 메시지 형식: **Fluent**(`.ftl`) — 복수형/성별/어순 대응이 ICU보다 단순, Rust(`fluent-rs`)와 TS(`@fluent/bundle`) 양쪽에 구현 존재
- 코어(알림, 에러, MCP 메시지)와 UI가 같은 번역 리소스를 공유
- 기본 내장: 한국어, 영어. 그 외 언어는 L1 "언어 팩" 확장으로
- 날짜/숫자 포맷은 `Intl`, 단축키 표기는 OS별(⌘ vs Ctrl). 포맷의 로캘은 고른 UI 언어(웹뷰는 `useI18n().locales[0]`)다 — 시스템 로캘(`undefined` · 인자 없음)을 넘기지 않는다. 넘기면 영어 UI 에 시스템의 한국어 「오전 07:20」 이 섞인다(M5-13b). `apps/desktop/src/i18n/locale-format.test.ts` 가 로캘 없이 포맷하는 호출을 찾는다 — 변수로 넘긴 로캘이 `undefined` 인 것과 정렬(`Intl.Collator` · `localeCompare`)은 보지 않는다
- 커밋 메시지 · 로그 등 사용자 콘텐츠는 번역 대상 아님

구현(`crates/pw-i18n`, 웹뷰 `apps/desktop/src/i18n`):

| 항목 | 규칙 |
|---|---|
| 리소스 | 언어 하나 = `[contributes.translations.<언어 태그>]` 의 `dir` 바로 아래 `.ftl` 파일들(이름순, 하위 폴더 · 다른 확장자는 읽지 않는다). 기본 ko · en 은 내장 확장 `extensions/i18n-default`(메뉴 `menu.ftl`, 공용 `app.ftl`, 새 탭 화면 `welcome.ftl`, 프로젝트 탭 `project.ftl`). 레지스트리가 등록할 때 읽어 검사한다 — 파일마다 1 MiB · UTF-8, Fluent 문법 오류는 그 `.ftl` 의 줄 · 열로, 한 언어 안에서 같은 메시지 id 를 두 파일이 정의하면 오류, `.ftl` 이 없는 폴더도 오류다. 오류가 있는 확장은 통째로 빠지고(§2 「오류 처리」) 앱은 나머지 언어로 뜬다. 같은 언어 태그는 먼저 등록된 것이 이긴다(§2 「겹침」) — 언어 팩이 내장 언어의 일부만 고치는 병합은 아직 없다 |
| 언어 설정 | 전역 `settings.toml` 의 `[ui] language`. `"system"`(내장 기본값) 또는 BCP 47 태그. 문자열이 아니거나 태그 모양이 아니면 경고를 남기고 `"system"` 으로 본다 |
| 언어 고르기 | 요청 목록 = 설정한 태그(있으면) → OS 선호 언어들(`sys-locale`). 앞에서부터 처음 맞는 등록 언어를 고른다. 요청 하나는 ① 대소문자 무시 같은 태그 ② 끝 마디를 하나씩 뗀 태그(`zh-Hant-TW` → `zh-Hant` → `zh`) ③ 주 언어가 같은 첫 등록 언어 순서로 맞춘다. 맞는 것이 없으면 `en`. 설정한 언어가 설치돼 있지 않으면 OS 언어로 간다. 고르기는 Rust 한 곳에서만 한다 — 웹뷰는 결과를 받는다 |
| 폴백 | 쓰는 순서 = [고른 언어, `en`]. 고른 언어에 없는 메시지는 `en` 에서, 어디에도 없으면 메시지 id 를 그대로 보인다. `en` 에는 모든 메시지가 있어야 한다. 내장 ko · en 의 메시지 집합이 같은지, 화면 코드 · 네이티브 메뉴가 쓰는 id 가 두 언어에 모두 있는지는 `apps/desktop/src/i18n/resources.test.ts` 가 본다 |
| 양방향 격리 | Fluent 의 FSI · PDI 격리 문자를 넣지 않는다(Rust · TS 둘 다). 오른쪽에서 왼쪽으로 쓰는 언어가 들어오면 다시 정한다 |
| Rust | 네이티브 메뉴 · OS 창 제목 등 Rust 가 그리는 문자열은 `I18n::localizer()` 로 만든다. 메뉴는 언어가 바뀌면 항목의 글자만 바꾼다(다시 만들지 않으므로 동기화한 단축키가 남는다). 열린 설정 창의 OS 제목도 그때 바꾸고, 새로 열 때는 그 언어로 단다(웹뷰 제목 줄과 같은 `window-title-settings` 메시지). 탭이 든 창의 OS 제목은 보이는 탭의 이름(프로젝트 이름, 새 탭 화면이면 `Pitwall`), 단일 파일 창은 그 파일의 이름이라 번역하지 않는다(10-ui.md 「2.4 S4. 프로젝트 창 (메인)」 의 「구역별 구성」 표, 타이틀바 행). macOS 가 메뉴에 스스로 넣는 항목(받아쓰기 · 창 배치)과 OS 대화상자는 AppKit 이 `Info.plist` 의 `CFBundleLocalizations` 에서 고른다 — 언어 설정이 `system` 이 아니면 앱을 만들기 전에 이 프로세스의 언어를 덮어(`i18n::localize_appkit`) 앱의 언어를 따르게 한다. 켜 둔 채 바꾼 언어는 다시 켠 뒤에 따른다 |
| 웹뷰 | `i18n.get` 이 고른 언어 순서 · 그 리소스(파일 내용 그대로) · 등록된 언어 목록(그 언어의 `language-name` 메시지로 쓴 이름)을 준다. 응답 전의 첫 그림은 번들에 묶은 내장 `.ftl`(같은 파일)로 그린다 — 마지막으로 받은 언어 순서(localStorage), 없으면 브라우저 언어, 없으면 `en`. 받지 못하면 번들 것을 쓰고 경고를 남긴다(테마 · 키맵과 같은 방식, §3 「기본 테마」) |
| 언어 전환 | 설정 파일이 다시 읽혀 `config.changed`(Host 범위)가 나가면 웹뷰는 `i18n.get` 을 다시 부르고 메뉴는 글자를 바꾼다 — 재시작 없이, 손으로 고쳤든 UI 로 바꿨든 같은 길이다. UI: 설정 창 「외관 > 언어」 선택(설정이 `"system"` 이 아니면 실제로 쓰는 언어를 보인다 — `ko-KR` 처럼 등록 태그와 다르게 적은 값도 「한국어」로. 설정 값은 고쳐 쓰지 않는다), 액션 찾기의 「언어: 시스템 / <언어 이름>」 액션 |
| 설정 쓰기 | `i18n.setLanguage { language }`(tier write, UI 전용 — MCP 툴로 노출하지 않는다): `"system"` 이나 등록된 언어만 받는다. `settings.toml` 의 `ui.language` 한 키만 고쳐 쓰고(주석 · 서식 · 다른 키 유지, 파일이 없으면 `schema = 1` 로 만든다) 설정을 바로 다시 읽는다. 파일을 읽을 수 없거나 TOML 이 깨졌거나 `ui` 가 표가 아니거나, 설정 계층이 손대지 않는 파일(`schema` 가 앱보다 새 버전이거나 정수가 아님)이면 쓰지 않고 오류다. `schema` 가 없는 옛 파일은 고쳐 쓴다(다시 읽을 때 마이그레이션된다). 심링크는 대상 파일을 고치고, 대상이 없는 링크는 오류다. 다른 프로세스가 같은 파일을 쓰는 경합은 쓰기 직전에 다시 읽어 달라졌으면 그 내용 위에 다시 만든다(3번까지, 넘으면 쓰지 않고 오류) — 그 뒤 rename 까지의 짧은 틈은 막지 못하고 파일 잠금은 두지 않는다 |
| 번역하지 않는 것 | 앱 이름(`Pitwall`, 새 탭 화면이 보일 때의 창 제목), 단축키 표기, 로그 메시지, MCP 메시지(M0-17). 아직 옮기지 않은 것: Shell 명령 설치의 관리자 암호 창 안내문(AppleScript 문자열), Host 가 작업(`Task`)을 띄울 때 붙이는 이름(상태바 · 실패 알림에 그대로 보인다) |

### 4.2 코드 언어 지원
언어 하나 = 아래 조각들의 묶음(L1, 필요 시 L2 보조):

| 조각 | 역할 | 없을 때 |
|---|---|---|
| tree-sitter 문법(내장은 앱에 링크, 외부는 WASM) + queries | 하이라이트, 아웃라인, 심볼 인덱스, 폴딩 | 플레인 텍스트 |
| LSP 서버 정의 | 진단, 이동, 참조, 자동완성 | tree-sitter 심볼 인덱스로 폴백 |
| DAP 어댑터 정의 | 디버깅 | 실행만 가능 |
| 태스크 감지 규칙 | 실행 태스크 자동 등록 | 수동 실행 구성 |
| 언어 주입 규칙 | 코드 안 SQL/정규식/HTML 하이라이트 | 없음 |

- 기본 언어도 모두 이 구조의 "내장 확장"으로 제공 → 언어 추가 시 코어 수정 불필요
- 내장 언어(결정 M1-D3 의 19개와 `.http` 의 HTTP — 19-v1-plan V1-25)는 `extensions/lang-<문법>/` 이다. 문법은 앱에 네이티브로 링크한다(결정 M1-D2 의 되돌림 — 12-m1-plan.md §4): 문법 크레이트(crates.io, Kotlin 은 고정 커밋의 git 의존성)와 저장소에 넣은 C 소스(Dockerfile · HTTP, `crates/pw-syntax/grammars/`)다. 강조 쿼리는 원본 저장소의 고정 커밋에서 이어 붙인 생성물이라 저장소에 커밋하고, 출처표 `scripts/grammars.toml`(저장소 · 태그 · 커밋 · 크레이트 판본 · 라이선스 · 해시)을 고쳐 `mise run grammars` 로 다시 만든다 — `mise run lint` 가 커밋된 파일과 출처표의 해시, 크레이트 판본과 `Cargo.lock` 을 견준다(CONTRIBUTING.md 「tree-sitter 문법」). JSON 확장은 같은 문법으로 Linguist 「JSON with Comments」 도 기여한다
- **HTTP(`.http`, D88 — 19-v1-plan V1-25)**: 내장 확장 `extensions/lang-http`, 문법은 rest-nvim/tree-sitter-http(MIT)의 C 소스, 강조 전용(Relay 에 들지 않는다 — `pw-syntax` 의 `highlight-grammars`). 판별은 Linguist 의 「HTTP」(`.http`)다. **`.rest` 는 Linguist 에서 reStructuredText** 이고 확장이 기여한 확장자는 Linguist 가 판정하지 못한 파일에만 쓰이므로(§4.3 판별 순서 5) HTTP 로 판별되지 않는다 — 사람이 설정 `[languages.mapping] "*.rest" = "HTTP"` 로 바꾼다. 원본 강조 쿼리는 본문을 언어 주입으로 칠하는데 주입이 없으므로, 머리 값 · 본문 · 변수 참조를 칠하는 보충 쿼리(`scripts/queries/http/highlights.scm`)를 원본 뒤에 잇는다 — 본문은 한 토큰(`markup.raw`)이다
- 구문 분석은 Host 의 `pw-syntax` 가 한다: 문서 세션 RPC(`syntax.open` · `syntax.edit` · `syntax.highlights` · `syntax.close`, 위치는 UTF-16)로 텍스트와 편집을 받아 증분 파싱하고, 요청한 범위의 구문 토큰 구간만 돌려준다. 언어 주입(`injections.scm`)은 아직 없다 — 주입될 자리(HTML 의 `<script>`, Markdown 의 코드 블록 · 인라인)는 바깥 문법의 강조만 받는다
- 한 문서가 서비스를 붙잡지 않게 하는 상한(`crates/pw-syntax/src/service.rs` 머리 주석이 정본):
  - **크기:** 결정 M1-D9 의 「편집 + 강조」 범위(5 MiB 이하, 1만 자 넘는 줄 없음)를 서버가 지킨다. 넘는 문서는 열지 않고, 편집으로 넘어가면 그 문서의 강조를 끈다. 끈 까닭은 결과의 `off`(`tooLarge` · `longLine` · `timedOut` · `failed`)로 알리고, 끈 문서는 다시 열기 전까지 강조하지 않는다
  - **시간:** 파싱과 강조 쿼리가 요청 하나에 1초 + 텍스트 1 MiB 마다 1초를 나눠 쓴다. 넘으면 그 문서의 강조를 끈다(`timedOut`). 강조 쿼리는 진행 확인이 드물 수 있어(오류 회복이 만든 큰 ERROR 노드에서 확인 사이가 몇 초) 제 스레드에서 돌리고 요청은 시한에 돌려준다 — 남은 쿼리는 다음 확인에서 그만둔다. 새 편집이 오거나 문서가 닫히면 하던 파싱을 그만둔다 — 그 요청은 파싱하던 버전 · 빈 구간으로 끝나고 웹뷰는 버전이 달라 버린다
  - **잠금:** 문법마다 파서 · 잠금(WASM 문법은 wasmtime 저장소도)을 따로 둔다. 다른 언어의 문서는 기다리지 않고, 같은 문법의 문서는 위 시간 상한까지 기다릴 수 있다
  - **메모리:** 문법은 그 언어의 문서를 처음 열 때 올리고(파서 · 강조 쿼리 — release 로 0.1~22 ms), 그 문법을 쓰는 마지막 문서가 사라진 뒤 5분이 지나면 내린다. 네이티브 문법의 파싱 표는 바이너리에 있어 흔한 5개 언어(Rust · TypeScript · JSON · Markdown · TOML)를 열어도 +9.5 MB 다(WASM 문법은 +63.5 MB — 결정 M1-D2). WASM 문법은 저장소째 내리고 올린 문법이 없으면 엔진도 버린다

#### 문법 WASM 의 신뢰 경계

- 지금 앱은 문법 WASM 을 올리지 않는다 — 내장 문법은 네이티브이고, WASM 경로는 `pw-syntax` 의 `wasm` 기능(시험만 켠다)에 남겨 둔 외부 확장(M8)용이다. 아래는 그 경로를 켤 때의 경계다
- **문법 WASM 의 실행 시간에는 상한이 없다.** 파싱의 진행 콜백은 WASM 호출(렉서 · 외부 스캐너) 안쪽을 끊지 못한다. wasmtime 의 epoch · fuel 은 tree-sitter(0.27)가 막는다 — `ts_wasm_store_new` 가 wasmtime `Store` 를 안에서 만들고 곧바로 stdlib 초기화 WASM 을 부르는데, 새 `Store` 의 epoch 시한 · fuel 은 0 이라 엔진에 켜는 순간 저장소 생성이 trap 으로 실패하고, `Store` 를 밖으로 내주는 API 도 없다. 무한 루프 문법 하나가 그 문법의 파서 잠금을 영영 쥐고 CPU 코어 하나를 계속 먹는다
- 그래서 **문법은 내장 확장의 것만 받는다**(§2 「레지스트리」 「내용」 행). 내장 문법 20개는 앱에 링크한 네이티브 문법이고 출처 · 커밋 · 판본이 고정돼 있다(`scripts/grammars.toml`). 외부 확장이 문법을 기여하기 전(설치 흐름 §6 · M8)에 upstream API 나 tree-sitter 패치로 저장소에 epoch 시한을 걸 수 있게 해 이 제한을 푼다
- 그 밖의 경계: 문법 WASM 의 import 는 tree-sitter 가 주는 `env.*`(메모리 · 문자열 함수 · 렉서 콜백)뿐이라 파일 · 네트워크 · WASI 가 없다. WASM trap 은 그 파싱의 실패(`failed`)로 끝나고 프로세스를 죽이지 않는다. 저장소 하나의 선형 메모리 상한은 128 MiB 다(tree-sitter `wasm_store.c`) — 문법마다 저장소가 따로라 한 문법이 다른 문법의 메모리를 건드리지 못한다

### 4.3 언어 판별 — GitHub Linguist 데이터 (D28)

파일 → 언어 판별은 직접 표를 만들지 않고 **GitHub Linguist**(MIT)의 데이터를 사용한다.

| Linguist 데이터 | Pitwall 용도 |
|---|---|
| `languages.yml` (확장자 · 파일명 · 인터프리터(shebang) · 별칭 · 색상 · 유형) | 파일 언어 판별, 언어 배지 색, 파일 아이콘 매핑 키 |
| `heuristics.yml` (`.h`, `.m`, `.pl` 등 모호한 확장자 판별 규칙) | 모호한 확장자를 내용 일부로 판별 |
| `vendor.yml` · `documentation.yml` | 벤더 · 문서 파일 판별 → 파일 트리 흐림 표시, 검색에서 제외 옵션 |
| 생성 파일 규칙 (`generated` 판별) | diff에서 생성 파일 접기 (lockfile, 빌드 산출물 등) |

**판별 순서**
1. 사용자/프로젝트 설정의 명시적 매핑 (`[languages.mapping] "*.conf" = "nginx"`). 글롭은 `.gitattributes` 패턴과 같은 문법으로 프로젝트 루트 기준 경로에 맞춘다. 여럿이 맞으면 프로젝트 설정이 전역을 이기고, 같은 설정 안에서는 긴 패턴이 이긴다(설정 값은 키 순서를 지키지 않는다). 값은 Linguist 이름 · 별칭이나 확장이 기여한 `linguist` 이름
2. `.gitattributes`의 `linguist-language` · `linguist-vendored` · `linguist-generated` · `linguist-documentation` (GitHub와 같은 결과). 읽는 것은 저장소 꼭대기부터 그 파일 폴더까지의 `.gitattributes` 와 `$GIT_DIR/info/attributes` 뿐이다 — 사람의 전역 파일(`core.attributesFile`)은 GitHub 서버에 없으므로 읽지 않는다
3. ~ 4. Linguist 의 판별 단계를 순서까지 그대로: 에디터 모드라인(vim / emacs) → 파일명 → shebang → 확장자(`generic.yml` 의 흔한 확장자 `.1`~`.9` · `.app` 등은 건너뜀) → XML 머리 → manpage → heuristics. 각 단계는 앞 단계 후보와 교집합을 내고, 후보가 하나면 멈춘다(`lib/linguist.rb` 의 `STRATEGIES` — 그래서 `foo.rb` 에 `#!/bin/bash` 는 Shell 이다). Linguist 의 마지막 단계인 베이즈 분류기는 옮기지 않는다. 후보가 여럿 남으면 그 확장자를 대표 확장자(첫 확장자)로 적은 언어 · `popular.yml` 의 언어 순으로 고른다(내용 없는 `.rs` 가 RenderScript 가 아니라 Rust)
5. 확장(L1)이 추가한 확장자 매핑 — Linguist 단계가 판정하지 못했을 때만
6. 판별 실패 → 플레인 텍스트

**사람이 고르기**(F4-12, [12-m1-plan.md](12-m1-plan.md) M1-18): 상태바의 언어 항목을 누르면 언어 고르기 팝업이 뜬다. 목록은 RPC `lang.list`(Linguist 언어 전부 + Linguist 에 없는 확장 기여 언어, 언어마다 `popular` · 확장의 `line_comment`)이고, 맨 위의 「자동 판별로 되돌리기」 가 사람이 고른 값을 지운다. 고른 값은 **문서 단위**다 — 그 파일을 보이는 모든 탭에 같고, 마지막 탭을 닫아 문서가 사라지면 잊는다(다시 열면 판별값). 디스크 · 설정에 남기지 않는다(파일마다 남기려면 1번의 설정 매핑을 쓴다). 플레인 텍스트는 Linguist 의 `Text` 다

**운영**
- 빌드 시 Linguist YAML(`languages.yml` · `heuristics.yml` · `vendor.yml` · `documentation.yml` · `generic.yml` · `popular.yml`)을 정적 테이블로 변환해 코어(`pw-lang`)에 내장. 업데이트는 스크립트로 갱신(Linguist 버전 고정 — 버전 · 순서는 CONTRIBUTING.md 「Linguist 데이터」)
- 일치율: Linguist `samples/` 전체로 재고 하한은 95% 다(분류기를 옮기지 않으므로 100% 가 아니다). samples 는 저장소에 넣지 않고 시험이 고정 커밋에서 받는다(기본 시험에서 빠지고 CI 의 별도 잡이 돈다)
- 언어 ID는 Linguist 이름 기준 → 언어 확장은 `linguist = "<이름>"`으로 연결 (tree-sitter 문법 · LSP · DAP)
- heuristics의 정규식은 Rust `regex`로 컴파일 (Ruby 전용 문법은 변환 스크립트에서 처리, 실패 항목은 건너뜀 + 로그)
- 생성 파일 규칙은 YAML 이 아니라 Linguist 의 Ruby 코드(`lib/linguist/generated.rb`)라 테이블로 변환할 수 없다 — 경로 · 첫 줄 규칙(lockfile · minified · 「Code generated … DO NOT EDIT」 · 흔한 빌드 산출물 폴더 등)의 일부를 `pw-lang` 에 손으로 옮기고, 옮긴 목록을 거기 적는다([12-m1-plan.md](12-m1-plan.md) M1-D20)
- `THIRD_PARTY_NOTICES.md`에 Linguist MIT 고지

### 4.4 LSP · DAP · 포매터 설치 — Mason registry (D29)

언어 서버 · 디버거 · 포매터의 "어디서 받아 어떻게 설치하나" 정보는 **Mason registry**(Neovim mason.nvim의 패키지 정의 저장소)를 사용한다. Pitwall은 registry를 **데이터로만** 읽고, 설치는 자체 설치기가 한다 (mason.nvim 코드는 사용하지 않음).

| 항목 | 설계 |
|---|---|
| 데이터 | 패키지별 `package.yaml`: 이름 · 설명 · **라이선스(SPDX)** · 언어 · 분류(LSP/DAP/Formatter/Linter) · `source.id`(purl + 버전) · 플랫폼별 자산 · `bin` · `share` |
| 가져오기 | registry 릴리스 산출물(`registry.json.zip` — 안에 `registry.json` 하나 — 과 `checksums.txt`)을 HTTPS 로 받아 해시를 확인한 뒤 `$CACHE/registry/<판>/` 에 푼다. 받은 것은 미신뢰다 — 크기 · 패키지 수 상한, zip 의 폴더 밖 이름 · 링크 · 풀린 크기 상한, 모르는 키가 있는 패키지는 「지원하지 않음(까닭)」 으로 두고 나머지는 읽는다. 받기 · 확인이 실패하면(오프라인 포함) 캐시에 넣지 않는다 — 고정 모드는 앱에 든 내장 스냅숏(고정 판)으로만, 「최신」 모드만 마지막 캐시로 물러난다. 고정 판의 캐시는 고정 해시와 같아야 쓴다(15-m4-plan.md M4-03) |
| 고정 | Pitwall 판마다 registry 판 하나를 고정한다 — `crates/pw-tools/registry.toml` 에 판 · 주소 · 산출물 해시와 **기본 번들 패키지의 (판, 대상, 파일)별 SHA-256**(결정 M4-D16 · D17). 판은 `node scripts/tools-registry-bump.mjs bump` 로 올린다. 설정 `settings.toml` 의 `[tools] registry = "pinned"`(기본) · `"latest"`(하루 한 번 최신 태그를 보고 그 판의 `checksums.txt` 로 확인). **예외 — kotlin-lsp**(결정 D86): 아래 「Kotlin 예외」 행 |
| 내장 스냅숏 | 기본 번들 패키지의 정의를 고정 판에서 뽑아 바이너리에 묶는다(`crates/pw-tools/snapshot/bundled.json`) — 첫 실행 · 오프라인에서도 「어디서 무엇을 받는지」 안다. 캐시가 없으면 이것만으로 답한다 |
| Kotlin 예외 (D86) | kotlin-lsp 는 기본 번들(내장 정의 · 스냅숏 · CI live 시험)이지만 **판 · 해시를 고정하지 않는다**(`registry.toml` 의 `unpinned`). 까닭: kotlin-server 는 EAP 빌드라 빌드 날짜 + 30일에 시작하자마자 종료 코드 7 로 끝난다 — 고정 판은 한 달마다 썩는다. 판은 모드와 무관하게 **최신 registry**(하루 한 번, `checksums.txt` 로 확인 — 「latest」 모드와 같은 받기 · 캐시)의 정의를 따르고, 최신을 못 받았으면 마지막으로 받은 최신 판의 캐시를 쓰며, 그것도 없으면 설치 · 업데이트하지 않는다(고정 판 · 내장 스냅숏의 정의는 만료본일 수 있다 — 보이기만 그 정의로). 받은 판이 설치본보다 옛것이면 업데이트가 아니다(내려가지 않는다). 정의의 받을 주소와 받기(파일 · `.sha256`)의 리다이렉트 마다의 주소는 허용 호스트(`unpinned.rs` 의 `ALLOWED` — download.jetbrains.com · download-cdn.jetbrains.com)여야 한다 — 밖으로 리다이렉트되면 그 주소에 보내지 않고 설치하지 않는다(M7-34). 최신 registry 는 Kotlin 설치본이 있을 때(`tools.updates`) · Kotlin 을 설치 · 업데이트 · 조회할 때만 받는다. 무결성은 **배포처 체크섬** — 파일 옆 `<주소>.sha256`(download.jetbrains.com, HTTPS · 리다이렉트 규칙 그대로)의 SHA-256 과 받은 파일을 대조하고, 못 얻으면(오프라인 · 404 · 꼴이 틀림) 설치하지 않는다(「체크섬 없음」 설치 없음). 같은 서버의 값이라 그 서버의 침해는 막지 못한다 — 전송 · 미러 · CDN 변조만 막는다. 그래서 체크섬 상태 `vendor`(「배포처 체크섬(같은 서버)」)로 고정 해시와 다르게 보인다. 대조값을 얻는 곳은 `crates/pw-tools/src/unpinned.rs` 한 함수다(더 강한 출처로 바꿀 자리). 서버가 정의의 만료 표지(`expiry` — 종료 코드 + stderr 글)로 끝나면 인스턴스는 `expired` 로 멈추고(다시 띄우지 않는다) 「만료됐다 — 업데이트」 를 보인다 |
| 덮어쓰기 | registry 정의가 그대로 쓸 수 없는 패키지는 `crates/pw-tools/overrides/<패키지>.toml` 이 받을 판 · 주소 · `bin` 을 덮어 고정하고, 실행 파일 별칭(`[bin_alias]`)을 둔다(jdtls — 결정 M4-D4, kotlin-lsp 의 `kotlin-lsp` → `intellij-server`) |
| 읽는 범위(M4) | purl `github` · `generic` · `npm` · `pypi`, `bin` 위임 `npm:` · `pypi:` · `python:` 과 설치 폴더 안 경로, 표현식 `{{version}}` · `{{source.asset.*}}` · `{{source.download.*}}` · 필터 `strip_prefix`. 그 밖(`cargo` · `golang` purl, `java-jar:` · `golang:` 등 위임, 모르는 필터 · 함수)은 그 패키지(대상별 항목이면 그 대상)를 「지원하지 않음」 으로 — 추측해 채우지 않는다. M6 은 기본 번들 디버거가 쓰는 것을 더했다(06-roadmap.md 결정 D65 — 17-m6-plan M6-16): `openvsx` purl(`source.download.file` 의 `.vsix` 를 `https://open-vsx.org/api/<네임스페이스>/<이름>/<판>/file/<파일>` 에서 받아 zip 으로 푼다), 표현식 `{{source.bin}}`, 위임 `exec:`(설치 폴더 안 경로 — 실행 비트를 준다), `node:`(설치 폴더 안 스크립트 — PATH 의 node 로 돌리는 런처, 런타임 환경에 node 가 없으면 받기 전에 「node 필요」), `pyvenv:`(pypi 패키지만 — 그 venv 의 python 으로 `-I -m <모듈>` 하는 런처). 위임의 경로가 설치 폴더 밖(`..` · 절대 경로)이면 정의가 틀린 것이다. `share` 는 설치 기록에 남고 해석이 찾는다(java-debug-adapter 의 jar) npm · PyPI 이름은 각 레지스트리의 이름 문법으로 보고 `-` 로 시작하는 이름 · 판은 거절한다(설치기 인자로 넘어간다) |
| 설치 위치 | `$DATA/tools/<패키지>/<버전>/`, 설치 기록 `$DATA/tools/<패키지>/install.json`(지금 판 · 이전 판 · 판마다 출처 · 받은 파일 해시 · 체크섬 유무 · 라이선스 · 크기 · 때), 실행 파일 링크는 `$DATA/tools/bin/`(유닉스 — PATH에 넣지 않고 Pitwall이 설치 기록의 절대 경로로 실행). 새 판은 자기 폴더에 다 만든 뒤 기록 · 링크만 바꾸고 이전 판 하나를 남긴다. 같은 패키지의 설치는 Host 안 잠금 + `$DATA/tools/<패키지>.lock` 으로 하나만(다른 앱 프로세스 포함), 만드는 중인 판은 해석이 고르지 않는다(15-m4-plan.md M4-04) |
| 설치기 (purl 유형별) | `github`(릴리스 자산 다운로드 · 압축 해제), `generic`(URL), `npm`, `pypi`(전용 venv), `cargo`, `golang`, `openvsx`(VS Code 확장 형태 디버거: java-debug 등) — M4 는 `github` · `generic` · `npm` · `pypi`, `openvsx` 는 디버거와 함께 M6(17-m6-plan M6-16 — 받은 `.vsix` 도 고정 해시 · 상한 · 풀기 검사가 같다). 받기는 HTTPS 만(리다이렉트도) · 설치 하나에 받기 1 GiB · 풀린 것 2 GiB 상한. 풀기(`.tar.gz` · `.zip` · `.gz` 단일 파일)는 폴더 밖 경로 · 링크를 지나는 항목 · 같은 이름 두 번(tar.gz 의 폴더 항목끼리의 중복은 빼고 — zip 은 폴더라도 거절, 15-m4-plan.md M4-04)이면 설치 전체를 실패로, 심볼릭 링크는 설치 폴더 안을 가리킬 때만, 권한은 `bin` 은 0755 · 보관 파일이 실행으로 적은 일반 파일만 0755 · 나머지 0644(setuid · setgid · sticky · 쓰기 비트는 지운다). npm 은 `--ignore-scripts`, pip 은 `--only-binary=:all:`(설치가 패키지 코드를 돌리지 않게 — 결정 M4-D17) |
| 툴체인 | `npm` · `pypi` · `cargo` · `golang` 설치에 필요한 node · python 등은 **런타임 제공자(03 §5-1, mise 등)**에서 찾음 — 설치를 부른 프로젝트 탭이면 그 프로젝트의 런타임 환경, 설정 창이면 로그인 셸. 없으면 "node가 필요합니다 — mise로 설치" 안내. 설치본은 모든 프로젝트가 함께 쓰므로 프로젝트 환경이 출처를 바꾸지 못하게 부른다: cwd 는 설치 폴더, 환경은 로그인 셸 바탕에 고른 node · python 의 폴더만 얹고 `NPM_CONFIG_*` · `npm_config_*` · `PIP_*` · `PYTHON*` 를 지운다, 출처는 인자로 고정(npm `--registry https://registry.npmjs.org/` · 빈 `--userconfig` · `--globalconfig`, pip `--isolated --index-url https://pypi.org/simple`), 패키지 명세 앞에 `--` |
| 검증 | ⓐ 기본 번들은 `registry.toml` 의 고정 해시(github · generic 은 받은 파일, npm 은 `package-lock.json` 의 `integrity`, pypi 는 `pip --require-hashes`) → ⓑ registry 에 체크섬이 있으면 그것(Mason 패키지 정의에는 아직 칸이 없다) → 둘 다 없으면 「체크섬 없음」 을 설치 기록과 화면에 남긴다(결정 M4-D17). 고정하지 않는 번들(kotlin-lsp — D86)은 ⓐ 대신 배포처 `<주소>.sha256` 과 대조하고(`vendor`), 그 값을 못 얻으면 설치하지 않는다. 설치 전 **라이선스 · 출처 표시 후 사용자 확인**(최초 1회 — 패키지마다 `$STATE/tools/consent.json` 에 라이선스 목록 · 출처 도메인 · 체크섬 상태, 라이선스 · 출처가 바뀐 판과 고정 해시가 없어진 판은 다시 묻는다 — 체크섬 상태가 `pinned` → `vendor` → `none` 쪽으로 약해질 때만 묻는다). 라이선스는 Mason 정의 위에 `crates/pw-tools/license-notes.toml` 을 먼저 본다(kotlin-lsp 의 JetBrains 독점 구성요소). 설치 · 업데이트 · 되돌리기 · 제거는 tier exec(owner), 설정 창 · 그 프로젝트 탭만(결정 M4-D18) — MCP 툴이 아니다 |
| 업데이트 | 설치본 버전 vs registry 버전 비교(`tools.updates`) → 업데이트 알림(M4-17), 이전 버전 1개 보관(롤백 `tools.rollback` — 링크만 돌린다). kotlin-lsp 는 최신 registry 의 판과 견준다(D86) |
| 언어 확장 연결 | 언어 확장은 `mason = "<패키지명>"`만 적음. registry에 없는 서버만 `install = {...}`로 직접 정의 |
| 사용자 지정 | 설정에서 서버 경로 직접 지정 가능 (시스템에 이미 설치된 서버 사용 — 예: mise로 설치한 `rust-analyzer`) |
| 원격 | Relay가 원격 머신에서 같은 방식으로 설치 (`$DATA/tools/` on remote) |
| 라이선스 | registry 저장소 라이선스는 착수 시 재확인(Apache-2.0으로 알려짐) → 고지. 개별 도구 라이선스는 각 패키지 정의의 SPDX 표시 |

**관리 화면 (F4-5)**: 설치된 도구 목록(이름 · 버전 · 언어 · 라이선스 · 크기), 검색 → 설치/업데이트/제거, 설치 로그 보기

## 5. 플러그인 API (L2 WASM) 개요

- 인터페이스: WIT(WebAssembly Interface Types)로 정의, 버전별 `pitwall:extension@1.x`
- 제공 호스트 함수(권한별):
  - `project`: 루트/설정 읽기
  - `fs`: 프로젝트 범위 읽기(쓰기는 별도 권한)
  - `process`: 허용된 바이너리만 실행
  - `http`: 허용된 도메인만
  - `ui`: 알림, 커맨드 등록, 퀵픽, 상태바 항목
  - `events`: 파일/깃/실행 이벤트 구독
  - `mcp`: MCP 툴 추가 등록 (확장 툴은 이름 앞에 확장 id가 붙음)
- 권한은 설치 시 사용자에게 표시하고 승인받음, 프로젝트별로 끌 수 있음
- 플러그인 크래시/타임아웃이 코어를 죽이지 않도록 호출마다 fuel/시간 제한

## 6. 배포 · 설치

| 단계 | 방식 |
|---|---|
| v1.0 | 로컬 폴더 설치 (`pitwall ext install ./my-ext`), 개발 모드 핫 리로드 |
| v1.x | Git 저장소 URL 설치, 서명 검증 |
| v2 | 공개 레지스트리 (GitHub 기반 인덱스 저장소 방식) |

- 본체는 **MIT**. 확장은 각자 라이선스를 선언(`license` 필드), 내장 확장은 MIT 또는 허용형 라이선스만

- 프로젝트 추천 확장: `.pitwall/project.toml`의 `recommended_extensions`
- 원격 host에는 "코어 쪽 확장"(L1 언어/LSP 정의, L2)만 동기화, UI 쪽(테마/L3)은 로컬에서만
