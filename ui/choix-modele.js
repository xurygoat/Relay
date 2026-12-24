export const INHERIT = "__inherit__";

export function modelLabel(model) {
  if (model === "auto") return "Automatique";
  if (model === "") return "Modèle par défaut";
  return /^(haiku|sonnet|opus)$/.test(model) ? model[0].toUpperCase() + model.slice(1) : model;
}

export function agentChoice(agent, names = {}) {
  const tool = names[agent.tool] ?? agent.tool;
  const model = agent.model ? modelLabel(agent.model) : (agent.routingReason ? "modèle par défaut" : "");
  const effort = { low: "bas", medium: "moyen", high: "haut" }[agent.effort];
  return [tool, model, effort && `effort ${effort}`].filter(Boolean).join(" · ");
}

export function routingNote(el, agent, names) {
  return el("p", { className: "muted", textContent: `${agentChoice(agent, names)}. ${agent.routingReason ?? ""}`.trim() });
}

export function retryControls(el, button, task, names, paused) {
  const retry = task.routingRetry;
  if (!retry) return null;
  return el("div", {},
    routingNote(el, retry.agent, names),
    !paused && el("div", { className: "row" }, button("Accepter le nouveau choix", "acceptRoutingRetry",
      { task: task.id, token: retry.token }, "main-action")));
}
