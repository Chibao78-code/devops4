// Demo data (plan S1-02): 50 products, one of them (FM-0001) on flash sale with 100 units in stock.
// The seed only adds what is missing, so running it again never changes prices, stock or orders.
// With ADMIN_PASSWORD_HASH set (S1-08 BR-A03, TL D16) it also upserts the admin user `admin` with
// that hash: changing the password is changing the variable and running the seed again.
//   npm run db:seed -w @flashmart/api
// The api never reads ADMIN_PASSWORD_HASH; print one with `npm run admin:hash -w @flashmart/api`.
import { baseEnv, createLogger, loadConfigOrExit } from '@flashmart/telemetry';
import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseScryptHash } from '../passwords.ts';
import { createDatabase, createPool, databaseEnv, type Database } from './client.ts';
import { adminUsers, flashSales, inventory, products } from './schema.ts';

export interface SeedProduct {
  sku: string;
  name: string;
  priceVnd: number;
  stock: number;
}

export const FLASH_SALE_SKU = 'FM-0001';
export const FLASH_SALE_STOCK = 100;
export const FLASH_SALE = { salePriceVnd: 4_990_000, perOrderLimit: 2, durationDays: 30 };
export const REGULAR_STOCK = 5_000;
/** The only admin account of version 1 (spec BR-A01). */
export const ADMIN_USERNAME = 'admin';
const ADMIN_HASH_PROBLEM =
  'expected scrypt$<N>$<r>$<p>$<salt>$<hash> as printed by npm run admin:hash -w @flashmart/api';

const TYPES: [string, number][] = [
  ['Wireless Earbuds', 490_000],
  ['Smart Watch', 1_990_000],
  ['Power Bank', 390_000],
  ['Bluetooth Speaker', 790_000],
  ['Mechanical Keyboard', 1_290_000],
  ['Gaming Mouse', 590_000],
  ['USB-C Hub', 450_000],
  ['Phone Case', 190_000],
  ['LED Desk Lamp', 350_000],
  ['Backpack', 690_000],
];
const VARIANTS: [string, number][] = [
  ['Lite', 1],
  ['Plus', 1.3],
  ['Pro', 1.6],
  ['Max', 2],
  ['Ultra', 2.5],
];

/** Deterministic list: the same SKUs, names and prices on every run. */
export function seedProducts(): SeedProduct[] {
  const list: SeedProduct[] = [
    {
      sku: FLASH_SALE_SKU,
      name: 'FlashMart Phone X',
      priceVnd: 9_990_000,
      stock: FLASH_SALE_STOCK,
    },
  ];
  for (const [type, basePrice] of TYPES) {
    for (const [variant, factor] of VARIANTS) {
      if (list.length === 50) break;
      list.push({
        sku: `FM-${String(list.length + 1).padStart(4, '0')}`,
        name: `${type} ${variant}`,
        // Shop-style prices such as 2.590.000 VND.
        priceVnd: Math.ceil((basePrice * factor) / 100_000) * 100_000 - 10_000,
        stock: REGULAR_STOCK,
      });
    }
  }
  return list;
}

export interface SeedResult {
  productsCreated: number;
  inventoryCreated: number;
  flashSalesCreated: number;
  /** True when the admin user was created or got the given password hash. */
  adminSeeded: boolean;
}

export interface SeedOptions {
  /** ADMIN_PASSWORD_HASH (BR-A03): a scrypt hash of BR-A02; the admin user is left alone without it. */
  adminPasswordHash?: string;
}

export async function seed(db: Database, options: SeedOptions = {}): Promise<SeedResult> {
  const list = seedProducts();
  const { adminPasswordHash } = options;
  if (adminPasswordHash !== undefined && parseScryptHash(adminPasswordHash) === undefined) {
    // Never the value: it is a password hash.
    throw new Error(`ADMIN_PASSWORD_HASH: ${ADMIN_HASH_PROBLEM}`);
  }
  return db.transaction(async (tx) => {
    const createdProducts = await tx
      .insert(products)
      .values(
        list.map((p) => ({
          sku: p.sku,
          name: p.name,
          priceVnd: p.priceVnd,
          imagePath: `/images/products/${p.sku.toLowerCase()}.svg`,
        })),
      )
      .onConflictDoNothing({ target: products.sku })
      .returning({ id: products.id });

    const rows = await tx
      .select({ id: products.id, sku: products.sku })
      .from(products)
      .where(
        inArray(
          products.sku,
          list.map((p) => p.sku),
        ),
      );
    const idBySku = new Map(rows.map((row) => [row.sku, row.id]));

    const createdInventory = await tx
      .insert(inventory)
      .values(
        list.map((p) => ({
          productId: idBySku.get(p.sku) as string,
          initial: p.stock,
          available: p.stock,
        })),
      )
      .onConflictDoNothing({ target: inventory.productId })
      .returning({ productId: inventory.productId });

    const flashProductId = idBySku.get(FLASH_SALE_SKU) as string;
    const existingSale = await tx
      .select({ id: flashSales.id })
      .from(flashSales)
      .where(eq(flashSales.productId, flashProductId))
      .limit(1);
    let flashSalesCreated = 0;
    if (existingSale.length === 0) {
      await tx.insert(flashSales).values({
        productId: flashProductId,
        salePriceVnd: FLASH_SALE.salePriceVnd,
        perOrderLimit: FLASH_SALE.perOrderLimit,
        startsAt: sql`now()`,
        endsAt: sql`now() + make_interval(days => ${FLASH_SALE.durationDays})`,
      });
      flashSalesCreated = 1;
    }

    let adminSeeded = false;
    if (adminPasswordHash !== undefined) {
      // BR-A03: running the seed again with another hash changes the password.
      await tx
        .insert(adminUsers)
        .values({ username: ADMIN_USERNAME, passwordHash: adminPasswordHash })
        .onConflictDoUpdate({
          target: adminUsers.username,
          set: { passwordHash: sql`excluded.password_hash` },
        });
      adminSeeded = true;
    }

    return {
      productsCreated: createdProducts.length,
      inventoryCreated: createdInventory.length,
      flashSalesCreated,
      adminSeeded,
    };
  });
}

/** The seed's variables. A malformed ADMIN_PASSWORD_HASH stops it with exit code 1 (BR-A03). */
export const seedEnv = baseEnv.extend({
  ...databaseEnv.shape,
  ADMIN_PASSWORD_HASH: z
    .string()
    .refine((value) => parseScryptHash(value) !== undefined, ADMIN_HASH_PROBLEM)
    .optional(),
});

if (import.meta.main) {
  // config.invalid names the variable and the problem, never the value.
  const config = loadConfigOrExit(seedEnv, 'api');
  const logger = createLogger({
    service: 'api',
    env: config.APP_ENV,
    version: config.VERSION,
    level: config.LOG_LEVEL,
  });
  const pool = createPool(config, logger, 'flashmart-api-seed');
  try {
    const result = await seed(createDatabase(pool), {
      adminPasswordHash: config.ADMIN_PASSWORD_HASH,
    });
    logger.info(
      {
        event: 'db.seeded',
        database: config.POSTGRES_DB,
        products_created: result.productsCreated,
        inventory_created: result.inventoryCreated,
        flash_sales_created: result.flashSalesCreated,
        admin_seeded: result.adminSeeded,
      },
      'seed applied',
    );
  } catch (err) {
    logger.fatal({ event: 'db.seed_failed', err }, 'seed failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
