import { describe, expect, it } from 'vitest';
import { decidePromotion, decideRevocation } from './governance.ts';
import type { GovernedMember } from './governance.ts';

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BRUNO = '01900000-0000-7000-8000-00000000000b';
const CHLOE = '01900000-0000-7000-8000-00000000000c';

function member(id: string, override: Partial<GovernedMember> = {}): GovernedMember {
  return { id, role: 'member', status: 'active', ...override };
}

const ADMIN_ALICE = member(ALICE, { role: 'admin' });
const ADMIN_CHLOE = member(CHLOE, { role: 'admin' });

describe('decideRevocation : acteur', () => {
  it.each([
    ['un membre ordinaire', member(ALICE)],
    ['un admin révoqué', member(ALICE, { role: 'admin', status: 'revoked' })],
    ['un acteur inconnu', undefined],
  ])('refuse %s (`not-admin`)', (_label, actor) => {
    const decision = decideRevocation({
      actor,
      target: member(BRUNO),
      activeAdminIds: [CHLOE],
    });
    expect(decision).toEqual({ ok: false, error: 'not-admin' });
  });

  it('juge l’acteur avant la cible : un non-admin face à une cible absente reste `not-admin`', () => {
    const decision = decideRevocation({
      actor: member(ALICE),
      target: undefined,
      activeAdminIds: [],
    });
    expect(decision).toEqual({ ok: false, error: 'not-admin' });
  });
});

describe('decideRevocation : cible', () => {
  it('refuse une cible absente (`target-not-found`)', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: undefined,
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: false, error: 'target-not-found' });
  });

  it('refuse une cible déjà révoquée (`already-revoked`)', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: member(BRUNO, { status: 'revoked' }),
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: false, error: 'already-revoked' });
  });

  it('juge la cible révoquée avant la garde du dernier admin', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: member(ALICE, { role: 'admin', status: 'revoked' }),
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: false, error: 'already-revoked' });
  });

  it('accepte la révocation d’un membre ordinaire', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: member(BRUNO),
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: true, value: 'revoke' });
  });
});

describe('decideRevocation : dernier admin', () => {
  it('refuse l’auto-révocation du seul admin actif (`last-admin`)', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: ADMIN_ALICE,
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: false, error: 'last-admin' });
  });

  it('accepte l’auto-révocation quand un autre admin reste actif', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: ADMIN_ALICE,
      activeAdminIds: [ALICE, CHLOE],
    });
    expect(decision).toEqual({ ok: true, value: 'revoke' });
  });

  it('accepte qu’un admin en révoque un autre quand deux admins sont actifs', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: ADMIN_CHLOE,
      activeAdminIds: [ALICE, CHLOE],
    });
    expect(decision).toEqual({ ok: true, value: 'revoke' });
  });

  it('ne tient compte que des admins autres que la cible (liste sans la cible)', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: ADMIN_CHLOE,
      activeAdminIds: [ALICE],
    });
    expect(decision).toEqual({ ok: true, value: 'revoke' });
  });

  it('refuse de révoquer le dernier admin même si l’acteur n’est plus dans la liste', () => {
    const decision = decideRevocation({
      actor: ADMIN_ALICE,
      target: ADMIN_CHLOE,
      activeAdminIds: [CHLOE],
    });
    expect(decision).toEqual({ ok: false, error: 'last-admin' });
  });
});

describe('decidePromotion', () => {
  it('promeut un membre actif', () => {
    const decision = decidePromotion({ actor: ADMIN_ALICE, target: member(BRUNO) });
    expect(decision).toEqual({ ok: true, value: 'promote' });
  });

  it.each([
    ['un membre ordinaire', member(ALICE)],
    ['un admin révoqué', member(ALICE, { role: 'admin', status: 'revoked' })],
    ['un acteur inconnu', undefined],
  ])('refuse %s (`not-admin`)', (_label, actor) => {
    expect(decidePromotion({ actor, target: member(BRUNO) })).toEqual({
      ok: false,
      error: 'not-admin',
    });
  });

  it('refuse une cible absente (`target-not-found`)', () => {
    expect(decidePromotion({ actor: ADMIN_ALICE, target: undefined })).toEqual({
      ok: false,
      error: 'target-not-found',
    });
  });

  it('refuse une cible révoquée (`target-revoked`), même admin', () => {
    const target = member(BRUNO, { role: 'admin', status: 'revoked' });
    expect(decidePromotion({ actor: ADMIN_ALICE, target })).toEqual({
      ok: false,
      error: 'target-revoked',
    });
  });

  it('refuse une cible déjà admin (`already-admin`)', () => {
    expect(decidePromotion({ actor: ADMIN_ALICE, target: ADMIN_CHLOE })).toEqual({
      ok: false,
      error: 'already-admin',
    });
  });
});
