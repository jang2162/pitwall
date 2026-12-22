// 서버 인증서 검증 실패의 안내와 풀 길(10-ui.md §2.5 DB 탐색기의 「서버 인증서 검증 실패」). DB 탐색기의 연결 행 오류와 연결 편집 다이얼로그의
// [연결 테스트] 결과가 같이 쓴다.
//
// - 갈래는 드라이버가 정한다(`DbError.tlsProblem` — crates/pw-db-driver/src/tls.rs `certificate_error`). 화면은 그 갈래로 까닭과
//   할 일을 제 언어로 적는다 — 드라이버의 영어 글을 그대로 보이지 않는다.
// - 풀 길은 둘이다: 「연결 편집」(다이얼로그를 SSL 탭의 `sslmode` 칸으로 연다 — 다이얼로그 안에서는 「SSL 탭 열기」)과 「검증 없이 암호화(require)로 바꾸기」. 뒤의 것은
//   사람이 눌렀을 때만 그 연결의 `sslmode` 를 `require` 로 바꾼다 — 처음 값(`verify-full`, 결정 M3-D10)은 그대로다. 보안이 낮아진다는
//   것을 단추 옆 글(다이얼로그) · 확인(탐색기)으로 알린다.

import type {
  DbConnectionConfig,
  DbConnectionEntry,
  DbConfigLocation,
  TlsProblem,
} from "@pitwall/rpc-client";

import { Button } from "../../ui/button";
import { dbErrorOf } from "../explorer/explorer-model";
import type { DbConnectionStrings } from "./strings";

/** 오류가 서버 인증서 검증 실패면 그 갈래. */
export function tlsProblemOf(error: unknown): TlsProblem | undefined {
  const db = dbErrorOf(error);
  return db?.kind === "tls" ? (db.tlsProblem ?? undefined) : undefined;
}

/**
 * 「검증 없이 암호화(require)로 바꾸기」 의 `db.connection.upsert` 입력 — 저장한 설정에서 `sslmode` 만 바꾼다. 저장 위치는 연결 편집
 * 다이얼로그가 처음 고르는 것과 같다(개인 파일이 있으면 그것 — form.ts `formOf`).
 */
export function requireUpsert(entry: DbConnectionEntry & { config: DbConnectionConfig }): {
  connectionId: string;
  config: DbConnectionConfig;
  location: DbConfigLocation;
} {
  return {
    connectionId: entry.id,
    config: { ...entry.config, sslmode: "require" },
    location: entry.layers.includes("local") ? "local" : "shared",
  };
}

/**
 * 까닭 · 할 일 · 두 단추. `compact` 는 탐색기의 행 하나(까닭 한 줄 + 단추 줄 — 할 일은 툴팁), 아니면 다이얼로그(까닭 · 할 일 ·
 * 단추 · 단추 옆 경고). 단추가 받는 함수가 없으면 그 단추를 그리지 않는다.
 */
export function TlsProblemHelp({
  problem,
  T,
  compact = false,
  editLabel,
  onEdit,
  onUseRequire,
}: {
  problem: TlsProblem;
  T: DbConnectionStrings["tlsProblem"];
  compact?: boolean;
  /** 「연결 편집」 단추의 글. 다이얼로그 안에서는 「SSL 탭 열기」 다. */
  editLabel?: string;
  onEdit?: () => void;
  onUseRequire?: () => void;
}) {
  const reason = T.reason(problem);
  const hint = T.hint(problem);
  const buttons = (onEdit || onUseRequire) && (
    <span className="flex min-w-0 items-center gap-1">
      {onEdit && (
        <Button
          size={compact ? "mini" : "sm"}
          data-testid="db-tls-problem-edit"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {editLabel ?? T.edit}
        </Button>
      )}
      {onUseRequire && (
        <Button
          size={compact ? "mini" : "sm"}
          data-testid="db-tls-problem-require"
          title={compact ? T.requireNote : undefined}
          onClick={(e) => {
            e.stopPropagation();
            onUseRequire();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {T.useRequire}
        </Button>
      )}
    </span>
  );
  if (compact)
    return (
      <span className="flex min-w-0 flex-col" data-testid="db-tls-problem" data-problem={problem}>
        <span role="alert" title={`${reason}\n${hint}`} className="truncate text-ui-danger">
          {reason}
        </span>
        {buttons}
      </span>
    );
  return (
    <div className="flex flex-col gap-1" data-testid="db-tls-problem" data-problem={problem}>
      <p role="alert" className="text-ui-danger">
        {reason}
      </p>
      <p className="text-ui-sm text-ui-muted-foreground">{hint}</p>
      {buttons}
      {onUseRequire && (
        <p className="text-ui-sm text-db-insecure" data-testid="db-tls-problem-require-note">
          {T.requireNote}
        </p>
      )}
    </div>
  );
}
