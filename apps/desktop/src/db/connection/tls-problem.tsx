// 서버 인증서 검증 실패의 안내와 풀 길(10-ui.md §2.5 DB 탐색기의 「서버 인증서 검증 실패」). DB 탐색기의 연결 행 오류와 연결 편집
// 다이얼로그의 [연결 테스트] 결과가 같이 쓴다.
//
// - 갈래는 드라이버가 정한다(`DbError.tlsProblem` — crates/pw-db-driver/src/tls.rs `certificate_error`). 화면은 그 갈래로 까닭과
//   할 일을 제 언어로 적는다. 드라이버의 영어 글은 갈래가 `other` 일 때만 드러내고(그때는 그 글이 유일한 까닭이다) 나머지는
//   툴팁 · 다이얼로그의 「자세히」 에 둔다.
// - 풀 길은 둘이다: 「연결 편집」(다이얼로그를 SSL 탭의 `sslmode` 칸으로 연다 — 다이얼로그 안에서는 「SSL 탭 열기」)과 「검증 없이
//   암호화(require)로 바꾸기」(탐색기의 좁은 행에서는 「검증 없이 연결…」 — 전체 뜻은 확인 창이 말한다). 뒤의 것은 사람이 눌렀을
//   때만 그 연결의 `sslmode` 를 `require` 로 바꾼다 — 처음 값(`verify-full`, 결정 M3-D10)은 그대로다. 보안이 낮아진다는 것을
//   단추 아래 글(다이얼로그) · 확인(탐색기)으로 알린다.
// - 폐기된 인증서에는 뒤의 것을 주지 않는다 — 키가 샜다는 신호일 수 있다.

import type { TlsProblem } from "@pitwall/rpc-client";

import { Button } from "../../ui/button";
import { Tooltip } from "../../ui/tooltip";
import { dbErrorOf } from "../explorer/explorer-model";
import type { DbConnectionStrings } from "./strings";

/** 서버 인증서 검증 실패: 갈래와 드라이버의 글. */
export interface TlsFailure {
  problem: TlsProblem;
  detail: string;
}

/** 오류가 서버 인증서 검증 실패면 그 갈래와 글. */
export function tlsFailureOf(error: unknown): TlsFailure | undefined {
  const db = dbErrorOf(error);
  return db?.kind === "tls" && db.tlsProblem
    ? { problem: db.tlsProblem, detail: db.message }
    : undefined;
}

/** 갈래가 `other` 일 때 보일 드라이버의 글. 화면의 까닭과 겹치는 머리(`certificate_error` 의 `other` 문장)를 뗀다. */
function ownWords(detail: string): string {
  return /^the server certificate was refused \((.+)\)$/s.exec(detail)?.[1] ?? detail;
}

/** 「끊김」 툴팁의 까닭. 갈래가 `other` 면 드라이버의 글을 붙인다. */
export function tlsReasonText(
  { problem, detail }: TlsFailure,
  T: DbConnectionStrings["tlsProblem"],
): string {
  return problem === "other" ? `${T.reason(problem)}: ${ownWords(detail)}` : T.reason(problem);
}

/**
 * 까닭 · 할 일 · 두 단추. `compact` 는 탐색기의 행 하나(까닭 한 줄 + 단추 줄 — 할 일과 드라이버의 글은 공용 툴팁, `other` 면 드라이버의
 * 글 세 줄까지), 아니면 다이얼로그. 단추가 받는 함수가 없으면 그 단추를 그리지 않는다.
 */
export function TlsProblemHelp({
  failure: { problem, detail },
  T,
  compact = false,
  onEdit,
  onUseRequire,
}: {
  failure: TlsFailure;
  T: DbConnectionStrings["tlsProblem"];
  compact?: boolean;
  onEdit?: () => void;
  onUseRequire?: () => void;
}) {
  const reason = T.reason(problem);
  const hint = T.hint(problem);
  const useRequire = problem === "revoked" ? undefined : onUseRequire;
  const button = (testId: string, label: string, run: () => void) => (
    <Button
      size={compact ? "mini" : "sm"}
      className="min-w-0 truncate"
      data-testid={testId}
      onClick={(e) => {
        e.stopPropagation();
        run();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {label}
    </Button>
  );
  const buttons = (onEdit || useRequire) && (
    <span className="flex min-w-0 items-center gap-1">
      {onEdit && button("db-tls-problem-edit", compact ? T.edit : T.openSsl, onEdit)}
      {useRequire &&
        button("db-tls-problem-require", compact ? T.useRequireShort : T.useRequire, useRequire)}
    </span>
  );
  if (compact)
    return (
      <span className="flex min-w-0 flex-col" data-testid="db-tls-problem" data-problem={problem}>
        {/* 옆으로 띄운다 — 아래로 띄우면 바로 밑 단추 줄을 덮는다. 행이 넓어 위 · 아래로 넘어가도 단추 줄째 비켜 간다. */}
        <Tooltip label={`${reason}\n${hint}\n${detail}`} side="right" around="[data-problem]">
          <span
            role="alert"
            aria-description={`${hint}\n${detail}`}
            className="truncate text-ui-danger"
          >
            {reason}
          </span>
        </Tooltip>
        {problem === "other" && (
          <Tooltip label={detail} side="right" around="[data-problem]">
            <span
              data-testid="db-tls-problem-detail"
              className="line-clamp-3 break-words whitespace-normal text-ui-muted-foreground"
            >
              {ownWords(detail)}
            </span>
          </Tooltip>
        )}
        {buttons}
      </span>
    );
  return (
    <div className="flex flex-col gap-1" data-testid="db-tls-problem" data-problem={problem}>
      <p role="alert" className="text-ui-danger">
        {reason}
      </p>
      {problem === "other" && (
        <p data-testid="db-tls-problem-detail" className="break-words text-ui-sm">
          {ownWords(detail)}
        </p>
      )}
      <p className="text-ui-sm text-ui-muted-foreground">{hint}</p>
      {buttons}
      {useRequire && (
        <p className="text-ui-sm text-db-insecure" data-testid="db-tls-problem-require-note">
          {T.requireNote}
          {problem === "nameMismatch" && ` ${T.requireMismatch}`}
        </p>
      )}
      {problem !== "other" && (
        <details className="text-ui-sm text-ui-muted-foreground">
          <summary>{T.details}</summary>
          <p data-testid="db-tls-problem-detail" className="break-words">
            {detail}
          </p>
        </details>
      )}
    </div>
  );
}
