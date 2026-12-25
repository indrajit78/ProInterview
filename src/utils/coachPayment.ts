import mongoose from "mongoose";
import Coach from "@/models/Coach";
import CoachBooking from "@/models/CoachBooking";
import { isCapturedPayment } from "@/utils/paymentSecurity";
import { buildGoogleCalendarUrl, nextSlotDate } from "@/utils/googleCalendar";

export async function confirmCoachPayment(payment: {order_id?:unknown;id?:unknown;status?:unknown;amount?:unknown;currency?:unknown}, owner?:{identifier:string;bookingId:string}) {
    if (typeof payment.order_id !== "string" || typeof payment.id !== "string") return null;
    const orderId=payment.order_id, paymentId=payment.id;
    return mongoose.connection.transaction(async dbSession=>{
        const booking=await CoachBooking.findOne({razorpayOrderId:orderId,...(owner?{userIdentifier:owner.identifier,bookingId:owner.bookingId}:{})}).session(dbSession);
        if(!booking || !isCapturedPayment(payment,{orderId,amount:booking.amountPaise,currency:booking.currency}))return null;
        if(booking.status==="confirmed" && booking.razorpayPaymentId===paymentId)return {booking,newlyConfirmed:false};
        if(booking.status!=="pending")return null;
        const coach=await Coach.findOne({coachId:booking.coachId}).session(dbSession);
        const slot=booking.slot;
        if(coach?.slotInventory?.[slot]!==undefined){
            if(slot.includes(".")||slot.startsWith("$"))throw new Error("Invalid slot");
            const inventory=await Coach.updateOne({coachId:booking.coachId,["slotInventory."+slot]:{$gt:0}},{$inc:{["slotInventory."+slot]:-1}},{session:dbSession});
            if(inventory.modifiedCount!==1)throw new Error("Slot unavailable; payment requires reconciliation");
        }
        booking.status="confirmed";booking.razorpayPaymentId=paymentId;
        booking.googleCalendarLink=buildGoogleCalendarUrl({title:"ProInterview session with "+booking.coachName,details:"Join via video room: "+booking.meetLink,startIso:nextSlotDate(slot).toISOString()});
        await booking.save({session:dbSession});
        return {booking,newlyConfirmed:true};
    });
}
