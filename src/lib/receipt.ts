import { jsPDF } from 'jspdf';

export function downloadPdfReceipt(params: {
  restaurantName: string;
  address?: string;
  gstNumber?: string;
  billNumber: string;
  tableNumber: string;
  items: Array<{ item_name: string; quantity: number; total_price: number; variant_name?: string }>;
  subtotal: number;
  discount: number;
  gst: number;
  serviceCharge: number;
  tip: number;
  total: number;
  currencySymbol?: string;
  paymentMethod?: string;
  receiptNumber?: string;
}): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a5' });
  const sym = params.currencySymbol === '₹' ? 'INR ' : params.currencySymbol || 'INR ';
  let y = 40;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(params.restaurantName, 36, y);
  y += 18;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  if (params.address) {
    doc.text(params.address.slice(0, 62), 36, y);
    y += 14;
  }
  if (params.gstNumber) {
    doc.text(`GSTIN: ${params.gstNumber}`, 36, y);
    y += 14;
  }

  doc.line(36, y, 380, y);
  y += 16;

  doc.setFont('helvetica', 'bold');
  doc.text(`Bill: ${params.billNumber}   |   Table: ${params.tableNumber}`, 36, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  if (params.receiptNumber) {
    doc.text(`Receipt: ${params.receiptNumber}   |   Method: ${params.paymentMethod || 'PAID'}`, 36, y);
    y += 14;
  }
  doc.text(`Date: ${new Date().toLocaleString()}`, 36, y);
  y += 16;
  doc.line(36, y, 380, y);
  y += 16;

  for (const item of params.items) {
    const label = `${item.quantity}x ${item.item_name}${item.variant_name ? ` (${item.variant_name})` : ''}`.slice(0, 42);
    doc.text(label, 36, y);
    doc.text(`${sym}${Number(item.total_price).toFixed(2)}`, 378, y, { align: 'right' });
    y += 15;
    if (y > 510) {
      doc.addPage();
      y = 40;
    }
  }

  y += 6;
  doc.line(36, y, 380, y);
  y += 16;

  const row = (label: string, val: number, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.text(label, 36, y);
    doc.text(`${sym}${val.toFixed(2)}`, 378, y, { align: 'right' });
    y += 15;
  };

  row('Subtotal', params.subtotal);
  if (params.discount > 0) row('Discount', -params.discount);
  row('GST', params.gst);
  if (params.serviceCharge > 0) row('Service Charge', params.serviceCharge);
  if (params.tip > 0) row('Tip', params.tip);
  y += 4;
  doc.setFontSize(12);
  row('Grand Total', params.total, true);

  y += 20;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('Powered by RestaurantOS · Nirvaan Tech', 36, y);

  doc.save(`${params.billNumber}.pdf`);
}
