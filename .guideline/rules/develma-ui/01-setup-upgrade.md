---
load: reference
when: "@develma/ui 를 프로젝트에 들이거나 버전을 올릴 때, CSS 진입점·테마·다크 모드·CSP 를 고칠 때"
---

# 들이고 올리기

## 공개 npm 에서 받고 레지스트리 설정과 토큰을 두지 않는다

```bash
pnpm add @develma/ui react react-dom react-aria react-aria-components
```

- **Why:** `.npmrc` 에 `@develma:registry=…` 줄이 있으면 그곳을 찾다가 404 나 401 로 죽는다. 토큰을 요구하게 만들면 CI, Docker 빌드, 바깥 기여자가 설치하지 못한다.
- **How to apply:** 옛 이름 `@pkg/ui` 와 사내 레지스트리 줄이 남아 있으면 지운다. 토큰이 없는 환경에서 `pnpm install --frozen-lockfile` 이 되는지 본다. 라이선스 목록을 만드는 앱은 패키지의 `NOTICE.md`(아이콘 고지)도 모은다.

## CSS 는 `@develma/ui` → 앱의 색 → `tailwindcss` 순서로 부르고, 앱의 옛 CSS 는 레이어로 감싼다

```css
@import "@develma/ui/styles.css";
@import "./brand.css";
@import "tailwindcss"; /* 쓰는 앱만 */
@import "@develma/ui/tailwind.css"; /* 쓰는 앱만 */

@layer legacy {
	/* 앱의 옛 전역 규칙 */
}
```

- **Why:** 순서가 바뀌면 앱의 유틸리티가 부품을 못 이긴다. 레이어 밖의 `button { … }` 은 언제나 부품을 이겨서, 부품이 옛 모양으로 보이는데 오류는 없다.
- **How to apply:** 옛 규칙의 `!important` 는 레이어 안에서도 부품을 이기니 지운다. 색 파일(`brand.css`)은 `develma-ui theme` 이 만든 것을 커밋하고 손으로 고치지 않는다.

## 다크를 준비하지 않은 앱은 `<html>` 에 `data-ui-theme="light"` 를 적는다

- **Why:** 적지 않으면 OS 설정을 따른다. OS 가 다크인 사람에게만 부품이 어두워지고 앱이 그린 부분은 밝게 남는다. 만든 사람의 화면에서는 안 보인다.
- **How to apply:** 다크를 지원하면 `system` 이나 사용자가 고른 값을 쓰고, 첫 화면이 번쩍이지 않게 `theme-boot.js` 를 `<head>` 에 둔다. 모드를 앱이 따로 관리하지 말고 `setThemePreference` 로 바꾼다. 사용자가 테마를 설치하거나 고르는 앱은 그 테마의 바탕·글자·강조색을 `createTheme` 에 넘기고 `applyTheme` 으로 건다. 부품마다 색을 잇지 않는다.

## 버전은 `develma-ui upgrade` 로 올리고 화면을 본다

```bash
pnpm exec develma-ui upgrade          # 그 사이 바뀐 것을 보여 주고 멈춘다
pnpm exec develma-ui upgrade --yes    # 읽은 뒤에 올린다
```

`package.json` 의 버전을 직접 고치지 않는다. 워크스페이스에서는 `pnpm --filter <그 패키지> exec develma-ui …` 로 부른다.

- **Why:** 1.0 전이라 `0.X.0` 마다 화면이나 코드가 바뀔 수 있고, 화면만 바뀌는 변경은 타입 검사와 빌드를 그대로 통과한다.
- **How to apply:** 나온 목록의 「코드가 깨질 수 있다」 를 앱에서 찾아 고치고, 「화면이 바뀐다」 는 이 스택의 「화면 확인」 대로 본다. 앱에 남겨 둔 임시 코드 가운데 이 버전에서 필요 없어진 것을 같은 작업에서 지운다. 올리기는 다른 변경과 섞지 않고 한 커밋으로 둔다.

## CSP 를 풀지 않는다

`@develma/ui` 는 `default-src 'self'` 에서 그려진다. `style-src 'unsafe-inline'` 이나 `font-src` 를 `ui` 때문에 더하지 않는다.

- **Why:** react-aria 가 `<style>` 을 넣으려다 막혀 콘솔 오류가 남지만 부품은 동작한다. 그 오류를 없애려고 `unsafe-inline` 을 열면 앱 전체의 방어가 사라진다.
- **How to apply:** 오류를 없애려면 README 「엄격한 CSP」 의 nonce 나 해시를 쓴다. 해시는 react-aria 를 올리면 바뀔 수 있으니 올린 뒤 콘솔을 다시 본다.
