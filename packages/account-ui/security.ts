// Settings → Security's behaviour, one implementation for both apps (auth spec §17, §18); each app draws it. Two-step
// sign-in: turn it on (enrolment: scan the QR or type the key, then the first code; ten recovery codes shown once),
// renew the recovery codes, or turn it off; starting, renewing and turning off are step-ups. The household's identity
// provider: the linked account, link it or another one (web; the provider's page comes back with `?error=…` on a
// refusal) and unlink it, both with the link step-up (a code, the sign-in form over the page, or the provider again).
import { ApiError, errorKey, type Need, oidcNotice, oidcSection, oidcStep } from "@catodi/account";
import type { Schemas } from "@catodi/client";
import { useState } from "react";
import { useStepUp } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { account, isWeb } from "./server.ts";
import { useSession } from "./session.tsx";

/** The OIDC callback's refusal worth showing on the page (`?error=` of the way back), translated; null otherwise. */
export const linkError = (error: string | undefined) =>
  error?.startsWith("oidc.") || error === "auth.last-way-in" ? t(errorKey(new ApiError(error, 0))) : null;

/** `error`: the way back's `?error=…`. The screen shows `act.field`, `act.again` (SignIn) and `act.error`. */
export function useSecurity(error?: string) {
  const { me, methods, refresh } = useSession();
  const act = useStepUp();
  const [unlinked, setUnlinked] = useState<string | null>(null);
  const [enrolment, setEnrolment] = useState<Schemas["TotpEnrolment"] | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const oidc = oidcSection(methods, me, isWeb);

  return {
    me,
    act,
    totp: me?.totp ?? { on: false, recoveryCodesLeft: 0 },
    enrolment,
    /** The first code while enrolling: digits only, six at most. */
    code,
    setCode: (v: string) => setCode(v.replace(/\D/g, "").slice(0, 6)),
    cancel: () => setEnrolment(null),
    /** Recovery codes to show once; `doneCodes` hides them. */
    codes,
    doneCodes: () => setCodes(null),
    start: () => act.run(async (totpCode) => setEnrolment(await account.totp.start(totpCode))),
    confirm: () =>
      act.run(async () => {
        setCodes((await account.totp.confirm(code)).codes);
        setEnrolment(null);
        setCode("");
        await refresh();
      }),
    renew: () =>
      act.run(async (totpCode) => {
        setCodes((await account.totp.renew(totpCode)).codes);
        await refresh();
      }),
    turnOff: () =>
      act.run(async (totpCode) => {
        await account.totp.off(totpCode);
        await refresh();
      }),
    oidc,
    notice: oidcNotice(methods, me),
    dismissNotice: () => account.oidc.dismissNotice().then(refresh, () => {}),
    /** Connect or unlink (packages/account oidcStep): on to the provider (web only), or done. */
    step: (which: "connect" | "unlink") =>
      act.run(async (stepCode?: string, need?: Need) => {
        const r = await oidcStep(account, which, { code: stepCode, need });
        if (r !== "done") return isWeb ? location.assign(r.provider) : act.setError(t("securityOidcWebOnly"));
        setUnlinked(t("securityOidcDone", { name: oidc?.name ?? "OIDC" }));
        await refresh();
      }),
    unlinked,
    linkError: linkError(error),
  };
}
