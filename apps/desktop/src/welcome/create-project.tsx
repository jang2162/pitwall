// S3 프로젝트 생성 시트(10-ui 「S3. 프로젝트 생성 · 자동 감지」). 이름 · 루트 · 설정 저장 위치를 받아 `project.create` 를 부른다. 자동 감지(F1-4)는
// 아직 없으므로 「감지됨」 은 빈 목록이다. 만들기는 `⌘↩`(팝업 액션 `project.create`), 취소는 Esc · 취소 버튼.
// Enter 로 만들지 않는다 — 이름 칸에서 한글 조합을 확정하는 Enter 가 폼 제출로 새지 않게. 조합을 취소하는 Esc 는 시트를 닫지
// 않는다(ui 의 창이 거른다).

import { Alert, Field, Radio, RadioGroup, TextInput } from "@develma/ui";
import type { ConfigMode, Project } from "@pitwall/rpc-client";
import { useMemo, useRef, useState } from "react";

import { useKeymap, useRegisterActions } from "../keymap/keymap-provider";
import { useHost } from "../rpc/host";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { createProjectActions } from "./actions";
import { baseName, errorText } from "./projects";
import { useWelcomeStrings } from "./strings";

export function CreateProjectSheet({
  initialRoot,
  readOnly,
  pickFolder,
  onWriteError,
  onCancel,
  onCreated,
}: {
  /** 비어 있으면 루트를 먼저 고른다(「새 프로젝트…」). */
  initialRoot: string;
  /** 레지스트리가 쓰기를 거절하는 상태(storage 배너). */
  readOnly: boolean;
  pickFolder(defaultPath?: string): Promise<string | null>;
  /** 만들기가 거절됐을 때(시트 안 오류 표시와 별도로 — 저장소 상태 갱신 등). */
  onWriteError(e: unknown): void;
  onCancel(): void;
  /** 만든 뒤. 시트를 닫고 프로젝트 창을 여는 것은 부른 쪽이 한다. */
  onCreated(project: Project): Promise<void>;
}) {
  const { client } = useHost();
  const { shortcuts } = useKeymap();
  const S = useWelcomeStrings();
  const T = S.create;
  const [root, setRoot] = useState(initialRoot);
  const [name, setName] = useState(baseName(initialRoot));
  const nameEdited = useRef(false);
  const [configMode, setConfigMode] = useState<ConfigMode>("repository");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const canSubmit = !busy && !readOnly && client !== undefined && root !== "" && name.trim() !== "";
  const submit = useRef<() => Promise<void>>(async () => {});
  submit.current = async () => {
    if (!canSubmit || !client) return;
    setBusy(true);
    setError(undefined);
    try {
      const project = await client.call("project.create", {
        root,
        name: name.trim(),
        configMode,
      });
      await onCreated(project);
    } catch (e) {
      setError(S.errors.action(S.errors.create, errorText(e)));
      setBusy(false);
      onWriteError(e);
    }
  };
  const enabled = useRef<() => boolean>(() => false);
  enabled.current = () => canSubmit;

  const actions = useMemo(
    () =>
      createProjectActions({
        strings: S,
        canSubmit: () => enabled.current(),
        submit: () => submit.current(),
      }),
    [S],
  );
  useRegisterActions(actions);

  async function changeRoot() {
    const picked = await pickFolder(root || undefined).catch((e: unknown) => {
      setError(S.errors.action(S.errors.pickFolder, errorText(e)));
      return null;
    });
    if (picked === null) return;
    setRoot(picked);
    if (!nameEdited.current) setName(baseName(picked));
  }

  const submitKey = shortcuts("project.create")[0]?.text;
  return (
    <Dialog
      size="lg"
      marks={{ "data-keymap-context": "createProjectSheet" }}
      title={T.title(name.trim() || baseName(root))}
      onClose={() => !busy && onCancel()}
      footer={
        <>
          <Button size="md" disabled={busy} onClick={onCancel}>
            {T.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!canSubmit}
            onClick={() => void submit.current()}
          >
            {T.submit}
            {submitKey && <kbd className="ml-2 font-sans text-ui-xs">{submitKey}</kbd>}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={T.name}>
          <TextInput
            size="sm"
            autoFocus
            value={name}
            onChange={(e) => {
              nameEdited.current = true;
              setName(e.target.value);
            }}
          />
        </Field>
        <div className="flex items-center gap-2">
          <span className="flex-none font-medium">{T.root}</span>
          <span className="min-w-0 flex-1 truncate text-ui-muted-foreground" title={root}>
            {root || T.rootNone}
          </span>
          <Button onClick={() => void changeRoot()}>{root ? T.changeRoot : T.chooseRoot}</Button>
        </div>
        <Field label={T.configMode}>
          <RadioGroup
            orientation="horizontal"
            name="configMode"
            value={configMode}
            onChange={(mode) => setConfigMode(mode as ConfigMode)}
          >
            <Radio value="repository">{T.repository}</Radio>
            <Radio value="personal">{T.personal}</Radio>
          </RadioGroup>
        </Field>
        <section>
          <h3 className="mb-1 font-medium">{T.detected}</h3>
          <p className="text-ui-muted-foreground">{T.detectedEmpty}</p>
        </section>
        {error && (
          <Alert color="danger" role="alert">
            {error}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
