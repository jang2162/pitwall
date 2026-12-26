// 실행 구성 `ssh` 의 칸(docs/design/24-ssh-commands-plan.md): 원격 호스트 · 스크립트 · 인수 · 시간 제한.
//
// 호스트는 이 컴퓨터의 설정에 등록한 것에서 고른다. 구성에 적힌 이름이 목록에 없어도(다른 사람의 호스트 · 아직 등록하지 않음) 그 이름을 지우거나
// 다른 것으로 바꾸지 않고, 등록되지 않았다고 알린다. 새 구성은 아무것도 고르지 않은 채 시작한다.

import { Field, NativeSelect, Textarea, TextInput } from "@develma/ui";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { UseFormRegister, UseFormSetValue, UseFormWatch } from "react-hook-form";

import { useLinkHost } from "../checkout/checkout-hosts";
import { useRpcQueryOn } from "../rpc/host";
import { MONO_TEXT } from "../ui/inputs";
import type { RunConfigForm } from "./config-form";
import { useRunStrings } from "./strings";

export function UnknownHost() {
  const T = useRunStrings().places;
  return (
    <span
      data-testid="unknown-host"
      className="flex items-center gap-1 text-ui-sm break-keep text-ui-warning"
    >
      <TriangleAlert size={11} aria-hidden className="flex-none" />
      {T.unknownHost}
    </span>
  );
}

/** 이 컴퓨터의 설정에 등록한 원격 호스트. 읽기 전이면 없다. */
export function useSavedHosts() {
  // 프로젝트 연결은 `remote.*` 를 받지 못한다 — 창이 따로 연 Host 범위 연결로 읽는다.
  const list = useRpcQueryOn(useLinkHost(), "remote.hosts.list", null, { retry: false });
  return list.data?.hosts.filter((h) => h.source === "settings");
}

export function SshFields({
  register,
  watch,
  setValue,
  problem,
}: {
  register: UseFormRegister<RunConfigForm>;
  watch: UseFormWatch<RunConfigForm>;
  setValue: UseFormSetValue<RunConfigForm>;
  problem(key: string): { isInvalid?: boolean; errorMessage?: ReactNode };
}) {
  const R = useRunStrings();
  const T = R.ssh;
  const hosts = useSavedHosts();
  const host = watch("kind.host") ?? "";
  const unknown = host !== "" && hosts !== undefined && hosts.every((h) => h.name !== host);
  return (
    <>
      <Field
        label={T.host}
        isRequired
        description={
          <>
            {T.hostHint}
            {unknown && <UnknownHost />}
          </>
        }
        {...problem("host")}
      >
        <NativeSelect
          size="sm"
          data-field="host"
          value={host}
          onChange={(e) => setValue("kind.host", e.currentTarget.value)}
        >
          {host === "" && <option value="" />}
          {host !== "" && (unknown || hosts === undefined) && <option value={host}>{host}</option>}
          {hosts?.map((h) => (
            <option key={h.name} value={h.name}>
              {h.access?.production ? T.production(h.name) : h.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label={T.script} isRequired description={T.scriptHint} {...problem("script")}>
        <Textarea
          size="sm"
          rows={5}
          style={MONO_TEXT}
          data-field="script"
          {...register("kind.script")}
        />
      </Field>
      <Field label={R.editor.args} description={T.argsHint}>
        <Textarea
          size="sm"
          rows={2}
          style={MONO_TEXT}
          data-field="args"
          {...register("kind.args")}
        />
      </Field>
      <Field label={T.timeout} description={R.editor.readyTimeoutHint}>
        <TextInput
          size="sm"
          style={MONO_TEXT}
          placeholder="60s"
          data-field="timeout"
          {...register("kind.timeout")}
        />
      </Field>
    </>
  );
}
