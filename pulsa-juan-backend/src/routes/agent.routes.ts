import { Router } from 'express';

import * as c from '../controller/agent.controller';
import { appVersionGate } from '../lib/appVersion';
import { rateLimitPerIp } from '../lib/rateLimit';
import { authenticateAgent } from '../middleware/authenticateAgent';

const router = Router();

// forced update (StoreConfig.minAppVersion); GET /config stays open so 1.3.0+ can show its dialog
router.use(appVersionGate);

router.post('/auth/register', c.postRegister);
router.post('/auth/login', c.postLogin);
router.post('/auth/google', c.postGoogle);
router.post('/auth/otp/request', c.postOtpRequest);
router.post('/auth/otp/verify', c.postOtpVerify);
router.post('/auth/phone-status', rateLimitPerIp(30, 60_000), c.postPhoneStatus);
router.post('/auth/login/pin', c.postPinLogin);
router.post('/auth/pin/reset', c.postPinReset);
router.get('/config', c.getAgentConfig);
router.get('/regions/provinces', c.getRegionProvinces);
router.get('/regions/:code/children', c.getRegionChildren);
router.post('/regions/match', c.postRegionMatch);

router.use(authenticateAgent);

router.get('/me', c.getMe);
router.put('/me', c.putMe);
router.put('/me/pin', c.putPin);
router.get('/ledger', c.getLedger);
router.get('/home', c.getHome);
router.get('/segments/:id/tree', c.getSegmentTree);
router.post('/inquiries', c.postInquiry);
router.get('/inquiries/:id', c.getInquiry);
router.post('/name-checks', c.postNameCheck);
router.get('/name-checks/:id', c.getNameCheck);

router.post('/topups', c.postTopUp);
router.get('/topups', c.getTopUps);
router.get('/topups/:id', c.getTopUp);
router.put('/topups/:id/bank', c.putTopUpBank);
router.post('/topups/:id/claim', c.postTopUpClaim);

router.post('/transactions', c.postTransaction);
router.get('/transactions', c.getTransactions);
router.get('/transactions/:id', c.getTransaction);
router.put('/transactions/:id/sell-price', c.putTransactionSellPrice);
router.post('/transactions/:id/bon', c.postTransactionBon);
router.get('/sell-prices', c.getSellPrices);
router.delete('/sell-prices/:id', c.deleteSellPrice);
router.get('/rekap', c.getRekap);
router.get('/sell-margins', c.getSellMargins);
router.put('/sell-margins', c.putSellMargins);

router.post('/transfers/lookup', c.postTransferLookup);
router.post('/transfers', c.postTransfer);

router.get('/commissions', c.getCommissions);
router.post('/commissions/claim', c.postClaimCommissions);
router.get('/mitra', c.getMitra);
router.post('/mitra/referrer', c.postMitraReferrer);

router.get('/kyc', c.getKyc);
router.post('/kyc', c.postKyc);
router.post('/kyc/liveness', c.postLivenessStart);
router.post('/kyc/liveness/:id', c.postLivenessCheck);

export default router;
