import { getIO } from './socket.ts';
import { getDb } from '../db/database.ts';

export async function notifyBillChange(restaurantId:string,billId:string,paid=false) {
  const io=getIO();
  if (!io) return;
  const rooms=['cashier','owner','waiter'].map(role=>'restaurant:'+restaurantId+':'+role);
  io.to(rooms).emit(paid?'bill:paid':'bill:updated',{id:billId});
  try {
    const clients=await getDb().prepare(`
      SELECT DISTINCT o.customer_session_id FROM orders o JOIN bills b
      ON b.restaurant_id=o.restaurant_id AND b.table_session_id=o.table_session_id
      WHERE b.restaurant_id=? AND b.id=? AND o.customer_session_id IS NOT NULL
    `).all(restaurantId,billId);
    for (const row of clients) io.to('customer:'+row.customer_session_id).emit('bill:updated');
  } catch { console.error('Bill refresh unavailable'); }
}
