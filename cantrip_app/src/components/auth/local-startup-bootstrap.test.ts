import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CantripApiError } from "@/lib/api-client";
import { loadStartingLocalServer } from "./local-startup-bootstrap";

const { getServerBootstrap } = vi.hoisted(() => ({
  getServerBootstrap: vi.fn(),
}));

vi.mock("@/lib/api/account", () => ({ getServerBootstrap }));

class StartupEvents extends EventTarget {
  static current: StartupEvents | undefined;
  close = vi.fn();

  constructor() {
    super();
    StartupEvents.current = this;
  }

  update(data: object) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    );
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("EventSource", StartupEvents);
  StartupEvents.current = undefined;
  getServerBootstrap.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("local development startup connection", () => {
  it("backs off after network failures and returns as soon as bootstrap responds", async () => {
    const bootstrap = { server: { id: "ready-server" } };
    getServerBootstrap
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockRejectedValueOnce(new CantripApiError("Starting", 503))
      .mockResolvedValueOnce(bootstrap);

    const result = loadStartingLocalServer(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(249);
    expect(getServerBootstrap).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getServerBootstrap).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toEqual(bootstrap);
    expect(getServerBootstrap).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    new CantripApiError("Authentication failed", 403),
    new CantripApiError("Incompatible server", 426),
    new TypeError("TLS certificate failed"),
  ])("surfaces %s without retrying", async (error) => {
    getServerBootstrap.mockRejectedValue(error);
    await expect(
      loadStartingLocalServer(new AbortController().signal),
    ).rejects.toBe(error);
    expect(getServerBootstrap).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers from the connection error screen when the server is late", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const status = vi.fn();
    const result = loadStartingLocalServer(
      new AbortController().signal,
      status,
    );
    await vi.advanceTimersByTimeAsync(125_000);
    expect(status).toHaveBeenLastCalledWith({
      kind: "failed",
      message: expect.stringContaining("will keep trying"),
    });
    expect(getServerBootstrap.mock.calls.length).toBeLessThan(32);
    const bootstrap = { server: { id: "late-server" } };
    getServerBootstrap.mockResolvedValue(bootstrap);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual(bootstrap);
    expect(StartupEvents.current?.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps showing connection progress when a late server begins listening", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const status = vi.fn();
    const controller = new AbortController();
    const result = loadStartingLocalServer(controller.signal, status);
    const aborted = expect(result).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(125_000);
    expect(status).toHaveBeenLastCalledWith({
      kind: "failed",
      message: expect.stringContaining("will keep trying"),
    });
    StartupEvents.current?.update({ phase: "preparing" });
    StartupEvents.current?.update({ phase: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toHaveBeenLastCalledWith({
      kind: "loading",
      label: "Connecting to the local server…",
    });
    expect(
      status.mock.calls.filter(([entry]) => entry.kind === "failed"),
    ).toHaveLength(1);
    controller.abort();
    await aborted;
  });

  it("shows a real build beyond the deadline and wakes early when the server listens", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const status = vi.fn();
    const result = loadStartingLocalServer(
      new AbortController().signal,
      status,
    );
    await vi.advanceTimersByTimeAsync(0);
    StartupEvents.current?.update({ phase: "building" });
    await vi.advanceTimersByTimeAsync(125_000);
    expect(status).toHaveBeenLastCalledWith({
      kind: "loading",
      label: "Building the local server…",
    });
    expect(status.mock.calls).toHaveLength(2);
    expect(getServerBootstrap).toHaveBeenCalledTimes(10);
    const bootstrap = { server: { id: "ready-server" } };
    getServerBootstrap.mockResolvedValue(bootstrap);
    StartupEvents.current?.update({ phase: "ready" });
    await expect(result).resolves.toEqual(bootstrap);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns to the regular retry schedule when the launcher stream drops", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const result = loadStartingLocalServer(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    StartupEvents.current?.update({ phase: "building" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getServerBootstrap).toHaveBeenCalledTimes(2);

    const bootstrap = { server: { id: "ready-without-launcher" } };
    getServerBootstrap.mockResolvedValue(bootstrap);
    StartupEvents.current?.dispatchEvent(new Event("error"));
    await expect(result).resolves.toEqual(bootstrap);
    expect(getServerBootstrap).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows an actionable launcher failure and resumes the same attempt on rebuild", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const status = vi.fn();
    const result = loadStartingLocalServer(
      new AbortController().signal,
      status,
    );
    await vi.advanceTimersByTimeAsync(0);
    StartupEvents.current?.update({ phase: "failed", failure: "port" });
    expect(status).toHaveBeenLastCalledWith({
      kind: "failed",
      message: expect.stringContaining("port is already in use"),
    });
    StartupEvents.current?.update({ phase: "building" });
    expect(status).toHaveBeenLastCalledWith({
      kind: "loading",
      label: "Building the local server…",
    });
    const bootstrap = { server: { id: "ready-server" } };
    getServerBootstrap.mockResolvedValue(bootstrap);
    StartupEvents.current?.update({ phase: "ready" });
    await expect(result).resolves.toEqual(bootstrap);
    expect(getServerBootstrap).toHaveBeenCalledTimes(2);
  });

  it("does not overlap a pending bootstrap when the ready event arrives", async () => {
    const controller = new AbortController();
    getServerBootstrap
      .mockRejectedValueOnce(new TypeError("Load failed"))
      .mockImplementationOnce(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      );
    const result = loadStartingLocalServer(controller.signal);
    const aborted = expect(result).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(250);
    StartupEvents.current?.update({ phase: "ready" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getServerBootstrap).toHaveBeenCalledTimes(2);
    controller.abort();
    await aborted;
    expect(StartupEvents.current?.close).toHaveBeenCalledOnce();
  });

  it("cancels a waiting retry when its session is replaced", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const controller = new AbortController();
    const result = loadStartingLocalServer(controller.signal);
    const failure = expect(result).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await failure;
    expect(getServerBootstrap).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
