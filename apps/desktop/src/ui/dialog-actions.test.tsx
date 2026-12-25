// @vitest-environment happy-dom
// 대화상자의 주 행동(19-v1-plan V1-43): Enter 가 누르는 단추(처음 포커스)가 primary(물러나는 [취소] · [아니오] 는 secondary)로 오른쪽 끝, 되돌릴 수 없는 행동이 danger 다.
// 처음 포커스(곧 Enter 의 동작)는 이 행이 바꾸지 않는다 — 단추 차례를 바꾼 대화상자마다 처음 포커스가 전과 같은 단추인지도 본다.
// 시험 셋업이 StrictMode 로 그린다.

import { LocalizationProvider } from "@fluent/react";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTransactionPrompt } from "../db/console/transaction-dialog";
import { useUnsavedPrompt } from "../editor/unsaved-dialog";
import { GitConfirmDialog as ConfirmDialog } from "../git/dialogs/git-dialogs";
import { AskpassDialog } from "../git/git-prompts";
import { bundledLocalization } from "../i18n/testing";
import { RunCloseDialog } from "../run/run-close";
import { RunConfirmDialog } from "../run/run-confirm-dialog";
import { KeepLimitDialog, RemoteCloseDialog } from "../terminal/remote-close";

// 키맵의 팝업 표시는 이 시험이 보는 것이 아니다(키맵 제공자는 Host 연결을 요구한다).
vi.mock("../keymap/keymap-provider", () => ({ useKeymapPopup: () => {} }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function render(node: ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <LocalizationProvider l10n={bundledLocalization("ko")}>{node}</LocalizationProvider>,
    ),
  );
}

/** 대화상자의 단추 줄(마지막 단추의 부모)에 놓인 차례대로 [글, 변형, 처음 포커스]. */
function answers(): [string, string | undefined, boolean][] {
  const dialog = document.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]")!;
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
  const row = buttons.at(-1)!.parentElement!;
  return [...row.querySelectorAll<HTMLButtonElement>(":scope > button")].map((b) => [
    b.textContent!.trim(),
    b.dataset.variant,
    document.activeElement === b,
  ]);
}

describe("dialog actions", () => {
  it("unsaved changes: [Don't save] danger on the left, [Save] primary at the right end with the focus", () => {
    function Ask() {
      const { ask, element } = useUnsavedPrompt();
      useEffect(() => void ask(["/p/a.ts"]), [ask]);
      return element;
    }
    render(<Ask />);
    expect(answers()).toEqual([
      ["저장 안 함", "danger", false],
      ["취소", "secondary", false],
      ["저장", "primary", true],
    ]);
  });

  it("dangerous git confirm: starts on [Cancel], the action at the right end", () => {
    render(
      <ConfirmDialog
        question={{ title: "Reset", confirm: "리셋", danger: true }}
        onAnswer={() => {}}
      />,
    );
    expect(answers()).toEqual([
      // 두 단추 다 ui 의 `ConfirmDialog` 가 그린다.
      ["취소", undefined, true],
      ["리셋", undefined, false],
    ]);
  });

  it("names the danger icon for what the question risks — not as irreversible when it can be undone", () => {
    const icon = () =>
      document.querySelector("[role=alertdialog] h2 [aria-label]")!.getAttribute("aria-label");
    render(
      <ConfirmDialog
        question={{ title: "Reset", confirm: "리셋", danger: true }}
        onAnswer={() => {}}
      />,
    );
    expect(icon()).toBe("되돌릴 수 없음");
    act(() => root!.unmount());
    render(
      <ConfirmDialog
        question={{
          title: "TLS",
          confirm: "저장하고 연결",
          danger: true,
          dangerLabel: "연결의 보안이 낮아집니다",
        }}
        onAnswer={() => {}}
      />,
    );
    expect(icon()).toBe("연결의 보안이 낮아집니다");
  });

  it("blocked git confirm (cannot check what is lost, not dangerous): starts on [Cancel], the action is off", () => {
    // git/log/log-ops.ts 의 리셋 — 잃을 것이 없고 지문을 못 셌으면 danger 가 아니고 막힌다.
    render(
      <ConfirmDialog
        question={{
          title: "Reset",
          confirm: "리셋",
          lost: { changes: { changes: [], overwritten: [] }, fingerprint: null },
        }}
        onAnswer={() => {}}
      />,
    );
    expect(answers()).toEqual([
      ["취소", "secondary", true],
      ["리셋", "primary", false],
    ]);
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find(
      (b) => b.textContent === "리셋",
    )!;
    expect(confirm.disabled).toBe(true);
  });

  it("safe git confirm: the focused action is primary at the right end", () => {
    render(
      <ConfirmDialog question={{ title: "Fetch", confirm: "가져오기" }} onAnswer={() => {}} />,
    );
    expect(answers()).toEqual([
      ["취소", "secondary", false],
      ["가져오기", "primary", true],
    ]);
  });

  it("open transaction: rollback danger on the left, the focused [Cancel], then commit unfilled", () => {
    function Ask() {
      const { ask, element } = useTransactionPrompt();
      useEffect(
        () => void ask({ connection: { name: "prod", production: true }, failed: false }),
        [ask],
      );
      return element;
    }
    render(<Ask />);
    const row = answers();
    expect(row.map(([, variant, focused]) => [variant, focused])).toEqual([
      ["danger", false],
      ["secondary", true],
      ["secondary", false],
    ]);
    expect(row[1]![0]).toBe("취소");
  });

  it("closing with live runs: starts on [Cancel], and [End and close] is the last button", () => {
    render(<RunCloseDialog runs={[]} onAnswer={() => {}} />);
    expect(answers()).toEqual([
      ["취소", undefined, true],
      ["중지하고 닫기", undefined, false],
    ]);
  });

  it("first run: [Run] stays secondary, the focused [Cancel] is unfilled at the right end", () => {
    render(
      <RunConfirmDialog
        shown={
          {
            key: "dev",
            name: "dev",
            kind: "shell",
            argv: ["echo", "hi"],
            cwd: ".",
            profile: null,
            env: [],
            envFiles: [],
            recordable: true,
          } as never
        }
        onAnswer={() => {}}
      />,
    );
    expect(answers()).toEqual([
      ["실행", "secondary", false],
      ["취소", "secondary", true],
    ]);
  });

  it("remote close: [End] danger on the left, [Keep and close], the focused [Cancel] unfilled", () => {
    render(<RemoteCloseDialog question={{ title: "t", keep: true }} onAnswer={() => {}} />);
    expect(answers()).toEqual([
      ["중지하고 닫기", "danger", false],
      ["계속 실행하고 닫기", "secondary", false],
      ["취소", "secondary", true],
    ]);
  });

  it("detached terminal limit: starts on [Cancel], and [End and keep] is the last button", () => {
    render(
      <KeepLimitDialog
        limit={{ limit: 5, wouldEnd: ["a"], otherProjects: 0 } as never}
        onAnswer={() => {}}
      />,
    );
    expect(answers()).toEqual([
      ["취소", undefined, true],
      ["오래된 터미널 종료하고 닫기", undefined, false],
    ]);
  });

  it("git yes/no question: [Yes] secondary, the focused [No] unfilled at the right end", () => {
    render(
      <AskpassDialog
        prompt={{ promptId: 1, text: "Continue?", hint: "confirm" }}
        machine={undefined}
        onAnswer={() => {}}
      />,
    );
    expect(answers()).toEqual([
      ["예", "secondary", false],
      ["아니오", "secondary", true],
    ]);
  });
});
