import { pageDocument } from "../window/app-windows";
// 터미널에 포커스가 있을 때의 F6 · ⇧F6 은 터미널의 것이다(mc · htop 등이 쓴다).
//
// react-aria 는 토스트가 놓이는 영역을 landmark 로 등록하고, 문서의 캡처 단계에서 F6 을 받아 거기로 포커스를 옮긴다. 영역은 토스트가 떠
// 있는 채 이름이 바뀌거나(UI 언어) 다시 붙은 뒤에 등록되고, 한 번 등록되면 남는다. 오류 토스트는 저절로 닫히지 않아 오래 막힌다.
//
// TODO(develma-ui): `ToastRegion` 에 F6 을 끄는 길이 생기면 지운다. 여기서 쓰는 것은 react-aria 가 문서에 두는 관리자 객체이고 공개된
// 약속이 아니다 — 모양이 바뀌면 아무것도 하지 않고, 시험(terminal-f6.test.tsx)이 실패한다.

const MANAGER = Symbol.for("react-aria-landmark-manager");

type Navigate = (from: Element, backward: boolean) => boolean;

const guarded = new WeakSet<object>();

const inTerminal = (el: unknown) => el instanceof Element && el.closest(".xterm") !== null;

/** 터미널에서 누른 F6 을 react-aria 가 쓰지 않게 한다. react-aria 보다 먼저(창의 캡처 단계) 부른다. */
export function leaveF6ToTerminal(e: KeyboardEvent): void {
  if (e.key !== "F6" || !inTerminal(e.target)) return;
  const manager = (pageDocument as unknown as Record<symbol, { navigate?: Navigate } | undefined>)[
    MANAGER
  ];
  if (typeof manager?.navigate !== "function" || guarded.has(manager)) return;
  const navigate = manager.navigate.bind(manager);
  manager.navigate = (from, backward) => !inTerminal(from) && navigate(from, backward);
  guarded.add(manager);
}
