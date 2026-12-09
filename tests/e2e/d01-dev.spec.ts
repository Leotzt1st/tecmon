import { spawn, execFile } from "node:child_process";
import { expect, test } from "@playwright/test";

test("pnpm dev inicia a aplicação em loopback e libera os listeners", async ({
  request,
}) => {
  test.setTimeout(30000);
  const child = spawn(
    process.env.ComSpec ?? "cmd.exe",
    ["/d", "/c", "pnpm.cmd", "dev"],
    {
      env: {
        ...process.env,
        TECMON_DEV_STDIN: "1",
        TECMON_HTTP_PORT: "0",
        TECMON_REALTIME_PORT: "0",
        TECMON_WEB_PORT: "0",
        NO_COLOR: "1",
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (data) => {
    output += data.toString();
  });
  child.stderr.on("data", (data) => {
    output += data.toString();
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("close", resolve);
    child.once("error", reject);
  });
  try {
    await expect.poll(() => output, { timeout: 15000 }).toContain("Local:");
    const clean = output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const backend =
      /TECMON HTTP (http:\/\/127\.0\.0\.1:\d+) \| WS (http:\/\/127\.0\.0\.1:\d+)/.exec(
        clean,
      );
    const web = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(clean);
    if (!backend || !web)
      throw new Error("Endereços de loopback não encontrados.");
    const response = await request.get(
      web[1] + "/api/v1/status?version=1&requestId=dev-smoke",
    );
    expect(await response.json()).toMatchObject({
      payload: { available: true },
    });
    child.stdin.end();
    expect(
      await Promise.race([
        closed,
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), 10000).unref(),
        ),
      ]),
    ).toBe(0);
    for (const address of [backend[1], backend[2], web[1]]) {
      await expect(
        fetch(address, { signal: AbortSignal.timeout(1000) }),
      ).rejects.toThrow();
    }
    console.log("TECMON_DEV: HTTP, WebSocket e Vite encerrados");
  } finally {
    if (child.exitCode === null && child.pid) {
      child.stdin.end();
      await new Promise<void>((resolve) =>
        execFile(
          "taskkill",
          ["/pid", String(child.pid), "/t", "/f"],
          { windowsHide: true },
          () => resolve(),
        ),
      );
    }
  }
});
