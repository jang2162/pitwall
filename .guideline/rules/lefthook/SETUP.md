# lefthook 세팅

## 확인

- 저장소 루트에 `lefthook.yml` 이 있고 `pnpm exec lefthook validate` 가 통과한다.
- `pnpm exec lefthook check-install` 이 종료 코드 0 으로 끝난다. `lefthook.yml` 이 있어도 설치하지 않은 클론에서는 훅이 하나도 돌지 않고 오류도 없다.

## 세팅

1. `lefthook` 을 devDependency 로 둔다.
2. `package.json` 의 `prepare` 에 `lefthook install` 을 넣는다. 이미 다른 명령이 있으면 앞에 잇는다(`"prepare": "lefthook install && guideline apply"`). 그러면 클론 뒤 `pnpm install` 한 번으로 훅이 걸린다.
3. `lefthook.yml` 에 새 훅 종류를 더했으면 `pnpm exec lefthook install` 을 다시 돌린다.
4. 워크트리는 클론의 훅을 함께 쓰므로 따로 설치하지 않는다.
