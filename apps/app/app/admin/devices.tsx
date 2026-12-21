// Admin → Devices: every person's signed-in devices in one list, each one signed out with a tap.
import type { Schemas } from "@catodi/client";
import { Button, Empty, Notice, Row, Section } from "@catodi/ui-core";
import { AdminPage } from "../../src/admin-ui";
import { account } from "../../src/api";
import { useAction, useLoad } from "../../src/hooks";
import { platformName, t, when } from "../../src/i18n";

type Device = Schemas["Device"];

export default function Devices() {
  const all = useLoad(async () => {
    const users = await account.people.list();
    // ponytail: one call per person; a household has a handful. A server-side list comes if that ever hurts.
    return Promise.all(
      users.items.map(async (u) => ({
        user: u,
        devices: (await account.devices.of(u.id)).items,
      })),
    );
  }, []);
  const act = useAction();
  const revoke = (us: string, d: Device) =>
    act.run(async () => {
      await account.devices.revokeOf(us, d.id);
      all.reload();
    });

  const groups = (all.data ?? []).filter((g) => g.devices.length > 0);
  return (
    <AdminPage title={t("adminDevices")}>
      {all.data && groups.length === 0 ? <Empty title={t("devicesNone")} /> : null}
      {groups.map(({ user, devices }) => (
        <Section key={user.id} title={user.name}>
          {devices.map((d) => (
            <Row
              key={d.id}
              title={d.current ? t("deviceThis", { name: d.name }) : d.name}
              detail={`${platformName(d.platform)} · ${t("deviceLastSeen", { when: when(d.lastSeenAt) })}`}
              end={d.current ? null : <Button label={t("signOutDevice")} onPress={() => revoke(user.id, d)} danger />}
            />
          ))}
        </Section>
      ))}
      <Notice text={act.error ?? all.error ?? null} danger />
    </AdminPage>
  );
}
