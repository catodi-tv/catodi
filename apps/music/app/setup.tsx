// First run (auth spec §8): the shared setup of packages/account-ui, with Catodi Music's libraries: the music folders
// under /media, each ticked as one library named like the folder. Setup signs this device in; src/route.ts then goes
// on to Admin, where the first scan runs.
import { type Libraries, Setup } from "@catodi/account-ui";
import { Check, type } from "@catodi/ui-core";
import { useLocalSearchParams } from "expo-router";
import { Text, View } from "react-native";
import { t } from "../src/i18n";
import { type FolderPick, folderPicks, libraryInputs } from "../src/links";

type Ticked = { folders: FolderPick[]; on: Set<string> };

const libraries: Libraries<Ticked> = {
  offer: (folders) => {
    const picks = folderPicks(folders);
    return { folders: picks, on: new Set(picks.map((p) => p.path)) };
  },
  Pick: ({ value, onChange }) => (
    <View style={{ gap: 10 }}>
      <Text style={type.label}>{t("musicSetupFolders")}</Text>
      {value.folders.length === 0 ? <Text style={type.meta}>{t("setupNoFolders")}</Text> : null}
      {value.folders.map((f) => (
        <Check
          key={f.path}
          label={f.name}
          detail={f.shown}
          checked={value.on.has(f.path)}
          onChange={(v) =>
            onChange({
              folders: value.folders,
              on: new Set(v ? [...value.on, f.path] : [...value.on].filter((p) => p !== f.path)),
            })
          }
        />
      ))}
    </View>
  ),
  inputs: (value) => libraryInputs(value.folders, value.on),
};

export default function SetupPage() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return <Setup code={code} libraries={libraries} />;
}
