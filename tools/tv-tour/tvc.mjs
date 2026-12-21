// C1 CDP driver: node tvc.mjs '<steps json>'  steps: k:Key  w:ms  s:name  e:<js>   (Catodi app page on localhost:9334).
// Run it through tools/tv-tour/tvc.sh, which mounts .artifacts/c1 as /w/shots.
setTimeout(
  () => {
    console.log("TIMEOUT");
    process.exit(2);
  },
  +(process.env.T || 120000),
);
const steps = JSON.parse(process.argv[2]);
const pages = await (await fetch("http://localhost:9334/json")).json();
const ws = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  pend.get(d.id)?.(d);
};
const send = (method, params = {}) =>
  new Promise((r) => {
    pend.set(++id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
await new Promise((r) => (ws.onopen = r));
const fs = await import("node:fs");
const K = {
  ArrowLeft: [37, "ArrowLeft"],
  ArrowUp: [38, "ArrowUp"],
  ArrowRight: [39, "ArrowRight"],
  ArrowDown: [40, "ArrowDown"],
  Enter: [13, "Enter"],
  Back: [461, "GoBack"],
  Play: [415, "MediaPlay"],
  Pause: [19, "MediaPause"],
};
for (const st of steps) {
  const [cmd, ...rest] = st.split(":");
  const arg = rest.join(":");
  if (cmd === "k") {
    const k = K[arg];
    const b = { windowsVirtualKeyCode: k[0], nativeVirtualKeyCode: k[0], key: k[1], code: k[1] };
    const t = arg === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {};
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...b, ...t });
    if (arg === "Enter") await send("Input.dispatchKeyEvent", { type: "char", ...b, ...t });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...b });
    await new Promise((r) => setTimeout(r, 400));
  } else if (cmd === "w") await new Promise((r) => setTimeout(r, +arg));
  else if (cmd === "s") {
    const r = await send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
    fs.writeFileSync(`/w/shots/${arg}.jpg`, Buffer.from(r.result.data, "base64"));
    console.log("shot", arg);
  } else if (cmd === "e") {
    const r = await send("Runtime.evaluate", { expression: arg, returnByValue: true, awaitPromise: true });
    console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.text ?? r.result));
  }
}
ws.close();
process.exit(0);
