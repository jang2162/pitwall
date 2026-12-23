# develma-ui 세팅

아직 화면을 옮기지 않은 프로젝트는 이 세팅을 **옮기는 작업을 시작할 때** 한다. 지침을 받았다고 바로 설치하지 않는다.

## 확인

- `package.json` 의 `dependencies` 에 `@develma/ui` 가 있다. 옛 이름 `@pkg/ui` 는 없다.
- CSS 진입점의 맨 앞이 `@import "@develma/ui/styles.css"` 이고, 바로 뒤가 앱의 색 파일이다.
- `<html>` 에 `data-ui-density` 와 `data-ui-theme` 이 있다.
- 앱의 뿌리에 `UIProvider` 가 있다. 토스트와 `useConfirm` 을 안 쓰는 작은 화면이면 없어도 된다.
- 프로젝트 지침에 고른 값이 적혀 있다: 강조색, 크기, 다크 지원, 색 파일의 자리.

## 세팅

1. 설치한다. 워크스페이스면 화면이 있는 패키지에서 한다.

   ```bash
   pnpm add @develma/ui react react-dom react-aria react-aria-components
   pnpm exec develma-ui init --no-pointer   # 빠진 것과 붙여 넣을 줄을 보여 준다
   ```

   `--no-pointer` 를 준다. 이 스택이 같은 안내를 이미 갖고 있어, 포인터까지 심으면 지침이 두 벌이 된다. 심어 둔 `.ruler/90-develma-ui.md` 가 있으면 지운다.

2. 강조색과 크기를 정한다. 프로젝트에 이미 정한 값이 없으면 사용자에게 묻는다. 크기는 편집기와 빽빽한 도구면 `compact`, 일반 웹과 관리 화면이면 `regular`, 손가락으로 쓰는 화면이면 `comfortable` 이다.

3. 색 파일을 만들어 커밋한다. 대비를 못 맞추면 까닭을 적고 멈춘다. 옵션(`--accent-dark`, `--surface`, `--danger`, `--mode`)은 `--help` 와 README 에 있다.

   ```bash
   pnpm exec develma-ui theme --accent '<강조색>' > src/brand.css
   ```

4. CSS 진입점, `<html>`, `UIProvider` 를 README 「시작하기」 대로 잇는다.
5. 고른 값을 프로젝트 지침에 적는다. 사용법은 적지 않는다.
6. 화면 하나를 옮겨 이 스택의 「화면 확인」 대로 본 뒤 나머지를 옮긴다.
