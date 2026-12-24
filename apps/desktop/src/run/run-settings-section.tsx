// 설정 창 「실행」 페이지(17-m6-plan M6-07 ③ — 10-ui.md 「S7. 설정」 의 왼쪽 트리 「실행」). 실행 구성은 프로젝트의 파일이라 설정 창(프로젝트
// 없음)에서는 편집하지 않는다 — 이 자리는 프로젝트 창의 구성 편집기로 가는 길만 적는다.

import { Block, NOTE, Section } from "../settings/parts";
import { useRunStrings } from "./strings";

export function RunSettingsSection() {
  const T = useRunStrings().settings;
  return (
    <div data-testid="settings-run">
      <Section id="settings-run" title={T.title}>
        <Block>
          <p className={NOTE}>{T.body}</p>
        </Block>
      </Section>
    </div>
  );
}
