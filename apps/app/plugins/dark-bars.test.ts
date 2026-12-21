// APP-52: the light scrim under 3-button navigation in a light system theme came from the DayNight AppTheme.
import { expect, test } from "bun:test";

const { darkBars } = require("./dark-bars.js");

test("dark-bars makes the AppTheme's bars dark with no contrast scrim, replacing earlier values", () => {
  const styles = {
    resources: {
      style: [
        { $: { name: "Theme.App.SplashScreen" }, item: [] },
        {
          $: { name: "AppTheme", parent: "Theme.AppCompat.DayNight.NoActionBar" },
          item: [
            { $: { name: "android:navigationBarColor" }, _: "@android:color/transparent" },
            { $: { name: "android:windowLightNavigationBar" }, _: "true" },
          ],
        },
      ],
    },
  };
  const items = darkBars(styles).resources.style[1].item.map((i: { $: { name: string }; _: string }) => [
    i.$.name,
    i._,
  ]);
  expect(Object.fromEntries(items)).toEqual({
    "android:navigationBarColor": "@android:color/transparent",
    "android:windowLightStatusBar": "false",
    "android:windowLightNavigationBar": "false",
    "android:enforceStatusBarContrast": "false",
    "android:enforceNavigationBarContrast": "false",
  });
  expect(items.length).toBe(5);
});

test("both apps use the dark-bars plugin", async () => {
  for (const app of ["../app.config.ts", "../../music/app.config.ts"]) {
    const text = await Bun.file(new URL(app, import.meta.url)).text();
    expect(text).toContain("plugins/dark-bars");
  }
});
