// One podcast on its own page (below 1200 px; from 1200 the list shows it beside itself).
import { router, useLocalSearchParams } from "expo-router";
import { useWindowDimensions } from "react-native";
import { PodcastShow } from "../../src/podcast-show";
import { backOr } from "../../src/shell";
import { Scroll } from "../../src/ui";

export default function PodcastPage() {
  const { pc } = useLocalSearchParams<{ pc: string }>();
  const { width } = useWindowDimensions();
  return (
    <Scroll width={width}>
      <PodcastShow pc={pc} onOpen={(id) => router.replace(`/podcast/${id}` as never)} onGone={backOr("/podcasts")} />
    </Scroll>
  );
}
