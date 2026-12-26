// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { bootDensity, DENSITY_STORAGE_KEY } from "./density";

const size = () => document.documentElement.dataset.density;

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.density;
});

it("draws the first frame in the remembered size", () => {
  bootDensity();
  expect(size()).toBe("default");
  localStorage.setItem(DENSITY_STORAGE_KEY, "compact");
  bootDensity();
  expect(size()).toBe("compact");
});

it("follows another window, which is all a crashed tab hears", () => {
  bootDensity();
  window.dispatchEvent(
    new StorageEvent("storage", { key: DENSITY_STORAGE_KEY, newValue: "compact" }),
  );
  expect(size()).toBe("compact");
  window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "default" }));
  expect(size()).toBe("compact");
});
