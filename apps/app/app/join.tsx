// Open an invite: the shared screen of packages/account-ui. The token comes from the link's fragment (web) or the
// scanned link (native, via /connect, as `t`).
import { Join } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function JoinPage() {
  const { t } = useLocalSearchParams<{ t?: string }>();
  return <Join token={t} />;
}
