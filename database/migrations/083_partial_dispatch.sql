-- ============================================================
-- SWACHHAM - Partial dispatch: what has already gone out
-- Migration: 083_partial_dispatch.sql
--
-- When the Sorter holds some pieces back and sends the rest, the order has
-- to remember WHICH pieces already went, so that sending the remaining items
-- later dispatches only those and never the first batch a second time.
--
--   order_items.dispatched_quantity   pieces of this line already sent out.
--                                     ordered - dispatched is what remains.
--
--   rider_jobs.dispatch_round         1 for the first delivery of an order,
--                                     2 for the "send remaining" delivery,
--                                     and so on. The unique key moves from
--                                     (order_id, job_type) to include it, so
--                                     a second DELIVERY job can exist for the
--                                     remaining pieces while a repeated tap
--                                     still cannot create a duplicate.
--
-- Every step is gated on the column/index's own existence, so the file is
-- safe to re-run (the runner replays all migrations in order). The backfill
-- runs only in the same pass that adds the column.
-- ============================================================

-- ---- order_items.dispatched_quantity --------------------------------------
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items'
    AND COLUMN_NAME = 'dispatched_quantity');
SET @sql = IF(@x = 0,
  'ALTER TABLE order_items
     ADD COLUMN dispatched_quantity INT NOT NULL DEFAULT 0 AFTER pending_quantity',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Backfill 1: orders already handed to delivery have sent everything.
SET @sql = IF(@x = 0,
  'UPDATE order_items oi
     JOIN orders o ON o.id = oi.order_id
      SET oi.dispatched_quantity = COALESCE(oi.original_quantity, oi.quantity)
    WHERE o.status IN (''DELIVERY_ASSIGNED'',''OUT_FOR_DELIVERY'',''DELIVERED'',''COMPLETED'')',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Backfill 2: a part-finished order the Sorter has already sent out once.
-- What went is what was not held at the time, i.e. ordered - pending.
SET @sql = IF(@x = 0,
  'UPDATE order_items oi
     JOIN orders o ON o.id = oi.order_id
      SET oi.dispatched_quantity =
            GREATEST(COALESCE(oi.original_quantity, oi.quantity) - COALESCE(oi.pending_quantity, 0), 0)
    WHERE o.status = ''PARTIALLY_COMPLETED''
      AND EXISTS (SELECT 1 FROM order_status_history h
                   WHERE h.order_id = o.id
                     AND h.order_item_id IS NULL
                     AND h.notes = ''Marked out_for_delivery by sorter'')',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ---- rider_jobs.dispatch_round ---------------------------------------------
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rider_jobs'
    AND COLUMN_NAME = 'dispatch_round');
SET @sql = IF(@x = 0,
  'ALTER TABLE rider_jobs ADD COLUMN dispatch_round INT NOT NULL DEFAULT 1 AFTER job_type',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- New key first (it also serves the order_id foreign key), then drop the old.
SET @x = (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rider_jobs'
    AND INDEX_NAME = 'uk_rider_job_order_type_round');
SET @sql = IF(@x = 0,
  'ALTER TABLE rider_jobs
     ADD UNIQUE KEY uk_rider_job_order_type_round (order_id, job_type, dispatch_round)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @x = (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rider_jobs'
    AND INDEX_NAME = 'uk_rider_job_order_type');
SET @sql = IF(@x > 0,
  'ALTER TABLE rider_jobs DROP INDEX uk_rider_job_order_type',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
