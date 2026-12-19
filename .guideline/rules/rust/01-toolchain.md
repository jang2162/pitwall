---
load: reference
when: "rustfmt·clippy 를 설치하거나 툴체인 버전을 고정하고, CI·훅에서 부르게 할 때"
---

# 툴체인

## rustfmt·clippy 의 버전과 컴포넌트는 한 파일에서 고정한다

런타임을 mise 로 맞추는 저장소는 `mise.toml` 에 적고 **`rust-toolchain.toml` 을 두지 않는다.** 그 밖에는 저장소 루트에 `rust-toolchain.toml` 을 둔다. 둘을 함께 두면 한쪽만 올렸을 때 버전이 갈린다.

```toml
# mise.toml
[tools]
rust = { version = "<고정할 버전>", components = "rustfmt,clippy" }
```

```toml
# rust-toolchain.toml
[toolchain]
channel = "<고정할 버전>"
components = ["rustfmt", "clippy"]
```

- **Why:** rustfmt 와 clippy 는 컴파일러 버전에 묶여 있고, 버전이 바뀌면 포맷 결과와 clippy 경고 목록이 달라진다. 사람과 CI 가 다른 버전을 쓰면 같은 파일이 한쪽에서는 「포맷 안 됨」, 다른 쪽에서는 새 경고로 판정된다. `components` 를 빼면 최소 프로파일 설치에서 `cargo fmt`·`cargo clippy` 가 「not installed」 로 실패한다.
- **How to apply:**
  - 지금 도는 버전은 `rustc --version`, `cargo fmt --version`, `cargo clippy --version` 으로 잰다.
  - 훅과 CI 는 같은 명령(`cargo fmt --all --check`, `cargo clippy --all-targets --all-features -- -D warnings`)을 부른다. 훅에서는 `-D warnings` 를 빼지 않는다.
  - nightly 전용 rustfmt 옵션(`rustfmt.toml` 의 `unstable_features` 등)은 stable 에서 경고만 내고 무시된다. 쓰려면 툴체인도 nightly 로 고정해야 한다.

## pre-commit 의 `rustfmt {staged_files}` 는 넘긴 파일의 하위 모듈까지 고친다

```yaml
pre-commit:
  jobs:
    - name: rustfmt
      glob: "*.rs"
      run: "rustfmt --edition <에디션> {staged_files}"
      stage_fixed: true

pre-push:
  jobs:
    - name: cargo-fmt-check
      run: "cargo fmt --all --check"
```

- **Why:** rustfmt 는 넘겨받은 파일이 `mod x;` 로 선언한 파일까지 포맷한다. stage 하지 않은 파일이 작업 트리에서 바뀌는데 stable 에는 이것을 막는 옵션이 없다.
- **How to apply:** 커밋 뒤 `git status` 에 손대지 않은 `.rs` 가 보이면 이것이다. `--edition` 은 `Cargo.toml` 의 값과 같게 준다 — `rustfmt` 를 직접 부르면 `Cargo.toml` 을 읽지 않는다.
