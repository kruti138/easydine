import {expect,it} from 'vitest';
import {billState} from '../server/services/bill-state.ts';

const bill={total_amount:1575,status:'UNPAID',split_count:2};
it('distinguishes a cash request from its actual receipts',()=>{
  const request={status:'PENDING_COLLECTION',amount:1575};
  const receipt={status:'PAID',amount:787.5};
  expect(billState({...bill,status:'PARTIAL'},[request,receipt])).toMatchObject({
    paid:787.5,pending:787.5,outstanding:787.5,canCollect:true
  });
  const settled=billState({...bill,status:'PAID'},[{...request,status:'COLLECTION_CONFIRMED'},receipt,receipt]);
  expect(settled).toMatchObject({status:'PAID',paid:1575,pending:0,canCollect:false});
  expect(settled.splits.map(s=>s.paid)).toEqual([true,true]);
});
it('blocks unexpected payment states and malformed splits',()=>{
  expect(billState(bill,[{status:'UNKNOWN'}]).canCollect).toBe(false);
  expect(billState({...bill,split_count:13},[]).status).toBe('REVIEW_REQUIRED');
});
it.each(['FAILED','CANCELLED','EXPIRED'])('allows collection after a resolved %s attempt',status=>{
  expect(billState(bill,[{status,amount:1575}]).canCollect).toBe(true);
});
