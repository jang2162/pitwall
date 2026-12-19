# 워커와 주고받을 때

명령과 플래그는 `orca skills get orchestration` 이 정본이다. 여기 있는 것은 어기기 쉬운 세 가지다.

## 워커를 띄웠으면 턴을 끝낸다 — 대기 명령도 감시 스크립트도 띄우지 않는다

워커의 보고와 질문이 오면 Orca 가 코디네이터를 깨운다. `check --wait` 를 걸어 두거나, `dispatch-show`·`check` 를 도는 루프를 만들지 않는다.

- **Why:** 그냥 부른 `check` 는 메시지를 **가져가면서 처리한 것으로 표시한다.** 백그라운드 스크립트가 먼저 가져가면 코디네이터에게는 보이지 않고 Orca 도 깨울 거리가 없다. 상태가 `completed` 가 되기만 기다리는 루프는 워커가 실패로 끝나면 멈추지 않는다.
- **How to apply:**
  - 깨우는 글이 `check` 명령을 알려 주면 그 명령을 한 번 부른다. 질문이면 `orca orchestration reply --id <message_id> --body '<답>'` 으로 답한다.
  - 메시지를 놓친 것 같으면 `orca orchestration inbox --terminal run:<run_id> --limit 50` 으로 이미 처리된 것까지 본다.
  - 스크립트로 꼭 지켜봐야 하면 `check --peek` 만 쓴다. 읽어도 처리한 것으로 표시하지 않는다.

## 추가 지시와 후속 작업은 `send --to dispatch:<id>` 로 보낸다

도는 워커에게 하는 말도, 끝난 워커에게 시키는 수정 회차도 같은 명령이다. 워커의 터미널에 직접 쓰지 않는다.

```bash
orca orchestration send --to dispatch:<dispatch_id> --subject '<일의 제목>' --body '<내용>'
```

- **Why:** 터미널에 써 넣은 후속 작업은 Orca 가 모르는 일이라 워커의 질문과 완료 보고가 거절된다. `send` 는 끝난 워커를 다시 열고 새 Task 로 이어 주므로 완료도 `worker_done` 으로 돌아온다. 터미널이 없는 워커에는 터미널 명령이 아예 닿지 않는다.
- **How to apply:**
  - 응답에서 `follow_up`·`reopened`·`started_fresh` 중 무엇인지 본다. `started_fresh` 면 앞 문맥이 없을 수 있으니 브리프가 앞 회차의 산출물을 가리키게 한다.
  - 끝난 워커에는 `--type question` 을 쓰지 않는다. 거절된다.
  - 끝난 워커에게 이어서 시킬 수 있는 것은 **그 Run 을 조율하는 세션**뿐이다. 다른 세션에서 띄운 워커라 거절되면 같은 워크트리에 새 워커를 띄운다.

## 소식이 없다고 끝났거나 죽었다고 보지 않는다

- **Why:** 긴 작업은 수십 분 걸린다. 조용하다는 이유로 워커를 하나 더 띄우면 같은 워크트리를 둘이 고친다.
- **How to apply:**
  - 상태는 `orca orchestration worker-list` 의 생존 상태와 `next` 로 보고, 하던 일은 `orca orchestration worker-read --dispatch <dispatch_id>` 로 읽는다. 터미널이 없는 워커와 이미 닫힌 워커도 읽힌다.
  - 생존 상태가 `unverifiable` 이면 새로 띄우지 않고 사용자에게 알린다.
  - 완료 보고가 왔으면 `git log`·`git diff`·워크트리의 `git status` 로 결과를 확인한 뒤 판정한다.
