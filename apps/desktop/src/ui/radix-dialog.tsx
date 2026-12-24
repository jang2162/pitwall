// 아직 옮기지 않은 Radix 창이 `@develma/ui`(React Aria) 창과 한 화면에 있게 하는 다리(21-ui-migration 「섞여 있는 동안」). Radix 창은 모두
// 이것으로 부르고, 마지막 창을 옮길 때 이 파일을 지운다.
//
// 편집 창이 떠 있을 때 Host 가 부르는 창(MCP 승인 · git 암호 · 종료 확인)이 그 위에 뜬다. React Aria 는 제 창 밖에 새로 생긴 것을
// `inert` 로 막고 포커스를 되가져가는데, Radix 도 포커스를 가둬 둘이 서로 빼앗다 창이 멈춘다. React Aria 가 제 위의 층으로 보는
// 표지(`data-react-aria-top-layer` — 토스트가 쓴다)를 달아 막지 않게 한다.

import * as Radix from "@radix-ui/react-dialog";
import type { ComponentProps } from "react";

const ABOVE = { "data-react-aria-top-layer": "" };

export const { Root, Trigger, Portal, Title, Description, Close } = Radix;

export function Overlay(props: ComponentProps<typeof Radix.Overlay>) {
  return <Radix.Overlay {...ABOVE} {...props} />;
}

export function Content(props: ComponentProps<typeof Radix.Content>) {
  return <Radix.Content {...ABOVE} {...props} />;
}
