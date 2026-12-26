import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
const round = n => Number(Number(n || 0).toFixed(4));

export async function postGoodsReceipt({db,store,orderId=null,receiptId,lines,actorUid,supplier,direct=false,invoice={},paymentMode="terms",receivedAt=new Date().toISOString(),notes="",attachments=[]}) {
  if(!receiptId||!actorUid||!Array.isArray(lines)||!lines.length) throw new Error("Receipt details are incomplete.");
  const root=["stores",store,"purchasing"], receiptRef=doc(db,...root,"receipts","records",receiptId);
  const orderRef=orderId?doc(db,...root,"orders","records",orderId):null;
  const normalized=lines.map(l=>{
    const received=Number(l.receivedQty||0),rejected=Number(l.rejectedQty||0),factor=Number(l.purchaseToBase||1),price=Number(l.unitCost||0);
    if(!l.productId||!Number.isFinite(received)||received<0||!Number.isFinite(rejected)||rejected<0||rejected>received||!Number.isFinite(factor)||factor<=0||!Number.isFinite(price)||price<0||received===0) throw new Error("Check each received quantity, rejection, pack conversion and price.");
    return {...l,receivedQty:received,rejectedQty:rejected,acceptedQty:received-rejected,purchaseToBase:factor,unitCost:price,acceptedBaseQty:round((received-rejected)*factor)};
  });
  return runTransaction(db,async tx=>{
    if((await tx.get(receiptRef)).exists()) return {duplicate:true};
    const orderSnap=orderRef?await tx.get(orderRef):null, order=orderSnap?.data()||{};
    if(orderRef&&!orderSnap.exists()) throw new Error("Purchase order not found.");
    if(orderRef&&!["sent","ordered","partially_received"].includes(order.status)) throw new Error("Only sent or open purchase orders can be received.");
    const refs=normalized.map(l=>doc(db,"stores",store,"inventory",l.productId)), snaps=await Promise.all(refs.map(r=>tx.get(r)));
    if(snaps.some(s=>!s.exists())) throw new Error("An inventory SKU no longer exists.");
    const moves=normalized.map(l=>doc(collection(db,"stores",store,"inventory",l.productId,"movements")));
    const poLines=(order.lines||[]).map(l=>({...l})), receiptLines=[]; let acceptedTotal=0;
    normalized.forEach((l,i)=>{
      const item=snaps[i].data(),before=Number(item.stockOnHand);
      if(!Number.isFinite(before)) throw new Error("Stock balance missing for "+(item.name||l.productName)+". Complete a stocktake first.");
      if(orderRef){
        const po=poLines.find(x=>x.productId===l.productId);
        if(!po) throw new Error("Receipt SKU is not on this purchase order.");
        const outstanding=Number(po.orderedQty)-Number(po.receivedQty||0)-Number(po.rejectedQty||0)-Number(po.cancelledQty||0);
        if(l.receivedQty>outstanding+0.000001) throw new Error("Received quantity exceeds outstanding PO quantity for "+l.productName+".");
        po.receivedQty=round(Number(po.receivedQty||0)+l.acceptedQty);
        po.rejectedQty=round(Number(po.rejectedQty||0)+l.rejectedQty);
      }
      const accepted=l.acceptedBaseQty, oldCost=Number(item.costPrice??item.unitCost??(l.unitCost/l.purchaseToBase)), newCost=l.unitCost/l.purchaseToBase;
      const stock=before+accepted, wac=stock>0?(before*(Number.isFinite(oldCost)?oldCost:newCost)+accepted*newCost)/stock:newCost;
      if(accepted>0){
        tx.update(refs[i],{stockOnHand:stock,costPrice:round(wac),unitCost:round(wac),updatedAt:serverTimestamp(),updatedBy:actorUid});
        tx.set(moves[i],{type:"purchase_receipt",quantityBefore:before,quantityChange:accepted,quantityAfter:stock,baseUnit:item.baseUnit||item.unit||"unit",unitCost:round(newCost),totalCost:round(accepted*newCost),purchaseOrderId:orderId,receiptId,actorUid,createdAt:serverTimestamp()});
      }
      acceptedTotal+=accepted*newCost;
      if(l.rejectedQty>0){
        const creditRef=doc(db,...root,"credits","records",receiptId+"_"+l.productId);
        tx.set(creditRef,{supplierId:order.supplierId||supplier?.id||null,supplierName:order.supplierName||supplier?.name||"",purchaseOrderId:orderId,grnId:receiptId,productId:l.productId,productName:item.name||l.productName,rejectedQty:l.rejectedQty,rejectionReason:l.rejectionReason||"Quality rejection",unitCost:round(newCost),requestedCredit:round(l.rejectedQty*l.purchaseToBase*newCost),status:"pending",createdBy:actorUid,createdAt:serverTimestamp()});
      }
      receiptLines.push({...l,productName:item.name||l.productName,baseUnit:item.baseUnit||item.unit||"unit",quantityChange:accepted,quantityBefore:before,quantityAfter:stock,costPerBaseUnit:round(newCost),wacAfter:round(wac)});
    });
    let status=null;
    if(orderRef){
      const closed=poLines.every(l=>Number(l.receivedQty||0)+Number(l.rejectedQty||0)+Number(l.cancelledQty||0)>=Number(l.orderedQty));
      const partial=poLines.some(l=>Number(l.receivedQty||0)>0||Number(l.rejectedQty||0)>0);
      status=closed?(poLines.some(l=>Number(l.cancelledQty||0)>0)?"closed":"fully_received"):partial?"partially_received":order.status;
      tx.update(orderRef,{lines:poLines,status,updatedAt:serverTimestamp(),updatedBy:actorUid,lastGrnId:receiptId});
    }
    tx.set(receiptRef,{receiptId,grnNumber:receiptId,purchaseOrderId:orderId,supplierId:supplier?.id||order.supplierId||null,supplierName:supplier?.name||order.supplierName||"",direct,lines:receiptLines,acceptedTotal:round(acceptedTotal),invoiceNumber:invoice.number||"",invoiceDate:invoice.date||receivedAt.slice(0,10),invoiceAmount:Number(invoice.amount||acceptedTotal),paymentMode,receivedAt,notes,attachments,receivedBy:actorUid,createdAt:serverTimestamp(),status:"confirmed"});
    const auditRef=doc(collection(db,"stores",store,"auditLogs"));
    tx.set(auditRef,{entityType:"goods_receipt",entityId:receiptId,action:"grn_confirmed",actorUid:actorUid,oldValue:null,newValue:{purchaseOrderId:orderId,supplierId:supplier?.id||order.supplierId||null,acceptedTotal:round(acceptedTotal),direct},createdAt:serverTimestamp()});
    if(invoice.number&&paymentMode!=="COD"&&paymentMode!=="Petty Cash"){
      const billId=invoice.id||receiptId,billRef=doc(db,...root,"bills","records",billId),days=Number(invoice.termsDays||0),due=new Date((invoice.date||receivedAt.slice(0,10))+"T12:00:00");
      due.setDate(due.getDate()+days);
      tx.set(billRef,{supplierId:supplier?.id||order.supplierId||null,supplierName:supplier?.name||order.supplierName||"",purchaseOrderId:orderId,grnId:receiptId,invoiceNumber:invoice.number,invoiceDate:invoice.date||receivedAt.slice(0,10),dueDate:due.toISOString().slice(0,10),amount:Number(invoice.amount||acceptedTotal),matchedAmount:round(acceptedTotal),paidAmount:0,balance:Number(invoice.amount||acceptedTotal),status:"unpaid",createdBy:actorUid,createdAt:serverTimestamp()});
    }
    return {duplicate:false,acceptedTotal:round(acceptedTotal),status,receiptId};
  });
}

export async function receivePurchaseOrderLine(args){
  return postGoodsReceipt({...args,lines:[{productId:args.productId,receivedQty:args.quantity,unitCost:args.unitCost||0,purchaseToBase:1,productName:args.productName}]});
}

export async function recordSupplierPayment({db,store,billId,amount,paymentId,paymentDate,method,reference,actorUid}){
  const value=Number(amount);if(!Number.isFinite(value)||value<=0||!paymentId)throw new Error("Enter a valid payment and payment ID.");
  const billRef=doc(db,"stores",store,"purchasing","bills","records",billId),paymentRef=doc(db,"stores",store,"purchasing","payments","records",paymentId);
  return runTransaction(db,async tx=>{
    const [p,b]=await Promise.all([tx.get(paymentRef),tx.get(billRef)]);
    if(p.exists())return {duplicate:true};if(!b.exists())throw new Error("Supplier bill not found.");
    const bill=b.data(),total=Number(bill.amount),paid=Number(bill.paidAmount||0);
    if(!Number.isFinite(total)||total<=0||value>total-paid+0.000001)throw new Error("Payment exceeds the bill's outstanding balance.");
    const next=paid+value;tx.update(billRef,{paidAmount:next,balance:Math.max(0,total-next),status:next>=total-0.000001?"paid":"partially_paid",updatedAt:serverTimestamp(),updatedBy:actorUid||null});
    tx.set(paymentRef,{billId,supplierId:bill.supplierId||null,supplierName:bill.supplierName||"",amount:value,paymentDate:paymentDate||null,method:method||"",reference:reference||"",actorUid:actorUid||null,createdAt:serverTimestamp()});
    return {duplicate:false,balance:Math.max(0,total-next)};
  });
}
