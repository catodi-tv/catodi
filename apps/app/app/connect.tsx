// Native: find the server, the shared screen of packages/account-ui (D28): an invite link or a typed address; a server
// found on the network is quietly offered.
// `?link=<server link>` (a deep link) is used as if pasted.
import { Connect } from "@catodi/account-ui";
import { useLocalSearchParams } from "expo-router";

export default function ConnectPage() {
  const { link } = useLocalSearchParams<{ link?: string }>();
  return <Connect link={link} />;
}
