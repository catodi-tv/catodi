// Catodi Music's logo row on the shared account screens (packages/account-ui config `Brand`): the wordmark and
// "Music" after the cat (the side nav's mark, as the Catodi sign-in has its own; MUS-18), then the household's name.
import { color, type, Wordmark } from "@catodi/ui-core";
import { StyleSheet, Text, View } from "react-native";
import { MusicGlyph } from "./ui.tsx";

export function MusicBrand({ server }: { server?: string }) {
  return (
    <View style={styles.brand}>
      <MusicGlyph height={33} />
      <View style={styles.name}>
        <Wordmark size={24} />
        <Text style={[type.t2, styles.music]}>Music</Text>
      </View>
      {/* An unnamed household's name is the product's ("Catodi Music"): the logo says it already (tour M3). */}
      {server && server !== "Catodi Music" ? <Text style={[type.body, styles.server]}>{server}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  name: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  music: { fontWeight: "400", color: color.sand },
  server: { color: color.sand, marginLeft: "auto", flexShrink: 1, textAlign: "right" },
});
