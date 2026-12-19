import { splitBillAmounts } from '../lib/operations.ts';

type Row = Record<string, any>;
export const paise = (n: number) => Math.round(Number(n) * 100);

// A collection request is an instruction for the cashier, never evidence of funds.
export function billState(bill:Row, payments:Row[]) {
  const total = paise(bill.total_amount);
  const settled = payments.filter(p => ['PAID','REFUND_PROCESSED','PARTIALLY_REFUND_PROCESSED'].includes(p.status));
  const paid = settled.reduce((sum,p)=>sum+paise(p.amount),0);
  const refunded = settled.reduce((sum,p)=>sum+paise(p.refund_amount || 0),0);
  const online = payments.filter(p => ['PENDING_ONLINE','PENDING','AUTHORIZED','CREATED'].includes(p.status));
  const collections = payments.filter(p => p.status === 'PENDING_COLLECTION');
  const due = Math.max(0,total-paid);
  const pending = online.reduce((sum,p)=>sum+paise(p.amount),0) + (collections.length ? due : 0);
  const count = Number(bill.split_count ?? 1);
  const validSplit = Number.isInteger(count) && count >= 1 && count <= 12;
  const unknown = payments.some(p => !settled.includes(p) && !online.includes(p) && !collections.includes(p) && !['FAILED','EXPIRED','CANCELLED'].includes(p.status) && !(p.status==='COLLECTION_CONFIRMED' && paid===total));
  const inconsistent = unknown || !validSplit || !Number.isSafeInteger(paid) || refunded>paid || !Number.isSafeInteger(total) || total<=0 || paid>total ||
    (bill.status==='PAID') !== (paid===total) || (bill.status==='PARTIAL' && !paid) ||
    (bill.status==='UNPAID' && paid>0) || !['UNPAID','PARTIAL','PAID'].includes(bill.status) ||
    collections.length>1 || online.length>1 || (online.length>0 && (paid>0 || collections.length>0 || pending!==total)) ||
    (collections.length>0 && paid===total) ||
    payments.some(p=>['REFUND_REVIEW_REQUIRED','REFUND_REQUEST_IN_PROGRESS'].includes(p.reconciliation_status));
  const status = inconsistent ? 'REVIEW_REQUIRED' : online.length ? 'PENDING_ONLINE'
    : refunded ? (refunded===paid ? 'REFUNDED':'PARTIALLY_REFUNDED')
    : due===0 ? 'PAID' : paid ? 'PARTIAL' : collections.length ? 'PENDING_COLLECTION' : 'UNPAID';
  const canCollect = !inconsistent && !online.length && !refunded && due>0;
  const canAdjust = canCollect && !paid && !collections.length;
  let credit = paid;
  const splits = (inconsistent ? [] : splitBillAmounts(total/100,count)).map((value,i)=>{
    const covered = Math.min(credit,paise(value));
    credit -= covered;
    return {part:i+1,amount:value,paid:covered===paise(value),remaining:(paise(value)-covered)/100};
  });
  return { status, paid:paid/100, refunded:refunded/100, outstanding:due/100, pending:pending/100,
    canCollect, canAdjust, hasOnline:online.length>0, splits };
}
