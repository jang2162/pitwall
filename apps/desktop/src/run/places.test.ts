import type { ConfigPlaceFile, ConfigPlaceValue, JsonValue } from "@pitwall/rpc-client";
import { expect, it } from "vitest";

import { placeLines, type PlaceRead } from "./places";

const value = (
  key: string,
  shared: JsonValue,
  here: JsonValue,
  over: Partial<ConfigPlaceValue> = {},
): ConfigPlaceValue => ({
  key,
  inShared: shared !== null,
  shared,
  here,
  redacted: false,
  ...over,
});
const read = (...files: [id: string, ...values: ConfigPlaceValue[]][]): PlaceRead => ({
  state: "read",
  places: {
    files: files.map(([id, ...values]): ConfigPlaceFile => ({ id, onlyHere: false, values })),
    problems: [],
  },
});

it("puts the values of every machine on one line, run configurations first", () => {
  const lines = placeLines({
    local: read(["db/main", value("host", "a", "b")], ["run/api", value("cwd", "x", "here")]),
    mini: read(["run/api", value("cwd", "x", "there"), value("env.PORT", null, "1")]),
    box: { state: "failed", message: "broken" },
  });
  expect(
    lines.map((l) => [
      l.file,
      l.key,
      l.shared?.value,
      Object.fromEntries([...l.here].map(([m, c]) => [m, c.value])),
    ]),
  ).toEqual([
    ["run/api", "cwd", "x", { local: "here", mini: "there" }],
    ["run/api", "env.PORT", undefined, { mini: "1" }],
    ["db/main", "host", "a", { local: "b" }],
  ]);
});

it("does not say a secret is shared when only this machine has it", () => {
  const secret = { redacted: true };
  const [mine, both] = placeLines({
    local: read([
      "run/api",
      value("env.A_TOKEN", null, null, secret),
      value("env.B_TOKEN", null, null, { ...secret, inShared: true }),
    ]),
  });
  expect([mine!.shared, both!.shared]).toEqual([undefined, { value: null, redacted: true }]);
});
