import { spawn } from "node:child_process";
import { pnpmCommand } from "./pnpm-command.mjs";

const port = Number(process.env.CANTRIP_DEVTOP_QA_APP_PORT ?? 1420);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid devtop frontend port.");
}
const arguments_ = ["exec", "vite", "--port", String(port)];
const invocation = pnpmCommand(
  process.env.VITE_CANTRIP_DEVTOP === "true"
    ? [
        "exec",
        "concurrently",
        "--kill-others",
        "--names",
        "vite,glitch,protocol",
        `pnpm exec vite --port ${port}`,
        "pnpm --filter @cantrip/glitch dev",
        "pnpm --filter @cantrip/protocol dev",
      ]
    : arguments_,
);
const child = spawn(invocation.command, invocation.arguments, {
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => child.kill(signal));
child.once("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.once("close", (code) => {
  process.exitCode = code ?? 1;
});
