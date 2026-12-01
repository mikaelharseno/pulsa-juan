# Murah Kuota: recommended accounting ledger

Status: **recommendation for review** (meeting 26 Nov 2026). Nothing here is built yet.

This is the company's own books (Murah Kuota as a business), in double entry.
The app already keeps an **agent sub-ledger** (`SaldoLedger`, one row per saldo
change per agent). This document adds the company **general ledger** on top of it
and maps every money operation in the app to journal entries.

Amounts are rupiah. "Dr" = debit, "Cr" = credit. Every entry balances.

---

## 1. Chart of accounts

| No. | Account (Indonesian) | Type | Normal | What it holds | Where the number comes from today |
|---|---|---|---|---|---|
| 1101 | Kas Bank BRI | Asset | Dr | Money in the BRI account | Bank statement |
| 1102 | Kas Bank BCA | Asset | Dr | Money in the BCA account | Bank statement |
| 1103 | Kas Bank Mandiri | Asset | Dr | Money in the Mandiri account | Bank statement |
| 1110 | Dana QRIS dalam penyelesaian | Asset | Dr | QRIS payments received but not yet settled into a bank account | `TopUpOrder` (bank = QRIS, PAID) minus settlements |
| 1200 | Deposit supplier (OtomaX / Pasar) | Asset | Dr | Prepaid balance held at each supplier | Supplier balance report |
| 1300 | Piutang agen (hutang agen) | Asset | Dr | What agents owe us (credit top-ups, clawback shortfalls, reversed transfers) | `Agent.hutang` (sum) |
| 2100 | Titipan saldo agen | Liability | Cr | Agents' spendable saldo: money we hold for them | `Agent.saldo` (sum) |
| 2110 | Transaksi dalam proses | Liability | Cr | Saldo already debited for orders still PENDING | `Transaction` PENDING (sum of `total`) |
| 2200 | Komisi mitra belum diklaim | Liability | Cr | Commissions earned on successful orders, not yet claimed | `AgentMarkupCommision` UNCLAIMED with transaction SUCCESS |
| 2300 | Hutang supplier | Liability | Cr | Supplier charges not yet paid (only if a supplier bills afterwards instead of using a deposit) | Supplier invoice |
| 3100 | Modal disetor | Equity | Cr | Owner's capital | Manual |
| 3200 | Laba ditahan | Equity | Cr | Accumulated profit | Year-end close |
| 4100 | Penjualan produk | Revenue | Cr | Pulsa, data, SMS/telepon, token PLN, e-wallet and game orders that succeeded: the price charged to the agent | `Transaction.total` (SUCCESS, non-bill) |
| 4110 | Retur penjualan | Contra-revenue | Dr | Successful orders later refunded | `Transaction.total` (REFUNDED) |
| 4200 | Pendapatan biaya admin tagihan | Revenue | Cr | Our part of the admin fee on bill payments (`ourFee`) | `Transaction.adminFee − supplierAdmin` (bills) |
| 4300 | Pendapatan biaya QRIS | Revenue | Cr | The 1% QRIS fee charged to agents on top-ups above Rp 500.000 | `TopUpOrder.adminFee` |
| 5100 | HPP (harga pokok penjualan) | Expense | Dr | What the supplier charged us for each successful order | **Not stored today** (see §4, gap 1) |
| 5110 | Retur HPP | Contra-expense | Cr | Supplier refunds of HPP on refunded orders | Supplier report |
| 5200 | Beban komisi mitra | Expense | Dr | Commission paid to uplines (per product, since 19 Nov) | `AgentMarkupCommision.amount` |
| 5300 | Biaya MDR QRIS | Expense | Dr | Acquirer fee on QRIS settlement (outside the app) | Settlement report |
| 5310 | Biaya administrasi bank | Expense | Dr | Bank transfer / monthly fees | Bank statement |
| 5400 | Beban penyesuaian saldo | Expense | Dr | Saldo given to an agent by admin adjustment (goodwill, corrections) | `SaldoLedger` ADJUSTMENT (positive) |
| 5410 | Kerugian piutang tak tertagih | Expense | Dr | Agent debt written off | Manual |
| 5420 | Kerugian transaksi | Expense | Dr | Orders delivered by the supplier but refunded to the agent and **not** refunded by the supplier | Manual / supplier report |

**Why "Titipan saldo agen" is a liability:** saldo is money agents gave us to spend
later. Until they buy something it is theirs, so it is a debt we owe them, not revenue.
Revenue is booked only when an order **succeeds**.

**Why the kode unik is not revenue:** today the full transfer (amount + kode unik)
is credited to the agent's saldo (`topup.service.ts`: credited = `totalTransfer − adminFee`),
so the kode unik is part of the agent's saldo too.

---

## 2. How each operation in the app changes the accounts

### A. Top up by bank transfer (BRI / BCA / Mandiri), confirmed by admin
`TopUpOrder` PENDING → PAID. Saldo is credited with `totalTransfer` (amount + kode unik).

| | Account | Dr | Cr |
|---|---|---|---|
| | 1101/1102/1103 Kas Bank (the chosen bank) | totalTransfer | |
| | 2100 Titipan saldo agen | | totalTransfer |

Nothing is booked while the order is PENDING, CLAIMED (agent says "sudah transfer"),
REJECTED or EXPIRED: no money has moved yet.

### B. Top up by QRIS, confirmed by admin
Credited = `totalTransfer − adminFee`; the 1% fee above Rp 500.000 is ours.

| | Account | Dr | Cr |
|---|---|---|---|
| | 1110 Dana QRIS dalam penyelesaian | totalTransfer | |
| | 2100 Titipan saldo agen | | totalTransfer − adminFee |
| | 4300 Pendapatan biaya QRIS | | adminFee |

**QRIS settlement** (outside the app, from the acquirer report, per day):

| | Account | Dr | Cr |
|---|---|---|---|
| | Kas Bank (settlement account) | net settled | |
| | 5300 Biaya MDR QRIS | MDR | |
| | 1110 Dana QRIS dalam penyelesaian | | gross |

### C. Top up on credit (hutang), OWNER only
`isCredit = true`: saldo is credited, no money came in, `Agent.hutang` grows.

| | Account | Dr | Cr |
|---|---|---|---|
| | 1300 Piutang agen | amount | |
| | 2100 Titipan saldo agen | | amount |

### D. Hutang payment (agent pays back, OWNER records it)

| | Account | Dr | Cr |
|---|---|---|---|
| | Kas Bank | amount | |
| | 1300 Piutang agen | | amount |

### E. Purchase created (order PENDING)
Saldo is debited immediately (`debitSaldo`, `SaldoLedger` PURCHASE).

| | Account | Dr | Cr |
|---|---|---|---|
| | 2100 Titipan saldo agen | total | |
| | 2110 Transaksi dalam proses | | total |

Not revenue yet: the product may still fail.

### F. Purchase SUCCESS (product or e-wallet / game / PLN)

| | Account | Dr | Cr |
|---|---|---|---|
| | 2110 Transaksi dalam proses | total | |
| | 4100 Penjualan produk | | total |
| | 5100 HPP | supplier cost | |
| | 1200 Deposit supplier | | supplier cost |
| | 5200 Beban komisi mitra *(only if the buyer has an upline)* | commission | |
| | 2200 Komisi mitra belum diklaim | | commission |

Gross margin of the order = total − supplier cost − commission. This is the same
formula as the new margin column in Harga Agen.

### G. Bill payment SUCCESS (tagihan)
The bill amount is passed through to the biller, so only our admin fee is revenue.
`total = amountBase (bill) + adminFee`, and `adminFee = supplierAdmin + ourFee`.

| | Account | Dr | Cr |
|---|---|---|---|
| | 2110 Transaksi dalam proses | total | |
| | 1200 Deposit supplier | | amountBase + supplierAdmin |
| | 4200 Pendapatan biaya admin tagihan | | ourFee |

Bills earn no commission (as in the app today).

### H. Purchase FAILED
Saldo goes back (`SaldoLedger` REFUND). Unclaimed commission rows are voided; nothing
was booked for them because commission is booked only at SUCCESS.

| | Account | Dr | Cr |
|---|---|---|---|
| | 2110 Transaksi dalam proses | total | |
| | 2100 Titipan saldo agen | | total |

### I. Refund of a SUCCESS order (REFUNDED)
The agent gets `total` back. Commissions: unclaimed ones are voided; claimed ones are
pulled back from the upline's saldo, and any shortfall becomes the upline's hutang.

| | Account | Dr | Cr |
|---|---|---|---|
| | 4110 Retur penjualan | total | |
| | 2100 Titipan saldo agen (buyer) | | total |
| *unclaimed commission* | 2200 Komisi mitra belum diklaim | commission | |
| | 5200 Beban komisi mitra | | commission |
| *claimed commission* | 2100 Titipan saldo agen (upline) | taken from saldo | |
| | 1300 Piutang agen (upline) | shortfall | |
| | 5200 Beban komisi mitra | | commission |
| *supplier refunded us* | 1200 Deposit supplier | supplier cost | |
| | 5110 Retur HPP | | supplier cost |
| *supplier did not refund* | (nothing: the HPP stays; optionally reclassify to 5420 Kerugian transaksi) | | |

### J. Commission claim (upline taps "Klaim komisi")
Only commissions of SUCCESS orders can be claimed (already true in the app).

| | Account | Dr | Cr |
|---|---|---|---|
| | 2200 Komisi mitra belum diklaim | amount | |
| | 2100 Titipan saldo agen | | amount |

### K. Saldo transfer between agents
Both sides are inside 2100. **No general ledger entry**; only the agent sub-ledger
changes (`SaldoLedger` TRANSFER on both agents). The total of 2100 does not change.

A **reversed** transfer whose recipient no longer has the saldo turns the shortfall into hutang:

| | Account | Dr | Cr |
|---|---|---|---|
| | 1300 Piutang agen (recipient) | shortfall | |
| | 2100 Titipan saldo agen | | shortfall |

### L. Admin saldo adjustment
Today an adjustment is a bare + or − with a free-text note. Recommended: make the
admin pick a **reason** so it can be booked correctly:

| Reason | Dr | Cr |
|---|---|---|
| Correction of a top up that was confirmed for the wrong amount | Kas Bank / 2100 | 2100 / Kas Bank |
| Goodwill / compensation to the agent (+) | 5400 Beban penyesuaian saldo | 2100 Titipan saldo agen |
| Taking saldo back (−) | 2100 Titipan saldo agen | 5400 Beban penyesuaian saldo |

### M. Supplier deposit top up (outside the app)

| | Account | Dr | Cr |
|---|---|---|---|
| | 1200 Deposit supplier | amount | |
| | Kas Bank | | amount |

### N. Not money (no entry)
- **Agent's own sell price** (`sellPrice`, "Harga jual ke pelanggan"): what the agent
  charges its customer is the agent's own business, outside our books.
- **Poin**: a field only, it has no rupiah value yet. If points become redeemable
  for saldo, add a liability "Poin agen" and book points as they are earned.
- **Withdrawing saldo to a bank account**: the app has no withdrawal today. If added:
  Dr 2100 Titipan saldo agen, Cr Kas Bank.

---

## 3. Checks the system can run every day (reconciliation)

Each check compares a general ledger balance with the number the app already has.
A difference means a missing or wrong entry.

| Account | Must equal |
|---|---|
| 2100 Titipan saldo agen | sum of `Agent.saldo` |
| 2110 Transaksi dalam proses | sum of `Transaction.total` where status = PENDING |
| 2200 Komisi mitra belum diklaim | sum of UNCLAIMED commissions whose transaction is SUCCESS |
| 1300 Piutang agen | sum of `Agent.hutang` |
| 1200 Deposit supplier | supplier's balance report (manual check) |
| Kas Bank per bank | bank statement (manual check) |

Plus: for every agent, the last `SaldoLedger.balanceAfter` equals `Agent.saldo`.

---

## 4. What the app is missing to produce these books

1. **The supplier cost of each order is not saved.** `Transaction` stores the agent
   price (`total`) but not `Package.hargaBeli` at the time of purchase, and the
   cost can change with every Product Updater upload. Without it, HPP and real
   margin per order cannot be computed afterwards.
   *Recommendation:* add `Transaction.costAmount` (hargaBeli at purchase) and, when
   OtomaX reports it, `Transaction.supplierPrice` (what the supplier actually charged).
2. **No company journal.** *Recommendation:* tables `Account`, `JournalEntry`
   (date, source type, source id, memo) and `JournalLine` (account, debit, credit,
   agent id optional). Each operation above writes its entry **inside the same
   database transaction** as the saldo change, keyed by (source type, source id,
   event) so it can never be written twice.
3. **Money outside the app** (QRIS settlement and MDR, supplier deposit top ups,
   bank fees, owner capital) has no screen. *Recommendation:* a "Jurnal manual"
   page in the dashboard (OWNER only), with these entries as templates.
4. **Adjustment reasons** (§2 L): add a reason list to the saldo adjustment dialog.
5. **Reports** from the journal: trial balance (neraca saldo), profit and loss
   (laba rugi) per month, balance sheet (neraca), and the daily checks in §3.

### Suggested order of work
1. Save `costAmount` on every new order (small, and it unlocks margin reports right away).
2. Journal tables + automatic entries for A–L.
3. Daily reconciliation checks (§3) with a Telegram alert on a difference.
4. Jurnal manual page and the monthly reports.

---

## 5. Questions for your review
1. **Gross or net revenue for products?** This draft books the full order price as
   revenue (4100) and the supplier cost as HPP (5100). The alternative is to book
   only the margin as revenue. Gross is usual for a reseller that sets its own prices;
   your accountant may prefer net.
2. **When is commission an expense?** This draft books it when the order succeeds
   (accrual), not when the upline claims it. That matches the profit of the month the
   sale happened.
3. **Is the kode unik really the agent's?** It is credited to saldo today. If it should
   be our income instead, top ups would credit only `amount` and the kode unik would
   go to a revenue account.
4. **QRIS settlement:** which bank account does each static QRIS settle to, and is
   the MDR shown per day in the acquirer report?
5. **Suppliers:** does every supplier work on a prepaid deposit (1200), or do some
   bill afterwards (2300)?
