-- ============================================================
-- SWACHHAM — orders.entered_at onto the business clock
-- Migration: 076_entered_at_business_timezone.sql
--
-- `entered_at` is a DATETIME, so it stores exactly the wall clock it
-- is handed and the session time zone never touches it. Every other
-- DATETIME in the schema is written by NOW(), which follows the
-- session zone and therefore holds a BUSINESS-ZONE wall clock. This
-- one column was written by UTC_TIMESTAMP() and held UTC instead.
--
-- That difference did not show while mysql2 had no `timezone` option
-- and fell back to the Node process zone: on Railway the process runs
-- UTC, so a UTC wall clock happened to read back correctly and an IST
-- one did not. Pinning the driver to the business zone reverses that,
-- and makes this the only column that would be misread.
--
-- The two writers (directEntry, walkingOrderImport) now use NOW().
-- This converts the rows they already wrote, so old and new agree.
--
-- SAFE TO RE-RUN. The runner replays every migration in order, so the
-- conversion is gated on a marker row rather than applied blindly —
-- running it twice would otherwise shift the data a second time.
-- ============================================================

-- ---- 1. A place to record that this ran ---------------------
CREATE TABLE IF NOT EXISTS schema_data_fixes (
  name        VARCHAR(190) NOT NULL,
  applied_at  DATETIME     NOT NULL,
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---- 2. Shift entered_at from UTC to the business zone -------
-- Only the rows that exist now, and only once. `@fix` is 0 the first
-- time and 1 on every replay, so the UPDATE below is a no-op after.
SET @fix = (SELECT COUNT(*) FROM schema_data_fixes
             WHERE name = '076_entered_at_business_timezone');

SET @sql = IF(@fix = 0,
  'UPDATE orders
      SET entered_at = CONVERT_TZ(entered_at, ''+00:00'', ''+05:30'')
    WHERE entered_at IS NOT NULL',
  'SELECT "076: already applied, entered_at left alone" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ---- 3. Mark it done ----------------------------------------
INSERT IGNORE INTO schema_data_fixes (name, applied_at)
VALUES ('076_entered_at_business_timezone', NOW());
