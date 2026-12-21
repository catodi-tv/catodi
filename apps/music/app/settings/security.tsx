// The OIDC link's way back (auth spec §17): the core callback sends a connect to /settings/security, with
// `?error=oidc.…` on a refusal. Catodi Music keeps Security inside Settings, so this forwards there.
import { Redirect, useLocalSearchParams } from "expo-router";

export default function SecurityBack() {
  const { error } = useLocalSearchParams<{ error?: string }>();
  return <Redirect href={error ? { pathname: "/settings", params: { oidcError: error } } : "/settings"} />;
}
