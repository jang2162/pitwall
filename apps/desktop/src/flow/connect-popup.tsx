// 선을 이은 뒤 무엇을 넘길지 고르는 작은 창(시안). 값과 넣을 곳을 고르면 한 번의 고침으로 잇는다.

import { Field, NativeSelect } from "@develma/ui";
import type { FlowEdit } from "@pitwall/rpc-client";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  connectEdits,
  connectSlots,
  type ConnectSlot,
  type FlowModel,
  type StepModel,
  valuesOf,
} from "./flow-model";
import { useFlowStrings } from "./strings";

export function ConnectPopup({
  flow,
  from,
  to,
  onConnect,
  onCancel,
}: {
  flow: FlowModel;
  from: StepModel;
  to: StepModel;
  onConnect(edits: FlowEdit[]): void;
  onCancel(): void;
}) {
  const F = useFlowStrings();
  const title = useId();
  const values = valuesOf(flow, from).filter((v) => connectSlots(to, v).length > 0);
  const [text, setText] = useState(values[0]?.text ?? "");
  const [at, setAt] = useState(0);
  const value = values.find((v) => v.text === text);
  const slots = connectSlots(to, value);
  const slot = slots[at] ?? slots[0]!;
  const say = (s: ConnectSlot): string => {
    switch (s.kind) {
      case "order":
        return F.pick.order;
      case "param":
        return F.pick.param(s.name);
      case "input":
        return F.pick.input(s.name);
      default:
        return F.pick[s.kind];
    }
  };
  return (
    <div
      role="dialog"
      aria-labelledby={title}
      data-testid="flow-pick"
      className="absolute bottom-2 left-2 z-10 flex w-[256px] flex-col gap-2 rounded-md border border-ui-border bg-ui-panel p-3 shadow-lg"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <h2 id={title} className="font-semibold">
        {F.pick.title(to.title)}
      </h2>
      <p className="text-ui-sm break-keep text-ui-muted-foreground">{F.pick.hint}</p>
      <Field label={from.title}>
        <NativeSelect
          size="sm"
          autoFocus
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
        >
          {values.map((v) => (
            <option key={v.text} value={v.text}>
              {F.value(v.say)}
            </option>
          ))}
          <option value="">{F.pick.order}</option>
        </NativeSelect>
      </Field>
      {value && (
        <Field label={F.pick.to}>
          <NativeSelect
            size="sm"
            value={String(at)}
            onChange={(e) => setAt(Number(e.target.value))}
          >
            {slots.map((s, i) => (
              <option key={i} value={String(i)}>
                {say(s)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      <div className="flex justify-end gap-2">
        <Button size="md" onClick={onCancel}>
          {F.cancel}
        </Button>
        <Button
          size="md"
          variant="primary"
          onClick={() => onConnect(connectEdits(from.id, to, value, slot))}
        >
          {F.pick.connect}
        </Button>
      </div>
    </div>
  );
}
