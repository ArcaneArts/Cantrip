import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CantripApiError } from "@/lib/api-client";
import { loadStartingLocalServer } from "./local-startup-bootstrap";

const { getServerBootstrap } = vi.hoisted(() => ({
  getServerBootstrap: vi.fn(),
}));

vi.mock("@/lib/api/account", () => ({ getServerBootstrap }));

beforeEach(() => {
  vi.useFakeTimers();
  getServerBootstrap.mockReset();
});

afterEach(() => vi.useRealTimers());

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

  it("ends the startup attempt after two minutes of connection failures", async () => {
    getServerBootstrap.mockRejectedValue(new TypeError("Load failed"));
    const result = loadStartingLocalServer(new AbortController().signal);
    const failure = expect(result).rejects.toThrow(
      "The local server did not respond within 2 minutes.",
    );
    await vi.advanceTimersByTimeAsync(120_000);
    await failure;
    expect(getServerBootstrap.mock.calls.length).toBeGreaterThan(10);
    expect(vi.getTimerCount()).toBe(0);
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
