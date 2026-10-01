-- ============================================================
-- SWACHHAM - Daily billing cycle
-- Migration: 078_daily_billing_cycle.sql
--
-- A business can now be registered on a DAILY cycle: each calendar
-- day is its own billing period, so an invoice covers one date.
--
-- WHY THE COLUMN HAS TO CHANGE. businesses.billing_cycle is an ENUM, so a
-- value not in the list is rejected by MySQL before any application rule
-- is reached. business_invoices.billing_cycle is a varchar and needs
-- nothing -- which is why CUSTOM, the ad-hoc kind used by Daily and Date
-- Range invoices, needed no migration.
--
-- DAILY IS A REGISTERED CYCLE; CUSTOM IS NOT. They look similar on a
-- single date and are different things: DAILY is how a business is billed
-- every day, CUSTOM is a one-off invoice raised for dates the operator
-- picked. CUSTOM is deliberately NOT added to this enum, because it is a
-- property of one invoice and never of an account.
--
-- NOTHING MOVES. The values already stored are untouched and no business
-- is put on the new cycle; it only becomes selectable. Checked before
-- writing this: all 12 businesses are MONTHLY.
--
-- Gated on information_schema so the file is safe to re-run; the runner
-- replays all migrations in order.
-- ============================================================

SET @needs = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'businesses'
     AND COLUMN_NAME = 'billing_cycle'
     AND COLUMN_TYPE NOT LIKE '%DAILY%'
);

SET @sql = IF(@needs = 1,
  'ALTER TABLE businesses
     MODIFY COLUMN billing_cycle
       ENUM(''DAILY'',''WEEKLY'',''MONTHLY'',''FORTNIGHTLY'',''QUARTERLY'',''HALF_YEARLY'',''YEARLY'')
       NULL DEFAULT NULL',
  'SELECT "businesses.billing_cycle already allows DAILY" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;