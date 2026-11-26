import { fail, skip } from './check-kit.ts';
import type { CheckSpec, Context, Outcome } from './check-kit.ts';

// Squelette du tracer : les contrôles qui ne valent que sur le vrai réseau échouent fermé tant qu'ils
// ne sont pas écrits (jamais de `pass` par défaut). Le mode local saute seulement DNS et TLS.

const unwritten = (): Outcome => fail('contrôle pas encore écrit (échec fermé)');

function checkDns(ctx: Context): Promise<Outcome> {
  return Promise.resolve(
    ctx.options.local ? skip('mode local : DNS public non applicable') : unwritten(),
  );
}

function checkPlainHttp(): Promise<Outcome> {
  return Promise.resolve(unwritten());
}

function checkTls(ctx: Context): Promise<Outcome> {
  return Promise.resolve(
    ctx.options.local ? skip('mode local : TLS public non applicable') : unwritten(),
  );
}

export const NETWORK_CHECKS: Record<'C01' | 'C10' | 'C11', CheckSpec> = {
  C01: { id: 'C01', title: 'DNS : A record IPv4 globalement routable', run: checkDns },
  C10: { id: 'C10', title: 'HTTP en clair refusé ou redirigé vers https', run: checkPlainHttp },
  C11: { id: 'C11', title: 'TLS : chaîne valide, expiration > 14 jours', run: checkTls },
};
