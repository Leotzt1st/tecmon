import { expect, test, vi } from "vitest";
import { checkStatus } from "../../apps/web/src/status.js";

test("aborta a consulta local sem reenvios ao desmontar", async () => {
  const fetch = vi.fn(
    (_url: string, request: RequestInit) =>
      new Promise((_resolve, reject) => {
        request.signal?.addEventListener(
          "abort",
          () => reject(request.signal?.reason),
          { once: true },
        );
      }),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const controller = new AbortController();
    const result = checkStatus(controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
