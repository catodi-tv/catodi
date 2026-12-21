// The native projects `expo prebuild` makes from app.config.ts (scripts/android.sh, scripts/ios.sh): the TV build
// gets the leanback launcher entry and banner, the phone build does not, and the iOS project carries what App Store
// review and the network sweep need. Runs the real prebuild (about a second each), so it rewrites android/ and ios/.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dir;

function prebuild(platform: "android" | "ios", tv: boolean) {
  const run = Bun.spawnSync(
    ["node", "node_modules/expo/bin/cli", "prebuild", "-p", platform, "--clean", "--no-install"],
    {
      cwd: root,
      env: { ...process.env, CI: "1", EXPO_TV: tv ? "1" : "0" },
    },
  );
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string) {
  const b = readFileSync(join(root, path));
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const manifest = () => readFileSync(join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");

/** Deep links and the QR scanner: catodi:// opens this app (Music has catodi-music://), and the camera is optional. */
function linksAndCamera(m: string) {
  const schemes = [...m.matchAll(/<data android:scheme="([^"]+)"\/>/g)].map((x) => x[1]);
  expect(schemes).toContain("catodi");
  expect(schemes).not.toContain("catodi-music");
  expect(m).toContain('android:name="android.permission.CAMERA"');
  expect(m).toMatch(/android:name="android.hardware.camera" android:required="false"/);
  expect(m).toMatch(/android:name="android.hardware.camera.autofocus" android:required="false"/);
}

test("the rendered icons and the TV banner have the sizes the stores ask for", () => {
  expect(pngSize("assets/icon.png")).toEqual([1024, 1024]);
  expect(pngSize("assets/adaptive-foreground.png")).toEqual([1024, 1024]);
  expect(pngSize("assets/tv-banner.png")).toEqual([320, 180]);
});

test("the TV build has the leanback launcher entry and banner, requires leanback (Play's TV track), no touch needed", () => {
  prebuild("android", true);
  const m = manifest();
  expect(m).toContain('android:name="android.intent.category.LEANBACK_LAUNCHER"');
  expect(m).toContain('android:banner="@drawable/tv_banner"');
  expect(m).toMatch(/android:name="android.software.leanback" android:required="true"/);
  expect(m).toMatch(/android:name="android.hardware.touchscreen" android:required="false"/);
  expect(m).not.toContain("RECORD_AUDIO");
  linksAndCamera(m); // a TV without a camera must still install the app
}, 30_000);

test("the phone build has no leanback entry", () => {
  prebuild("android", false);
  const m = manifest();
  expect(m).not.toContain("LEANBACK_LAUNCHER");
  expect(m).toContain('android:usesCleartextTraffic="true"'); // a household server is plain http on the LAN
  expect(m).toContain('android:name="android.intent.category.LAUNCHER"');
  linksAndCamera(m);
  // A video plays on in the background: the media playback service with its permissions.
  expect(m).toContain("expo.modules.video.playbackService.ExpoVideoPlaybackService");
  expect(m).toContain('android:foregroundServiceType="mediaPlayback"');
  expect(m).toContain("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK");
  // Picture in picture (PG-2), and the activity keeps running as it shrinks into the window.
  const main = m.match(/<activity android:name=".MainActivity"[^>]*>/)?.[0] ?? "";
  expect(main).toContain('android:supportsPictureInPicture="true"');
  for (const c of ["screenSize", "smallestScreenSize", "screenLayout", "orientation"])
    expect(main).toMatch(new RegExp(`android:configChanges="[^"]*\\b${c}\\b`));
  expect(readFileSync(join(root, "android/app/build.gradle"), "utf8")).toContain("applicationId 'tv.catodi.app'");
}, 30_000);

test("the iOS project carries the bundle ID, local network and export-compliance keys, and no unused prompts", () => {
  prebuild("ios", false);
  const plist = readFileSync(join(root, "ios/Catodi/Info.plist"), "utf8");
  // The value of a key: everything up to the next key (or the end of the dict).
  const key = (k: string) =>
    plist
      .split(`<key>${k}</key>`)[1]
      ?.split(/<key>|<\/dict>/)[0]
      ?.trim();
  expect(key("NSBonjourServices")).toBeUndefined();
  expect(key("NSLocalNetworkUsageDescription")).toContain("Catodi");
  expect(key("NSCameraUsageDescription")).toContain("QR");
  expect(key("ITSAppUsesNonExemptEncryption")).toBe("<false/>");
  expect(key("NSMicrophoneUsageDescription")).toBeUndefined();
  expect(key("UIBackgroundModes")).toContain("<string>audio</string>"); // sound when locked, and picture in picture
  const project = readFileSync(join(root, "ios/Catodi.xcodeproj/project.pbxproj"), "utf8");
  expect(project).toContain('PRODUCT_BUNDLE_IDENTIFIER = "tv.catodi.app"');
  expect(project).toContain('TARGETED_DEVICE_FAMILY = "1,2"');
  const icons = JSON.parse(
    readFileSync(join(root, "ios/Catodi/Images.xcassets/AppIcon.appiconset/Contents.json"), "utf8"),
  );
  expect(icons.images.some((i: { size: string }) => i.size === "1024x1024")).toBe(true);
}, 30_000);
