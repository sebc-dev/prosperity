import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertionFor } from '../../../../test/support/admin-session-harness.ts';
import {
  ADMIN_ID,
  ADMIN_ORIGIN,
  MEMBER_ID,
  NOW,
  OTHER_ADMIN_ID,
  stepUpHarness,
} from '../../../../test/support/step-up-harness.ts';
import type { StepUpHarness } from '../../../../test/support/step-up-harness.ts';
import { startStepUp, verifyStepUp } from './step-up.ts';

const ADMIN = { memberId: ADMIN_ID, role: 'admin' } as const;
type Act = Parameters<typeof startStepUp>[2];

const CREATE: Act = {
  action: 'invitation.create',
  params: { emailLabel: 'a@x.test', displayName: 'A' },
};

function sha256(text: string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(text, 'utf8').digest());
}

/** Émet un nonce pour l'acte puis rend l'assertion du membre `answeringId` qui y répond. */
async function issued(
  h: StepUpHarness,
  act: Act,
  answeringId: string = ADMIN_ID,
  actor: { memberId: string; role: 'admin' } = ADMIN,
) {
  const started = await startStepUp(h.deps, actor, act);
  if (!started.ok) {
    throw new Error(`step-up refusé : ${started.error}`);
  }
  return assertionFor(started.value.challenge, answeringId);
}

describe('startStepUp', () => {
  it('stocke le nonce avec le membre, l’action, le condensat du JSON canonique et 2 minutes de vie', async () => {
    const h = stepUpHarness();

    const started = await startStepUp(h.deps, ADMIN, {
      action: 'invitation.create',
      params: { b: '2', a: '1' },
    });

    expect(started).toEqual({ ok: true, value: { challenge: 'nonce-1' } });
    expect(h.nonces).toEqual([
      {
        nonce: 'nonce-1',
        memberId: ADMIN_ID,
        action: 'invitation.create',
        paramsHash: sha256('{"a":"1","b":"2"}'),
        expiresAt: NOW.add({ minutes: 2 }),
        consumed: false,
      },
    ]);
  });

  it('limite la demande aux passkeys actives de l’admin', async () => {
    const h = stepUpHarness();

    await startStepUp(h.deps, ADMIN, CREATE);

    expect(h.allowLists).toEqual([[`credential-${ADMIN_ID}`]]);
  });

  it('refuse un membre qui n’est pas admin sans rien stocker', async () => {
    const h = stepUpHarness();

    const started = await startStepUp(h.deps, { memberId: MEMBER_ID, role: 'admin' }, CREATE);

    expect(started).toEqual({ ok: false, error: 'not-admin' });
    expect(h.nonces).toEqual([]);
    expect(h.allowLists).toEqual([]);
  });

  it('refuse un admin sans passkey active sans rien stocker', async () => {
    const h = stepUpHarness({ withoutPasskey: [ADMIN_ID] });

    const started = await startStepUp(h.deps, ADMIN, CREATE);

    expect(started).toEqual({ ok: false, error: 'no-passkey' });
    expect(h.nonces).toEqual([]);
  });
});

describe('verifyStepUp : acceptation', () => {
  it('accepte l’assertion liée à l’acte, la vérifie contre l’origine d’admin et note l’usage', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);

    const verified = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(verified).toEqual({ ok: true, value: undefined });
    expect(h.verifications).toHaveLength(1);
    expect(h.verifications[0]?.expectedChallenge).toBe('nonce-1');
    expect(h.verifications[0]?.expectedOrigin).toBe(ADMIN_ORIGIN);
    expect(h.verifications[0]?.credential.id).toBe(`credential-${ADMIN_ID}`);
    expect(h.uses).toEqual([
      { credentialId: `credential-${ADMIN_ID}`, counter: 6, usedAt: NOW.toString() },
    ]);
  });

  it('ne dépend pas de l’ordre des clés des paramètres', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, { action: 'a.b', params: { x: '1', y: '2' } });

    const verified = await verifyStepUp(
      h.deps,
      ADMIN,
      { action: 'a.b', params: { y: '2', x: '1' } },
      assertion,
    );

    expect(verified.ok).toBe(true);
  });

  it('accepte à 1 min 59 s', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);
    h.clock.advance({ minutes: 1, seconds: 59 });

    const verified = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(verified.ok).toBe(true);
  });
});

describe('verifyStepUp : refus liés au nonce', () => {
  it('refuse un nonce rejoué : la seconde présentation échoue', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);
    await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    const replay = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(replay).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toHaveLength(1);
  });

  it('refuse une action différente de celle du nonce', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);

    const verified = await verifyStepUp(
      h.deps,
      ADMIN,
      { action: 'invitation.revoke', params: CREATE.params },
      assertion,
    );

    expect(verified).toEqual({ ok: false, error: 'action-mismatch' });
    expect(h.verifications).toEqual([]);
  });

  it('refuse des paramètres modifiés après l’émission', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);

    const verified = await verifyStepUp(
      h.deps,
      ADMIN,
      { action: CREATE.action, params: { ...CREATE.params, displayName: 'B' } },
      assertion,
    );

    expect(verified).toEqual({ ok: false, error: 'params-mismatch' });
    expect(h.verifications).toEqual([]);
  });
});

describe('verifyStepUp : échéance et nonce inconnu', () => {
  it('refuse un nonce de 2 min 01 s, et à 2 min pile', async () => {
    const stale = stepUpHarness();
    const late = stepUpHarness();
    const staleAssertion = await issued(stale, CREATE);
    const lateAssertion = await issued(late, CREATE);
    stale.clock.advance({ minutes: 2, seconds: 1 });
    late.clock.advance({ minutes: 2 });

    expect(await verifyStepUp(stale.deps, ADMIN, CREATE, staleAssertion)).toEqual({
      ok: false,
      error: 'challenge-invalid',
    });
    expect(await verifyStepUp(late.deps, ADMIN, CREATE, lateAssertion)).toEqual({
      ok: false,
      error: 'challenge-invalid',
    });
  });

  it('refuse un nonce inconnu et un clientDataJSON sans défi', async () => {
    const h = stepUpHarness();
    const unknown = assertionFor('defi-jamais-emis', ADMIN_ID);
    const noChallenge = {
      ...unknown,
      response: { ...unknown.response, clientDataJSON: 'pas-du-json' },
    };

    expect(await verifyStepUp(h.deps, ADMIN, CREATE, unknown)).toEqual({
      ok: false,
      error: 'challenge-invalid',
    });
    expect(await verifyStepUp(h.deps, ADMIN, CREATE, noChallenge)).toEqual({
      ok: false,
      error: 'challenge-invalid',
    });
  });

  it('refuse un nonce émis pour un autre membre', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE, OTHER_ADMIN_ID, {
      memberId: OTHER_ADMIN_ID,
      role: 'admin',
    });

    const verified = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(verified).toEqual({ ok: false, error: 'wrong-member' });
  });
});

describe('verifyStepUp : refus liés à l’acteur et à la passkey', () => {
  it('refuse l’assertion d’une passkey d’un autre membre', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE, OTHER_ADMIN_ID);

    const verified = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(verified).toEqual({ ok: false, error: 'passkey-not-owned' });
    expect(h.verifications).toEqual([]);
  });

  it('refuse une session qui n’est pas admin, sans consommer le nonce', async () => {
    const h = stepUpHarness();
    const assertion = await issued(h, CREATE);

    const verified = await verifyStepUp(
      h.deps,
      { memberId: MEMBER_ID, role: 'admin' },
      CREATE,
      assertion,
    );

    expect(verified).toEqual({ ok: false, error: 'not-admin' });
    expect(h.nonces.map((nonce) => nonce.consumed)).toEqual([false]);
  });

  it('refuse une passkey inconnue et une passkey désactivée', async () => {
    const unknown = stepUpHarness();
    const disabled = stepUpHarness({ disabledFor: [ADMIN_ID] });
    const unknownAssertion = await issued(unknown, CREATE);
    const disabledAssertion = await issued(disabled, CREATE);

    expect(
      await verifyStepUp(unknown.deps, ADMIN, CREATE, { ...unknownAssertion, id: 'inconnue' }),
    ).toEqual({ ok: false, error: 'unknown-passkey' });
    expect(await verifyStepUp(disabled.deps, ADMIN, CREATE, disabledAssertion)).toEqual({
      ok: false,
      error: 'passkey-disabled',
    });
  });

  it('refuse une assertion non vérifiée : elle brûle son nonce et rien n’est noté', async () => {
    const h = stepUpHarness({ verification: { verified: false } });
    const assertion = await issued(h, CREATE);

    const first = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);
    const second = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(first).toEqual({ ok: false, error: 'verification-failed' });
    expect(second).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.uses).toEqual([]);
  });

  it('refuse un compteur de signature qui ne progresse pas', async () => {
    const h = stepUpHarness({ verification: { verified: true, newCounter: 5 } });
    const assertion = await issued(h, CREATE);

    const verified = await verifyStepUp(h.deps, ADMIN, CREATE, assertion);

    expect(verified).toEqual({ ok: false, error: 'counter-regression' });
    expect(h.uses).toEqual([]);
  });
});
