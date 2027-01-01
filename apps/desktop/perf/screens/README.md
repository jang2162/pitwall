# 지은 앱의 화면 검사

배포용으로 지은 웹뷰를 가짜 Tauri(`fake-host.mjs`)와 가짜 자료(`data.mjs`)로 헤드리스 브라우저에 띄운다. 실제 Host · 설정 · 자료 폴더는 열지 않는다. 앱 코드에는 이것을 위한 갈래가 없어, 옮기기 전과 뒤의 빌드를 같은 조건으로 견준다.

```bash
pnpm --filter @pitwall/desktop exec vite build --outDir /tmp/after --emptyOutDir
export PLAYWRIGHT=<playwright-core 의 폴더>   # 다른 판으로 열 때만. 없으면 저장소의 것을 쓴다
node apps/desktop/perf/screens/shoot.mjs /tmp/after /tmp/shots [--engine chromium] [--dark] [--width 390]
```

| 스크립트       | 하는 일                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `shoot.mjs`    | 장면(`scenes.mjs`)마다 그림 · 콘솔 오류 · 가로 넘침                                            |
| `captures.mjs` | 자주 보는 장면을 Capturebound 에 올릴 이름으로 찍는다(`mise run captures`)                     |
| `panes.mjs`    | 나눈 칸의 내용이 칸보다 커지지 않는지, 긴 diff 가 굴러가고 손잡이가 끌리는지                   |
| `squeeze.mjs`  | 좁은 자리에서 연결의 이름이 사라지거나 막대의 글이 겹치지 않는지, 두 언어로                    |
| `flow.mjs`     | 흐름의 편집기: 칸을 끄는 동안의 그림, 단계 · 글 · 탭 끌기가 서로의 일을 하지 않는지, 좁은 자리 |
| `carets.mjs`   | 커서가 여럿일 때의 한글 입력 · 이동 · 마우스 · 복사, 커서 수에 따른 글자 하나의 시간           |
| `compare.mjs`  | 두 그림 폴더를 픽셀로 견준다                                                                   |
| `measure.mjs`  | 줄 높이 · 보이는 줄 수 · 좁은 폭에서 넘친 줄                                                   |
| `keys.mjs`     | 키보드만으로 하는 일: 포커스가 서는 자리, `Esc` · `Enter`, 단추 · 체크박스에서 누른 단축키     |
| `css-cost.mjs` | 무엇이 뜰 때마다 문서 전체를 다시 계산하게 하는 CSS 규칙을 찾는다                              |
| `links.mjs`    | 터미널 링크: 마우스를 올린 모습, ⌘+클릭으로 열리는 것, 우클릭 메뉴, 출력이 흐를 때의 속도      |
| `prompts.mjs`  | 저절로 뜨는 보안 창(git 암호 · 호스트 키)의 잠금 · 첫 포커스 · 단추 차례                       |
| `perf.mjs`     | 두 빌드의 속도를 번갈아 잰다. 다른 무거운 일이 없을 때 돌린다                                  |
