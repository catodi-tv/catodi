// A path no screen answers (a typed address, an old link, a deep link this build does not have): the empty state
// with one way back to the start, inside the shell's navigation, the same as the video app (ADMIN-25).
import { Button, Empty } from "@catodi/ui-core";
import { router } from "expo-router";
import { t } from "../src/i18n";

export default function NotFound() {
  return (
    <Empty
      level={1}
      title={t("notFoundTitle")}
      action={<Button label={t("goHome")} onPress={() => router.replace("/")} variant="outline" autoFocus />}
    />
  );
}
