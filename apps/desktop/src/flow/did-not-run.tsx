// 되었는지 모르는 단계를 다시 하기 전에 사람이 확인했다고 하는 칸. 이어서 실행과 처음부터 실행이 함께 쓴다.

import { Checkbox } from "@develma/ui";

import { useFlowStrings } from "./strings";

export function DidNotRun({
  step,
  checked,
  onChange,
}: {
  step: string;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  const F = useFlowStrings().resume;
  return (
    <div className="flex flex-col gap-1">
      <Checkbox isSelected={checked} onChange={onChange}>
        {F.checked(step)}
      </Checkbox>
      <p className="pl-6 text-ui-sm break-keep text-ui-warning">{F.checkedHint}</p>
    </div>
  );
}
