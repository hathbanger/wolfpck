import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { costFileSchema, costReport, readCostFile, readCostReport, writeCostFile } from '../runtime/cost-ledger.ts'

const now=Date.UTC(2026,11,20,12), day=86_400_000
const receipt={type:'receipt',reference:'fixture invoice',checkedAt:now} as const
const base={vendor:'Provider',label:'Plan',category:'subscription',scope:'shared',source:receipt} as const

test('account commitments, attributed shares, actual receipts, credit deposits, estimates and missing costs stay distinct', t=>{
  const root=mkdtempSync(join(tmpdir(),'wp-cost-ledger-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const pack=randomUUID()
  const file=costFileSchema.parse({entries:[
    {...base,id:'monthly-plan',kind:'recurring',amount:200,currency:'USD',cadence:'monthly',startsAt:now-day,share:.5,packShares:{[pack]:.75}},
    {...base,id:'monthly-receipt',kind:'cash',amount:200,currency:'USD',paidAt:now-day,receiptId:'invoice-1',share:.5},
    {...base,id:'usage',kind:'cash',category:'model_usage',amount:45,currency:'EUR',usdRate:1.2,paidAt:now-2*day,receiptId:'invoice-2',share:.5},
    {...base,id:'refund',kind:'cash',category:'model_usage',amount:-4,currency:'USD',paidAt:now-3*day,receiptId:'refund-2',share:.5},
    {...base,id:'credits',kind:'cash',category:'prepaid',amount:80,currency:'USD',paidAt:now-5*day,receiptId:'credits-3'},
    {...base,id:'domain',kind:'recurring',scope:'wolfpack',category:'infrastructure',amount:24,currency:'USD',cadence:'annual',startsAt:now-day},
    {...base,id:'hardware',kind:'estimate',scope:'wolfpack',category:'hardware',amount:1200,currency:'USD',cadence:'annual',startsAt:now-day,source:{type:'owner_estimate',reference:'amortization scenario',checkedAt:now}},
    {...base,id:'other-project',kind:'cash',scope:'outside',category:'infrastructure',amount:100,currency:'USD',paidAt:now-day,receiptId:'other'},
    {...base,id:'unconverted',kind:'cash',category:'infrastructure',amount:20,currency:'GBP',paidAt:now-day,receiptId:'unconverted'},
    {...base,id:'unknown',kind:'pending',scope:'wolfpack',category:'electricity',label:'Electricity rate'},
    {...base,id:'expired-plan',kind:'recurring',amount:999,currency:'USD',cadence:'monthly',startsAt:now-60*day,endsAt:now-10*day},
    {...base,id:'old-receipt',kind:'cash',category:'model_usage',amount:999,currency:'USD',paidAt:now-31*day,receiptId:'old'},
  ]})
  assert.deepEqual(writeCostFile(root,file),file)
  assert.deepEqual(readCostFile(root).file,file)
  const report=readCostReport(root,now)
  assert.equal(report.pool.fixedMonthly,202)
  assert.equal(report.pool.variable30,50)
  assert.equal(report.pool.runRateMonthly,252)
  assert.equal(report.pool.runRateDaily,8.4)
  assert.equal(report.pool.cash30,330)
  assert.equal(report.pool.prepaid30,80)
  assert.equal(report.pool.estimateMonthly,100)
  assert.equal(report.attributed.runRateMonthly,127)
  assert.equal(report.attributed.cash30,125)
  assert.equal(report.unallocated.prepaid30,80)
  assert.equal(report.outside.runRateMonthly,100)
  assert.equal(report.packs.find(p=>p.pack===pack)?.fixedMonthly,75)
  assert.deepEqual(report.pending,['Electricity rate'])
  assert.equal(report.unconverted[0].currency,'GBP')
  assert.doesNotMatch(JSON.stringify(report),/fixture invoice|invoice-1|credits-3/)
  assert.deepEqual(costReport(file,now),report)
})

test('duplicate receipt IDs, invalid allocation, missing actual receipt evidence and invalid exchange rates are rejected',()=>{
  const cash={...base,id:'bill',kind:'cash',amount:20,currency:'USD',paidAt:now,receiptId:'invoice-1'}
  assert.throws(()=>costFileSchema.parse({entries:[cash,{...cash,id:'bill-copy'}]}),/Duplicate cash receipt/)
  assert.throws(()=>costFileSchema.parse({entries:[{...cash,share:1.1}]}))
  assert.throws(()=>costFileSchema.parse({entries:[{...cash,source:{...receipt,type:'provider_rate'}}]}),/Cash entries require a receipt/)
  assert.throws(()=>costFileSchema.parse({entries:[{...cash,usdRate:1.2}]}),/USD conversion/)
  assert.throws(()=>costFileSchema.parse({entries:[{...cash,packShares:{[randomUUID()]:.75,[randomUUID()]:.6}}]}),/Pack allocations/)
})

test('linked billing invoice and payment count once toward variable run rate but retain separate cash records',()=>{
  const invoice={...base,id:'invoice-entry',kind:'invoice',category:'infrastructure',amount:50,currency:'USD',issuedAt:now-5*day,invoiceId:'infra-1',source:{...receipt,type:'invoice'}}
  const payment={...base,id:'payment-entry',kind:'cash',category:'infrastructure',amount:50,currency:'USD',paidAt:now-day,receiptId:'payment-1',invoiceId:'infra-1'}
  const file=costFileSchema.parse({entries:[invoice,payment]})
  const report=costReport(file,now)
  assert.equal(report.pool.variable30,50)
  assert.equal(report.pool.invoiced30,50)
  assert.equal(report.pool.cash30,50)
  assert.throws(()=>costFileSchema.parse({entries:[invoice,{...invoice,id:'copy'}]}),/Duplicate invoice/)
  const priorInvoice=costFileSchema.parse({entries:[{...invoice,issuedAt:now-40*day},payment]})
  assert.equal(costReport(priorInvoice,now).pool.variable30,0)
  assert.equal(costReport(priorInvoice,now).pool.cash30,50)
})

test('linked annual bills contribute only the monthly commitment and retain cash and invoices',()=>{
  const commitment={...base,id:'annual',kind:'recurring',scope:'wolfpack',category:'infrastructure',amount:1200,currency:'USD',cadence:'annual',startsAt:now-day,packShares:{[randomUUID()]:.6}}
  const invoice={...base,id:'renewal',kind:'invoice',scope:'wolfpack',category:'infrastructure',amount:1200,currency:'USD',issuedAt:now-day,invoiceId:'annual-renewal',recurringId:'annual',source:{...receipt,type:'invoice'}}
  const payment={...base,id:'renewal-payment',kind:'cash',scope:'wolfpack',category:'infrastructure',amount:1200,currency:'USD',paidAt:now-day,receiptId:'annual-payment',invoiceId:'annual-renewal'}
  const report=costReport(costFileSchema.parse({entries:[commitment,invoice,payment]}),now)
  assert.equal(report.pool.runRateMonthly,100)
  assert.equal(report.pool.cashFundingMonthly,100)
  assert.equal(report.pool.cash30,1200)
  assert.equal(report.pool.invoiced30,1200)
  assert.equal(report.unassignedPackAllocation.runRateMonthly,40)
  assert.throws(()=>costFileSchema.parse({entries:[{...invoice,recurringId:'missing'}]}),/Recurring reference/)
  assert.throws(()=>costFileSchema.parse({entries:[{...commitment,vendor:'Other'},invoice]}),/Recurring reference/)
})

test('a linked invoice with unknown currency retains the known USD payment in the operating rate',()=>{
  const invoice={...base,id:'bill',kind:'invoice',category:'model_usage',amount:50,currency:'EUR',issuedAt:now-day,invoiceId:'bill-eur',source:{...receipt,type:'invoice'}}
  const payment={...base,id:'paid',kind:'cash',category:'model_usage',amount:60,currency:'USD',paidAt:now-day,receiptId:'payment',invoiceId:'bill-eur'}
  const report=costReport(costFileSchema.parse({entries:[invoice,payment]}),now)
  assert.equal(report.pool.runRateMonthly,60)
  assert.equal(report.pool.cash30,60)
  assert.equal(report.unconverted.length,1)
})
