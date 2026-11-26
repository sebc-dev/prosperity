import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { Adapter, AdapterPayload } from 'oidc-provider';
import { z } from 'zod';
import type { Clock } from '../../../../shared/clock.ts';
import type { IdentityTables } from './tables.ts';

const MILLISECONDS_PER_SECOND = 1000;

const Uuid = z.uuid();

function isPayload(value: unknown): value is AdapterPayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Colonne `uuid` : une valeur qui n'en est pas un reste tracée dans le payload seulement. */
function uuidOrNull(value: string | undefined): string | null {
  return value !== undefined && Uuid.safeParse(value).success ? value : null;
}

/** Payloads non expirés à l'instant `now` (un payload sans `expires_at` n'expire pas). */
function live(now: string) {
  return sql<boolean>`(expires_at IS NULL OR expires_at > ${now}::timestamptz)`;
}

/** Un modèle d'`oidc-provider` (`AccessToken`, `Session`, `Grant`…) sur `prosperity.oidc_payloads`. */
class PostgresOidcAdapter implements Adapter {
  readonly #tables;
  readonly #model: string;
  readonly #clock: Clock;

  constructor(db: Kysely<unknown>, model: string, clock: Clock) {
    this.#tables = db.$extendTables<IdentityTables>();
    this.#model = model;
    this.#clock = clock;
  }

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    const columns = {
      payload: JSON.stringify(payload),
      grant_id: payload.grantId ?? null,
      uid: payload.uid ?? null,
      user_code: payload.userCode ?? null,
      account_id: uuidOrNull(payload.accountId),
      client_id: payload.clientId ?? null,
      expires_at:
        expiresIn === undefined ? null : this.#clock.now().add({ seconds: expiresIn }).toString(),
    };
    await this.#tables
      .insertInto('prosperity.oidc_payloads')
      .values({ model: this.#model, id, consumed_at: null, ...columns })
      .onConflict((conflict) => conflict.columns(['model', 'id']).doUpdateSet(columns))
      .execute();
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    const row = await this.#tables
      .selectFrom('prosperity.oidc_payloads')
      .select(['payload', 'consumed_at'])
      .where('model', '=', this.#model)
      .where('id', '=', id)
      .where(live(this.#clock.now().toString()))
      .executeTakeFirst();
    if (row === undefined || !isPayload(row.payload)) {
      return undefined;
    }
    if (row.consumed_at === null) {
      return row.payload;
    }
    const consumed = Math.floor(row.consumed_at.getTime() / MILLISECONDS_PER_SECOND);
    return { ...row.payload, consumed };
  }

  findByUid(uid: string): Promise<AdapterPayload | undefined> {
    return this.#findWhere('uid', uid);
  }

  findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
    return this.#findWhere('user_code', userCode);
  }

  /** Consommation atomique : un seul appelant réussit, les autres reçoivent l'erreur. */
  async consume(id: string): Promise<void> {
    const consumed = await this.#tables
      .updateTable('prosperity.oidc_payloads')
      .set({ consumed_at: this.#clock.now().toString() })
      .where('model', '=', this.#model)
      .where('id', '=', id)
      .where('consumed_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (consumed === undefined) {
      throw new Error(`payload ${this.#model} déjà consommé ou inconnu`);
    }
  }

  async destroy(id: string): Promise<void> {
    await this.#tables
      .deleteFrom('prosperity.oidc_payloads')
      .where('model', '=', this.#model)
      .where('id', '=', id)
      .execute();
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.#tables
      .deleteFrom('prosperity.oidc_payloads')
      .where('grant_id', '=', grantId)
      .execute();
  }

  async #findWhere(
    column: 'uid' | 'user_code',
    value: string,
  ): Promise<AdapterPayload | undefined> {
    const row = await this.#tables
      .selectFrom('prosperity.oidc_payloads')
      .select('id')
      .where('model', '=', this.#model)
      .where(column, '=', value)
      .where(live(this.#clock.now().toString()))
      .executeTakeFirst();
    return row === undefined ? undefined : this.find(row.id);
  }
}

/**
 * Fabrique d'adapters d'`oidc-provider` sur `prosperity.oidc_payloads` (migration 0003). Une ligne
 * par objet `(model, id)` ; les colonnes `grant_id`, `uid`, `user_code`, `account_id`, `client_id`
 * sont extraites du payload pour les recherches et la révocation. Les instants viennent du `Clock` :
 * `expires_at = now + expiresIn` en secondes entières. `consume` est un `UPDATE` conditionnel qui
 * lève si le payload est déjà consommé (code d'autorisation, refresh token) ; `find` rend `consumed`
 * en secondes epoch.
 */
export function createOidcAdapterFactory(
  db: Kysely<unknown>,
  clock: Clock,
): (name: string) => Adapter {
  return (model) => new PostgresOidcAdapter(db, model, clock);
}

const MAX_REUSABLE_GRANTS = 10;

/** Index des consentements déjà accordés (D-09), lus dans `prosperity.oidc_payloads`. */
interface GrantIndex {
  /**
   * Identifiants des grants vivants (non expirés, non consommés) accordés à ce client par ce membre,
   * le plus durable d'abord. Aucun grant d'un autre membre ni d'un autre client n'est jamais rendu.
   */
  liveGrantIds(accountId: string, clientId: string): Promise<string[]>;
}

/** Recherche des consentements mémorisés ; l'appelant juge ensuite si le grant couvre la demande. */
export function createGrantIndex(db: Kysely<unknown>, clock: Clock): GrantIndex {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async liveGrantIds(accountId, clientId) {
      if (uuidOrNull(accountId) === null) {
        return [];
      }
      const rows = await tables
        .selectFrom('prosperity.oidc_payloads')
        .select('id')
        .where('model', '=', 'Grant')
        .where('account_id', '=', accountId)
        .where('client_id', '=', clientId)
        .where('consumed_at', 'is', null)
        .where(live(clock.now().toString()))
        .orderBy('expires_at', 'desc')
        .limit(MAX_REUSABLE_GRANTS)
        .execute();
      return rows.map((row) => row.id);
    },
  };
}
