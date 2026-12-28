import type { Transaction } from '@electric-sql/pglite';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';

type Queryable = Pick<Transaction, 'query'>;

/**
 * Test-only fixture helper for isolated PGlite/PG test databases.
 * Production migrations intentionally leave platform_seller_profiles empty.
 */
export async function seedTestSellerProfile(
  tx: Queryable,
  actorUserId: number,
  overrides: {
    legalName?: string;
    address?: string;
    phone?: string;
    email?: string;
    website?: string;
    tpin?: string;
  } = {}
) {
  return upsertPlatformSellerProfile(
    tx,
    {
      legalName: overrides.legalName ?? 'Test Platform Seller Ltd',
      address: overrides.address ?? '1 Test Avenue, Lilongwe',
      phone: overrides.phone ?? '+265 999 000 001',
      email: overrides.email ?? 'billing@seller-test.invalid',
      website: overrides.website ?? 'https://seller-test.invalid',
      tpin: overrides.tpin ?? 'TPIN-TEST-0001',
      paymentInstructions: {
        bank: [
          {
            bankName: 'Test National Bank',
            accountName: 'Test Platform Seller Ltd',
            accountNumber: '1000000001',
            branch: 'City Centre',
            swiftCode: 'TESTMWMW',
          },
        ],
        mobileMoney: [
          {
            provider: 'Airtel Money',
            accountName: 'Test Platform Seller Ltd',
            number: '0999000001',
          },
        ],
      },
    },
    { userId: actorUserId, username: 'test-platform-admin' }
  );
}
