import { expect, test } from "bun:test";
import { icons as design } from "../../../packages/ui-core/icons.ts";
import { ICONS } from "./icons.tsx";

// The TV icons are the design system's drawings (bundle.css via ui-core), not someone else's; only the three the
// design has no `.i-*` for are drawn here.
test("TV icons match the design system's drawings", () => {
  const map: Record<string, keyof typeof design> = { settings: "gear" };
  for (const [name, icon] of Object.entries(ICONS)) {
    if (name === "signout" || name === "profiles" || name === "chapter") continue;
    expect(icon as unknown).toEqual(design[map[name] ?? (name as keyof typeof design)]);
  }
});
