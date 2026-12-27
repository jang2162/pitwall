// git 질의(docs/design/13-m2-plan.md M2-06): 프로젝트 창이 떠 있는 동안 `git.prompts` 스트림을 열어 두고 Host 의 질문에 답한다
// (`git.prompt.answer`). 듣고 답하는 것은 이 프로젝트 창의 연결뿐이다(Host 가 연결 범위로 가른다). 창이 하나도 듣지 않으면 Host 는
// askpass 를 바로 실패시키고, 작업 트리를 바꾸는 쓰기는 하지 않는다(미저장 확인을 할 창이 없다).
//
// - 미저장 확인(`unsaved`): 쓰기가 바꿀 경로(없으면 작업 트리 전체)와 겹치는 미저장 문서가 없으면 바로 `proceed`, 있으면 M1-13 의
//   확인(저장 · 저장 안 함 · 취소, editor-workspace.tsx 의 `settleUnsaved`)을 묻는다. 저장했거나 저장하지 않기로 했으면 `proceed` —
//   저장하지 않은 문서는 쓰기 뒤 외부 변경 배너(M1-13)를 따른다. 취소 · 저장 실패면 `cancel` 이고 쓰기는 돌지 않는다.
// - askpass(`askpass`): git · ssh 의 질문(Host 가 제어 문자 · 길이를 다듬은 원문)을 다이얼로그로 묻는다. `hint` 가 `secret` 이면 비밀번호
//   칸, `confirm`(ssh 의 예 · 아니오)이면 예(`proceed`) · 아니오(`cancel`), `notice`(보안 키 안내 — ssh 가 일을 마치면 닫힌다)면
//   내리기(`cancel`)만. 꾸밈은 M2-20 몫이고 여기는 자리다.
// - 호스트 키 확인(18-m7-plan 메인 판정 M7-P17): ssh 는 처음 보는 호스트 키를 `SSH_ASKPASS_PROMPT` 힌트 **없이**(`secret` 으로) 묻고
//   답이 `yes`(또는 지문)여야 받는다 — 빈 답 · `no` 는 거절이다. 그래서 질문 글(`The authenticity of host … can't be established`)로
//   알아보고 [취소] · [예] 로 그린다. 처음 포커스는 [취소] 이고 [예] 는 `yes` 를 돌려준다. 지문 글은 그대로 보인다.
// - 질문이 닫히면(`closed` — 다른 창이 답함 · 시간 초과 · 쓰기가 끝남) 다이얼로그를 내린다.
//
// - **묶음의 다른 머신 멤버**(18-m7-plan M7-27): 창은 활성 체크아웃과 무관하게 다른 머신 멤버마다 그 머신 연결로 듣는다
//   (`MemberGitPrompts` — 링크를 쥐지 않고, 그 머신 링크가 붙어 있는 동안만). 에이전트가 활성이 아닌 원격 체크아웃으로 보낼 때
//   (`checkout_send`) 그 머신의 미저장 확인이 이 창에 온다 — 보내기의 받기 · 맞추기는 묶음 파일에서만 가져와 askpass 를 끈 채
//   돈다(M7-16). 그 머신의 askpass 가 여기 오는 것은 그 머신이 활성일 때 시작한 fetch · pull · push 가 활성이 바뀐 뒤 물을 때다
//   (링크가 붙어 있는 동안만 — 실기 2회차 F-7 판정). 미저장 확인은 그 머신의 열린 문서(그 머신 접두)로 판정한다.
//   활성 체크아웃 머신은 활성의 `GitPrompts` 가 듣는다 — 한 머신을 두 번 듣지 않는다(한 질문에 다이얼로그가 둘 뜨지 않게).
// - **askpass 는 창 전체에서 한 번에 하나다**(M7-27 리뷰 P1): 머신마다 `GitPrompts` 가 자기 큐를 갖지만 다이얼로그는 차례
//   (`askpassTurn`)를 받은 하나만 그린다 — 사람이 이 머신 질문에 암호를 치는 중에 다른 머신의 모달이 위로 떠 포커스를 가져가지
//   않게. 다른 머신 질문의 다이얼로그에는 늘 그 머신 줄이 있다.
//
// 비밀(askpass 의 답)은 로그 · 상태 · 알림에 남기지 않는다 — 다이얼로그를 내리면 칸도 사라지고, 답하지 못한 실패는 값 없이 경고만
// 남긴다.

import { TextInput } from "@develma/ui";
import type {
  AskpassHint,
  GitPromptAnswer,
  GitPromptRequest,
  RpcClient,
} from "@pitwall/rpc-client";
import { Lock } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import type { EditorWorkspace } from "../editor/editor-workspace";
import { joinPath, separatorOf } from "../file-tree/tree-model";
import { useProjectStrings } from "../layout/strings";
import { HostConnectionProvider, useHost } from "../rpc/host";
import { LOCAL_MACHINE, qualify } from "../checkout/checkout";
import { useLinkedCheckoutHost, useRemoteMembers } from "../checkout/checkout-hosts";
import { useMachineName } from "../checkout/machine-mark";
import { ARM_DELAY_MS, useArmed, useJustRevealed } from "../ui/armed";
import { Button, type ButtonProps } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { listenEverywhere, pressedAt } from "../window/app-windows";

const LOG = "[git]";

export type UnsavedRequest = Extract<GitPromptRequest, { kind: "unsaved" }>;

/** 미저장 확인에 쓰는 작업 공간의 기능. */
export type UnsavedGuard = Pick<EditorWorkspace, "unsavedUnder" | "settleUnsaved">;

/** 열린 askpass 질문. */
export interface AskpassPrompt {
  promptId: number;
  text: string;
  hint: AskpassHint;
  /** 원격 호스트를 붙이는 ssh 의 질문이면 그 호스트의 이 Desktop 목록의 이름(`remote.prompts` 만 채운다). */
  remoteHost?: string | null;
}

/** `workTree` 기준 상대 경로(`/` 구분, git RPC 의 꼴)를 그 작업 트리의 Host 경로로 잇는다 — Windows 의 작업 트리면 `\` 로. */
export function hostPath(workTree: string, relative: string): string {
  const sep = separatorOf(workTree);
  return relative
    .split("/")
    .filter((part) => part !== "")
    .reduce((dir, part) => joinPath(dir, part, sep), workTree);
}

/**
 * 미저장 확인의 답: 바뀔 경로와 겹치는 미저장 문서가 없으면 묻지 않고 `proceed`, 있으면 M1-13 의 확인대로. `machine` 은 질문을 보낸
 * Host 의 머신 id 다 — 질문의 경로는 그 머신의 경로(접두 없음)이고, 다른 머신의 탭 문서 열쇠는 `pitwall-remote://` 접두가 붙어 있어
 * 접두를 붙여 찾는다(checkout/checkout.ts `qualify`). 붙이지 않으면 원격 미저장 문서를 못 찾아 묻지 않고 git 이 파일을 바꾼다
 * (18-m7-plan M7-17, 메인 판정 2026-11-23).
 */
export async function answerUnsaved(
  request: UnsavedRequest,
  guard: UnsavedGuard,
  machine: string = LOCAL_MACHINE,
): Promise<GitPromptAnswer> {
  const targets = (
    request.paths === null
      ? [request.workTree]
      : request.paths.map((path) => hostPath(request.workTree, path))
  ).map((path) => qualify(machine, path));
  const overlapping = [...new Set(targets.flatMap((path) => guard.unsavedUnder(path)))];
  if (overlapping.length === 0) return { kind: "proceed" };
  return (await guard.settleUnsaved(overlapping)) ? { kind: "proceed" } : { kind: "cancel" };
}

export interface PromptHandlers {
  unsaved(request: UnsavedRequest): Promise<GitPromptAnswer>;
  askpass(prompt: AskpassPrompt): void;
  closed(promptId: number): void;
}

/**
 * `projectId` 의 `git.prompts` 를 열어 두고 질문을 `handlers` 에 넘긴다. 미저장 확인은 정한 답을 바로 보낸다. 스트림이 끊기면 경고만
 * 남긴다 — 그 창에 질문이 오지 않을 뿐이다(Host 는 듣는 창이 없는 것으로 본다). 돌려준 함수가 스트림을 닫는다.
 */
export function listenGitPrompts(
  client: RpcClient,
  projectId: string,
  handlers: PromptHandlers,
): () => void {
  const abort = new AbortController();
  const reply = (promptId: number, answer: GitPromptAnswer) =>
    client.call("git.prompt.answer", { projectId, promptId, answer }).catch((error: unknown) => {
      // 질문이 그사이 닫혔으면(다른 창이 답함 · 시간 초과) not found 다. 답의 값은 남기지 않는다.
      if (!abort.signal.aborted) console.warn(LOG, "could not answer a prompt", promptId, error);
    });
  void (async () => {
    try {
      for await (const event of client.stream(
        "git.prompts",
        { projectId },
        { signal: abort.signal },
      )) {
        if (abort.signal.aborted) return;
        if (event.kind === "closed") {
          handlers.closed(event.promptId);
          continue;
        }
        const { promptId, request } = event.prompt;
        if (request.kind === "askpass") {
          handlers.askpass({ promptId, text: request.text, hint: request.hint });
        } else {
          handlers
            .unsaved(request)
            .catch((error: unknown) => {
              console.warn(LOG, "the unsaved check failed; cancelling the write", error);
              return { kind: "cancel" } as const;
            })
            .then((answer) => reply(promptId, answer));
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) console.warn(LOG, "stopped listening for git prompts", error);
    }
  })();
  return () => abort.abort();
}

const CANCEL: GitPromptAnswer = { kind: "cancel" };

/** 창의 askpass 차례(머리 주석) — 열린 질문이 있는 쪽(`GitPrompts` · 원격 호스트의 `RemotePrompts`)이 줄을 서고, 맨 앞만 다이얼로그를 그린다. 창(웹뷰)마다 하나다. */
const askpassTurn = createStore<{ queue: readonly symbol[] }>()(() => ({ queue: [] }));

/** 물을 것이 있는(`waiting`) 동안 줄을 선다. 지금 다이얼로그를 그릴 차례면 참. */
export function useAskpassTurn(waiting: boolean): boolean {
  const [turn] = useState(() => Symbol("askpass"));
  useEffect(() => {
    if (!waiting) return;
    askpassTurn.setState((s) => ({ queue: [...s.queue, turn] }));
    return () => askpassTurn.setState((s) => ({ queue: s.queue.filter((t) => t !== turn) }));
  }, [waiting, turn]);
  return useStore(askpassTurn, (s) => s.queue[0] === turn);
}

/**
 * ssh 의 호스트 키 확인 질문인가(OpenSSH `sshconnect.c` 의 문장 — 힌트 없이 온다). 글의 **맨 앞**에서만 본다 — 원격이 고르는
 * keyboard-interactive 질문은 OpenSSH 가 `(user@host) ` 를 앞에 붙이므로 그 문장을 넣어도 여기 걸리지 않는다(리뷰 R1).
 */
export function isHostKeyQuestion(text: string): boolean {
  return /^The authenticity of host '[^\n]*' can't be established\./.test(text);
}

/** 창에 보일 askpass 질문 글의 최대 글자 수(`pw_git::write::MAX_PROMPT_CHARS` 와 같다). */
export const MAX_PROMPT_CHARS = 512;

/** 화면에 아무것도 보이지 않는 줄(`pw_git::write::prompt` 의 `is_blank` 와 같은 글자). */
const BLANK = /^[\s\u00AD\u115F\u1160\u200B-\u200D\u2060-\u2064\u2800\u3164\uFEFF\uFFA0]*$/u;

/**
 * askpass 질문 글을 보일 꼴로: 줄바꿈만 남기고 제어 문자(C0 · DEL · C1 — 탭은 빈칸)와 양방향 제어 문자(방향 표식 · 덮어쓰기 ·
 * 고립)를 빼고, 이어진 빈 줄은 하나로(처음 · 끝의 빈 줄은 없이) 줄이고 — 긴 빈 줄로 진짜 질문을 아래로 밀지 못하게 — `MAX_PROMPT_CHARS` 글자(코드 포인트)에서 잘라 `…` 를 붙인다. Host 가 이미 같은 규칙(`pw_git::write::askpass_text`)
 * 으로 다듬어 보내지만 원격 Host(Relay)의 글은 Desktop 이 다시 걷는다 — Desktop 은 Relay 를 믿지 않는다(18-m7-plan 메인 판정
 * M7-P19, M7-15 리뷰 F5). 같은 규칙이라 두 번 걸러도 같다.
 */
export function askpassText(raw: string): string {
  let clean = "";
  for (const c of raw) {
    if (c === "\t") clean += " ";
    else if (c === "\n" || !/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(c))
      clean += c;
  }
  const lines: string[] = [];
  for (const line of clean.split("\n")) {
    if (BLANK.test(line)) {
      if (lines.length > 0 && lines.at(-1) !== "") lines.push("");
    } else lines.push(line);
  }
  if (lines.at(-1) === "") lines.pop();
  const points = Array.from(lines.join("\n"));
  return points.length > MAX_PROMPT_CHARS
    ? `${points.slice(0, MAX_PROMPT_CHARS).join("")}…`
    : points.join("");
}

/**
 * askpass 의 답이 되는 단추. 잠긴 동안의 누름과, 잠긴 동안 시작해 풀린 뒤 뗀 누름(마우스 · Space), 누른 사이에 다시 잠긴 누름은 받지 않는다.
 *
 * 잠긴 동안 시작한 누름은 `detail` 이 0 인 `click` 으로도 온다 — 누른 요소가 사라지면 브라우저가 `click` 을 내지 않고, react-aria 가 대신
 * `click()` 을 부른다. 그래서 `detail` 로만 가르지 않고 누름이 어디서 시작했는지를 적어 둔다.
 */
function AnswerButton({
  locked,
  lockNote,
  onPress,
  children,
  ...rest
}: Pick<ButtonProps, "variant" | "autoFocus" | "children"> & {
  locked: boolean;
  /** 잠근 까닭을 적은 요소의 id. */
  lockNote: string;
  onPress(): void;
}) {
  // 마지막 누름(포인터 · 키)이 잠긴 동안 시작했는가. 답이 되면 비운다 — 화면 낭독기의 누름은 앞선 누름 없이 `click` 만 온다.
  const began = useRef<"locked" | "open">(undefined);
  const press = () => void (began.current = locked ? "locked" : "open");
  useEffect(() => {
    if (locked && began.current) began.current = "locked";
  }, [locked]);
  return (
    <Button
      {...rest}
      size="md"
      disabled={locked}
      disabledMode="aria"
      aria-describedby={locked ? lockNote : undefined}
      onPointerDown={press}
      // 꺼진 단추(`aria`)에는 부품이 `onKeyDown` 을 넘기지 않는다.
      onKeyDownCapture={press}
      // 잠긴 채 끝난 누름은 잊는다. `onClick` 은 꺼진 동안 오지 않아, 남겨 두면 다음에 오는 화면 낭독기의 누름을 버린다.
      onClickCapture={() => locked && (began.current = undefined)}
      onClick={(e) => {
        // `detail` 이 0 이면 키보드 · 화면 낭독기의 누름이다.
        const started = began.current === "open" || (e.detail === 0 && began.current === undefined);
        began.current = undefined;
        if (!locked && started) onPress();
      }}
    >
      {/* 풀리면 사라진다. 누름을 받으면 react-aria 가 사라진 요소의 누름을 살려 내므로 단추가 받게 한다. */}
      {locked && <Lock size={12} aria-hidden className="pointer-events-none" />}
      {children}
    </Button>
  );
}

interface AskpassProps {
  prompt: AskpassPrompt;
  machine?: string;
  asker?: "git" | "ssh";
  onAnswer(answer: GitPromptAnswer): void;
}

/**
 * askpass 질문의 다이얼로그(git · 원격 호스트의 ssh 가 같이 쓴다). `machine` 은 질문을 낸 다른 머신의 이름(Desktop 의 별명 — Relay 가
 * 댄 이름이 아니다, 18-m7-plan 메인 판정 M7-P19)이다. 있으면 제목 위에 「<머신> 의 git · ssh 가 묻는다」 를 글로 보인다 — 사람이
 * 원격의 질문을 이 Mac 의 것으로 읽고 암호를 넣지 않게(M7-15). 이 머신의 질문이면 비운다.
 *
 * `asker` 가 `ssh` 면 원격 호스트를 붙이는 ssh 의 질문이다 — 제목이 ssh 라고 말하고 `prompt.remoteHost`(우리 목록의 이름)를 따로 보인다.
 * 상대가 보낸 글은 왼쪽 선을 그은 인용 안에만 그려, 그 안에 다른 호스트 이름을 적어도 우리가 붙인 이름으로 보이지 않는다.
 *
 * **뜬 뒤 잠깐 잠근다**(ui/armed.ts). 칸과 단추의 잠금은 따로다:
 * - 칸 · 키: 원격 ssh 의 질문은 뒤에서 저절로 다시 붙다가도 온다. 에디터에 치던 글과 Enter · Esc 가 암호나 취소로 가지 않게, 키가 멎을
 *   때까지 키를 버리고(에디터로도 돌아가지 않는다) 칸을 읽기 전용으로 둔다. 칸을 마우스로 누르면 곧바로 받는다. 풀린 뒤에 다른 창에
 *   가려졌다 드러나면 1초 동안 Enter · Esc 만 버린다.
 * - 단추 · 바깥 누름: MCP 승인의 허용 단추와 같은 잠금이다. 뜬 순간의 누름이나 앞 질문의 단추를 두 번 누른 둘째 누름이 모르는 호스트 키를
 *   받아들이거나 취소가 되지 않게 한다. 화면 낭독기의 누름도 같다. `disabled` 가 아니라 `aria-disabled` 다 — 처음 포커스가 단추인 질문이
 *   있다.
 */
export function AskpassDialog({ prompt, machine, asker = "git", onAnswer }: AskpassProps) {
  const T = useProjectStrings().git.askpass;
  // 답은 제출할 때 칸에서 읽는다(React 상태가 아니다 — 실기 2회차 F-7): 접근성 도구의 값 설정 · 자동 채우기는 `input` 이벤트 없이
  // 칸을 바꿀 수 있고, 상태를 읽으면 칸에 글자가 보이는데 빈 값이 git 에 간다. 칸에 보이는 것이 답이다.
  const field = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const armed = useArmed(ARM_DELAY_MS, 0, content, content);
  const pressable = useArmed(ARM_DELAY_MS, 0, undefined, content);
  const lockNote = useId();
  const question = useId();
  // 창 전체에서 거른다(제목 · 여백까지). `content` 안에서만 거르면 글을 눌러 포커스가 창 요소로 간 뒤의 Tab 이 [예] 로 간다.
  const justRevealed = useJustRevealed(ARM_DELAY_MS, content);
  const latest = useRef({ armed, pressable, justRevealed });
  latest.current = { armed, pressable, justRevealed };
  useEffect(() => {
    const dialog = content.current?.closest("[role=dialog]");
    if (!dialog) return;
    const inside = (e: Event) =>
      e.target === dialog.ownerDocument.body ||
      (e.target instanceof Node && dialog.contains(e.target));
    // ⌘ · ⌃ 조합은 앱 · OS 의 것이라 남긴다 — 붙여넣기는 읽기 전용 칸이 받지 않는다.
    const dropKey = (e: KeyboardEvent) => {
      if (!inside(e)) return;
      // 누르고 있는 Enter 는 답이 아니다 — 위에 있던 다이얼로그에 답한 Enter 가 드러난 칸으로 이어진다.
      const held = e.key === "Enter" && e.repeat;
      // 풀린 칸은 가려졌다 드러나도 다시 잠기지 않는다. 위의 창을 닫은 Esc · Enter 를 두 번 친 둘째만 버린다 — 글자는 이어서 받는다.
      const again =
        (e.key === "Enter" || e.key === "Escape") && latest.current.justRevealed(pressedAt(e));
      if (!held && !again && latest.current.armed) return;
      if (e.key !== "Enter" && (e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      // 창의 포커스 가두기(react-aria)는 막은 Tab 도 스스로 옮긴다 — 치던 Tab 이 포커스를 [취소] 로 보내지 않게 여기서 끝낸다.
      e.stopPropagation();
    };
    // 잠긴 동안의 누름은 포커스를 옮기지 않는다. 앞 질문의 [예] 를 두 번 누른 둘째 누름이 포커스를 [예] 에 두면, 풀린 뒤의 Enter 가 모르는
    // 호스트 키를 받아들인다. 칸은 누르면 곧바로 받는다.
    const keepFocus = (e: MouseEvent) => {
      if (latest.current.pressable || !inside(e)) return;
      if (e.target instanceof Element && e.target.closest("input")) return;
      e.preventDefault();
    };
    const offs = [
      listenEverywhere("keydown", dropKey, true),
      listenEverywhere("mousedown", keepFocus, true),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  const send = () => onAnswer({ kind: "askpass", value: field.current?.value ?? "" });
  // 칸의 Enter. [확인] 은 submit 단추가 아니다 — 그러면 Enter 도 그 단추의 누름으로 와서 두 잠금을 가를 수 없다.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (armed) send();
  };
  const lock = { locked: !pressable, lockNote };
  const text = askpassText(prompt.text);
  const hostKey = prompt.hint === "secret" && isHostKeyQuestion(text);
  const title = hostKey
    ? T.hostKeyTitle
    : { secret: T.title, confirm: T.confirmTitle, notice: T.noticeTitle }[prompt.hint](asker);
  return (
    <Dialog
      size="md"
      testId="git-askpass-dialog"
      title={
        <span className="flex flex-col gap-1">
          {machine !== undefined && (
            <span
              data-testid="git-askpass-machine"
              className="text-ui-sm leading-4 font-normal text-ui-muted-foreground"
            >
              {T.machine(askpassText(machine))}
            </span>
          )}
          <span>{title}</span>
        </span>
      }
      aria-describedby={question}
      // 닫기 단추는 두지 않는다 — 잠금이 아는 답은 아래 단추 · Esc · 바깥 누름뿐이다. 두면 뜬 순간의 누름이 거기로 새어 취소가 된다.
      showCloseButton={false}
      isKeyboardDismissDisabled={!armed}
      isDismissable={pressable}
      onClose={() => onAnswer(CANCEL)}
    >
      <div ref={content} data-locked={armed ? undefined : ""} className="flex flex-col gap-3">
        {asker === "ssh" && prompt.remoteHost != null && (
          <p data-testid="git-askpass-host" className="break-all">
            {T.remoteHost(askpassText(prompt.remoteHost))}
          </p>
        )}
        <p
          id={question}
          className="max-h-[40vh] overflow-y-auto border-l-2 border-ui-border pl-2 break-all whitespace-pre-line text-ui-muted-foreground"
        >
          {text}
        </p>
        {/* 풀려도 자리를 남긴다 — 단추가 마우스 아래에서 움직이지 않게. */}
        <p
          id={lockNote}
          data-testid="git-askpass-lock"
          role="status"
          className={`flex items-center gap-1.5 text-ui-sm text-ui-muted-foreground ${armed && pressable ? "invisible" : ""}`}
        >
          <Lock size={12} aria-hidden className="flex-none" />
          {T.locked}
        </p>
        {hostKey && (
          <div className="flex justify-end gap-2">
            {/* 처음 포커스는 [취소] 다 — 모르는 호스트 키를 받아들이는 것은 보안 결정이다(M7-P17). [예] 는 ssh 가 받는 `yes` 다.
                  Enter 가 누르는 [취소] 가 오른쪽 끝이다(ui/button.tsx). */}
            <AnswerButton onPress={() => onAnswer({ kind: "askpass", value: "yes" })} {...lock}>
              {T.yes}
            </AnswerButton>
            <AnswerButton autoFocus onPress={() => onAnswer(CANCEL)} {...lock}>
              {T.cancel}
            </AnswerButton>
          </div>
        )}
        {prompt.hint === "secret" && !hostKey && (
          <form className="flex flex-col gap-3" onSubmit={submit}>
            <TextInput
              type="password"
              aria-label={T.input}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              readonly={!armed}
              ref={field}
            />
            <div className="flex justify-end gap-2">
              <AnswerButton onPress={() => onAnswer(CANCEL)} {...lock}>
                {T.cancel}
              </AnswerButton>
              <AnswerButton variant="primary" onPress={send} {...lock}>
                {T.submit}
              </AnswerButton>
            </div>
          </form>
        )}
        {prompt.hint === "confirm" && (
          <div className="flex justify-end gap-2">
            {/* 처음 포커스는 「아니오」 다 — 모르는 호스트 키를 받아들이는 것은 보안 결정이라 뜬 순간 친 Enter · Space 로 예가 되면
                  안 된다(신뢰 확인 · 위험 작업 확인과 같은 원칙). */}
            <AnswerButton onPress={() => onAnswer({ kind: "proceed" })} {...lock}>
              {T.yes}
            </AnswerButton>
            <AnswerButton autoFocus onPress={() => onAnswer(CANCEL)} {...lock}>
              {T.no}
            </AnswerButton>
          </div>
        )}
        {prompt.hint === "notice" && (
          <div className="flex justify-end gap-2">
            <AnswerButton variant="primary" autoFocus onPress={() => onAnswer(CANCEL)} {...lock}>
              {T.dismiss}
            </AnswerButton>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * 프로젝트 창의 git 질의. 창이 떠 있는 동안 둔다. 원격 체크아웃의 질의(그 머신 연결 — M7-11b 의 `useCheckoutHost` 가 띄운다)면
 * `machine` 에 그 머신의 이름을 준다.
 */
export function GitPrompts({
  projectId,
  workspace,
  machine,
  machineId = LOCAL_MACHINE,
}: {
  projectId: string;
  workspace: UnsavedGuard;
  /** 다이얼로그에 보일 머신 이름. */
  machine?: string;
  /** 이 연결의 머신 id — 미저장 확인이 경로에 접두를 붙인다(`answerUnsaved`). */
  machineId?: string;
}) {
  const { client } = useHost();
  // 한 번에 하나를 묻고 나머지는 차례를 기다린다.
  const [askpass, setAskpass] = useState<readonly AskpassPrompt[]>([]);
  const latest = useRef(workspace);
  latest.current = workspace;
  const mine = useAskpassTurn(askpass.length > 0);
  useEffect(() => {
    if (!client) return;
    setAskpass([]);
    return listenGitPrompts(client, projectId, {
      unsaved: (request) => answerUnsaved(request, latest.current, machineId),
      askpass: (prompt) => setAskpass((queue) => [...queue, prompt]),
      closed: (promptId) => setAskpass((queue) => queue.filter((p) => p.promptId !== promptId)),
    });
  }, [client, projectId, machineId]);
  const current = askpass[0];
  if (!current || !client || !mine) return null;
  const answer = (reply: GitPromptAnswer) => {
    setAskpass((queue) => queue.filter((p) => p.promptId !== current.promptId));
    client
      .call("git.prompt.answer", { projectId, promptId: current.promptId, answer: reply })
      .catch((error: unknown) =>
        console.warn(LOG, "could not answer the git prompt", current.promptId, error),
      );
  };
  return (
    <AskpassDialog key={current.promptId} prompt={current} machine={machine} onAnswer={answer} />
  );
}

/**
 * 창 묶음의 다른 머신 멤버마다 그 머신의 `git.prompts` 를 듣는다(머리 주석 「묶음의 다른 머신 멤버」). `active` 는 활성 체크아웃의
 * 머신 — 그 머신은 활성의 `GitPrompts` 가 듣으므로 뺀다. 링크를 쥐지 않는다 — 그 머신 링크가 붙어 있는 동안만 듣는다.
 */
export function MemberGitPrompts({
  active,
  workspace,
}: {
  active: string;
  workspace: UnsavedGuard;
}) {
  const members = useRemoteMembers();
  return members
    .filter((machine) => machine !== active)
    .map((machine) => (
      <LinkedMemberPrompts key={machine} machine={machine} workspace={workspace} />
    ));
}

function LinkedMemberPrompts({ machine, workspace }: { machine: string; workspace: UnsavedGuard }) {
  const conn = useLinkedCheckoutHost(machine);
  const name = useMachineName()(machine);
  if (!conn.client || conn.projectId === undefined) return null;
  return (
    <HostConnectionProvider connection={conn}>
      <GitPrompts
        projectId={conn.projectId}
        workspace={workspace}
        machine={name}
        machineId={machine}
      />
    </HostConnectionProvider>
  );
}
