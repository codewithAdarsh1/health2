import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBillAgainstPolicy, evaluateAllBills, simulateExpenseCheck, POLICY_PRESETS } from './insurance';
import type { BillingRecord, InsurancePolicy } from './types';

const basePolicy: InsurancePolicy = {
  id: 'p1',
  policyNumber: 'POL-100',
  ...POLICY_PRESETS[0]!,
  priorUsedAnnual: 0,
  priorUsedOpd: 0,
  annualLimit: 100000,
  opdLimit: 20000,
  perVisitCap: 10000,
  annualDeductible: 1000,
  copayPercent: 10,
  roomRentDailyCap: 1500,
  preAuthThreshold: 15000,
  claimWindowDays: 30,
};

test('evaluates covered and excluded items accurately with deductible and copay', () => {
  const bill: BillingRecord = {
    id: 'b1',
    providerName: 'City Hospital',
    invoiceNumber: 'INV-1',
    billDate: '2027-01-01',
    currency: 'NPR',
    encounterType: 'opd',
    diagnosisMentioned: 'Fever follow-up',
    hasItemizedReceipt: true,
    hasDoctorStamp: true,
    hasPrescriptionAttached: true,
    preAuthObtained: false,
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: 5500,
    claimStatus: 'draft',
    items: [
      { id: '1', description: 'Doctor consultation', category: 'consultation', quantity: 1, unitPrice: 1000, amount: 1000 },
      { id: '2', description: 'CBC lab panel', category: 'lab', quantity: 1, unitPrice: 3000, amount: 3000 },
      { id: '3', description: 'Multivitamin supplement', category: 'wellness', quantity: 1, unitPrice: 1500, amount: 1500 },
    ],
  };

  const result = evaluateBillAgainstPolicy(bill, basePolicy, {
    usedAnnualBefore: 0,
    usedOpdBefore: 0,
    deductibleAlreadyMet: 0,
    now: new Date('2027-01-01'),
  });

  // Eligible = 4000 (consultation + lab); excluded = 1500 (multivitamin)
  assert.equal(result.eligibleSubtotal, 4000);
  assert.equal(result.deductibleApplied, 1000);
  // After deductible = 3000; 10% copay = 300; policy pays = 2700
  assert.equal(result.copayAmount, 300);
  assert.equal(result.policyPays, 2700);
  assert.equal(result.outOfPocketTotal, 2800);
  assert.equal(result.lineResults[2]!.eligibility, 'excluded');
  assert.equal(result.staysInsidePolicy, false);
});

test('flags room rent above daily cap and pre-auth required on large procedures', () => {
  const bill: BillingRecord = {
    id: 'b2',
    providerName: 'Metro Hospital',
    invoiceNumber: 'INV-2',
    billDate: '2027-01-01',
    currency: 'NPR',
    encounterType: 'ipd',
    diagnosisMentioned: 'Daycare surgery',
    hasItemizedReceipt: true,
    hasDoctorStamp: true,
    hasPrescriptionAttached: true,
    preAuthObtained: false,
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: 23000,
    claimStatus: 'draft',
    items: [
      { id: '1', description: 'Private room 2 days', category: 'room', quantity: 2, unitPrice: 2500, amount: 5000 },
      { id: '2', description: 'Surgical procedure', category: 'procedure', quantity: 1, unitPrice: 18000, amount: 18000 },
    ],
  };

  const result = evaluateBillAgainstPolicy(bill, basePolicy, {
    usedAnnualBefore: 0,
    usedOpdBefore: 0,
    deductibleAlreadyMet: 1000,
    now: new Date('2027-01-01'),
  });

  assert.equal(result.lineResults[0]!.eligibility, 'partial');
  assert.equal(result.lineResults[0]!.eligibleAmount, 3000);
  assert.equal(result.lineResults[1]!.eligibility, 'preauth_required');
  assert.equal(result.claimReady, false);
  assert.ok(result.risks.some((r) => r.title.includes('Pre-authorization')));
  assert.ok(result.risks.some((r) => r.title.includes('Room rent')));
});

test('rolls OPD annual limit forward across multiple bills', () => {
  const mkBill = (id: string, date: string, amount: number): BillingRecord => ({
    id,
    providerName: 'Clinic',
    invoiceNumber: id,
    billDate: date,
    currency: 'NPR',
    encounterType: 'opd',
    diagnosisMentioned: 'Checkup',
    hasItemizedReceipt: true,
    hasDoctorStamp: true,
    hasPrescriptionAttached: true,
    preAuthObtained: true,
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: amount,
    claimStatus: 'ready',
    items: [{ id: `${id}-1`, description: 'Lab test', category: 'lab', quantity: 1, unitPrice: amount, amount }],
  });

  const policyNoDeductible = { ...basePolicy, annualDeductible: 0, copayPercent: 0, opdLimit: 12000, perVisitCap: 15000 };
  const map = evaluateAllBills(
    [mkBill('a', '2027-01-01', 8000), mkBill('b', '2027-01-02', 8000)],
    policyNoDeductible,
    new Date('2027-01-03'),
  );

  assert.equal(map.get('a')!.policyPays, 8000);
  assert.equal(map.get('b')!.policyPays, 4000);
  assert.equal(map.get('b')!.outOfPocketTotal, 4000);
  assert.ok(map.get('b')!.risks.some((r) => r.title.includes('OPD annual sub-limit')));
});

test('detects expired claim window', () => {
  const oldBill: BillingRecord = {
    id: 'b-old',
    providerName: 'Clinic',
    invoiceNumber: 'OLD-1',
    billDate: '2026-11-01',
    currency: 'NPR',
    encounterType: 'opd',
    diagnosisMentioned: 'Checkup',
    hasItemizedReceipt: true,
    hasDoctorStamp: true,
    hasPrescriptionAttached: true,
    preAuthObtained: true,
    taxAmount: 0,
    discountAmount: 0,
    totalAmount: 1000,
    claimStatus: 'draft',
    items: [{ id: '1', description: 'Consultation', category: 'consultation', quantity: 1, unitPrice: 1000, amount: 1000 }],
  };

  const result = evaluateBillAgainstPolicy(oldBill, basePolicy, {
    usedAnnualBefore: 0,
    usedOpdBefore: 0,
    now: new Date('2027-01-01'),
  });
  assert.ok(result.risks.some((r) => r.title.includes('Claim window expired')));
  assert.equal(result.claimReady, false);
});

test('simulateExpenseCheck predicts whether planned expense stays inside policy', () => {
  const sim = simulateExpenseCheck(
    { description: 'Lipid profile lab test', category: 'lab', amount: 2500, encounterType: 'lab' },
    { ...basePolicy, annualDeductible: 0, copayPercent: 10 },
    10000,
    5000,
  );
  assert.equal(sim.policyPays, 2250);
  assert.equal(sim.outOfPocketTotal, 250);
  assert.equal(sim.staysInsidePolicy, true);
});
