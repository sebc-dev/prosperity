import { describe, expect, it } from 'vitest';
import {
  acceptsSignCounter,
  challengeExpiry,
  challengeFromClientData,
  passkeyState,
} from './passkey.ts';

/** `clientDataJSON` tel que l'envoie un navigateur : JSON UTF-8 en base64url sans remplissage. */
function clientData(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('acceptsSignCounter', () => {
  it.each([
    { stored: 0, received: 0, accepted: true },
    { stored: 5, received: 6, accepted: true },
    { stored: 0, received: 3, accepted: true },
    { stored: 5, received: 5, accepted: false },
    { stored: 5, received: 4, accepted: false },
    { stored: 5, received: 0, accepted: false },
    { stored: 0, received: -1, accepted: false },
    { stored: 0, received: 1, accepted: true },
  ])('($stored, $received) → $accepted', ({ stored, received, accepted }) => {
    expect(acceptsSignCounter(stored, received)).toBe(accepted);
  });
});

describe('passkeyState', () => {
  it('une passkey sans date de désactivation est active', () => {
    expect(passkeyState(undefined)).toBe('active');
  });

  it('une passkey désactivée à un instant donné est désactivée', () => {
    expect(passkeyState(Temporal.Instant.from('2026-01-01T00:00:00Z'))).toBe('disabled');
  });
});

describe('challengeExpiry', () => {
  it('un défi expire exactement 5 minutes après son émission', () => {
    const issued = Temporal.Instant.from('2026-06-01T12:00:00Z');
    expect(challengeExpiry(issued).toString()).toBe('2026-06-01T12:05:00Z');
  });
});

describe('challengeFromClientData', () => {
  it('lit le défi du clientDataJSON', () => {
    expect(challengeFromClientData(clientData({ type: 'webauthn.get', challenge: 'abc_-' }))).toBe(
      'abc_-',
    );
  });

  it('décode l’UTF-8 et les caractères base64url `-` et `_`', () => {
    // `???` donne `_` et `~~~` donne `-` en base64url (groupes de 3 octets alignés par le préfixe).
    const encoded = clientData({ challenge: 'a???~~~', origin: 'https://é.test' });
    expect(encoded).toContain('_');
    expect(encoded).toContain('-');
    expect(challengeFromClientData(encoded)).toBe('a???~~~');
  });

  it.each([
    { name: 'base64 invalide', input: '***' },
    { name: 'UTF-8 invalide', input: Buffer.from([0xff, 0xfe, 0xfd]).toString('base64url') },
    {
      name: 'UTF-8 invalide au milieu d’un JSON par ailleurs valide',
      input: Buffer.concat([
        Buffer.from('{"challenge":"'),
        Buffer.from([0xff]),
        Buffer.from('"}'),
      ]).toString('base64url'),
    },
    { name: 'JSON invalide', input: Buffer.from('pas du json').toString('base64url') },
    { name: 'JSON qui n’est pas un objet', input: clientData('texte') },
    { name: 'JSON null', input: clientData(null) },
    { name: 'objet sans défi', input: clientData({ type: 'webauthn.get' }) },
    { name: 'défi qui n’est pas un texte', input: clientData({ challenge: 42 }) },
  ])('refuse $name', ({ input }) => {
    expect(challengeFromClientData(input)).toBeUndefined();
  });
});
