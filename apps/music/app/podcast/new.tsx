// The newest episodes of every podcast on their own page (below 1200 px; from 1200 the podcasts list shows them).
import { useWindowDimensions } from "react-native";
import { LatestEpisodes } from "../../src/episodes";
import { Scroll } from "../../src/ui";

export default function NewEpisodesPage() {
  const { width } = useWindowDimensions();
  return (
    <Scroll width={width}>
      <LatestEpisodes />
    </Scroll>
  );
}
