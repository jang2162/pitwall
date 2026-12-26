<!-- source: docs/manual/en/how-to/work-on-a-remote-machine.md @ v0.3.0-preview.1 -->

# 원격 머신에서 작업하기

다른 머신에 있는 프로젝트를 열어 파일, Git, 터미널, 실행을 내 컴퓨터에서 씁니다. 그 머신에 이미 `ssh` 로 접속할 수 있는 사람을 위한 문서입니다.

## 필요한 것

- Linux(x86_64 또는 aarch64)나 macOS 를 쓰는 원격 머신
- `~/.ssh/config` 의 `Host` 항목, 또는 `settings.toml` 의 `[[remote_hosts]]` 항목

Pitwall 은 시스템의 `ssh` 를 실행합니다. 키, 에이전트, `ProxyJump`, `known_hosts` 가 평소처럼 적용됩니다.

## 설정에 호스트 추가하기

머신이 `~/.ssh/config` 에 있으면 이 단계를 건너뛰세요.

```toml
# ~/.config/pitwall/settings.toml
[[remote_hosts]]
nickname = "build-server"
host = "build.example.com"
username = "dev"
port = 22
```

## 연결하기

1. 새 탭(`⌘⇧T`)을 열고 **원격 호스트** 를 고르세요.
2. 호스트를 고르고 **연결** 을 누르세요.

이 탭에서 현황 같은 다른 메뉴로 옮겨도 연결은 이어집니다. **연결 해제** 를 누르거나, 탭을 닫거나, 이 탭에서 프로젝트를 열면 끊깁니다. 다른 탭이 그 머신을 쓰는 동안에는 끊기지 않습니다.

Pitwall 은 작은 프로그램인 Pitwall Relay 를 SSH 로 그 머신에 복사하고 시작합니다. 그 머신에 직접 설치할 것은 없습니다.

> [!NOTE]
> 설치한 앱은 자기 버전의 GitHub Release 에서 Relay 를 받습니다. 개발 빌드(`mise run dev`)는 자기 릴리스가 없어 `mise run relay-build` 가 만든 Relay 를 씁니다. 빌드 방법은 [CONTRIBUTING.md](../../../../CONTRIBUTING.md) 에 있습니다.

## 포트 전달하기

`settings.toml` 의 그 호스트에 포트를 추가하세요. 호스트가 연결되면 열립니다.

```toml
[[remote_hosts.port_forwards]]
local_port = 8080
remote_port = 8080
```

전달한 포트는 이 컴퓨터(`127.0.0.1` 또는 `::1`)에서만 받습니다.

## 연결이 끊기면

Pitwall 이 스스로 다시 연결합니다. 저장하지 않은 편집은 탭에 남고, 연결이 돌아올 때까지 파일은 읽기 전용입니다.

## 다음 문서

- [문제 해결](../troubleshooting.md#원격-머신)
- [설정](../configuration.md)
