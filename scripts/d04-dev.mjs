import { spawn } from "node:child_process";
import {
  databaseRunning,
  openDatabase,
  runtimeEnvironment,
  stopDatabase,
} from "./d04-db.mjs";
import { scheduleBackups } from "./d04-backup.mjs";

const alreadyRunning = databaseRunning("dev");
const db = await openDatabase("dev");
const stopBackups = scheduleBackups(db, "dev", (ok) => {
  console.log(ok ? "Backup local D04 validado." : "Backup local D04 falhou.");
});
const game = spawn(process.execPath, ["scripts/dev.mjs"], {
  windowsHide: true,
  env: { ...process.env, ...runtimeEnvironment(db), TECMON_DEV_STDIN: "1" },
  stdio: ["pipe", "inherit", "inherit"],
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => game.stdin.end());
try {
  process.exitCode = await new Promise((resolve, reject) => {
    game.once("exit", (code) => resolve(code ?? 1));
    game.once("error", reject);
  });
} finally {
  await stopBackups();
  if (!alreadyRunning) stopDatabase("dev");
}
