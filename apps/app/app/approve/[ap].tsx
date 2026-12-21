// The approval page (auth spec §13, Tier 2): the shared screen of packages/account-ui.
import { Approve } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function ApprovePage() {
  const { ap } = useLocalSearchParams<{ ap: string }>();
  return <Approve ap={ap} />;
}
