import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// INFRA-32: Android's native autoFocus focuses a text field as it attaches, just before the field's first text update;
// that update's setText(null) invalidates the keyboard's new connection, and Gboard sometimes keeps typing into the
// dead one (the emulator tour's sign-in: "AnnaAnna" on the keyboard, the Name field empty, logcat "Session id
// mismatch" on every commitText). Every TextInput focuses through useMountFocus instead. A source scan like
// focus.test.ts: no react-native mock, which would be process-wide.
test("no TextInput takes the native autoFocus; useMountFocus focuses after mount", () => {
  const root = join(import.meta.dir, "../..");
  const dirs = [
    "packages/ui-core",
    "packages/account-ui",
    "apps/app/src",
    "apps/app/app",
    "apps/music/src",
    "apps/music/app",
  ];
  const files = dirs.flatMap((d) =>
    [...new Bun.Glob("**/*.tsx").scanSync({ cwd: join(root, d) })].map((f) => join(d, f)),
  );
  const bad: string[] = [];
  let seen = 0;
  for (const f of files) {
    // Each element from its tag to the end of its props (the first `/>` or a `>` that ends a line).
    for (const el of readFileSync(join(root, f), "utf8").split("<TextInput").slice(1)) {
      seen++;
      const props = el.slice(0, el.search(/\/>|>\s*\n/));
      if (/\bautoFocus\b/.test(props)) bad.push(`${f}: <TextInput${props.slice(0, 60)}`);
    }
  }
  expect(seen).toBeGreaterThanOrEqual(8);
  expect(bad).toEqual([]);
  // Field takes autoFocus as its own prop and never spreads it onto the TextInput.
  const forms = readFileSync(join(import.meta.dir, "forms.tsx"), "utf8");
  expect(forms).toMatch(/export function Field\(\{[^}]*\bautoFocus,\s*\.\.\.input/);
  expect(forms).toContain("useMountFocus(!!autoFocus)");
  // No native re-ask on TV: it would open the TV keyboard where native autoFocus left it closed.
  expect(forms).toContain("if (!androidFocus || isTV) return;");
});
