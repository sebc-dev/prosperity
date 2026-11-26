import { connect } from 'node:tls';
import { DEFAULT_TIMEOUT_MS, fail, pass, probeUrl, skip } from './check-kit.ts';
import type { CheckSpec, Context, Outcome, Probe } from './check-kit.ts';
import { isGloballyRoutableIPv4 } from './ip-ranges.ts';
import type { TlsProbeResult } from './types.ts';

// Contrôles qui ne valent que sur le vrai réseau. Échec fermé : une erreur, un délai ou une réponse
// inattendue donnent `fail`. Seuls C01 et C11 sont sautés, et seulement en mode local explicite.

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_VALIDITY_DAYS = 14;
const TLS_PORT = 443;

/** C01 : au moins un A, et toutes les adresses globalement routables (claude.ai refuse tout mélange). */
async function checkDns(ctx: Context): Promise<Outcome> {
  if (ctx.options.local) {
    return skip('mode local : DNS public non applicable');
  }
  const addresses = await ctx.deps.resolve4(ctx.base.hostname);
  if (addresses.length === 0) {
    return fail('aucun enregistrement A');
  }
  const unreachable = addresses.filter((address) => !isGloballyRoutableIPv4(address));
  return unreachable.length === 0
    ? pass(`${String(addresses.length)} adresse(s) A publique(s)`)
    : fail(`adresse(s) non routable(s) depuis Internet : ${unreachable.join(', ')}`);
}

/** Connexion refusée par le port : c'est la seule erreur réseau qui prouve que rien n'écoute en clair. */
function isConnectionRefused(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.cause instanceof Error &&
    'code' in error.cause &&
    error.cause.code === 'ECONNREFUSED'
  );
}

function plainHttpOutcome(found: Probe, plain: URL): Outcome {
  const { status } = found;
  if (status >= 300 && status < 400) {
    const target = URL.parse(found.headers.get('location') ?? '', plain);
    return target?.protocol === 'https:' && target.hostname === plain.hostname
      ? pass(`redirigé (${String(status)}) vers https du même hôte`)
      : fail(`redirection (${String(status)}) hors de https sur ${plain.hostname}`);
  }
  if (status < 400 || status === 401 || status >= 500) {
    return fail(`le service répond ${String(status)} en clair`);
  }
  return pass(`accès refusé en clair (${String(status)})`);
}

/** C10 : `http://hôte/mcp` est refusé, ou redirigé vers https sur le même hôte (le jeton ne doit jamais voyager en clair). */
async function checkPlainHttp(ctx: Context): Promise<Outcome> {
  const plain = new URL('/mcp', ctx.base);
  plain.protocol = 'http:';
  try {
    return plainHttpOutcome(await probeUrl(ctx, plain), plain);
  } catch (error) {
    if (isConnectionRefused(error)) {
      return pass('connexion refusée sur le port en clair');
    }
    throw error;
  }
}

/** C11 : chaîne valide pour l'hôte et expiration à plus de 14 jours. */
async function checkTls(ctx: Context): Promise<Outcome> {
  if (ctx.options.local) {
    return skip('mode local : TLS public non applicable');
  }
  const { authorized, validTo } = await ctx.deps.tlsProbe(ctx.base.hostname);
  if (!authorized) {
    return fail('chaîne de certificats non valide pour cet hôte');
  }
  if (validTo === undefined) {
    return fail('aucun certificat présenté');
  }
  const remainingMs = validTo.epochMilliseconds - ctx.deps.clock.now().epochMilliseconds;
  const days = Math.floor(remainingMs / DAY_MS);
  return remainingMs > MIN_VALIDITY_DAYS * DAY_MS
    ? pass(`certificat valide encore ${String(days)} jour(s)`)
    : fail(
        `certificat valide encore ${String(days)} jour(s) (plus de ${String(MIN_VALIDITY_DAYS)} exigés)`,
      );
}

/**
 * Sonde TLS de production : poignée de main sur le port 443 avec SNI, fermée aussitôt. La chaîne est
 * jugée par `socket.authorized` (qui inclut la vérification du nom d'hôte) ; la connexion n'est donc
 * pas coupée sur un certificat invalide, pour pouvoir en lire la date d'expiration.
 */
export function productionTlsProbe(host: string): Promise<TlsProbeResult> {
  return new Promise((resolve, reject) => {
    const socket = connect(
      { host, port: TLS_PORT, servername: host, rejectUnauthorized: false },
      () => {
        const certificate = socket.getPeerX509Certificate();
        resolve({
          authorized: socket.authorized,
          validTo:
            certificate === undefined
              ? undefined
              : Temporal.Instant.fromEpochMilliseconds(certificate.validToDate.getTime()),
        });
        socket.destroy();
      },
    );
    socket.setTimeout(DEFAULT_TIMEOUT_MS, () => {
      socket.destroy(new Error('délai TLS dépassé'));
    });
    socket.on('error', reject);
  });
}

export const NETWORK_CHECKS: Record<'C01' | 'C10' | 'C11', CheckSpec> = {
  C01: { id: 'C01', title: 'DNS : A record IPv4 globalement routable', run: checkDns },
  C10: { id: 'C10', title: 'HTTP en clair refusé ou redirigé vers https', run: checkPlainHttp },
  C11: { id: 'C11', title: 'TLS : chaîne valide, expiration > 14 jours', run: checkTls },
};
