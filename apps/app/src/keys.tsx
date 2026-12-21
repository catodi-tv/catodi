// A phone's or tablet's hardware keyboard in the player (an iPad's keyboard, a Bluetooth one, Android): the web
// player's keys (src/player.ts `playerKey`). React Native has no key events there, so an invisible view of the local
// module modules/catodi-keys holds the focus while `active` and names each press as the web's KeyboardEvent.key. Not on
// a TV (its remote is react-native-tvos' `useTVEventHandler`), nor in a build without the module. The web twin is
// keys.web.tsx.
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Platform, StyleSheet } from "react-native";

type NativeProps = { active: boolean; onKey: (e: { nativeEvent: { key: string } }) => void; style: object };
const Catcher =
  !Platform.isTV && requireOptionalNativeModule("CatodiKeys") ? requireNativeView<NativeProps>("CatodiKeys") : null;

export function HardwareKeys({ active, onKey }: { active: boolean; onKey: (key: string) => void }) {
  if (!Catcher) return null;
  return <Catcher active={active} onKey={(e) => onKey(e.nativeEvent.key)} style={styles.catcher} />;
}

const styles = StyleSheet.create({
  catcher: { position: "absolute", width: 1, height: 1, opacity: 0 },
});
