import { Router } from 'express';

import * as c from '../controller/admin.controller';
import { allow, authenticateAdmin } from '../middleware/authenticateAdmin';

// Every route after /login needs a signed-in admin. allow(...) lists the roles that may use a route;
// SUPERADMIN always passes, and allow() with no roles means SUPERADMIN only.
const router = Router();

router.post('/login', c.postLogin);
router.use(authenticateAdmin);
router.get('/me', c.getMe);
router.post('/uploads', c.postUpload);

// Kelola Admin: SUPERADMIN only (allow() with no roles).
router.get('/admins', allow(), c.getAdmins);
router.post('/admins', allow(), c.postAdmin);
router.put('/admins/:id', allow(), c.putAdmin);

router.get('/topups', allow('TOPUP', 'FINANCE'), c.getTopUps);
router.put('/topups/:id', allow('TOPUP'), c.putTopUp);
// banks shown in the app's payment choice; a TOPUP admin hides one while its system is down
router.get('/payment-banks', allow('TOPUP', 'FINANCE'), c.getPaymentBanks);
router.put('/payment-banks', allow('TOPUP'), c.putPaymentBank);

router.get('/transactions', allow('TOPUP', 'FINANCE'), c.getTransactions);
router.put('/transactions/:id', allow('TOPUP'), c.putTransaction);
router.post('/transactions/:id/resend', allow('TOPUP'), c.postTransactionResend);

router.get('/agents', allow('TOPUP', 'FINANCE', 'HARGA'), c.getAgents);
router.get('/agents/:id', allow('TOPUP', 'FINANCE'), c.getAgent);
router.get('/agents/:id/ledger', allow('TOPUP', 'FINANCE'), c.getAgentLedger);
router.get('/agents/:id/money-history', allow('TOPUP', 'FINANCE'), c.getAgentMoneyHistory);
router.put('/agents/:id', allow('FINANCE'), c.putAgent);
router.post('/agents/:id/adjust-saldo', allow('FINANCE'), c.postAdjustSaldo);
router.post('/agents/:id/freeze', allow('FINANCE'), c.postFreezeSaldo);
router.post('/agents/:id/unfreeze', allow('FINANCE'), c.postUnfreezeSaldo);
router.post('/agents/:id/unlock-pin', allow('FINANCE'), c.postUnlockAccountLockedByPin);
// top-ups, credit top-ups and hutang payments are TOPUP work only (meeting 10 Dec)
router.post('/agents/:id/hutang-payment', allow('TOPUP'), c.postHutangPayment);
router.post('/agents/:id/transfer-commission-id', allow('FINANCE'), c.postTransferCommissionId);

router.get('/transfers', allow('FINANCE'), c.getTransfers);
router.post('/transfers', allow('FINANCE'), c.postTransferDraft);
router.post('/transfers/:id/approve', allow('FINANCE'), c.postTransferApprove);
router.post('/transfers/:id/reject', allow('FINANCE'), c.postTransferReject);
router.post('/transfers/:id/reverse', allow('FINANCE'), c.postTransferReverse);

router.get('/mitra-connections', allow('FINANCE'), c.getConnections);
router.put('/mitra-connections/:id', allow('FINANCE'), c.putConnection);
router.get('/commissions', allow('FINANCE'), c.getCommissions);

router.get('/segments', allow('PRODUCT'), c.getSegments);
router.post('/segments', allow('PRODUCT'), c.postSegment);
router.put('/segments/reorder', allow('PRODUCT'), c.putSegmentsReorder);
router.get('/segments/:id', allow('PRODUCT'), c.getSegment);
router.put('/segments/:id', allow('PRODUCT'), c.putSegment);
router.delete('/segments/:id', allow(), c.deleteSegment);
router.put('/segments/:id/draft', allow('PRODUCT'), c.putSegmentDraft);
router.post('/segments/:id/validate', allow('PRODUCT'), c.postSegmentValidate);
router.post('/segments/:id/publish', allow('PRODUCT'), c.postSegmentPublish);
router.post('/segments/:id/duplicate', allow('PRODUCT'), c.postSegmentDuplicate);
router.get('/segments/:id/versions', allow('PRODUCT'), c.getSegmentVersions);
router.post('/segments/:id/restore', allow('PRODUCT'), c.postSegmentRestore);
router.post('/segments/:id/discard-draft', allow('PRODUCT'), c.postSegmentDiscardDraft);

router.get('/packages', allow('PRODUCT'), c.getPackages);
router.get('/packages/categories', allow('PRODUCT'), c.getPackageCategories);
router.post('/packages', allow('PRODUCT'), c.postPackage);
router.post('/packages/import', allow('PRODUCT'), c.postPackagesImport);
router.put('/packages/:id', allow('PRODUCT'), c.putPackage);
router.post('/packages/:id/move', allow('PRODUCT'), c.postPackageMove);
router.delete('/packages/:id', allow(), c.deletePackage);
router.get('/pricing', allow('HARGA'), c.getPricing);
router.put('/pricing', allow('HARGA'), c.putPricing);

router.get('/provider-prefixes', allow(), c.getPrefixes);
router.post('/provider-prefixes', allow(), c.postPrefix);
router.delete('/provider-prefixes/:id', allow(), c.deletePrefixHandler);

router.get('/config', allow(), c.getConfigHandler);
router.put('/config', allow(), c.putConfigHandler);
router.get('/kyc', allow('FINANCE'), c.getKycList);
router.get('/kyc/:id/files/:kind', allow('FINANCE'), c.getKycFile);
router.put('/kyc/:id', allow('FINANCE'), c.putKyc);
router.get('/qris', allow(), c.getQris);
router.post('/qris', allow(), c.postQris);
router.put('/qris/:id', allow(), c.putQris);
router.delete('/qris/:id', allow(), c.deleteQris);

router.get('/product-updater', allow('PRODUCT'), c.getProductUpdaterInfo);
router.get('/product-updater/export', allow('PRODUCT'), c.getProductUpdaterExport);
router.post('/product-updater/preview', allow('PRODUCT'), c.postProductUpdaterPreview);
router.post('/product-updater/apply', allow('PRODUCT'), c.postProductUpdaterApply);
router.post('/product-updater/otomax-harga-modal/preview', allow('PRODUCT'), c.postOtomaxHargaModalPreview);
router.post('/product-updater/otomax-harga-modal/apply', allow('PRODUCT'), c.postOtomaxHargaModalApply);

router.get('/billers', allow('PRODUCT'), c.getBillers);
router.post('/billers', allow('PRODUCT'), c.postBiller);
router.put('/billers/:id', allow('PRODUCT'), c.putBiller);
router.post('/billers/:id/check', allow('PRODUCT'), c.postBillerCheck);
router.get('/bill-checks/:id', allow('PRODUCT'), c.getBillCheck);

router.get('/integrations', allow('PRODUCT'), c.getIntegrations);
router.get('/integrations/products', allow('PRODUCT'), c.getProductIntegrations);
router.post('/integrations/telegram/test', allow(), c.postTelegramTest);

export default router;
