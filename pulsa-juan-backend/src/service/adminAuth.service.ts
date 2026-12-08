import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';

import { AdminPermission } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { AdminClaims } from '../interfaces/http';
import { badRequest, conflict, notFound } from '../lib/errors';
import { audit } from './audit.service';

const TOKEN_TTL = '7d';

/** Tuple of every dashboard role, in the order the dashboard lists them. */
export const ADMIN_PERMISSIONS = ['SUPERADMIN', 'TOPUP', 'FINANCE', 'PRODUCT', 'HARGA'] as const satisfies readonly AdminPermission[];

const ADMIN_SELECT = { id: true, email: true, name: true, roles: true, status: true, createdAt: true, updatedAt: true } as const;

/** Mirrors terbebas loginStoreUser: bcrypt compare, HS256 JWT, 7-day TTL. */
export async function loginAdmin(email: string, password: string) {
  const admin = await prisma.adminUser.findUnique({ where: { email: email.toLowerCase().trim() } });
  if (!admin || admin.status !== 'ACTIVE') return null;
  if (!(await bcrypt.compare(password, admin.passwordHash))) return null;
  const claims: AdminClaims = { kind: 'admin', adminId: admin.id, email: admin.email };
  const token = jwt.sign(claims, process.env.TOKEN_SECRET!, { expiresIn: TOKEN_TTL });
  return { token, admin: { id: admin.id, email: admin.email, name: admin.name, roles: admin.roles } };
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 10);
}

const rolesSchema = z.array(z.enum(ADMIN_PERMISSIONS)).transform((r) => [...new Set(r)]);

export const adminCreateSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(2).max(80),
  roles: rolesSchema,
  password: z.string().min(8).max(100),
});

export const adminUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  roles: rolesSchema.optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
  password: z.string().min(8).max(100).optional(),
});

/** Every admin account, newest last; never returns password hashes. */
export async function listAdmins() {
  return prisma.adminUser.findMany({ select: ADMIN_SELECT, orderBy: { createdAt: 'asc' } });
}

export async function createAdmin(byAdminId: string, input: z.infer<typeof adminCreateSchema>) {
  const exists = await prisma.adminUser.findUnique({ where: { email: input.email }, select: { id: true } });
  if (exists) throw conflict('Email admin sudah dipakai');
  const admin = await prisma.adminUser.create({
    data: { email: input.email, name: input.name, roles: input.roles, passwordHash: await hashPassword(input.password) },
    select: ADMIN_SELECT,
  });
  await audit(byAdminId, 'ADMIN_CREATE', 'AdminUser', admin.id, { email: admin.email, roles: admin.roles });
  return admin;
}

/**
 * Change an admin's name, roles, status or password. Refuses a change that would leave no active
 * SUPERADMIN, so the dashboard can never lock everyone out of Kelola Admin.
 */
export async function updateAdmin(byAdminId: string, id: string, input: z.infer<typeof adminUpdateSchema>) {
  const before = await prisma.adminUser.findUnique({ where: { id }, select: ADMIN_SELECT });
  if (!before) throw notFound('Admin tidak ditemukan');
  if (input.roles && input.roles.length === 0 && (input.status ?? before.status) === 'ACTIVE') {
    throw badRequest('Pilih minimal satu role, atau nonaktifkan akunnya');
  }
  const losesSuper =
    before.status === 'ACTIVE' && before.roles.includes('SUPERADMIN') &&
    ((input.roles && !input.roles.includes('SUPERADMIN')) || input.status === 'DISABLED');
  if (losesSuper) {
    const others = await prisma.adminUser.count({ where: { id: { not: id }, status: 'ACTIVE', roles: { has: 'SUPERADMIN' } } });
    if (others === 0) throw conflict('Harus ada minimal satu SUPERADMIN yang aktif');
  }
  const admin = await prisma.adminUser.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.roles !== undefined ? { roles: input.roles } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.password !== undefined ? { passwordHash: await hashPassword(input.password) } : {}),
    },
    select: ADMIN_SELECT,
  });
  const { password, ...changed } = input;
  if (Object.keys(changed).length) await audit(byAdminId, 'ADMIN_UPDATE', 'AdminUser', id, { before: { name: before.name, roles: before.roles, status: before.status }, after: changed });
  if (password !== undefined) await audit(byAdminId, 'ADMIN_PASSWORD_RESET', 'AdminUser', id);
  return admin;
}
