import type { Clock } from '../../shared/clock.ts';

/** Issue d'un contrôle : `skip` n'existe que pour un contrôle non applicable (mode local, pas de jeton). */
export type VerdictStatus = 'pass' | 'warn' | 'fail' | 'skip';

/** Verdict d'un contrôle de conformité ; `id` va de `C01` à `C12`, dans l'ordre du tableau de la recherche. */
export interface Verdict {
  readonly id: string;
  readonly title: string;
  readonly status: VerdictStatus;
  readonly detail: string;
  readonly durationMs: number;
}

/** Signature de `fetch` injectée (le `fetch` global en production, un faux en test). */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Ce que la sonde TLS apprend de la poignée de main : la chaîne est-elle valide pour l'hôte, jusqu'à quand. */
export interface TlsProbeResult {
  readonly authorized: boolean;
  /** Fin de validité du certificat de l'hôte ; `undefined` si le serveur n'en a pas présenté. */
  readonly validTo: Temporal.Instant | undefined;
}

/** Tout ce que les contrôles tirent du monde extérieur : réseau, DNS, TLS et horloge. */
export interface DiagnosticDeps {
  readonly fetch: FetchLike;
  readonly resolve4: (host: string) => Promise<readonly string[]>;
  readonly tlsProbe: (host: string) => Promise<TlsProbeResult>;
  readonly clock: Clock;
}

/** Réglages d'un passage du diagnostic. */
export interface DiagnosticOptions {
  /** Mode local explicite : l'application est jointe sans DNS ni TLS publics, ces deux contrôles sont sautés. */
  readonly local: boolean;
  /** Jeton d'accès pour le contrôle C12 ; n'est jamais écrit dans un rapport. */
  readonly token?: string;
  /** `client_id` CIMD à essayer en C08 ; défaut : le client statique `claude-web`. */
  readonly cimdClientId?: string;
  /** Délai de chaque requête réseau, en millisecondes ; défaut : 10 s (limite de claude.ai). */
  readonly timeoutMs?: number;
}
