import { AdminRole } from '../../prisma/generated';
import type { AgentRow } from '../service/agentAuth.service';

export interface AdminClaims {
  kind: 'admin';
  adminId: string;
  email: string;
  role: AdminRole;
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
      admin?: AdminClaims;
      agent?: AgentRow;
      rawBody?: Buffer;
    }
  }
}
