// 웹뷰의 프로세스가 죽은 탭의 페이지(20-project-tabs.md 결정 PT-D6, 「바꿀 자리」 의 「죽은 탭」): 탭 줄 · 무엇이 멈췄고 무엇을 잃었는지 ·
// [다시 읽기]. Host 에 연결하지 않고 프로젝트를 읽지 않는다 — 그래서 키맵이 없고, 글은 번들의 번역을 쓴다. 프로젝트는 사람이 [다시 읽기] 를
// 눌러야 읽는다.
//
// - 메뉴에 걸린 탭 액션(「닫기」 ⌘W 등)은 여기서도 듣는다. 키를 받는 엔진이 없어 메뉴로 온 것만 돈다.
// - 어느 단추에도 처음 포커스를 두지 않는다 — 치던 중에 죽으면 다음 Enter 가 다시 읽기를 누른다.

import { useEffect, useMemo, useRef, useState } from "react";

import { type KeymapNative, tabKeymapNative } from "../keymap/native";
import { keymapPlatform } from "../keymap/platform";
import { Button } from "../ui/button";
import { type TabsNative, tauriTabsNative } from "./native";
import { useTabStrings } from "./strings";
import { tabActions, tabCommands } from "./tab-actions";
import { TabStripBar, useTabList } from "./tab-strip";

export function CrashedTab({
  native = tauriTabsNative,
  menu = tabKeymapNative,
}: {
  native?: TabsNative;
  menu?: Pick<KeymapNative, "onMenuAction">;
}) {
  const T = useTabStrings();
  const list = useTabList(native);
  const listRef = useRef(list);
  listRef.current = list;
  const [failure, setFailure] = useState<string>();
  const run = (done: Promise<void>) => {
    setFailure(undefined);
    done.catch((e: unknown) => setFailure(e instanceof Error ? e.message : String(e)));
  };

  const actions = useMemo(() => {
    const commands = tabCommands(
      native,
      async () => {},
      () => listRef.current,
      (failed) => setFailure(failed && T.failed(failed.command, String(failed.error))),
    );
    const close = () => commands.close(native.self());
    return new Map([
      ...tabActions({
        strings: T,
        platform: keymapPlatform(navigator.userAgent),
        commands,
        list: () => listRef.current,
        self: () => native.self(),
      }).map((a) => [a.id, a.run] as const),
      ["window.close", close] as const,
    ]);
  }, [native, T]);
  useEffect(() => menu.onMenuAction((action) => void actions.get(action)?.()), [menu, actions]);

  const name = list?.tabs.find((t) => t.id === native.self())?.title;
  return (
    <div className="flex h-full flex-col bg-ui-background text-ui-foreground">
      <TabStripBar native={native} list={list} />
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-6">
        <div role="alert" className="flex max-w-[480px] flex-col gap-2">
          <h1 className="text-ui-lg font-semibold">
            {name == null ? T.crashed.titleUnnamed : T.crashed.title(name)}
          </h1>
          <p>{T.crashed.lost}</p>
          <ul className="list-disc pl-5">
            <li>{T.crashed.lostEdits}</li>
            <li>{T.crashed.lostTerminals}</li>
          </ul>
          <p className="text-ui-muted-foreground">{T.crashed.kept}</p>
        </div>
        <div className="flex gap-2">
          <Button size="md" onClick={() => run(native.close([native.self()]))}>
            {T.crashed.close}
          </Button>
          <Button variant="primary" size="md" onClick={() => run(native.reload())}>
            {T.crashed.reload}
          </Button>
        </div>
        {failure !== undefined && (
          <p role="alert" className="max-w-[480px] break-words text-ui-danger">
            {failure}
          </p>
        )}
      </main>
    </div>
  );
}
