/**
 * Priced-record registry: the core seam that keeps recorded prices in the workspace currency.
 *
 * A workspace has one currency (Settings, General, Currency), and PrintStream never converts
 * between currencies: changing it relabels every recorded price in the workspace, amounts
 * unchanged. The prices themselves belong to plugins (today: `filament-manager`'s spool prices),
 * which core must not import. So each owning plugin registers a source here, and the settings
 * route asks the registry to count and relabel inside the same transaction as the settings write.
 *
 * Unlike the slot-filament and Bambu-account registries, a source here is consulted for every
 * workspace, including ones its plugin is disabled for: a disabled plugin's prices still exist,
 * and re-enabling it must not show amounts labelled with a currency the workspace left behind.
 * A source exists only while its plugin is active (the host deactivates a plugin no workspace
 * enables), so an owning plugin also reconciles its labels when it starts, as filament-manager
 * does with `reconcileSpoolPriceCurrencies`.
 * A source that throws fails the whole change (the transaction rolls back), because a currency
 * saved over half-relabelled prices would silently mislabel money.
 */
import type { Prisma } from '@prisma/client'

/** The client a source runs against: the settings route's transaction. */
export type PricedRecordDb = Prisma.TransactionClient

/** One plugin's recorded prices, as the currency change needs them. */
export interface PricedRecordSource {
  /** How many live records in the workspace carry a price, for the change confirmation. */
  countPriced(db: PricedRecordDb, workspaceId: string): Promise<number>
  /**
   * Relabel every priced record in the workspace as `currency`, amounts unchanged. Returns how
   * many records changed. Must filter by `workspaceId` itself, since `db` is not scoped.
   */
  relabel(db: PricedRecordDb, workspaceId: string, currency: string): Promise<number>
}

class PricedRecordRegistry {
  private readonly sources = new Set<PricedRecordSource>()

  /** Add a source; the returned function removes it (the plugin host calls it on shutdown). */
  register(source: PricedRecordSource): () => void {
    this.sources.add(source)
    return () => {
      this.sources.delete(source)
    }
  }

  /** Priced records across every source, or 0 when no plugin records prices. */
  async countPriced(db: PricedRecordDb, workspaceId: string): Promise<number> {
    let total = 0
    for (const source of this.sources) {
      total += await source.countPriced(db, workspaceId)
    }
    return total
  }

  /** Relabel every source's prices as `currency`; returns the total number of records changed. */
  async relabel(db: PricedRecordDb, workspaceId: string, currency: string): Promise<number> {
    let total = 0
    for (const source of this.sources) {
      total += await source.relabel(db, workspaceId, currency)
    }
    return total
  }
}

export const pricedRecordSources = new PricedRecordRegistry()
