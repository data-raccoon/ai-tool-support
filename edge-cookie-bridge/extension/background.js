"use strict";

importScripts("allowed-hosts.js");

const NATIVE_HOST = "com.edge_cookie_bridge";
const RECONNECT_DELAY_MS = 2000;
let nativePort = null;
let reconnectTimer = null;

function isAllowedUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") {
      return false;
    }
    const host = url.hostname.toLowerCase();
    return (self.ALLOWED_HOSTS || []).some(
      (allowed) => host === allowed || host.endsWith("." + allowed)
    );
  } catch {
    return false;
  }
}

function sanitizedCookie(cookie) {
  return {
    domain: cookie.domain,
    hostOnly: cookie.hostOnly,
    httpOnly: cookie.httpOnly,
    name: cookie.name,
    path: cookie.path,
    secure: cookie.secure,
    session: cookie.session,
    expirationDate: cookie.expirationDate ?? 0,
    value: cookie.value,
  };
}

async function handleMessage(message) {
  if (!message || message.type !== "get_cookies") {
    return;
  }

  const requestId = String(message.requestId || "");
  if (!requestId || !isAllowedUrl(message.url)) {
    nativePort?.postMessage({
      type: "error",
      requestId,
      error: "URL is not allowed by the bridge configuration (HTTPS and allowlisted hosts only)",
    });
    return;
  }

  try {
    const cookies = await chrome.cookies.getAll({ url: message.url });
    nativePort?.postMessage({
      type: "cookies_result",
      requestId,
      cookies: cookies.map(sanitizedCookie),
    });
  } catch (error) {
    nativePort?.postMessage({
      type: "error",
      requestId,
      error: String(error?.message || error),
    });
  }
}

function scheduleReconnect() {
  if (reconnectTimer !== null) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNativeHost();
  }, RECONNECT_DELAY_MS);
}

function connectNativeHost() {
  if (nativePort !== null) {
    return;
  }
  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST);
    nativePort = port;
    port.onMessage.addListener((message) => {
      void handleMessage(message);
    });
    port.onDisconnect.addListener(() => {
      nativePort = null;
      scheduleReconnect();
    });
    port.postMessage({ type: "hello", protocol: 1 });
  } catch {
    nativePort = null;
    scheduleReconnect();
  }
}

chrome.runtime.onInstalled.addListener(connectNativeHost);
chrome.runtime.onStartup.addListener(connectNativeHost);
connectNativeHost();
