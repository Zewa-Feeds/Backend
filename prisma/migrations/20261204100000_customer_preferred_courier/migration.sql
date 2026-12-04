-- Staff-recorded courier preference per customer. Nullable, so existing rows are unaffected.
ALTER TABLE "Customer" ADD COLUMN "preferredCourier" TEXT;
