import { expect, test } from "bun:test";
import { ApiError } from "./api.ts";
import {
  afterDone,
  afterWaiting,
  consentAnswered,
  consentAnsweredLately,
  consentDone,
  consentGone,
  consentWaiting,
  rememberAfter,
  takeConsent,
} from "./consent.ts";

test("APP-7: without a browser tab (native) the page opened signed out is kept in memory until done", () => {
  expect(globalThis.sessionStorage).toBeUndefined();
  expect(afterWaiting()).toBeNull();
  rememberAfter("/approve/ap_1");
  expect(afterWaiting()).toBe("/approve/ap_1");
  afterDone();
  expect(afterWaiting()).toBeNull();
});

test("an answered or stale consent does not come back: out of the address bar, kept 10 minutes (staging 28 Nov)", async () => {
  const kept = new Map<string, string>();
  const urls: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.sessionStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  g.location = { pathname: "/oauth/consent", search: "" };
  g.history = { state: null, replaceState: (_: unknown, __: string, url: string) => void urls.push(url) };
  try {
    const cs = "a".repeat(43);
    const t0 = 1_000_000;
    expect(takeConsent(`#cs=${cs}`, t0)).toBe(cs);
    await Bun.sleep(5);
    expect(urls).toEqual(["/oauth/consent"]); // a reload, Back or restored tab finds no cs in the URL
    expect(takeConsent("", t0 + 60_000)).toBe(cs); // the sign-in on the way comes back to it
    expect(consentWaiting(t0 + 60_000)).toBe(true);
    // Answered: the tab forgets it; a reload of the page finds nothing to ask the server for.
    consentDone();
    expect(takeConsent("", t0 + 61_000)).toBeNull();
    expect(consentWaiting(t0 + 61_000)).toBe(false);
    // Left half-way: after 10 minutes `/` stops leading to it, and it is dropped.
    takeConsent(`#cs=${cs}`, t0);
    await Bun.sleep(5);
    expect(consentWaiting(t0 + 10 * 60_000 - 1)).toBe(true);
    expect(consentWaiting(t0 + 10 * 60_000)).toBe(false);
    expect(kept.size).toBe(0);
    // A value kept by the old build (no time) counts as stale.
    kept.set("catodi.consent", cs);
    expect(takeConsent("", t0)).toBeNull();
  } finally {
    delete g.sessionStorage;
    delete g.location;
    delete g.history;
  }
});

test("answered in this tab: a reload or Back in the next 5 minutes says done, a new request clears it", () => {
  const kept = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.sessionStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  try {
    const t0 = 1_000_000;
    expect(consentAnsweredLately(t0)).toBe(false);
    takeConsent(`#cs=${"b".repeat(43)}`, t0);
    consentAnswered(t0);
    expect(takeConsent("", t0 + 1)).toBeNull(); // nothing to ask the server for
    expect(consentAnsweredLately(t0 + 5 * 60_000 - 1)).toBe(true);
    expect(consentAnsweredLately(t0 + 5 * 60_000)).toBe(false);
    takeConsent(`#cs=${"c".repeat(43)}`, t0 + 2);
    expect(consentAnsweredLately(t0 + 3)).toBe(false);
  } finally {
    delete g.sessionStorage;
  }
});

test("only a request that is really gone is forgotten: not a network error, a 5xx or a 401", () => {
  expect(consentGone(new ApiError("oauth.consent-not-found", 404))).toBe(true);
  expect(consentGone(new ApiError("http", 404))).toBe(true);
  expect(consentGone(new ApiError("network", 0))).toBe(false);
  expect(consentGone(new ApiError("server.internal", 500))).toBe(false);
  expect(consentGone(new ApiError("http", 502))).toBe(false);
  expect(consentGone(new ApiError("auth.unauthenticated", 401))).toBe(false);
  expect(consentGone(new Error("boom"))).toBe(false);
});
