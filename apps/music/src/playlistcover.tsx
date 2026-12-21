// A playlist's generated cover (answer 24): a 2x2 of the first four albums' covers (the server's `covers`, MUS-2: the
// first 12 items repeated one album's cover); fewer albums fill the same grid (one album is the whole cover), none
// shows the name on the plain placeholder.
import { View } from "react-native";
import type { Art } from "./api.ts";
import { Cover } from "./ui.tsx";

export function PlaylistCover({
  covers,
  name,
  size,
  round = 8,
}: {
  covers: readonly Art[];
  name: string;
  size: number;
  round?: number;
}) {
  return <Mosaic arts={covers} size={size} title={name} round={round} />;
}

/** Up to four covers as a 2x2 (fewer repeat); one is the whole picture, none the title on the placeholder. The
 * artist page uses it too, for an artist without a picture of its own. */
export function Mosaic({
  arts,
  size,
  title,
  round,
  initials,
}: {
  arts: readonly Art[];
  size: number;
  title: string;
  round: number;
  initials?: boolean;
}) {
  if (arts.length < 2)
    return <Cover art={arts[0] ?? null} size={size} title={title} round={round} initials={initials} />;
  const half = size / 2;
  return (
    <View
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: round,
        overflow: "hidden",
        flexDirection: "row",
        flexWrap: "wrap",
      }}
    >
      {[0, 1, 2, 3].map((i) => (
        <Cover key={i} art={arts[i % arts.length] ?? null} size={half} title="" round={0} />
      ))}
    </View>
  );
}
