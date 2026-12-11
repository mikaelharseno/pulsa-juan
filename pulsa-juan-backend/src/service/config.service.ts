import { z } from 'zod';

import { prisma } from '../../prisma/client';
import { badRequest, forbidden } from '../lib/errors';
import { resetAppVersionCache } from '../lib/appVersion';

export const bannerSchema = z.object({
  imageUrl: z.string().trim().min(1).max(500),
  linkUrl: z.string().trim().max(500).optional(),
});

export const configUpdateSchema = z.object({
  appName: z.string().trim().min(1).max(60).optional(),
  csWhatsapp: z.string().trim().max(30).optional(),
  csFinanceWhatsapp: z.string().trim().max(30).optional(),
  csTelegram: z.string().trim().max(60).optional(),
  topUpMin: z.number().int().min(1000).optional(),
  topUpMax: z.number().int().min(1000).optional(),
  topUpExpiryHours: z.number().int().min(1).max(168).optional(),
  briAccountNumber: z.string().trim().max(40).optional(),
  briAccountName: z.string().trim().max(80).optional(),
  bcaAccountNumber: z.string().trim().max(40).optional(),
  bcaAccountName: z.string().trim().max(80).optional(),
  mandiriAccountNumber: z.string().trim().max(40).optional(),
  mandiriAccountName: z.string().trim().max(80).optional(),
  /** oldest app version allowed; "" = no forced update */
  minAppVersion: z.string().trim().regex(/^(\d+\.\d+\.\d+)?$/, 'Format versi x.y.z, mis. 1.3.0').optional(),
  appDownloadUrl: z.string().trim().url('Link download harus URL lengkap (https://...)').max(500).optional(),
  banners: z.array(bannerSchema).max(10).optional(),
  maxReferralMarkup: z.number().int().min(0).max(100000).optional(),
  requirePurchasePin: z.boolean().optional(),
  qrisMaxAmount: z.number().int().min(10000).max(100_000_000).optional(),
});

/** Tuple of every config key only a SUPERADMIN may change: the top-up bank accounts and the QRIS limit. */
export const OWNER_ONLY_CONFIG_KEYS = [
  'briAccountNumber', 'briAccountName', 'bcaAccountNumber', 'bcaAccountName', 'mandiriAccountNumber', 'mandiriAccountName', 'qrisMaxAmount',
] as const;

export type Banner = z.infer<typeof bannerSchema>;

export async function getConfig() {
  return prisma.storeConfig.upsert({ where: { id: 'singleton' }, update: {}, create: { id: 'singleton' } });
}

/** Save the store settings; refuse an admin without SUPERADMIN who changes a bank account or the QRIS limit. */
export async function updateConfig(data: z.infer<typeof configUpdateSchema>, isSuperadmin: boolean) {
  const current = await getConfig();
  if (!isSuperadmin && OWNER_ONLY_CONFIG_KEYS.some((k) => data[k] !== undefined && data[k] !== current[k])) {
    throw forbidden('Rekening dan QRIS hanya bisa diubah SUPERADMIN');
  }
  const min = data.topUpMin ?? current.topUpMin;
  const max = data.topUpMax ?? current.topUpMax;
  if (min > max) throw new Error('Top up minimal tidak boleh melebihi maksimal');
  const updated = await prisma.storeConfig.update({ where: { id: 'singleton' }, data });
  resetAppVersionCache();
  return updated;
}

export type BankCode = 'BRI' | 'BCA' | 'MANDIRI' | 'QRIS';

/**
 * Bank transfer accounts that are filled in and not hidden (StoreConfig.hiddenBanks). `mandiri: false` leaves
 * Mandiri out for apps older than 1.3.0, whose bank screen crashes on an unknown bank. `includeHidden: true`
 * keeps hidden banks too, for an order that already pays to one.
 */
export function bankAccounts(config: Awaited<ReturnType<typeof getConfig>>, opts: { mandiri?: boolean; includeHidden?: boolean } = {}) {
  const list = allBankAccounts(config).filter((a) => opts.includeHidden || !config.hiddenBanks.includes(a.bank));
  return opts.mandiri === false ? list.filter((a) => a.bank !== 'MANDIRI') : list;
}

/** Refuse a new top-up to a bank with no account filled in, or to one a TOPUP admin hid while its system is down. */
export function assertBankOffered(config: Awaited<ReturnType<typeof getConfig>>, bank: BankCode) {
  if (config.hiddenBanks.includes(bank)) {
    const name = bank === 'MANDIRI' ? 'Mandiri' : bank;
    throw badRequest(`Bank ${name} sedang gangguan. Silakan pilih bank lain atau QRIS.`, 'BANK_HIDDEN');
  }
  if (!bankAccounts(config).some((a) => a.bank === bank)) throw badRequest('Rekening bank belum tersedia');
}

/** Every bank transfer account that is filled in, hidden or not. */
function allBankAccounts(config: Awaited<ReturnType<typeof getConfig>>) {
  const list: { bank: BankCode; accountNumber: string; accountName: string }[] = [];
  if (config.briAccountNumber) list.push({ bank: 'BRI', accountNumber: config.briAccountNumber, accountName: config.briAccountName });
  if (config.bcaAccountNumber) list.push({ bank: 'BCA', accountNumber: config.bcaAccountNumber, accountName: config.bcaAccountName });
  if (config.mandiriAccountNumber) {
    list.push({ bank: 'MANDIRI', accountNumber: config.mandiriAccountNumber, accountName: config.mandiriAccountName });
  }
  return list;
}

/** List of every filled-in bank account, each with whether it is hidden from the app, for the Top Up Saldo page. */
export async function paymentBanks() {
  const config = await getConfig();
  return allBankAccounts(config).map((a) => ({ ...a, hidden: config.hiddenBanks.includes(a.bank) }));
}

/** Body of PUT /admin/payment-banks: one bank and whether to hide it. */
export const hiddenBankSchema = z.object({ bank: z.enum(['BRI', 'BCA', 'MANDIRI']), hidden: z.boolean() });

/** Hide a bank from the app's payment choice (its system is down) or show it again; open orders keep their bank. */
export async function setBankHidden(bank: 'BRI' | 'BCA' | 'MANDIRI', hidden: boolean) {
  const { hiddenBanks } = await getConfig();
  const next = hidden ? [...new Set([...hiddenBanks, bank])] : hiddenBanks.filter((b) => b !== bank);
  await prisma.storeConfig.update({ where: { id: 'singleton' }, data: { hiddenBanks: next } });
  return paymentBanks();
}

/** Apps from this version on know Bank Mandiri. */
export const MANDIRI_APP_VERSION = '1.3.0';

/** What the agent app is allowed to see. */
export function publicConfig(config: Awaited<ReturnType<typeof getConfig>>, opts: { mandiri?: boolean } = {}) {
  return {
    appName: config.appName,
    // whatsapp = CS Komplain (orders); financeWhatsapp = CS Finance (saldo top-ups), falls back to Komplain
    cs: { whatsapp: config.csWhatsapp, telegram: config.csTelegram, financeWhatsapp: config.csFinanceWhatsapp || config.csWhatsapp },
    topUpMin: config.topUpMin,
    topUpMax: config.topUpMax,
    topUpExpiryHours: config.topUpExpiryHours,
    banners: (config.banners as Banner[]) ?? [],
    bankAccounts: bankAccounts(config, opts),
    maxReferralMarkup: config.maxReferralMarkup,
    minAppVersion: config.minAppVersion,
    appDownloadUrl: config.appDownloadUrl,
  };
}
