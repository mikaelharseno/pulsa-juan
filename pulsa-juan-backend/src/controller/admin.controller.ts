import { Request, Response } from 'express';
import { UploadedFile } from 'express-fileupload';
import { z } from 'zod';

import { asyncHandler, badRequest } from '../lib/errors';
import { dayParam } from '../lib/dayRange';
import { toPlain } from '../lib/serialize';
import { parse } from '../lib/validate';
import { hasRole } from '../middleware/authenticateAdmin';
import * as admins from '../service/adminAuth.service';
import { loginAdmin } from '../service/adminAuth.service';
import * as kyc from '../service/kyc.service';
import * as qris from '../service/qris.service';
import * as agents from '../service/agentAdmin.service';
import { adminListCommissions } from '../service/commission.service';
import { configUpdateSchema, getConfig, hiddenBankSchema, paymentBanks, setBankHidden, updateConfig } from '../service/config.service';
import * as pkg from '../service/package.service';
import * as pricing from '../service/pricing.service';
import { deletePrefix, listPrefixes, prefixSchema, upsertPrefix } from '../service/prefix.service';
import { listConnections, transferCommissionId, updateConnectionAmount } from '../service/referral.service';
import * as seg from '../service/segment.service';
import * as topup from '../service/topup.service';
import * as transfers from '../service/transfer.service';
import * as trx from '../service/transaction.service';
import { integrationStatus, sendTelegramTest } from '../service/integrations.service';
import { productIntegrationStatus } from '../service/productIntegration.service';
import * as updater from '../service/productUpdater.service';
import * as bills from '../service/bill.service';
import { listMoneyHistory, moneyHistorySchema } from '../service/moneyHistory.service';
import { listLedger } from '../service/saldo.service';
import { audit } from '../service/audit.service';
import { uploadImage } from '../service/upload.service';

const PROOF_MIME = ['image/jpeg', 'image/png'];
const PROOF_MAX = 5 * 1024 * 1024;

function singleFile(req: Request, field: string): UploadedFile | null {
  const f = req.files?.[field];
  if (!f) return null;
  return Array.isArray(f) ? f[0] : f;
}

/** Multipart bodies arrive as strings; coerce the few typed fields. */
function multipartBody(req: Request) {
  const body = { ...(req.body ?? {}) } as Record<string, unknown>;
  if (typeof body.credit === 'string') body.credit = body.credit === 'true' || body.credit === '1';
  if (typeof body.amount === 'string') body.amount = Number(body.amount);
  return body;
}

export const postLogin = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = parse(z.object({ email: z.string().email(), password: z.string().min(1) }), req.body);
  const session = await loginAdmin(email, password);
  if (!session) return res.status(401).json({ error: 'Email atau password salah' });
  res.json(session);
});

export const getMe = asyncHandler(async (req: Request, res: Response) => {
  const a = req.admin!;
  res.json({ admin: { id: a.adminId, email: a.email, name: a.name, roles: a.roles } });
});

// ---- Kelola Admin ----
export const getAdmins = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ admins: await admins.listAdmins() });
});
export const postAdmin = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await admins.createAdmin(req.admin!.adminId, parse(admins.adminCreateSchema, req.body)));
});
export const putAdmin = asyncHandler(async (req: Request, res: Response) => {
  res.json(await admins.updateAdmin(req.admin!.adminId, req.params.id, parse(admins.adminUpdateSchema, req.body)));
});

// ---- top ups ----
export const getTopUps = asyncHandler(async (req: Request, res: Response) => {
  const q = parse(
    z.object({
      status: z.string().optional(),
      search: z.string().optional(),
      agentId: z.string().optional(),
      from: dayParam,
      to: dayParam,
      page: z.coerce.number().int().min(1).optional(),
      pageSize: z.coerce.number().int().min(1).max(200).optional(),
    }),
    req.query,
  );
  res.json(toPlain(await topup.adminListTopUps(q)));
});

export const putTopUp = asyncHandler(async (req: Request, res: Response) => {
  const input = parse(topup.adminTopUpUpdateSchema, multipartBody(req));
  let proofImageUrl: string | null = null;
  const proof = singleFile(req, 'proof');
  if (proof) proofImageUrl = (await uploadImage('topup-proof', proof, { allowedMime: PROOF_MIME, maxBytes: PROOF_MAX })).url;
  res.json(toPlain(await topup.adminUpdateTopUp({ adminId: req.admin!.adminId, roles: req.admin!.roles }, req.params.id, { ...input, proofImageUrl })));
});

export const postHutangPayment = asyncHandler(async (req: Request, res: Response) => {
  const { amount } = parse(topup.hutangPaymentSchema, multipartBody(req));
  const proof = singleFile(req, 'proof');
  const proofImageUrl = proof ? (await uploadImage('hutang-proof', proof, { allowedMime: PROOF_MIME, maxBytes: PROOF_MAX })).url : null;
  res.json(toPlain(await topup.hutangPayment(req.admin!.adminId, req.params.id, amount, proofImageUrl)));
});

// ---- transactions ----
export const getTransactions = asyncHandler(async (req: Request, res: Response) => {
  res.json(await trx.adminList(parse(trx.adminListSchema, req.query)));
});

export const putTransaction = asyncHandler(async (req: Request, res: Response) => {
  const input = parse(trx.adminUpdateSchema, req.body);
  res.json(await trx.settleTransaction(req.params.id, input, req.admin!.adminId));
});

export const postTransactionResend = asyncHandler(async (req: Request, res: Response) => {
  res.json(await trx.resendTransaction(req.params.id, req.admin!.adminId));
});

// ---- agents ----
export const getAgents = asyncHandler(async (req: Request, res: Response) => {
  res.json({ agents: toPlain(await agents.listAgents({ search: req.query.search as string, status: req.query.status as string })) });
});
export const getAgent = asyncHandler(async (req: Request, res: Response) => {
  res.json(toPlain(await agents.getAgentDetail(req.params.id)));
});
export const getAgentLedger = asyncHandler(async (req: Request, res: Response) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(200).optional() }), req.query);
  res.json(await listLedger(req.params.id, q.page, q.pageSize ?? 50, true));
});
export const getAgentMoneyHistory = asyncHandler(async (req: Request, res: Response) => {
  res.json(await listMoneyHistory(req.params.id, parse(moneyHistorySchema, req.query)));
});
export const putAgent = asyncHandler(async (req: Request, res: Response) => {
  res.json(toPlain(await agents.updateAgent(req.admin!.adminId, req.params.id, parse(agents.agentUpdateSchema, req.body))));
});
export const postFreezeSaldo = asyncHandler(async (req: Request, res: Response) => {
  res.json(toPlain(await agents.freezeSaldo(req.admin!.adminId, req.params.id, parse(agents.freezeSchema, req.body))));
});
export const postUnfreezeSaldo = asyncHandler(async (req: Request, res: Response) => {
  res.json(toPlain(await agents.unfreezeSaldo(req.admin!.adminId, req.params.id)));
});
export const postUnlockAccountLockedByPin = asyncHandler(async (req: Request, res: Response) => {
  res.json(toPlain(await agents.unlockAccountLockedByPin(req.admin!.adminId, req.params.id)));
});
export const getTransfers = asyncHandler(async (req: Request, res: Response) => {
  const q = parse(z.object({ status: z.string().optional(), agentId: z.string().optional() }), req.query);
  res.json({ transfers: await transfers.listTransfers(q) });
});
export const postTransferDraft = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await transfers.createDraft(req.admin!.adminId, parse(transfers.draftSchema, req.body)));
});
export const postTransferApprove = asyncHandler(async (req: Request, res: Response) => {
  res.json(await transfers.approveDraft(req.admin!.adminId, req.params.id));
});
export const postTransferReject = asyncHandler(async (req: Request, res: Response) => {
  res.json(await transfers.rejectDraft(req.admin!.adminId, req.params.id, parse(transfers.reasonSchema, req.body).reason));
});
export const postTransferReverse = asyncHandler(async (req: Request, res: Response) => {
  res.json(await transfers.reverseTransfer(req.admin!.adminId, req.params.id, parse(transfers.reasonSchema, req.body).reason));
});
export const postAdjustSaldo = asyncHandler(async (req: Request, res: Response) => {
  res.json(await agents.adjustSaldo(req.admin!.adminId, req.params.id, parse(agents.adjustSaldoSchema, req.body)));
});
export const postTransferCommissionId = asyncHandler(async (req: Request, res: Response) => {
  const { toAgentId } = parse(z.object({ toAgentId: z.string().min(1) }), req.body);
  res.json(await transferCommissionId(req.admin!.adminId, req.params.id, toAgentId));
});

// ---- mitra / commissions ----
export const getConnections = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ connections: await listConnections() });
});
export const putConnection = asyncHandler(async (req: Request, res: Response) => {
  const { commisionAmount } = parse(z.object({ commisionAmount: z.number().int().min(0) }), req.body);
  res.json(await updateConnectionAmount(req.admin!.adminId, req.params.id, commisionAmount));
});
export const getCommissions = asyncHandler(async (req: Request, res: Response) => {
  res.json({ commissions: await adminListCommissions({ agentId: req.query.agent as string, status: req.query.status as string }) });
});

// ---- segments ----
export const getSegments = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ segments: await seg.adminListSegments() });
});
export const getSegment = asyncHandler(async (req: Request, res: Response) => {
  res.json(await seg.adminGetSegment(req.params.id));
});
export const postSegment = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await seg.createSegment(parse(seg.segmentSchema, req.body)));
});
export const putSegment = asyncHandler(async (req: Request, res: Response) => {
  res.json(await seg.updateSegment(req.params.id, parse(seg.segmentSchema.partial(), req.body)));
});
export const putSegmentsReorder = asyncHandler(async (req: Request, res: Response) => {
  res.json({ segments: await seg.reorderSegments(parse(seg.reorderSchema, req.body).ids) });
});
export const deleteSegment = asyncHandler(async (req: Request, res: Response) => {
  await seg.deleteSegment(req.params.id);
  res.status(204).end();
});
export const putSegmentDraft = asyncHandler(async (req: Request, res: Response) => {
  const { tree } = parse(z.object({ tree: z.unknown() }), req.body);
  res.json(await seg.saveDraft(req.admin!.adminId, req.params.id, tree));
});
export const postSegmentValidate = asyncHandler(async (req: Request, res: Response) => {
  const { tree, strict } = parse(z.object({ tree: z.unknown(), strict: z.boolean().optional() }), req.body);
  res.json(await seg.validateTree(tree, !!strict));
});
export const postSegmentPublish = asyncHandler(async (req: Request, res: Response) => {
  res.json(await seg.publishSegment(req.admin!.adminId, req.params.id));
});
export const postSegmentDuplicate = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await seg.duplicateSegment(req.admin!.adminId, req.params.id, parse(seg.duplicateSchema, req.body ?? {})));
});
export const getSegmentVersions = asyncHandler(async (req: Request, res: Response) => {
  res.json({ versions: await seg.listVersions(req.params.id) });
});
export const postSegmentRestore = asyncHandler(async (req: Request, res: Response) => {
  const { versionId } = parse(z.object({ versionId: z.string().min(1) }), req.body);
  res.json(await seg.restoreVersion(req.admin!.adminId, req.params.id, versionId));
});
export const postSegmentDiscardDraft = asyncHandler(async (req: Request, res: Response) => {
  res.json(await seg.discardDraft(req.params.id));
});

// ---- packages ----
export const getPackages = asyncHandler(async (req: Request, res: Response) => {
  res.json({ packages: await pkg.listPackages({ category: req.query.category as string, q: req.query.q as string }) });
});
export const getPricing = asyncHandler(async (req: Request, res: Response) => {
  res.json(await pricing.listPricing(parse(pricing.pricingQuerySchema, req.query), hasRole(req.admin, 'HARGA', 'PRODUCT')));
});
export const putPricing = asyncHandler(async (req: Request, res: Response) => {
  res.json(await pricing.updatePricing(req.admin!.adminId, parse(pricing.pricingUpdateSchema, req.body)));
});
export const getPackageCategories = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ categories: await pkg.listCategories() });
});
export const postPackage = asyncHandler(async (req: Request, res: Response) => {
  const input = parse(pkg.packageSchema, req.body);
  const tilesWithAktifProductsBefore = await updater.tilesWithAktifProducts();
  const created = await pkg.createPackage(input);
  if (input.extraCategories?.length) await updater.syncTileOfPackage(req.admin!.adminId, created, tilesWithAktifProductsBefore);
  res.status(201).json(created);
});
export const putPackage = asyncHandler(async (req: Request, res: Response) => {
  const input = parse(pkg.packageSchema.partial(), req.body);
  const tilesWithAktifProductsBefore = await updater.tilesWithAktifProducts();
  const updated = await pkg.updatePackage(req.params.id, input);
  // the Aktif switch or the extra categories can empty a category or bring it back: the tile tree follows
  if (input.isActive !== undefined || input.extraCategories !== undefined) await updater.syncTileOfPackage(req.admin!.adminId, updated, tilesWithAktifProductsBefore);
  res.json(updated);
});
export const postPackageMove = asyncHandler(async (req: Request, res: Response) => {
  const tilesWithAktifProductsBefore = await updater.tilesWithAktifProducts();
  const moved = await pkg.movePackage(req.params.id, parse(pkg.movePackageSchema, req.body));
  // a new first product can change the order of the tile's categories
  await updater.syncTileOfPackage(req.admin!.adminId, moved, tilesWithAktifProductsBefore);
  res.status(204).end();
});
export const deletePackage = asyncHandler(async (req: Request, res: Response) => {
  await pkg.deletePackage(req.params.id);
  res.status(204).end();
});
export const postPackagesImport = asyncHandler(async (req: Request, res: Response) => {
  const { csv } = parse(z.object({ csv: z.string().min(1) }), req.body);
  res.json(await pkg.importPackagesCsv(csv));
});

// ---- prefixes / config / uploads ----
export const getPrefixes = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ prefixes: await listPrefixes() });
});
export const postPrefix = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await upsertPrefix(parse(prefixSchema, req.body)));
});
export const deletePrefixHandler = asyncHandler(async (req: Request, res: Response) => {
  await deletePrefix(req.params.id);
  res.status(204).end();
});
export const getPaymentBanks = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await paymentBanks());
});
export const putPaymentBank = asyncHandler(async (req: Request, res: Response) => {
  const { bank, hidden } = parse(hiddenBankSchema, req.body);
  const banks = await setBankHidden(bank, hidden);
  await audit(req.admin!.adminId, hidden ? 'BANK_HIDE' : 'BANK_SHOW', 'StoreConfig', 'singleton', { bank });
  res.json(banks);
});

export const getConfigHandler = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await getConfig());
});
export const putConfigHandler = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateConfig(parse(configUpdateSchema, req.body), hasRole(req.admin)));
});
export const postUpload = asyncHandler(async (req: Request, res: Response) => {
  const file = singleFile(req, 'file');
  if (!file) throw badRequest('File tidak ditemukan (field "file")');
  const folder = typeof req.body?.folder === 'string' ? req.body.folder : 'media';
  res.status(201).json(await uploadImage(folder, file));
});

// ---- product updater ----
export const getProductUpdaterInfo = asyncHandler(async (_req: Request, res: Response) => {
  res.json({ rule: await updater.currentRule(), history: await updater.listUpdates() });
});
export const getProductUpdaterExport = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await updater.exportDetailProduk());
});
export const postProductUpdaterPreview = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updater.previewUpdate(parse(updater.updaterSchema, req.body)));
});
export const postProductUpdaterApply = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updater.applyUpdate(req.admin!.adminId, parse(updater.updaterSchema, req.body)));
});
export const postOtomaxHargaModalPreview = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updater.previewOtomaxHargaModal(parse(updater.otomaxHargaModalSchema, req.body)));
});
export const postOtomaxHargaModalApply = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updater.applyOtomaxHargaModal(req.admin!.adminId, parse(updater.otomaxHargaModalSchema, req.body)));
});

// ---- integrations ----
export const getIntegrations = asyncHandler(async (_req: Request, res: Response) => {
  res.json(integrationStatus());
});
export const getProductIntegrations = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await productIntegrationStatus());
});
export const postTelegramTest = asyncHandler(async (req: Request, res: Response) => {
  res.json(await sendTelegramTest(req.admin!.email));
});

export const getBillers = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await bills.listBillers());
});

export const postBiller = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await bills.createBiller(req.admin!.adminId, parse(bills.billerSchema, req.body)));
});

export const putBiller = asyncHandler(async (req: Request, res: Response) => {
  res.json(await bills.updateBiller(req.admin!.adminId, req.params.id, parse(bills.billerSchema, req.body)));
});

export const postBillerCheck = asyncHandler(async (req: Request, res: Response) => {
  const { customerId } = parse(bills.checkInputSchema, req.body);
  res.json(await bills.adminCheck(req.admin!.adminId, req.params.id, customerId));
});

export const getBillCheck = asyncHandler(async (req: Request, res: Response) => {
  res.json(await bills.adminGetCheck(req.params.id));
});

export const getQris = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await qris.adminListQris());
});

export const postQris = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await qris.adminCreateQris(req.admin!.adminId, parse(qris.qrisSchema, req.body)));
});

export const putQris = asyncHandler(async (req: Request, res: Response) => {
  res.json(await qris.adminUpdateQris(req.admin!.adminId, req.params.id, parse(qris.qrisUpdateSchema, req.body)));
});

export const deleteQris = asyncHandler(async (req: Request, res: Response) => {
  res.json(await qris.adminDeleteQris(req.admin!.adminId, req.params.id));
});

export const getKycList = asyncHandler(async (req: Request, res: Response) => {
  res.json(await kyc.adminListKyc(parse(kyc.kycListSchema, req.query)));
});

export const getKycFile = asyncHandler(async (req: Request, res: Response) => {
  const file = await kyc.adminKycFile(req.params.id, req.params.kind);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.data);
});

export const putKyc = asyncHandler(async (req: Request, res: Response) => {
  res.json(await kyc.adminReviewKyc(req.admin!.adminId, req.params.id, parse(kyc.kycReviewSchema, req.body)));
});
