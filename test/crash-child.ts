// Moteur que les tests tuent pour de vrai. Arguments : dossier, scénario JSON.
import { USER } from "../src/engine.ts";
import { open, ready } from "./helpers.ts";
const e = await open(process.argv[2]!, JSON.parse(process.argv[3]!));
e.setMode(USER, "auto");
const id = ready(e);
await e.launch(USER, id);
setInterval(() => { for (const a of e.pending()) e.answer(USER, a.id, true); }, 10);
