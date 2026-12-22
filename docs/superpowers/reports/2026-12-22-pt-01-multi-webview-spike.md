# PT-01 다중 webview 스파이크 (2026-12-22)

`docs/design/20-project-tabs.md` 「한 webview 냐, 탭마다 webview 냐」 의 「스파이크로 먼저 볼 것」 을 macOS 실기로 잰 기록이다. 작업 행은 같은 문서 「작업 분할」 의 PT-01.

**결론: 갈래(탭마다 webview 하나, `hide` · `show`)는 그대로 PT-02 로 갈 수 있다.** 설계를 뒤집을 결과(가려진 웹뷰가 `visible` 으로 남음 · 한 탭이 다른 탭을 멈춤 · 닫아도 프로세스가 남음)는 없었다. 다만 「바꿀 자리」 가 빠뜨린 자리가 넷 있다 — capability 의 창 label, 웹뷰의 창 API 어댑터, `reparent` 뒤의 크기 · 창 label, 죽은 탭의 복구. 고칠 문장은 아래 「설계 문서에 넣을 문장」.

## 조건

- 기기: Apple Silicon, macOS 27.3, 화면 셋(3840×1600 · 2560×1440 · 1440×2560, 모두 배율 1). `tauri` 2.12.3 · `tauri-runtime-wry` 2.12.1 · `wry` 0.57.0 · `tao` 0.37.1(`Cargo.lock`).
- 사람이 쓰는 기계라 화면을 조작하지 않았다(`orca computer` 권한 꺼짐 — accessibility · screenshots 모두 `not-granted`). 창은 포커스를 가져가지 않게 띄웠고(`activate_ignoring_other_apps(false)` · `focused(false)`), 위에 띄우지도 않았다.
- 재는 앱: 따로 된 작은 앱 `apps/pt01-spike`(코드 커밋 `16743f56` 에만 있다 — 병합하지 않는다. 꺼내 보려면 `git show 16743f56 --stat`). overlay 타이틀바 창 하나에 전체 크기 자식 웹뷰를 `add_child` 로 띄우고 `hide` · `show` 로 바꾼다. 웹뷰가 스스로 `visibilityState` · `hasFocus` · 크기 · rAF 수 · 스트림 수를 Rust 명령으로 보고하고, Rust 가 `ps` · `footprint` 로 WebKit 프로세스를 잰다.
  - **따로 된 앱을 고른 까닭:** 재는 것이 Tauri · WebKit 의 동작이라 본 앱의 프런트엔드 · Host 가 끼면 원인을 가르기 어렵고, 본 앱은 `mise run dev` 와 개발 서버 포트를 잡는다. 본 앱은 `unstable` 을 켠 채 빌드 · 시험만 돌렸다(아래 「돌린 시험」).
- 다시 재는 법:
  ```bash
  mise exec -- cargo run -p pt01-spike -- auto 2>&1 | tee target/pt01/auto.log   # 단계마다 `PT01 {"step": ...}` 줄
  mise exec -- cargo nextest run -p pt01-spike --no-tests=fail                    # MockRuntime 시험 2개
  ```
  `auto` 는 창이 가려졌으면(`NSWindow.occlusionState` 에 Visible 비트가 없으면) 모니터마다 네 자리로 옮겨 보며 보이는 자리를 찾는다(단계 `0-placement`). 사람이 전체 화면 앱 위에서 일하는 중이면 처음 자리는 지금 Space 밖이다(`isOnActiveSpace = false`).

## 항목별 결과

값은 넷째 실행(`auto4`)의 것이고, 괄호 안은 다섯 번의 실행에서 본 범위다. 「보이는 자리」 에서 잰 것은 창이 `occlusionState` Visible 인 자리에서 돈 실행(셋째 ~ 다섯째)이다. 다섯째는 커밋한 코드 그대로 다시 돌린 것이다.

| 항목 | 결과 | 잰 방법 · 값 |
| --- | --- | --- |
| 숨긴 자식 웹뷰의 `document.visibilityState` | **됨** | 보이는 자리에서: 보이는 탭 `visible` · rAF 99회/1초(72 ~ 100 — 그 화면의 주사율), 숨긴 탭 `hidden` · rAF 0. `hide` A → `show` B 뒤 B 의 `visibilitychange` 가 Rust 에 닿기까지 5 ms(4 ~ 6). 숨긴 탭에서도 타이머 · IPC · Channel 은 돈다(스트림 수가 늘고, 측정 요청에 1 ~ 3 ms 에 답한다). 창이 가려졌거나 다른 Space 면 보이는 탭도 `hidden` 이다 — 지금 창 하나 = 웹뷰 하나와 같다. `approval-dialog.tsx` 의 `inFront`(`visibilityState !== "hidden" && hasFocus()`)는 숨은 탭에서 거짓이 된다 |
| overlay 타이틀바 · `data-tauri-drag-region` | **확인 못 함**(화면 조작 없음) | 권한 쪽만 됐다: 창 `main` 의 자식 웹뷰는 `windows: ["main"]` capability 의 창 명령(`plugin:window|title`)을 쓴다. `data-tauri-drag-region` 은 label 없이 `start_dragging` 을 불러 부모 창을 끈다(Tauri 의 끌기 스크립트). 신호등이 웹뷰에 덮이는지 · 끌기 · 더블클릭 확대는 「사람이 볼 것」 |
| 네이티브 메뉴 accelerator 와 웹뷰 키가 보이는 탭에 가는가 · macOS `` ⌘` `` | **확인 못 함**(키 입력 없음) | 소스: 메뉴 이벤트는 앱 단위(`on_menu_event` 에 웹뷰가 없다) — 어느 탭에 보낼지는 우리 코드가 고른다(`menu.rs` 의 `run_in_focused_window`). `Webview::set_focus` 는 macOS 에서 `makeFirstResponder` 만 부르고 창 · 앱을 앞으로 가져오지 않는다(`wry` `WebView::focus`). 탭을 바꾸면 B 에 `focus` 이벤트가 왔다(창이 key 가 아니라 `hasFocus()` 는 거짓). `` ⌘` `` 는 「사람이 볼 것」 |
| `reparent` 뒤 상태 | **됨, 우회 셋** | 숨긴 B 를 새 창으로 옮기고 보였다: JS 영역이 그대로(페이지 token 같음), Channel 스트림이 이어짐(102 → 122), `report` 명령이 돎, `visible`. 에디터 · 터미널 상태는 JS 영역에 있으므로 남는다고 본다(본 앱 화면으로는 PT-07 에서 본다). 우회 ① 받은 창의 `Window::inner_size()` 가 창(640×420)이 아니라 옮긴 웹뷰의 frame(820×560)을 돌려준다 — 실제 NSWindow frame · contentView 는 640×420 그대로. `tauri-runtime-wry` 2.12.1 의 `Reparent` 처리가 받은 창의 `has_children` 를 켜지 않아 macOS `inner_size` 가 「웹뷰 하나뿐인 창」 길로 간다(2.14.0 도 같다). ② JS 의 `__TAURI_INTERNALS__.metadata.currentWindow.label` 이 옮긴 뒤에도 `main` 이다 — `getCurrentWindow()` 는 옛 창을 가리킨다. ③ 창 label capability(`windows: ["main"]`)의 권한을 잃는다(`window.title not allowed on window "second", webview "tab-b"`). 웹뷰 label capability(`webviews: ["tab-*"]`)의 권한은 따라온다 |
| `tauri::test` MockRuntime 이 자식 웹뷰를 만드는가 | **됨, 하나 안 됨** | `add_child` · `get_webview` · `hide` · `show` · `set_focus` · `reparent`(`webview.window()` · 두 창의 `webviews()` 가 바뀜) · `close`(매니저에서 빠짐) 모두 된다. **안 됨:** 창을 `destroy` 해도 자식 웹뷰가 매니저에 남는다(MockRuntime 은 이벤트 루프가 없다). 실기에서는 창을 닫으면 자식이 빠진다(아래 「닫은 뒤」). PT-02 의 「창이 사라지면 정리」 시험은 정리 함수를 직접 불러야 한다 |
| 탭 웹뷰마다 WebContent 프로세스가 따로인가 · 탭 하나의 메모리 | **됨** | 웹뷰를 하나 띄울 때마다 새 `com.apple.WebKit.WebContent` 가 하나 생긴다(띄우기 전후 `ps` 의 차 — 모두 launchd 의 자식이라 부모로는 가를 수 없다). A 의 JS 를 4초 멈춘 동안 B 가 2 ms(1 ~ 2)에 답했다. C 의 WebContent 를 `kill -9` 하면 A 는 그대로 답하고, `Builder::on_web_content_process_terminate` 가 `tab-c` 로 불린다. **C 는 스스로 돌아오지 않는다**(3초 안에 다시 읽힘 없음 · 답 없음). 메모리(`footprint` phys_footprint, 빈 페이지): WebContent 탭마다 17 MB(14 ~ 19), 앱 프로세스는 탭 하나에 +1 MB(30 ~ 32 MB). GPU(18 ~ 91 MB — 처음 잰 값이 크고 흔들린다) · Networking(5 MB)은 첫 웹뷰 때 하나씩 생겨 함께 쓴다. 본 앱 페이지의 몫은 PT-02 에서 본 앱으로 다시 잰다 |
| Linux(webkit2gtk) · Windows(WebView2) | **확인 못 함**(실기 없음, push 하지 않아 CI 도 안 돎) | 소스로 안 것만: Linux 는 자식 웹뷰를 창의 `GtkBox` 에 `pack_start` 로 쌓는다(`tauri-runtime-wry` 2.12.1 `WebviewKind::WindowChild`) — `add_child` 의 위치 · 크기와 `set_bounds` 가 먹지 않고, 숨긴 웹뷰가 자리를 비워 보이는 하나가 창을 채운다. 2.14.0 은 `GtkFixed` 로 바뀐다. 숨김은 `gtk_widget_hide`(X11 은 자식 창 unmap 도). Windows 는 자식 HWND + WebView2 컨트롤러이고 숨김은 `ShowWindow(SW_HIDE)` + `controller.SetIsVisible(false)`, 포커스는 `MoveFocus`. `add_child` 를 동기 명령 · 이벤트 처리기에서 부르면 멈춘다(그 함수의 문서). Windows 의 `Window::is_focused` · 포커스 이벤트는 `has_children` 에 기대므로 위 `reparent` 결함이 Windows 에서는 포커스에도 닿을 수 있다 |
| 창 크기를 바꾼 뒤 숨은 웹뷰를 보이면 크기가 맞는가 | **됨** | B 를 숨긴 채 창을 640×420 → 820×560 으로 바꾸면 숨은 B 도 그때 `resize` 를 받아 820×560 이 되고, 보이면 그대로 820×560 이다(`auto_resize` 가 숨은 웹뷰에도 닿는다) |
| 탭을 바꾼 뒤 키보드 포커스 · 한글 입력 | **확인 못 함**(창을 key 로 만들지 않음) | 「사람이 볼 것」. 페이지가 `hasFocus` · `activeElement` 를 탭 줄에 늘 보이고, 키 · 조합 이벤트를 화면과 터미널에 찍는다 |
| 탭 전환 시 깜빡임 | **확인 못 함**(눈으로만 안다) | 대신 잰 것: 뒤 탭을 만들 때 `add_child` 와 `hide` 를 메인 스레드 클로저 하나에서 부르면 그 사이에 그리기가 끼지 않는다(`add_child` 94 ms(37 ~ 94) 뒤 0.2 ms 에 `hide` 끝 — 메인 스레드에서는 `tauri-runtime-wry` 의 `send_user_message` 가 메시지를 곧바로 처리한다). `WebviewBuilder` 에는 숨긴 채 만드는 옵션이 없다. **`add_child` 는 메인 스레드를 그 시간만큼 막는다** |
| 자식 웹뷰를 닫은 뒤 프로세스 · 메모리 | **됨** | `Webview::close` 뒤 그 WebContent 가 344 ms(74 ~ 344) 안에 끝나고 `get_webview` 가 `None`. 자식이 든 창을 닫으면 자식도 매니저에서 빠지고 그 WebContent 가 318 ms(90 ~ 318) 안에 끝난다 — 웹뷰 닫힘 이벤트는 없고 창의 `Destroyed` 만 온다. 앱 프로세스의 footprint 는 줄지 않는다(33 → 32 MB, ±1 ~ 4 MB 흔들림) — 탭 하나를 닫으면 돌아오는 것은 그 WebContent 몫이다 |

함께 본 것:

- **이벤트 꼴.** Rust `emit_to(EventTarget::webview_window(label))` 는 자식 웹뷰의 `getCurrentWebviewWindow().listen(…)`(target `WebviewWindow` · 그 웹뷰 label)에 닿고 다른 웹뷰에 새지 않는다 — 본 앱의 지금 꼴이 그대로 된다. 다만 target `Any` 로 들으면(`@tauri-apps/api/event` 의 맨 `listen`) 다른 웹뷰에 보낸 `emit_to` 도 받는다(첫 실행에서 이 때문에 A 를 멈추는 요청이 B 도 멈췄다).
- **웹뷰의 창 API.** 자식 웹뷰에서 `getCurrentWebviewWindow()` 의 창 명령(창 label 자리에 웹뷰 label 을 넣는다)은 `window not found` 로 실패한다. 본 앱에서 그 길을 쓰는 곳: `keymap/native.ts`(닫기 · 제목 · `onCloseRequested`), `lsp/window-focus.ts`(`setFocus`), `mcp/approval-native.ts`. 「한 webview 냐」 표의 「「창 = 프로젝트」 를 전제한 코드 — Rust 의 창 계층만」 은 이 자리를 빠뜨린다.
- **찾기 API.** `get_webview("tab-a")` 는 찾고 `get_webview_window("tab-a")` 는 못 찾으며 `webview_windows()` 는 비어 있다 — 「Tauri 2.12.3 에서 되는 것」 의 문장 그대로다.
- **본 앱 capability.** `apps/desktop/src-tauri/capabilities/*.json` 은 모두 `windows` 칸(`welcome` · `settings` · `project-*` · `file-*`)으로 고른다. 자식 웹뷰는 `windows` 칸을 **자기가 든 OS 창의 label** 로 맞춰 보므로, 탭 웹뷰의 label 이 `project-<id>` 여도 OS 창 label 이 그 패턴 밖이면 `start_dragging` · `event:listen` 을 포함한 권한을 모두 잃는다. `webviews` 칸으로 고르면 창이 바뀌어도 따라온다(위 `reparent` ③).

## 사람이 볼 것

**결과**: 사용자가 아래 순서로 해 보았고 막는 결과가 없다 — `docs/design/20-project-tabs.md` 「한 webview 냐」 의 「사람이 확인한 것」. 깜빡임은 따로 묻지 못했다.

화면 조작이 막혀 남은 항목이다. 한 번에 따라 할 수 있게 적는다 — 코드 커밋 `16743f56` 이 있는 워크트리(브랜치 `jang2162/pt-01-spike`)에서.

```bash
mise exec -- cargo run -p pt01-spike -- interactive 2>&1 | tee target/pt01/interactive.log
```

창 하나에 탭 A(파란 줄)가 보이고 B(빨간 줄)가 숨어 있다. 줄 오른쪽 글은 그 탭의 `visibilityState · hasFocus · activeElement · 크기 · 창 label` 이다. 메뉴 「Tabs」: ⌘1 A · ⌘2 B · `` ⌘` `` 다음 탭 · ⌘K 상태 찍기 · ⌘M 보이는 탭을 새 창으로.

| 할 것 | 볼 것 |
| --- | --- |
| 창을 본다 | 신호등이 파란 줄 위에 보이고 눌린다(웹뷰에 덮이지 않는다) |
| 신호등 오른쪽 파란 줄을 끈다 · 더블클릭한다 | 창이 따라 움직인다 · 확대 / 되돌림 |
| 입력 칸을 눌러 「한글」 을 친다 | 칸에 「한글」, 터미널에 `compositionend` 의 `"data":"한글"`, 줄에 `hasFocus=true · active=text` |
| ⌘2 | 흰 번쩍임 없이 빨간 B. B 줄이 `visible · hasFocus=true`. **누르지 않고** 바로 친 키가 B 의 기록(`"from":"tab-b"` 의 `keydown`)에 찍힌다 |
| B 입력 칸에 한글을 치다가 조합 중에 ⌘1 | A 로 바뀐다. 조합 중이던 글자가 어디에 남는지(B 칸 · 사라짐 · A 로 감) |
| ⌘1 뒤 바로 친다 | A 의 입력 칸에 포커스가 남아 있어 그대로 들어가는가(아니면 다시 눌러야 하는가) |
| `` ⌘` `` | 터미널에 `"menu_event":"next"` 가 찍히고 탭이 바뀐다. 아무것도 안 찍히고 다른 창으로 넘어가면 OS 가 먼저 가져간 것이다(시스템 설정 「키보드 단축키」 의 「다음 윈도우로 초점 이동」) |
| A 에서 창 모서리로 크기를 바꾸고 ⌘2 | B 가 창을 꽉 채운다 |
| ⌘M | B(보이던 탭)가 새 창에 같은 내용(입력 칸 글 · 기록)으로 나온다. 줄의 `window=` 가 옛 창 label 로 남는 것은 위 `reparent` ② 다. 새 창의 줄을 끌어 본다 · 한글을 친다 |
| 파일을 창에 끌어 놓는다 | 터미널에 `"webview_event":"tab-…"` 의 `DragDrop` — 어느 탭 label 로 오는지 |
| Activity Monitor 에서 `com.apple.WebKit.WebContent` 를 본다 | 탭마다 하나(이 앱이 띄운 것) |
| ⌘Q | 터미널이 돌아온다 |

## 설계 문서에 넣을 문장

이 워커는 설계 문서를 고치지 않았다. `docs/design/20-project-tabs.md` 「한 webview 냐, 탭마다 webview 냐」 에:

1. 표의 「「창 = 프로젝트」 를 전제한 코드」 행의 「탭마다 webview」 칸 — 「**Rust 의 창 계층만** — 아래 「바꿀 자리」」 를 「**Rust 의 창 계층 · capability · 웹뷰의 창 API 어댑터** — 아래 「바꿀 자리」」 로.
2. 「바꿀 자리」 에 넷을 더한다:
   - 「`apps/desktop/src-tauri/capabilities/*.json` — `windows` 칸 대신 `webviews` 칸으로 고른다(`welcome-*` · `project-*` 탭 웹뷰와 `settings` · `file-*` 창). 자식 웹뷰는 `windows` 칸을 자기가 든 OS 창의 label 로 맞춰 보므로, OS 창 label 이 패턴 밖이면 끌기 · 이벤트 듣기를 포함한 권한을 모두 잃는다. `webviews` 칸의 권한은 `reparent` 뒤에도 따라온다(PT-01 보고서).」
   - 「웹뷰의 창 API — 자식 웹뷰에서 `getCurrentWebviewWindow()` 의 창 명령은 창 label 자리에 웹뷰 label 을 넣어 `window not found` 로 실패한다(`keymap/native.ts` 의 닫기 · 제목 · `onCloseRequested`, `lsp/window-focus.ts`, `mcp/approval-native.ts`). 이벤트 듣기(`getCurrentWebviewWindow().listen` ↔ `emit_to(EventTarget::webview_window(label))`)는 그대로 된다. `getCurrentWindow()` 는 부모 창을 가리키지만 `reparent` 뒤에도 옛 창 label 을 가리킨다. 창 일은 Rust 명령으로 넘긴다.」
   - 「`reparent` 뒤 받은 창의 `Window::inner_size()` 가 macOS 에서 창이 아니라 옮긴 웹뷰의 frame 을 돌려준다(`tauri-runtime-wry` 2.12.1 — 받은 창에 `has_children` 를 켜지 않는다). 옮긴 탭의 크기는 `outer_size` 로 재거나, 받을 창을 자식 웹뷰 하나(새 탭 화면)와 함께 만든 뒤 옮긴다(PT-07).」
   - 「WebContent 프로세스가 죽은 탭은 스스로 돌아오지 않는다 — `Builder::on_web_content_process_terminate`(macOS 만)에서 그 탭을 다시 읽히거나 오류를 보인다. 다른 탭은 산다.」
3. 「Tauri 2.12.3 에서 되는 것」 에 둘을 더한다:
   - 「`WebviewBuilder` 에는 숨긴 채 만드는 옵션이 없다 — 뒤 탭은 메인 스레드 클로저 하나에서 `add_child` 와 `hide` 를 함께 불러 그 사이에 그리기가 끼지 않게 한다. `add_child` 는 메인 스레드를 수십 ms 막는다.」
   - 「Linux 는 자식 웹뷰를 창의 `GtkBox` 에 쌓는다(`tauri-runtime-wry` 2.12.1) — 위치 · 크기 · `set_bounds` 가 먹지 않고, 숨긴 웹뷰가 자리를 비워 보이는 하나가 창을 채운다. 2.14.0 은 `GtkFixed` 로 바뀐다.」
4. 「작업 분할」 PT-02 행 「완료 기준 · 시험」 끝에: 「MockRuntime 은 창을 없애도 자식 웹뷰를 매니저에서 빼지 않는다 — 창이 사라질 때의 정리는 정리 함수를 직접 불러 시험한다.」

## 돌린 시험

| 명령 | 실행 개수 · 결과 |
| --- | --- |
| `mise run build`(본 앱 `tauri` 에 `unstable` 을 켬) | 종료 코드 0. 경고는 `pitwall-relay` · `pitwall-desktop` 의 링커 `__eh_frame section too large` 하나씩 |
| `mise exec -- cargo nextest run -p pitwall-desktop --all-features --no-tests=fail --no-fail-fast` | **335 tests run: 335 passed, 0 skipped** |
| `cargo test -p pitwall-desktop --all-features --doc` | 대상 없음 — `pitwall-desktop` 은 바이너리뿐이다(`no library targets found`). 워크스페이스 doctest 도 이 크레이트를 고르지 않는다 |
| `mise exec -- cargo clippy -p pitwall-desktop --all-targets --all-features -- -D warnings` | 경고 0(종료 코드 0) |
| `mise exec -- cargo nextest run -p pt01-spike --no-tests=fail` | **2 tests run: 2 passed**(MockRuntime) |
| `mise exec -- cargo clippy -p pt01-spike --all-targets -- -D warnings` | 경고 0 |
| `pt01-spike auto` | 다섯 번, 모두 15단계를 끝까지 돌았다. 첫 둘은 창이 지금 Space 밖이라 모든 웹뷰가 `hidden` 이었다(첫 번째는 듣기 target 이 `Any` 라 측정 요청이 다른 탭에도 갔다 — 고쳤다). 셋째 ~ 다섯째가 보이는 자리에서 돈 것이다 |

워크스페이스 전체 시험(`mise run test`)은 돌리지 않았다 — `tauri` 에 기대는 크레이트는 `pitwall-desktop` 하나라(`grep -l '^tauri' crates/*/Cargo.toml apps/*/Cargo.toml apps/*/*/Cargo.toml`) `unstable` 이 닿는 시험은 위 335개다.

## 보지 않은 것

- 위 표의 「확인 못 함」 넷(끌기 · 신호등, 메뉴 · 키 · `` ⌘` ``, 포커스 · 한글, 깜빡임)은 「사람이 볼 것」 으로 남는다.
- Linux · Windows 실기와 CI.
- 본 앱 페이지(에디터 · 터미널 · dockview)를 띄운 탭의 메모리와 `reparent` 뒤 화면 — PT-02 · PT-07 에서 본 앱으로 본다.
- 숨긴 탭에서 WebKit 이 타이머를 얼마나 늦추는지(오래 숨긴 탭). 잰 것은 몇 초 안의 스트림 · 답뿐이다.
