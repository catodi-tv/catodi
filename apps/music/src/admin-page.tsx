// One admin sub-page (Admin → Requests and its target pages): the page heading, the way back, and the content with
// the form spacing of the shared screens.
import { Button, space, type } from "@catodi/ui-core";
import type { Href } from "expo-router";
import type { ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { t } from "./i18n";
import { backOr } from "./shell";
import { Scroll } from "./ui";

export function AdminSubPage({ title, back, children }: { title: string; back: Href; children: ReactNode }) {
  const { width } = useWindowDimensions();
  return (
    <Scroll width={width}>
      <View style={{ gap: space[4], maxWidth: 960 }}>
        {/* A phone's page has the shell's Back already. */}
        {width < 768 ? null : (
          <View style={{ alignSelf: "flex-start" }}>
            <Button label={t("back")} icon="back" variant="outline" onPress={backOr(back)} />
          </View>
        )}
        <Text role="heading" aria-level={1} style={[type.t1, { fontSize: width < 768 ? 26 : 30 }]}>
          {title}
        </Text>
        {children}
      </View>
    </Scroll>
  );
}
