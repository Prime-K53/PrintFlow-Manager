import type { Transaction } from '@electric-sql/pglite';

export type SellerProfileConfig = {
  legalName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  tpin: string;
  bankPaymentInstructions: string;
  mobileMoneyPaymentInstructions: string;
};

export const TEST_SELLER_PROFILE: SellerProfileConfig = {
  legalName: 'PrimeBooks Test Seller Ltd',
  address: 'Plot 1 Test Road, Lilongwe, Malawi',
  phone: '+265 999 000 001',
  email: 'billing@test.primebooks.local',
  website: 'https://primebooks.test.local',
  tpin: 'TPIN-TEST-0001',
  bankPaymentInstructions: 'Test Bank PLC, Account 000123456789, Branch Lilongwe, Account Name PrimeBooks Test Seller Ltd',
  mobileMoneyPaymentInstructions: 'Test Mobile Money 0999000001 (PrimeBooks Test Seller Ltd)',
};

type Queryable = Pick<Transaction, 'query'>;

export async function configureTestSellerProfile(
  tx: Queryable,
  overrides: Partial<SellerProfileConfig> = {}
): Promise<SellerProfileConfig> {
  const profile: SellerProfileConfig = { ...TEST_SELLER_PROFILE, ...overrides };
  await tx.query(
    `INSERT INTO public.platform_seller_profile (
       id, legal_name, address, phone, email, website, tpin,
       bank_payment_instructions, mobile_money_payment_instructions
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       legal_name = EXCLUDED.legal_name,
       address = EXCLUDED.address,
       phone = EXCLUDED.phone,
       email = EXCLUDED.email,
       website = EXCLUDED.website,
       tpin = EXCLUDED.tpin,
       bank_payment_instructions = EXCLUDED.bank_payment_instructions,
       mobile_money_payment_instructions = EXCLUDED.mobile_money_payment_instructions,
       updated_at = NOW()`,
    [
      profile.legalName,
      profile.address,
      profile.phone,
      profile.email,
      profile.website,
      profile.tpin,
      profile.bankPaymentInstructions,
      profile.mobileMoneyPaymentInstructions,
    ]
  );
  return profile;
}
