// First run (auth spec §8): the shared setup of packages/account-ui, with Catodi's libraries: the folders under
// /media the server suggests (language folders, grouped by kind and language across disks; never their parents, a
// trash or a scripts folder), in the shared picker (src/picker-ui.tsx).
import { type Libraries, Setup } from "@catodi/account-ui";
import { type as text } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { t } from "../src/i18n";
import { clash, inputs, picks as offer, type Pick } from "../src/picker";
import { Picker, suggestionName } from "../src/picker-ui";

const libraries: Libraries<Pick[]> = {
  offer: (folders) => offer(folders, suggestionName),
  Pick: ({ value, onChange }) =>
    value.length === 0 ? (
      <View style={styles.none}>
        <Text style={text.label}>{t("setupLibraries")}</Text>
        <Text style={text.meta}>{t("setupNoFolders")}</Text>
      </View>
    ) : (
      <Picker picks={value} onChange={onChange} />
    ),
  inputs: (value) => inputs(value),
  clash: (value) => clash(value),
};

export default function SetupPage() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return <Setup code={code} libraries={libraries} />;
}

const styles = StyleSheet.create({
  none: { gap: 10 },
});
