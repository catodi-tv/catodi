// Approve a device's code (a TV, a phone or a browser waiting to sign in): the shared screen of packages/account-ui.
import { ApproveCode } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function ApproveTvPage() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return <ApproveCode code={code} />;
}
