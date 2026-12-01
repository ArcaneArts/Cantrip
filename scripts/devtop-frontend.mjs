import { spawn } from "node:child_process";
import { pnpmCommand } from "./pnpm-command.mjs";

const arguments_ = ["exec", "vite", "--port", "1420"];
const invocation = pnpmCommand(
  process.env.VITE_CANTRIP_DEVTOP === "true"
    ? [
        "exec",
        "concurrently",
        "--kill-others",
        "--names",
        "vite,glitch,protocol",
        "pnpm exec vite --port 1420",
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
