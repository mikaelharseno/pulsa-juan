import bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import { isValidIndoMobile, isValidNik, isValidPin, normalizeIndonesianMobile } from 'pulsa-juan-common';
import { z } from 'zod';

import { Agent, Prisma } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { badRequest, conflict, HttpError, unauthorized } from '../lib/errors';
import { randomCode } from '../lib/ids';
import { AgentClaims } from '../interfaces/http';
import { getConfig } from './config.service';
import { normalizePhoneOrThrow, readOtpTicket } from './otp/otp.service';
import { findReferrer, resolveMarkup } from './referral.service';
import { districtLabel, domicileData, domicileSchema } from './region.service';

export type AgentRow = Agent;

const TOKEN_TTL = '365d';
const GOOGLE_TICKET_TTL = '30m';
/** Count of wrong PINs in a row after which every next try waits PIN_WAIT_MS. */
export const PIN_WAIT_AFTER = 3;
/** Milliseconds between PIN tries once PIN_WAIT_AFTER wrong PINs are reached. */
export const PIN_WAIT_MS = 60 * 1000;
/** Count of wrong PINs in a row that locks the account (no sign-in, saldo frozen) until an admin unlocks it. */
export const PIN_LOCK_AFTER = 10;
/** Saldo freeze reason the account lock writes, so an admin unlock lifts only that freeze. */
export const PIN_LOCK_REASON = 'Salah PIN 10 kali';

const pinField = z.string().trim().refine(isValidPin, 'PIN harus 6 angka, tidak boleh sama semua atau berurutan');
const nikField = z.string().trim().refine(isValidNik, 'NIK harus 16 angka');

// Sign-up costs nothing per agent: the phone may come with an OTP ticket
// (verified) or as typed (unverified, no SMS/WhatsApp sent).
export const registerSchema = z
  .object({
    otpTicket: z.string().min(10).optional(),
    phone: z.string().trim().min(8).max(20).optional(),
    googleTicket: z.string().min(10).optional(),
    name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(80),
    pin: pinField,
    nik: nikField.optional(),
    email: z.string().trim().email('Email tidak valid').max(120).optional(),
    password: z.string().min(6, 'Password minimal 6 karakter').max(100).optional(),
    referralCode: z.string().trim().max(20).optional(),
    /** Daerah domisili; the app asks for it, older apps do not send it */
    domicile: domicileSchema.optional(),
  })
  .refine((v) => v.otpTicket || v.phone, { message: 'Nomor HP wajib diisi', path: ['phone'] });

export const loginSchema = z.object({
  identifier: z.string().trim().min(3),
  password: z.string().min(1),
});

export const phoneStatusSchema = z.object({ phone: z.string().trim().min(8).max(20) });

export const pinLoginSchema = z.object({
  phone: z.string().trim().min(8).max(20),
  pin: z.string().trim().regex(/^\d{6}$/, 'PIN 6 angka'),
});

export const pinResetSchema = z.object({ otpTicket: z.string().min(10), pin: pinField });

export const pinChangeSchema = z.object({
  oldPin: z.string().trim().regex(/^\d{6}$/).optional(),
  newPin: pinField,
});

export const googleSchema = z.object({ idToken: z.string().min(10) });

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  nik: nikField.optional(),
  /// otpTicket (VERIFY_PHONE) for the new number
  phoneOtpTicket: z.string().min(10).optional(),
  /** ignored (kept so older apps can still save their profile) */
  referralMarkup: z.number().int().min(0).optional(),
  domicile: domicileSchema.optional(),
});

function signAgentToken(agentId: string, sid: string) {
  const claims: AgentClaims = { kind: 'agent', agentId, sid };
  return jwt.sign(claims, process.env.TOKEN_SECRET!, { expiresIn: TOKEN_TTL });
}

/** Error for a locked account (10 wrong PINs): carries the CS WhatsApp number the app links to. */
export async function accountLockedError() {
  const { csWhatsapp } = await getConfig();
  return new HttpError(403, 'Akun dikunci karena salah PIN 10 kali. Hubungi CS untuk membuka.', 'ACCOUNT_LOCKED', { csWhatsapp });
}

export async function uniqueCommissionId(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = randomCode(8);
    const exists = await prisma.agent.findUnique({ where: { commisionUniqueId: code }, select: { id: true } });
    if (!exists) return code;
  }
  throw new Error('Gagal membuat kode referral');
}

/** Sanitised profile + the referral markup the agent currently pays. */
export async function agentProfile(agent: Agent) {
  const markup = await resolveMarkup(agent.id);
  return {
    id: agent.id,
    name: agent.name,
    email: agent.email,
    phone: agent.phone,
    nik: agent.nik,
    avatarUrl: agent.avatarUrl,
    status: agent.status,
    saldo: Number(agent.saldo),
    hutang: Number(agent.hutang),
    poin: agent.poin,
    commisionUniqueId: agent.commisionUniqueId,
    saldoKomisi: Number(agent.saldoKomisi),
    referralMarkup: agent.referralMarkup,
    referrerMarkup: agent.referrerMarkup,
    markupTotal: markup.markupTotal,
    hasPin: !!agent.pinHash,
    hasPassword: !!agent.passwordHash,
    googleLinked: !!agent.googleSub,
    phoneVerified: !!agent.phoneVerifiedAt,
    domicile: agent.domicileDistrictCode
      ? { districtCode: agent.domicileDistrictCode, label: districtLabel(agent.domicileDistrictCode), source: agent.domicileSource }
      : null,
    hasReferrer: !!agent.referrerAgentId,
    kycStatus: agent.kycStatus,
    saldoFrozen: agent.saldoFrozenAt ? { at: agent.saldoFrozenAt, reason: agent.saldoFrozenReason ?? '' } : null,
    joinedAt: agent.joinedAt,
    createdAt: agent.createdAt,
  };
}

/**
 * Sign-in: give the agent a new session id, which signs out every other phone
 * (one account, one phone), and return the token carrying it.
 */
async function session(agent: Agent) {
  const sid = randomUUID();
  await prisma.agent.update({ where: { id: agent.id }, data: { sessionId: sid } });
  return { token: signAgentToken(agent.id, sid), agent: await agentProfile(agent) };
}

/** Refuse a sign-in for a disabled account or one locked by 10 wrong PINs. */
async function assertActive(agent: Agent) {
  if (agent.status === 'DISABLED') throw badRequest('Akun dinonaktifkan. Hubungi CS.');
  if (agent.pinLockedAt) throw await accountLockedError();
}

/**
 * Sign-in step 1: whether the number has an account, whether it has a PIN and whether it is
 * locked. The app sends an unknown number to Daftar and a known one to the PIN step.
 */
export async function phoneStatus(input: z.infer<typeof phoneStatusSchema>) {
  const phone = normalizeIndonesianMobile(input.phone);
  if (!isValidIndoMobile(phone)) throw badRequest('Nomor HP tidak valid');
  const agent = await prisma.agent.findUnique({ where: { phone }, select: { pinHash: true, pinLockedAt: true, status: true } });
  const { csWhatsapp } = await getConfig();
  return {
    registered: !!agent,
    hasPin: !!agent?.pinHash,
    locked: !!agent?.pinLockedAt,
    disabled: agent?.status === 'DISABLED',
    csWhatsapp,
  };
}

// ---- Google ----

interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  picture?: string;
}

interface GoogleTicketClaims extends GoogleIdentity {
  kind: 'google';
}

function readGoogleTicket(ticket: string): GoogleIdentity {
  try {
    const decoded = jwt.verify(ticket, process.env.TOKEN_SECRET!) as GoogleTicketClaims;
    if (decoded.kind !== 'google') throw new Error('bad');
    return { sub: decoded.sub, email: decoded.email, name: decoded.name, picture: decoded.picture };
  } catch {
    throw badRequest('Sesi Google kedaluwarsa, ulangi masuk dengan Google', 'GOOGLE_TICKET_INVALID');
  }
}

let oauthClient: OAuth2Client | null = null;

/** Exposed for tests: replaces the Google verifier. */
export let verifyGoogleIdToken = async (idToken: string): Promise<GoogleIdentity> => {
  const audience = [process.env.GOOGLE_WEB_CLIENT_ID, process.env.GOOGLE_ANDROID_CLIENT_ID].filter(
    (v): v is string => !!v,
  );
  if (audience.length === 0) throw badRequest('Login Google belum dikonfigurasi');
  if (!oauthClient) oauthClient = new OAuth2Client();
  // A malformed, expired or foreign token throws a plain Error; answer 400, not 500.
  const ticket = await oauthClient.verifyIdToken({ idToken, audience }).catch(() => {
    throw badRequest('Token Google tidak valid');
  });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email) throw badRequest('Token Google tidak valid');
  return { sub: payload.sub, email: payload.email, name: payload.name ?? payload.email, picture: payload.picture };
};

export function setGoogleVerifier(fn: typeof verifyGoogleIdToken) {
  verifyGoogleIdToken = fn;
}

/**
 * Known Google account (by sub, or linked by email) → session. Unknown account →
 * `{ needsPhone, googleTicket }`: the app asks for the phone number (no OTP)
 * and passes the ticket to /auth/register.
 */
export async function googleLogin(input: z.infer<typeof googleSchema>) {
  const g = await verifyGoogleIdToken(input.idToken);
  const email = g.email.toLowerCase();
  let agent = await prisma.agent.findUnique({ where: { googleSub: g.sub } });
  if (!agent) {
    const byEmail = await prisma.agent.findUnique({ where: { email } });
    if (byEmail) {
      agent = await prisma.agent.update({
        where: { id: byEmail.id },
        data: { googleSub: g.sub, avatarUrl: byEmail.avatarUrl ?? g.picture ?? null },
      });
    }
  }
  if (!agent) {
    const claims: GoogleTicketClaims = { kind: 'google', sub: g.sub, email, name: g.name, picture: g.picture };
    return {
      needsPhone: true as const,
      googleTicket: jwt.sign(claims, process.env.TOKEN_SECRET!, { expiresIn: GOOGLE_TICKET_TTL }),
      profile: { name: g.name, email },
    };
  }
  await assertActive(agent);
  return { needsPhone: false as const, ...(await session(agent)) };
}

// ---- register / login ----

export async function registerAgent(input: z.infer<typeof registerSchema>) {
  const phone = input.otpTicket ? readOtpTicket(input.otpTicket, 'REGISTER') : normalizePhoneOrThrow(input.phone!);
  const google = input.googleTicket ? readGoogleTicket(input.googleTicket) : null;
  const email = (google?.email ?? input.email)?.toLowerCase() ?? null;

  const [phoneTaken, emailTaken, nikTaken, googleTaken] = await Promise.all([
    prisma.agent.findUnique({ where: { phone }, select: { id: true } }),
    email ? prisma.agent.findUnique({ where: { email }, select: { id: true } }) : null,
    input.nik ? prisma.agent.findUnique({ where: { nik: input.nik }, select: { id: true } }) : null,
    google ? prisma.agent.findUnique({ where: { googleSub: google.sub }, select: { id: true } }) : null,
  ]);
  if (phoneTaken) throw conflict('Nomor HP sudah terdaftar');
  if (emailTaken) throw conflict('Email sudah terdaftar');
  if (nikTaken) throw conflict('NIK sudah terdaftar');
  if (googleTaken) throw conflict('Akun Google sudah terdaftar');

  const referrer = input.referralCode ? await findReferrer(input.referralCode) : null;
  const agent = await prisma.agent.create({
    data: {
      name: input.name,
      phone,
      phoneVerifiedAt: input.otpTicket ? new Date() : null,
      nik: input.nik ?? null,
      email,
      passwordHash: input.password ? await bcrypt.hash(input.password, 10) : null,
      pinHash: await bcrypt.hash(input.pin, 10),
      googleSub: google?.sub ?? null,
      avatarUrl: google?.picture ?? null,
      commisionUniqueId: await uniqueCommissionId(),
      referrerAgentId: referrer?.id ?? null,
      ...(input.domicile ? domicileData(input.domicile) : {}),
    },
  });
  return session(agent);
}

/** Email or phone + password (kept alongside PIN login). */
export async function loginAgent(identifier: string, password: string) {
  const where: Prisma.AgentWhereUniqueInput = identifier.includes('@')
    ? { email: identifier.toLowerCase().trim() }
    : { phone: normalizeIndonesianMobile(identifier) };
  const agent = await prisma.agent.findUnique({ where });
  if (!agent || !agent.passwordHash) return null;
  if (!(await bcrypt.compare(password, agent.passwordHash))) return null;
  await assertActive(agent);
  return session(agent);
}

type ErrorFactory = typeof unauthorized;

/**
 * Checks a PIN against the shared lockout (meeting 5 Dec 2026), for sign-in, purchases, transfers
 * and PIN changes alike. `fail` picks the HTTP status (login 401, in-app checks 400 so the app does
 * not treat a typo as a signed-out session).
 * - A locked account (10 wrong PINs) is refused with ACCOUNT_LOCKED.
 * - While a wait is running (from the 3rd wrong PIN on), the try is refused with PIN_WAIT and `waitUntil`.
 * - A wrong PIN counts up; the 3rd and later start a 60-second wait, the 10th locks the account,
 *   freezes its saldo and signs out every phone.
 * - A right PIN clears the count and the wait.
 */
async function checkPin(agent: Agent, pin: string, fail: ErrorFactory, wrongMessage: string): Promise<void> {
  if (!agent.pinHash) throw fail(wrongMessage, 'PIN_INVALID');
  if (agent.pinLockedAt) throw await accountLockedError();
  if (agent.pinLockedUntil && agent.pinLockedUntil.getTime() > Date.now()) {
    const seconds = Math.ceil((agent.pinLockedUntil.getTime() - Date.now()) / 1000);
    throw fail(`Tunggu ${seconds} detik sebelum mencoba PIN lagi.`, 'PIN_WAIT', {
      waitUntil: agent.pinLockedUntil,
      attemptsLeft: PIN_LOCK_AFTER - agent.pinFailedAttempts,
    });
  }
  if (!(await bcrypt.compare(pin, agent.pinHash))) {
    // atomic count, so two quick tries can't both read the same number
    const { pinFailedAttempts: attempts } = await prisma.agent.update({
      where: { id: agent.id },
      data: { pinFailedAttempts: { increment: 1 } },
      select: { pinFailedAttempts: true },
    });
    if (attempts >= PIN_LOCK_AFTER) {
      const now = new Date();
      await prisma.agent.update({
        where: { id: agent.id },
        data: {
          pinLockedAt: now,
          pinLockedUntil: null,
          sessionId: randomUUID(),
          ...(agent.saldoFrozenAt ? {} : { saldoFrozenAt: now, saldoFrozenReason: PIN_LOCK_REASON, saldoFrozenById: null }),
        },
      });
      throw await accountLockedError();
    }
    const attemptsLeft = PIN_LOCK_AFTER - attempts;
    if (attempts >= PIN_WAIT_AFTER) {
      const waitUntil = new Date(Date.now() + PIN_WAIT_MS);
      await prisma.agent.update({ where: { id: agent.id }, data: { pinLockedUntil: waitUntil } });
      throw fail(`${wrongMessage}. Tunggu 1 menit sebelum mencoba lagi. Sisa ${attemptsLeft} percobaan sebelum akun dikunci.`, 'PIN_WAIT', {
        waitUntil,
        attemptsLeft,
      });
    }
    throw fail(wrongMessage, 'PIN_INVALID', { attemptsLeft });
  }
  if (agent.pinFailedAttempts > 0 || agent.pinLockedUntil) {
    await prisma.agent.update({ where: { id: agent.id }, data: { pinFailedAttempts: 0, pinLockedUntil: null } });
  }
}

/** Phone + 6-digit PIN login. */
export async function loginWithPin(input: z.infer<typeof pinLoginSchema>) {
  const phone = normalizeIndonesianMobile(input.phone);
  const agent = await prisma.agent.findUnique({ where: { phone } });
  if (!agent || !agent.pinHash) throw unauthorized('Nomor HP atau PIN salah', 'PIN_INVALID');
  if (agent.pinLockedAt) throw await accountLockedError();
  await checkPin(agent, input.pin, unauthorized, 'PIN salah');
  await assertActive(agent);
  const fresh = await prisma.agent.findUniqueOrThrow({ where: { id: agent.id } });
  return session(fresh);
}

/** PIN check inside the app (purchase, PIN change); a missing PIN is PIN_REQUIRED. */
export async function verifyAgentPin(agentId: string, pin: string | undefined) {
  const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId } });
  if (!agent.pinHash) throw badRequest('Buat PIN dulu untuk melanjutkan transaksi', 'PIN_REQUIRED');
  if (!pin) throw badRequest('Masukkan PIN', 'PIN_REQUIRED');
  await checkPin(agent, pin, badRequest, 'PIN salah');
}

/** Forgot PIN: OTP (RESET_PIN) proves the phone; sets the new PIN and logs in. */
export async function resetPin(input: z.infer<typeof pinResetSchema>) {
  const phone = readOtpTicket(input.otpTicket, 'RESET_PIN');
  const locked = await prisma.agent.findUnique({ where: { phone }, select: { pinLockedAt: true } });
  // an account locked by 10 wrong PINs is opened only by CS, not by resetting the PIN
  if (locked?.pinLockedAt) throw await accountLockedError();
  const agent = await prisma.agent.update({
    where: { phone },
    data: { pinHash: await bcrypt.hash(input.pin, 10), pinFailedAttempts: 0, pinLockedUntil: null },
  });
  await assertActive(agent);
  return session(agent);
}

export async function changePin(agent: Agent, input: z.infer<typeof pinChangeSchema>) {
  if (agent.pinHash) {
    if (!input.oldPin) throw badRequest('PIN lama salah', 'PIN_INVALID');
    await checkPin(agent, input.oldPin, badRequest, 'PIN lama salah');
  }
  await prisma.agent.update({ where: { id: agent.id }, data: { pinHash: await bcrypt.hash(input.newPin, 10) } });
  return { ok: true };
}

export async function updateProfile(agent: Agent, input: z.infer<typeof profileUpdateSchema>) {
  const data: Prisma.AgentUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.nik !== undefined && input.nik !== agent.nik) {
    if (agent.kycStatus === 'VERIFIED') throw badRequest('NIK sudah terverifikasi dan tidak bisa diubah. Hubungi CS.', 'NIK_LOCKED');
    const taken = await prisma.agent.findUnique({ where: { nik: input.nik }, select: { id: true } });
    if (taken && taken.id !== agent.id) throw conflict('NIK sudah terdaftar');
    data.nik = input.nik;
  }
  if (input.phoneOtpTicket !== undefined) {
    const phone = readOtpTicket(input.phoneOtpTicket, 'VERIFY_PHONE');
    const taken = await prisma.agent.findUnique({ where: { phone }, select: { id: true } });
    if (taken && taken.id !== agent.id) throw conflict('Nomor HP sudah terdaftar');
    data.phone = phone;
    data.phoneVerifiedAt = new Date();
  }
  // input.referralMarkup (older apps) is ignored: commission is set per product in the dashboard
  if (input.domicile !== undefined) Object.assign(data, domicileData(input.domicile));
  const updated = await prisma.agent.update({ where: { id: agent.id }, data });
  return agentProfile(updated);
}
