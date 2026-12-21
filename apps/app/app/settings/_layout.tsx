import { Slot } from "expo-router";
import { SideFrame } from "../../src/admin-ui";

/** The sidebar mounts once here; the pages come in through the slot (no flash on a click). */
export default function Layout() {
  return (
    <SideFrame kind="settings">
      <Slot />
    </SideFrame>
  );
}
