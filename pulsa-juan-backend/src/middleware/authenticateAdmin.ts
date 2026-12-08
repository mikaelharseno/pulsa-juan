import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

import { AdminPermission } from '../../prisma/generated';
import { prisma } from '../../prisma/client';
import { AdminClaims, AdminSession } from '../interfaces/http';

/**
 * Verify the admin JWT, then load the admin's status and roles from the database on every request,
 * so a disabled account or a role change applies at once instead of when the 7-day token expires.
 */
export async function authenticateAdmin(req: Request, res: Response, next: NextFunction) {
  const header = req.headers['authorization'];
  const token = header && header.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Silakan login' });
  let claims: AdminClaims;
  try {
    const decoded = jwt.verify(token, process.env.TOKEN_SECRET!);
    if (typeof decoded !== 'object') throw new Error('bad token');
    claims = decoded as AdminClaims;
  } catch {
    return res.status(403).json({ error: 'Sesi tidak valid', authDenied: true });
  }
  if (claims.kind !== 'admin' || !claims.adminId) return res.status(403).json({ error: 'Sesi tidak valid', authDenied: true });
  try {
    const admin = await prisma.adminUser.findUnique({
      where: { id: claims.adminId },
      select: { id: true, email: true, name: true, status: true, roles: true },
    });
    if (!admin || admin.status !== 'ACTIVE') return res.status(403).json({ error: 'Akun admin tidak aktif', authDenied: true });
    req.admin = { adminId: admin.id, email: admin.email, name: admin.name, roles: admin.roles };
    next();
  } catch (e) {
    next(e);
  }
}

/** True when ``admin`` holds SUPERADMIN or any role in ``allowed``. */
export function hasRole(admin: Pick<AdminSession, 'roles'> | undefined, ...allowed: AdminPermission[]) {
  if (!admin) return false;
  return admin.roles.includes('SUPERADMIN') || allowed.some((r) => admin.roles.includes(r));
}

/** Route guard: refuse with 403 unless the admin holds SUPERADMIN or one of ``allowed``. */
export function allow(...allowed: AdminPermission[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hasRole(req.admin, ...allowed)) {
      return res.status(403).json({ error: 'Butuh hak akses ' + (allowed.length ? allowed.join(' / ') : 'SUPERADMIN') });
    }
    next();
  };
}
