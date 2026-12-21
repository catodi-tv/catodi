// Settings → Delete account (APP-54, auth spec §7): the same in both apps, at the bottom of Settings. A clear warning
// first (this server only, cannot be undone), then the link step-up (the code, or the sign-in form over the page on
// a session older than 10 minutes), then the person is signed out to the start screen. Hidden for a shared (locked)
// account and on a kids profile, which the server refuses anyway. Each app puts it in its own section look
// (`deleteAccountTitle` as the heading) and calls `canDeleteAccount` to leave the section out.
import { Button, Notice } from "@catodi/ui-core";
import { useState } from "react";
import { useStepUp } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { account, type Me } from "./server.ts";
import { useSession } from "./session.tsx";
import { SignIn } from "./sign-in.tsx";

/** Whether this session may delete its person: not a shared (locked) account, not on a kids profile. */
export const canDeleteAccount = (me: Me | null) => !!me && !me.locked && me.profile?.kidsMaxAge == null;

export function DeleteAccount() {
  const { me, methods, signOut } = useSession();
  const act = useStepUp();
  const [open, setOpen] = useState(false);
  if (!canDeleteAccount(me)) return null;
  const remove = () =>
    act.run(async (code, need) => {
      await account.signIn.deleteAccount(need === "totp" ? code : undefined);
      await signOut();
    });
  return (
    <>
      {open ? (
        <>
          <Notice text={t("deleteAccountWarning", { server: methods?.serverName ?? "" })} danger />
          <Button label={t("deleteAccountConfirm")} onPress={remove} danger disabled={act.busy || act.asking} />
          <Button label={t("cancel")} onPress={() => setOpen(false)} disabled={act.busy} />
        </>
      ) : (
        <Button label={t("deleteAccountStart")} onPress={() => setOpen(true)} variant="outline" />
      )}
      {act.field}
      {act.again ? <SignIn again={act.again} /> : null}
      <Notice text={act.error} danger />
    </>
  );
}
