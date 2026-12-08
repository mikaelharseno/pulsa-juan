import { AdminPermission } from '../../prisma/generated';
import type { AgentRow } from '../service/agentAuth.service';

/** Claims inside an admin JWT. Tokens from before multi-role admins also carry a ``role``, which is ignored. */
export interface AdminClaims {
  kind: 'admin';
  adminId: string;
  email: string;
}

/** The signed-in admin as loaded from the database on each request. */
export interface AdminSession {
  adminId: string;
  email: string;
  name: string;
  roles: AdminPermission[];
}

export interface AgentClaims {
  kind: 'agent';
  agentId: string;
  /** session id of the device signed in; absent on tokens from before one-phone-per-account */
  sid?: string;
}

declare global {
  namespace Express {
    interface Request {
      admin?: AdminSession;
      agent?: AgentRow;
      rawBody?: Buffer;
    }
  }
}
