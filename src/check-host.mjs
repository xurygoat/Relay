// Attend l'accord de Relay sur stdin avant de lancer le test : il est alors déjà dans son groupe de processus.
import { spawn } from "node:child_process";

let line = "";
for await (const part of process.stdin) line += part;
if (!line) process.exit(1);
const { file, args } = JSON.parse(line);
const child = spawn(file, args, { stdio: ["ignore", "inherit", "inherit"], shell: false, windowsHide: true });
child.on("error", (e) => {
  console.error(e.code === "ENOENT" ? `Programme introuvable : ${file}` : e.message);
  process.exitCode = 127;
});
child.on("exit", (code) => { process.exitCode = code ?? 1; });
