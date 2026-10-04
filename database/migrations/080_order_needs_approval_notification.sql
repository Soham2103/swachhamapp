-- ============================================================
-- SWACHHAM - "This order needs approving" as a notification type
-- Migration: 080_order_needs_approval_notification.sql
--
-- A business booking is created at PENDING_APPROVAL and waits in a queue a
-- Manager and a Super Admin share. Both are now told the moment one
-- arrives, instead of having to think to go and look -- and the row that
-- tells them needs a type of its own.
--
-- WHY THE COLUMN HAS TO CHANGE. notifications.type is an ENUM, so a value
-- not in the list is rejected by MySQL before any application rule is
-- reached. Without this, the alert was written, refused, logged as a
-- warning and lost: the order was placed correctly and nobody heard about
-- it, which is the one failure this feature exists to prevent.
--
-- ITS OWN TYPE RATHER THAN 'GENERAL'. A screen can then show, count and
-- filter the approvals queue, and a future rule -- "stop reminding me once
-- it is accepted" -- has something to key on. GENERAL would have worked
-- today and been impossible to pick apart later.
--
-- NOTHING MOVES. Every existing value is kept in the same order and no row
-- is rewritten; the type is added to the end of the list, so stored values
-- keep their ordinal and anything comparing them is unaffected.
--
-- Gated on the column's own definition so the file is safe to re-run; the
-- runner replays all migrations in order.
-- ============================================================

SET @needs = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'notifications'
     AND COLUMN_NAME = 'type'
     AND COLUMN_TYPE NOT LIKE '%ORDER_NEEDS_APPROVAL%'
);

SET @sql = IF(@needs = 1,
  'ALTER TABLE notifications
     MODIFY COLUMN type
       ENUM(''ORDER_PLACED'',''PICKUP_SCHEDULED'',''PICKUP_COMPLETED'',
            ''PRODUCTION_STARTED'',''WASHING_COMPLETED'',''ORDER_READY'',
            ''OUT_FOR_DELIVERY'',''DELIVERED'',''GENERAL'',
            ''ORDER_STATUS_UPDATE'',''RIDER_JOB_OFFER'',''RIDER_JOB_ASSIGNED'',
            ''RIDER_JOB_TAKEN'',''RIDER_NEARBY_ORDER'',''RIDER_ARRIVED'',
            ''PICKUP_ASSIGNED'',''RIDER_ACCEPTED_PICKUP'',
            ''RIDER_ACCEPTED_DELIVERY'',''ORDER_NEEDS_APPROVAL'')
       NOT NULL DEFAULT ''GENERAL''',
  'SELECT "notifications.type already allows ORDER_NEEDS_APPROVAL" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
