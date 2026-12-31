// The web app's one <video>, shared by every player (the native twin is Video.tsx's one player). Safari plays sound
// only on an element a press has reached, and loading a stream takes longer than a press counts: a new element per
// player was refused on the next episode and on every stream the player opened again by itself. So the element stays,
// and each press anywhere on the page reaches it while it is empty; once is enough for its whole life.

let one: HTMLVideoElement | null = null;

export function webVideo(): HTMLVideoElement {
  if (one) return one;
  one = document.createElement("video");
  one.playsInline = true;
  // Safari offers AirPlay for this element (WebKit's attribute; allowed by default, said here so no later switch-off
  // of remote playback or wrapper drops it unnoticed). HLS plays natively there, so AirPlay hands the URL to the
  // Apple TV.
  one.setAttribute("x-webkit-airplay", "allow");
  one.dataset.testid = "video";
  Object.assign(one.style, { width: "100%", height: "100%", background: "#000" });
  return one;
}

/** Called once, at the app's start: the press on Play happens before the player's page is there. */
export function unlockOnPress() {
  const press = () => {
    const v = webVideo();
    if (v.networkState === v.NETWORK_EMPTY) v.load();
  };
  for (const kind of ["click", "touchend", "keydown"]) document.addEventListener(kind, press, true);
}
