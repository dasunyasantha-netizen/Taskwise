-- Launch offer (Dasun, 2026-12-31): the first 3 months are free for each company.
-- Companies already here and not subscribed get their 3 months from today.
UPDATE "Company" SET "trialEndsAt" = GREATEST("trialEndsAt", CURRENT_TIMESTAMP + INTERVAL '3 months')
WHERE "subscribed" = false;
