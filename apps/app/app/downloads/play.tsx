// The offline player (`/downloads/play?dl=…&start=…`): a page of its own, so the shell draws no bar or tab bar
// around it (src/nav.ts `barFor`), as around the online player. Under /downloads, so offline it is never sent away.
import { useLocalSearchParams } from "expo-router";
import { OfflineItem } from "../../src/offline-player";

export default function OfflinePlay() {
  const { dl, start } = useLocalSearchParams<{ dl?: string; start?: string }>();
  return <OfflineItem dl={dl ?? ""} play start={start ? Number(start) : undefined} />;
}
