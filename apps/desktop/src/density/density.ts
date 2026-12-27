// 화면 크기 설정(`ui.density`, docs/design/10-ui.md 「크기」). 크기의 값은 styles.css 의 `--app-size-*` 한곳에 있고, 여기서는 어느 벌을 쓸지 문서
// 루트에 적는다. 정본은 Host 의 전역 설정이다. 마지막 값을 localStorage 에도 두는 것은 첫 그림과, Host 에 연결하지 않는 죽은 탭의 페이지를
// 위해서다.

import type { ConfigView } from "@pitwall/rpc-client";
import { useEffect } from "react";

import { useRpcQuery } from "../rpc/host";
import { pageDocument, pageWindow } from "../window/app-windows";

export type Density = "default" | "compact";

export const DENSITY_KEY = "ui.density";
export const DENSITY_STORAGE_KEY = "pitwall.density";

/** 모르는 값은 기본 크기다(더 새 버전이 적은 값일 수 있다). */
const parse = (value: unknown): Density => (value === "compact" ? "compact" : "default");

export function densityOf(config: ConfigView | undefined): Density | undefined {
  if (!config) return undefined;
  const settings = config.snapshot.files.find((f) => f.id === "settings")?.value as
    | { ui?: { density?: unknown } }
    | undefined;
  return parse(settings?.ui?.density);
}

function apply(density: Density) {
  pageDocument.documentElement.dataset.density = density;
}

/** 첫 그림 전에 부른다. 다른 창이 바꾼 값도 따른다. */
export function bootDensity() {
  try {
    apply(parse(localStorage.getItem(DENSITY_STORAGE_KEY)));
  } catch {
    apply("default");
  }
  pageWindow.addEventListener("storage", (e) => {
    if (e.key === DENSITY_STORAGE_KEY) apply(parse(e.newValue));
  });
}

/** 창마다 하나 둔다. 설정이 다시 읽히면(`config.changed`) 곧바로 바꾼다. */
export function DensitySync() {
  const density = densityOf(useRpcQuery("config.get", {}).data);
  useEffect(() => {
    if (!density) return;
    apply(density);
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, density);
    } catch {
      // 다음 창의 첫 그림이 기본 크기다.
    }
  }, [density]);
  return null;
}
