import type { Evidence, Mode, Proof, Task } from "./types.ts";

export interface CommandProof {
  kind: "command";
  file: string;
  args: string[];
  timeoutMs: number;
  label: string;
}

export type RecordedEvidence = Evidence & { proofIndex?: number; at?: string };
type ContractProof = Proof | CommandProof;
const MISSING = "non disponible";

export function needsConsent(mode: Mode, protectionVerified: boolean): boolean {
  return mode === "manual" || !protectionVerified;
}

function label(proof: ContractProof): string {
  if (proof.kind === "command") return proof.label;
  if (proof.kind === "manual") return proof.description;
  return `${proof.path} contient « ${proof.text} »`;
}

function sameProof(a: ContractProof, b: ContractProof): boolean {
  if (a.kind === "command" && b.kind === "command") {
    return a.label === b.label && a.file === b.file && a.timeoutMs === b.timeoutMs
      && a.args.length === b.args.length && a.args.every((arg, index) => arg === b.args[index]);
  }
  if (a.kind === "file_contains" && b.kind === "file_contains") return a.path === b.path && a.text === b.text;
  return a.kind === "manual" && b.kind === "manual" && a.description === b.description;
}

export function evidenceView(task: Task, fingerprint: string) {
  const proofs: ContractProof[] = task.contracts[(task.acceptedVersion || task.contracts.length) - 1]?.proofs ?? [];
  return proofs.map((proof, proofIndex) => {
    const evidence = task.acceptedVersion ? task.evidence.findLast((entry: RecordedEvidence) => {
      if (entry.kind !== "check") return false;
      const recordedProofs: ContractProof[] = task.contracts[entry.contractVersion - 1]?.proofs ?? [];
      if (entry.proofIndex !== undefined) {
        const recordedProof = recordedProofs[entry.proofIndex];
        return !!recordedProof && sameProof(proof, recordedProof)
          && (entry.proofIndex === proofIndex || (entry.contractVersion !== task.acceptedVersion
            && recordedProofs.filter((p) => sameProof(p, proof)).length === 1
            && proofs.filter((p) => sameProof(p, proof)).length === 1));
      }
      // L'ancien journal identifie une vérification par son détail.
      if (proof.kind === "command" || entry.detail !== label(proof)) return false;
      const matches = recordedProofs.filter((p) => p.kind !== "command" && label(p) === entry.detail);
      return matches.length === 1 && sameProof(proof, matches[0]!)
        && proofs.filter((p) => p.kind !== "command" && label(p) === entry.detail).length === 1;
    }) as RecordedEvidence | undefined : undefined;
    const ok = proof.kind === "manual" ? null : evidence?.ok ?? null;
    const stale = evidence && (evidence.contractVersion !== task.acceptedVersion || evidence.fingerprint !== fingerprint);
    const status = stale && proof.kind !== "manual" ? "obsolète"
      : ok === null ? "non testé" : ok ? "réussi" : "échoué";
    return {
      proofIndex, kind: proof.kind, label: label(proof), status, ok,
      by: evidence?.by ?? MISSING, at: evidence?.at ?? MISSING,
      contractVersion: evidence?.contractVersion ?? null,
      fingerprint: evidence?.fingerprint ?? MISSING, detail: evidence?.detail ?? MISSING,
    };
  });
}
