-- Staging gate: which SysWise account saved each push subscription. Nullable; existing rows stay NULL.
ALTER TABLE "PushSubscription" ADD COLUMN "syswiseUserId" INTEGER;
