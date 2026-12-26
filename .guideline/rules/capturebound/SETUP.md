# capturebound 세팅

## 확인

- `capturebound status` 가 서버, 프로젝트, 계정, 역할을 보인다.
- `.capturebound.json` 이 커밋되어 있다. 서버 주소와 프로젝트만 들어 있다.
- 에이전트의 MCP 목록에 `capturebound` 가 있고, 스킬 경로에 `capturebound` 스킬이 있다.
- 캡처 폴더가 `.gitignore` 에 있다.

## 세팅

1. 캡처를 올릴 저장소에 개발 의존성으로 설치한다. Node.js 22.16 이상이 필요하다. 전역으로 설치하지 않는다. mise 처럼 Node 버전마다 전역 폴더가 다르면 저장소에 따라 명령이 보이지 않는다.

   ```bash
   pnpm add -D capturebound capturebound-mcp
   pnpm exec capturebound --version
   ```

   화면을 찍는 스크립트가 없는 저장소면 Playwright 도 개발 의존성으로 넣고 `pnpm exec playwright install chromium` 으로 브라우저를 받는다. 이미 있으면 있는 것을 쓴다.

   `package.json` 이 하위 폴더에만 있으면 그 폴더에 설치하고, 연결 파일(`.capturebound.json`, `capturebound.yaml`)은 저장소 루트에 둔다. 부를 때는 `pnpm -C <폴더> exec capturebound …`, MCP 의 `args` 는 `["-C", "<폴더>", "exec", "capturebound-mcp"]` 다. 경로 인자는 그 폴더를 기준으로 읽는다.

   `package.json` 이 없는 저장소에서는 버전을 적어 `pnpm dlx capturebound@<버전>` 으로 부른다. 아래의 `capturebound …` 는 모두 이 방법으로 부른다.

2. 저장소 루트에서 연결한다. 서버에 프로젝트가 없으면 `--create <보이는 이름>` 을 더한다.

   ```bash
   capturebound init --server <서버 주소> --project <slug>
   capturebound status
   ```

   로그인은 컴퓨터마다 한 번이고, 모든 저장소의 CLI 와 MCP 가 함께 쓴다. `status` 가 로그인이 없다고 하면 사용자에게 터미널에서 `capturebound login` 을 해 달라고 한다. 비밀번호를 묻지 않는다. 에이전트가 쓸 계정의 역할은 `editor` 다.

3. MCP 서버를 stdio 로 등록한다. ruler 프로젝트면 `.mcp.json` 이 생성물이니 `.ruler/ruler.project.toml` 에 적고 재생성한다.

   ```toml
   [mcp_servers.capturebound]
   type = "stdio"
   command = "pnpm"
   args = ["exec", "capturebound-mcp"]
   ```

   `package.json` 이 없으면 `args = ["dlx", "capturebound-mcp@<버전>"]` 다. 버전을 빼면 띄울 때마다 다른 것이 돌 수 있다.

4. 스킬을 에이전트의 스킬 경로에 복사한다. ruler 프로젝트면 `.ruler/skills/capturebound/`, 아니면 `.claude/skills/capturebound/` 다. **버전을 올릴 때마다 다시 복사한다.** 복사본은 저절로 바뀌지 않는다.

   ```bash
   mkdir -p .ruler/skills/capturebound
   cp node_modules/capturebound-mcp/skill/SKILL.md .ruler/skills/capturebound/
   ```

5. 찍는 너비와 배율을 맞춘다. 서버의 기본은 `desktop-1440` 이 1배, `mobile-390` 이 3배이고, 다른 배율로 찍은 그림은 거절된다. 긴 화면은 3배에서 Chromium 이 한 장에 그릴 수 있는 높이(16384px)를 넘으니 `capturebound.yaml` 의 `profiles` 에 `scale: 2` 로 적는다. 0.3.2 부터 `push --dry-run` 이 `capturebound.yaml` 의 `profiles` 와 너비가 다른 이미지를 알리고 실패한다. `profiles` 를 적지 않았거나 `--no-manifest` 를 주면 확인하지 않는다. 폰은 `fullPage` 로 찍지 말고 창 높이를 화면 길이로 늘려 찍는다. `fullPage` 는 찍는 동안 폭이 바뀌어 가로 메뉴의 자리가 틀어진다.
6. CI 와 로그인할 수 없는 환경에는 `CAPTUREBOUND_TOKEN` 과 `CAPTUREBOUND_SERVER` 를 함께 준다. 서버 주소가 없거나 `.capturebound.json` 과 다르면 아무것도 보내지 않고 실패한다. 둘 다 저장소의 파일이 아니라 셸이나 CI 설정에 둔다.
