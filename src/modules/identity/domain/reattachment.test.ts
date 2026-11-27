import { describe, expect, it } from 'vitest';
import {
  REATTACHMENT_DEFAULT_HOURS,
  REATTACHMENT_MAX_HOURS,
  REATTACHMENT_MIN_HOURS,
  RESCUE_LINK_HOURS,
  decideLinkPurpose,
  linkExpiry,
  validateLinkDuration,
} from './reattachment.ts';

describe('durées des liens de rattachement', () => {
  it('fixe 24 h par défaut, de 1 h à 7 j, et 1 h pour la commande de secours', () => {
    expect(REATTACHMENT_DEFAULT_HOURS).toBe(24);
    expect(REATTACHMENT_MIN_HOURS).toBe(1);
    expect(REATTACHMENT_MAX_HOURS).toBe(168);
    expect(RESCUE_LINK_HOURS).toBe(1);
  });

  it('accepte les deux bornes et la valeur par défaut', () => {
    expect(validateLinkDuration(1)).toEqual({ ok: true, value: 1 });
    expect(validateLinkDuration(24)).toEqual({ ok: true, value: 24 });
    expect(validateLinkDuration(168)).toEqual({ ok: true, value: 168 });
  });

  it('refuse 0 h et 169 h', () => {
    expect(validateLinkDuration(0)).toEqual({ ok: false, error: 'invalid-duration' });
    expect(validateLinkDuration(169)).toEqual({ ok: false, error: 'invalid-duration' });
  });

  it('refuse un négatif, une fraction et une valeur non finie', () => {
    for (const hours of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateLinkDuration(hours)).toEqual({ ok: false, error: 'invalid-duration' });
    }
  });
});

describe('objet d’un lien selon l’état du membre', () => {
  it('un membre actif reçoit un lien de nouvel appareil', () => {
    expect(decideLinkPurpose('active', 'new_device')).toEqual({ ok: true, value: 'new_device' });
  });

  it('un membre révoqué ne reçoit pas de lien de nouvel appareil', () => {
    expect(decideLinkPurpose('revoked', 'new_device')).toEqual({
      ok: false,
      error: 'member-revoked',
    });
  });

  it('un membre révoqué reçoit un lien de réactivation', () => {
    expect(decideLinkPurpose('revoked', 'reactivation')).toEqual({
      ok: true,
      value: 'reactivation',
    });
  });

  it('un membre actif ne reçoit pas de lien de réactivation', () => {
    expect(decideLinkPurpose('active', 'reactivation')).toEqual({
      ok: false,
      error: 'member-active',
    });
  });
});

describe('linkExpiry', () => {
  const CREATED = Temporal.Instant.from('2026-06-01T12:00:00Z');

  it('échoit `hours` heures pile après la création', () => {
    expect(linkExpiry(CREATED, 24).toString()).toBe('2026-06-02T12:00:00Z');
    expect(linkExpiry(CREATED, 1).toString()).toBe('2026-06-01T13:00:00Z');
    expect(linkExpiry(CREATED, 168).toString()).toBe('2026-06-08T12:00:00Z');
  });
});
