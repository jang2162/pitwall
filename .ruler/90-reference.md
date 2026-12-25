# 프로젝트 참조 지침

아래 작업을 할 때는 **시작하기 전에** 그 파일을 읽는다. 이 규칙들은 상시 지침에 없다.

| 언제 | 읽을 파일 |
| --- | --- |
| 빌드·테스트를 하위 단위로(한 크레이트, 한 패키지, 한 테스트) 실행할 때 | `CONTRIBUTING.md` 「명령」 절의 「하위 단위만 돌릴 때」 와 「테스트가 몇 개 실행됐는지 확인한다」 문단 |
| 데스크톱 앱을 띄워 손으로 확인할 때 | `CONTRIBUTING.md` 「명령」 절의 「데스크톱 앱(`mise run dev`)을 손으로 확인할 때」 목록 |
| 커밋 메시지·PR 을 쓸 때 | `CONTRIBUTING.md` 「커밋 메시지」 · 「PR 흐름」 절 |
| 의존성(Cargo·npm)을 추가·변경하거나, 코드를 복사해 넣거나, `mise run licenses`·`advisories` 가 실패할 때 | `CONTRIBUTING.md` 「의존성과 라이선스」 절 |
| `rpc_method!` 선언이나 그 입출력 타입을 추가·변경할 때, 메서드를 선언하는 크레이트를 새로 만들 때(`crates/pw-rpc-gen` 에 의존성과 `use <크레이트> as _;` 를 더해야 한다), `mise run lint` 의 RPC 생성물 검사가 실패할 때, 리베이스 · 병합에서 생성물(`rpc.ts` · `schema.json` · `THIRD_PARTY_NOTICES.md`)이 충돌하거나 저절로 합쳐졌을 때(손으로 풀지 않고 다시 만든다) | `CONTRIBUTING.md` 「RPC 타입 생성」 절 |
| 시험을 새로 쓰거나 고칠 때 — 특히 기다림 · 시한이 있는 시험(시간으로 짐작하지 않고 사건을 기다린다), 경로 · 셸 명령을 다루는 시험(Windows CI 에서도 돈다), 포트를 다시 바인드하는 시험, 되돌림 실증에서 되돌려도 통과할 때(겹친 가드) | `CONTRIBUTING.md` 「명령」 절의 「시간을 거는 시험을 쓸 때」 · 「같은 포트를 다시 바인드하는 시험」 · 「Windows 에서도 도는 시험」 · 「되돌림 실증」 문단 |
| Mason registry 고정 판을 올리거나 `crates/pw-tools/registry.toml` · 내장 스냅숏 · 덮어쓰기 정의(`crates/pw-tools/overrides/`)를 고칠 때, `mise run lint` 의 registry 고정 표 검사(`registry_tool check`)가 실패할 때 | `CONTRIBUTING.md` 「도구 registry」 절 |
| 화면을 찍어 Capturebound 에 올리거나, 찍는 화면(`SHOTS`)이나 그 가짜 자료를 고칠 때 | `CONTRIBUTING.md` 「화면 캡처」 절 |
| 릴리스하거나 `.github/workflows/release.yml` · `crates/pw-release/` · updater 설정을 고칠 때 — 시크릿 이름과 운영 updater 키를 다루는 규칙이 공용 지침(`docs/guideline/github-release/`)과 다르다 | `CONTRIBUTING.md` 「릴리스」 절 |
