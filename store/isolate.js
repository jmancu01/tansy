// Runs first in the page of the app, before any code of the app exists there.
// The page has no extension APIs. What is left of `chrome` is only timing data,
// and WebRTC is the one way to the network that its security policy cannot close.
for (const name of ["chrome", "RTCPeerConnection", "webkitRTCPeerConnection"])
  if (!delete globalThis[name]) throw new Error("Could not isolate the app.");
