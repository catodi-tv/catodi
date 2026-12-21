// A recovery link: the shared screen of packages/account-ui.
import { Recover } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function RecoverPage() {
  const { t } = useLocalSearchParams<{ t?: string }>();
  return <Recover token={t} />;
}
