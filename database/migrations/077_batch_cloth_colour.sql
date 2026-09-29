-- ============================================================
-- SWACHHAM — coloured cloth as a batchable category
-- Migration: 077_batch_cloth_colour.sql
--
-- Batching has so far washed WHITE, non-soaked cloth only. Coloured
-- pieces were counted by the Sorter and then excluded, so a line that
-- was entirely colour never reached a drum at all.
--
-- WHY A COLUMN IS NEEDED AND NOT JUST A WIDER RULE.
--
-- Eligibility asks "batchable pieces > pieces already batched", and
-- `batch_order_items` records only a line id and a quantity. One line
-- can hold both white and coloured pieces, so once colour counts as
-- batchable that comparison stops being answerable: 30 pieces of a
-- 30-white/19-colour line being in a drum says nothing about WHICH 30.
-- The remaining 19 would be offered without anything recording that
-- they must be coloured, and the optimiser would be free to put them
-- in a white load.
--
-- So each batch, and each line within it, now states its colour. That
-- keeps the two pools apart in the same way `washing_group` already
-- keeps towels apart from general cloth, and the two are independent:
-- a batch is one washing group AND one colour.
--
-- EXISTING ROWS ARE WHITE. Everything batched before this migration
-- was white by rule, so the DEFAULT backfills them correctly and no
-- data conversion is required.
--
-- Every statement is gated on information_schema so the file is safe
-- to re-run; the runner replays all migrations in order.
-- ============================================================

-- ---- 1. laundry_batches.cloth_colour ------------------------
SET @c = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'laundry_batches'
    AND COLUMN_NAME = 'cloth_colour');
SET @sql = IF(@c = 0,
  'ALTER TABLE laundry_batches
     ADD COLUMN cloth_colour ENUM(''WHITE'',''COLOUR'') NOT NULL DEFAULT ''WHITE''
     AFTER washing_group',
  'SELECT "laundry_batches.cloth_colour already present" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ---- 2. batch_order_items.cloth_colour ----------------------
-- Which pool the pieces on this line were taken from. Without it the
-- eligibility comparison above cannot be made per colour.
SET @c = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'batch_order_items'
    AND COLUMN_NAME = 'cloth_colour');
SET @sql = IF(@c = 0,
  'ALTER TABLE batch_order_items
     ADD COLUMN cloth_colour ENUM(''WHITE'',''COLOUR'') NOT NULL DEFAULT ''WHITE''
     AFTER active_order_item_id',
  'SELECT "batch_order_items.cloth_colour already present" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ---- 3. Index for the per-colour netting read ---------------
-- Eligibility sums batched pieces per (line, colour) on every read.
SET @i = (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'batch_order_items'
    AND INDEX_NAME = 'idx_boi_active_item_colour');
SET @sql = IF(@i = 0,
  'ALTER TABLE batch_order_items
     ADD INDEX idx_boi_active_item_colour (active_order_item_id, cloth_colour)',
  'SELECT "idx_boi_active_item_colour already present" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
