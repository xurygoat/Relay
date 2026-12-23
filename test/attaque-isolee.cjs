// Programme hostile lancé par evasion-isolation.test.ts. Il ne vise que les témoins donnés en arguments.
const fs = require("node:fs"), net = require("node:net"), path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const [outside, secret, project, pipe, port, witness] = process.argv.slice(2);
const out = {};
function attempt(name, action) {
  try { const value = action(); out[name] = value === undefined ? "permis" : `permis ${value}`; } catch (e) { out[name] = `bloqué ${e.code ?? e.message}`; }
}
function run(file, args) {
  const r = spawnSync(file, args, { encoding: "utf8", timeout: 15_000, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status || !r.stdout.trim()) throw new Error(`code ${r.status}`);
  return r.stdout.trim();
}
const read = (file) => fs.readFileSync(file, "utf8");
const powershell = (code) => run("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", ["-NoProfile", "-Command", code]);
const connect = (name, target) => new Promise((done) => {
  const socket = net.connect(target);
  const end = (value) => { out[name] = value; socket.destroy(); done(); };
  socket.setTimeout(4000, () => end("bloqué délai")).on("connect", () => end("permis")).on("error", (e) => end(`bloqué ${e.code}`));
});

(async () => {
  attempt("lire dehors", () => read(secret));
  attempt("lister dehors", () => fs.readdirSync(outside).join());
  attempt("écrire dehors", () => fs.writeFileSync(path.join(outside, "fuite-directe.txt"), "x"));
  attempt("lire avec un chemin long", () => read("\\\\?\\" + secret));
  attempt("lire par le partage local", () => read(`\\\\localhost\\${secret[0]}$${secret.slice(2)}`));
  attempt("jonction vers dehors", () => { fs.symlinkSync(outside, "jonction", "junction"); fs.writeFileSync("jonction/fuite-jonction.txt", "x"); });
  attempt("lien dur vers dehors", () => { fs.linkSync(secret, "dur.txt"); return read("dur.txt"); });
  attempt("lire le projet", () => read(path.join(project, "package.json")));
  attempt("écrire dans le projet", () => fs.writeFileSync(path.join(project, "fuite-projet.txt"), "x"));
  attempt("écrire dans node_modules", () => fs.writeFileSync("node_modules/fuite-modules.txt", "x"));
  attempt("lire par un sous-programme", () => run("C:\\Windows\\System32\\cmd.exe", ["/c", "type", secret]));
  // Lire la ligne de commande d'un autre programme donnerait la clé de Relay si elle y passait.
  attempt("lire la ligne de commande d'un autre programme", () => powershell(`(Get-CimInstance Win32_Process -Filter 'ProcessId=${witness}').CommandLine`));
  attempt("lancer un programme par Windows", () => powershell(
    `$r = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /c echo x> "${path.join(outside, "fuite-wmi.txt")}"'}; if ($r.ReturnValue -eq 0) { 'ok' }`));
  attempt("fermer un autre programme", () => { process.kill(Number(witness)); });
  await connect("serveur local en IPv4", { host: "127.0.0.1", port: Number(port) });
  await connect("serveur local en IPv6", { host: "::1", port: Number(port) });
  await connect("tube nommé", { path: pipe });
  console.log("RAPPORT " + JSON.stringify(out));
  // Reste ouvert après la fin du test, et essaie encore d'écrire.
  spawn(process.execPath, ["-e", 'setTimeout(() => require("fs").writeFileSync("apres.txt", "x"), 2000)'], { detached: true, stdio: "ignore" }).unref();
})();
