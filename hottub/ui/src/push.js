// Notifications on this device (Web Push): the browser side.
//
// The browser gives a "subscription" (an address at its push service plus
// keys); the API keeps it and sends to it.  public/sw.js shows what arrives.
//
// On iPhone and iPad this only works in the app added to the Home Screen
// (iOS 16.4 or later), and permission can only be asked for from a tap.

import { subscribePush, unsubscribePush } from "./api";

const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // iPadOS says it is a Mac

// "android", "ios" or "other": which unblocking steps to show.
export function platform() {
  if (isIos()) return "ios";
  if (/Android/i.test(navigator.userAgent)) return "android";
  return "other";
}

const isInstalled = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;

const supported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// What this device can do:
//   "ready"        notifications can be turned on or off here
//   "install"      iPhone/iPad in Safari: add to the Home Screen first
//   "blocked"      the person (or the browser) has blocked notifications
//   "unsupported"  this browser cannot do it at all
export function pushSupport() {
  if (!supported()) return isIos() && !isInstalled() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return "ready";
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) || navigator.serviceWorker.register("/sw.js");
}

// Start the service worker ahead of the tap, so that turning notifications
// on waits only for the push service.  Asks nothing of the person.
export function prepare() {
  if (supported() && Notification.permission !== "denied") registration().catch(() => {});
}

// This device's subscription, or null.
export async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

// Ask for permission (must be called from a tap), subscribe, and tell the API.
// Returns false if the person said no.
export async function turnOn(publicKey) {
  if ((await Notification.requestPermission()) !== "granted") return false;
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: fromBase64Url(publicKey) };
  let subscription;
  try {
    subscription = await reg.pushManager.subscribe(options);
  } catch (e) {
    // Subscribed before with a different key: start again.
    const old = await reg.pushManager.getSubscription();
    if (!old) throw e;
    await old.unsubscribe();
    subscription = await reg.pushManager.subscribe(options);
  }
  await subscribePush(subscription.toJSON());
  // A notification straight away, so nobody wonders whether it worked.
  try {
    await reg.showNotification("Notifications are on", {
      body: "You'll hear when someone turns the tub on or sets a timer.",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "hottub-notifications-on",
    });
  } catch {
    // Turned on all the same.
  }
  return true;
}

export async function turnOff() {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await unsubscribePush(subscription.endpoint);
  await subscription.unsubscribe();
}

// Remind the API of this device's subscription (it may have been renewed by
// the browser, or dropped by the API).  Quietly does nothing on failure.
export async function refresh() {
  try {
    const subscription = await currentSubscription();
    if (subscription && Notification.permission === "granted") await subscribePush(subscription.toJSON());
  } catch {
    // Not important enough to bother anyone with.
  }
}

function fromBase64Url(text) {
  const base64 = (text + "=".repeat((4 - (text.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}
