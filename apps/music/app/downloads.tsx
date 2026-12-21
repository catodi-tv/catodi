// Downloads (board PhoneDownloads): offline music lives on the phone and tablet apps (answer 17); the apps cannot
// download yet, so this page says what will be here. ponytail: no list until the apps can download.
import { Empty, type } from "@catodi/ui-core";
import { Text, useWindowDimensions } from "react-native";
import { t } from "../src/i18n";
import { Scroll } from "../src/ui";

export default function Downloads() {
  const { width } = useWindowDimensions();
  return (
    <Scroll width={width}>
      <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
        {t("musicDownloads")}
      </Text>
      <Empty title={t("musicDownloadsEmpty")} body={t("musicDownloadsBody")} />
    </Scroll>
  );
}
