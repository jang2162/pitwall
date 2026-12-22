// 탭 줄이 보여 주는 문자열. 내용은 Fluent 리소스(extensions/i18n-default/i18n/*/app.ftl 의 `tabs-*`)에 있다. 여기 적은 id 가 ko · en 에
// 모두 있는지는 src/i18n/resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import type { Platform } from "@pitwall/keymap";
import { useMemo } from "react";

import { type Translate, translator } from "../i18n/localization";
import type { TabCommand } from "./tab-actions";

export function tabStrings(t: Translate) {
  return {
    label: t("tabs-label"),
    newTab: t("tabs-new-tab"),
    close: (name: string) => t("tabs-close", { name }),
    unsaved: t("tabs-unsaved"),
    approvals: (count: number) => t("tabs-approvals", { count }),
    machine: (name: string) => t("tabs-machine", { name }),
    dead: t("tabs-dead"),
    failed: (command: TabCommand, message: string) => t("tabs-failed", { command, message }),
    dismiss: t("tabs-dismiss"),
    crashed: {
      title: (name: string) => t("tabs-crashed-title", { name }),
      titleUnnamed: t("tabs-crashed-title-unnamed"),
      lost: t("tabs-crashed-lost"),
      lostEdits: t("tabs-crashed-lost-edits"),
      lostTerminals: t("tabs-crashed-lost-terminals"),
      kept: t("tabs-crashed-kept"),
      reload: t("tabs-crashed-reload"),
      close: t("tabs-crashed-close"),
    },
    menu: {
      close: t("tabs-menu-close"),
      closeOthers: t("tabs-menu-close-others"),
      moveToNewWindow: t("tabs-menu-move-to-new-window"),
      moveToWindow: t("tabs-menu-move-to-window"),
      reveal: (platform: Platform) => t("tabs-menu-reveal", { platform }),
    },
    actions: {
      next: t("tabs-action-next"),
      previous: t("tabs-action-previous"),
      newTab: t("tabs-action-new"),
      close: t("tabs-action-close"),
      closeOthers: t("tabs-action-close-others"),
      moveToNewWindow: t("tabs-action-move-to-new-window"),
      moveToWindow: t("tabs-action-move-to-window"),
      reveal: (platform: Platform) => t("tabs-action-reveal", { platform }),
    },
  };
}

export type TabStrings = ReturnType<typeof tabStrings>;

/** 지금 언어의 탭 줄 문자열. 언어가 바뀌면 새 객체다. */
export function useTabStrings(): TabStrings {
  const { l10n } = useLocalization();
  return useMemo(() => tabStrings(translator(l10n)), [l10n]);
}
