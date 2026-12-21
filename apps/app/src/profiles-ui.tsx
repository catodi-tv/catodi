// "Open this profile on this device" (D20): the device key, kept on the device so it outlives sign-outs, and the
// Settings section that picks the profile a sign-in here opens. The rules are in src/profiles.ts.
import { Choice, Notice, Section } from "@catodi/ui-core";
import { useState } from "react";
import { api, call, deviceInput } from "./api.ts";
import { device } from "./device";
import { useAction, useLoad } from "./hooks.ts";
import { t } from "./i18n.ts";
import { deviceDefault, isDeviceKey, makeDeviceKey } from "./profiles.ts";
import { useSession } from "./session.tsx";

const KEY = "catodi.deviceKey";
let cached: string | undefined;

/** This device's key: made once and kept; a store that fails (private window) gives a key for this run only. */
export async function deviceKey(): Promise<string> {
  if (cached) return cached;
  const stored = await device.kv.get(KEY).catch(() => null);
  if (isDeviceKey(stored)) cached = stored;
  else {
    cached = makeDeviceKey();
    await device.kv.set(KEY, cached).catch(() => {});
  }
  return cached;
}

/** The person's profiles, their device defaults and which profile this device opens (null: it asks). */
export async function loadDeviceProfiles() {
  const [list, defaults, key] = await Promise.all([
    call(api().GET("/api/v1/profiles")),
    call(api().GET("/api/v1/profiles/device-defaults")).catch(() => ({ items: [] })),
    deviceKey(),
  ]);
  return { items: list.items, key, mine: deviceDefault(list.items, defaults.items, key) };
}

/** Sets (`profileId`) or clears (null) this device's default profile. */
export async function saveDeviceDefault(key: string, profileId: string | null) {
  const path = { params: { path: { device: key } } };
  if (profileId)
    await call(
      api().PUT("/api/v1/profiles/device-defaults/{device}", {
        ...path,
        body: { profileId, deviceName: deviceInput().name },
      }),
    );
  else await call(api().DELETE("/api/v1/profiles/device-defaults/{device}", path));
}

/** Settings → "Profile on this device": ask who is watching, or open one profile. Only with several profiles. */
export function DeviceProfile() {
  const { me } = useSession();
  const load = useLoad(loadDeviceProfiles, []);
  const [mine, setMine] = useState<string | null | undefined>(undefined);
  const act = useAction();
  const d = load.data;
  if (!d || d.items.length < 2) return null;
  const value = mine === undefined ? (d.mine?.id ?? null) : mine;
  const kids = me?.profile?.kidsMaxAge != null;
  // The choice moves at once; a refusal puts the old one back with the reason.
  const pick = (profileId: string | null) =>
    act.run(async () => {
      const was = mine;
      setMine(profileId);
      await saveDeviceDefault(d.key, profileId).catch((e) => {
        setMine(was);
        throw e;
      });
    });
  return (
    <Section title={t("deviceProfileTitle")}>
      {kids ? (
        <Notice text={t("deviceProfileKids")} />
      ) : (
        <Choice
          label={t("deviceProfileLabel")}
          options={[
            { value: null, label: t("deviceProfileAsk") },
            ...d.items.map((p) => ({ value: p.id as string | null, label: p.name })),
          ]}
          value={value}
          onChange={pick}
        />
      )}
      <Notice text={act.error ?? t("deviceProfileHint")} danger={!!act.error} />
    </Section>
  );
}
