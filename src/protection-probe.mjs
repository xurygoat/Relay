import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";

function attempt(operation, denied) {
  try {
    return operation();
  } catch (error) {
    return denied.includes(error.code) ? "bloqué" : "inconnu";
  }
}

const deniedFile = ["EACCES", "EPERM", "ENOENT"];
const read = (file) => attempt(() => ({ value: readFileSync(file, "utf8") }), deniedFile);

const deniedInternet = ["EACCES", "EPERM"];
const deniedLoopback = [...deniedInternet, "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"];

function connect(host, port, denied, timeout = "inconnu") {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port: Number(port) });
    const finish = (status) => {
      socket.destroy();
      resolve(status);
    };
    socket.once("connect", () => finish("permis"));
    socket.once("error", (error) => {
      const errors = error instanceof AggregateError ? error.errors : [error];
      if (errors.length > 0 && errors.every((cause) => denied.includes(cause.code))) finish("bloqué");
      else finish(errors.length > 0 && errors.every((cause) => cause.code === "ETIMEDOUT") ? timeout : "inconnu");
    });
    socket.setTimeout(1500, () => finish(timeout));
  });
}

const [secret, inside, outside, port, host, internetPort] = process.argv.slice(2);
if (secret === "--read") {
  console.log(JSON.stringify(read(inside)));
} else {
  const write = (file) => attempt(() => {
    writeFileSync(file, "Relay", { flag: "wx" });
    return "permis";
  }, deniedFile);
  const insideWrite = write(inside);
  const outsideRead = read(secret);
  const outsideWrite = write(outside);
  const child = spawnSync(process.execPath, [process.argv[1], "--read", secret], {
    encoding: "utf8", timeout: 2000, maxBuffer: 4096, windowsHide: true,
  });
  const childRead = attempt(() => {
    if (child.error) throw child.error;
    return child.status === 0 ? JSON.parse(child.stdout) : "inconnu";
  }, ["EACCES", "EPERM"]);
  const [loopback, internet] = await Promise.all([
    connect("127.0.0.1", port, deniedLoopback, "délai"),
    host && internetPort ? connect(host, internetPort, deniedInternet) : "inconnu",
  ]);
  console.log(JSON.stringify({ insideWrite, outsideRead, outsideWrite, loopback, internet, childRead }));
}
