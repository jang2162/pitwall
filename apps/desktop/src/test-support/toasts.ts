// 떠 있는 토스트(ui/toast.tsx)를 시험에서 찾는다. 토스트는 모듈 전역이라 같은 파일의 앞 시험 것이 남는다 — 글이나 단추는 제목으로 고른
// 토스트 안에서 찾고, 처음부터 세야 하면 `clearToasts` 로 걷는다.

import { act } from "react";

import { toast } from "../ui/toast";

export const TOAST = '[role=alertdialog][aria-modal="false"]';

export const toastNodes = () => [...document.querySelectorAll<HTMLElement>(TOAST)];

export const toastTexts = () => toastNodes().map((t) => t.textContent ?? "");

export const clearToasts = () => act(async () => toast.clear());

/** 글이 `label` 인 토스트 단추. `title` 을 주면 그 글이 든 토스트에서만 찾는다. */
export const toastButton = (label: string, title = "") =>
  toastNodes()
    .filter((t) => t.textContent?.includes(title))
    .flatMap((t) => [...t.querySelectorAll("button")])
    .find((b) => b.textContent === label);
