// 글 없이 점만 두는 상태. 모양도 뜻을 가른다(빈 동그라미 = 꺼짐, 세모 = 확인할 것) — @develma/ui 의 StatusDot. 이름은 낭독기가 읽고
// 툴팁에 보인다.

import { StatusDot as UiStatusDot, type StatusDotProps } from "@develma/ui";

export type StatusTone = "off" | "busy" | "on" | "warning" | "danger";

const LOOK: Record<StatusTone, Pick<StatusDotProps, "color" | "shape">> = {
  off: { color: "default" },
  busy: { color: "default", shape: "dot" },
  on: { color: "success" },
  warning: { color: "warn" },
  danger: { color: "danger" },
};

export function StatusDot({
  tone,
  label,
  title = label,
  className = "",
  ...data
}: {
  tone: StatusTone;
  label: string;
  /** 이름보다 자세한 까닭이 있으면 툴팁은 그것을 보인다. */
  title?: string;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <UiStatusDot
      {...data}
      {...LOOK[tone]}
      aria-label={label}
      title={title}
      className={`flex-none ${className}`}
    />
  );
}
