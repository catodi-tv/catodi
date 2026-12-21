// Sign in: the shared screen of packages/account-ui (password, household proxy, OIDC, a code another device approves;
// on a TV the code at once). The OIDC callback sends a web refusal back here as ?error=oidc.… (auth spec §17); `?with=code` opens the code view (a native deep link).
import { SignInScreen } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function SignInPage() {
  const { error, with: how } = useLocalSearchParams<{ error?: string; with?: string }>();
  return <SignInScreen error={error} withCode={how === "code"} />;
}
