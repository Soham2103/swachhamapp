-- ============================================================
-- SWACHHAM - One shared invoice serial again
-- Migration: 079_shared_invoice_serial.sql
--
-- Invoice numbers go back to ONE running sequence for every business and
-- both laundry types: if one hotel's invoice is SWCH/INV/60, the next
-- invoice issued for any other hotel is SWCH/INV/61. Migration 066 had
-- moved the counter under each business, which let two businesses hold the
-- same number; the sequence this returns to is the one 056 created, and it
-- is still there with its value intact.
--
-- NOTHING ALREADY ISSUED CHANGES. Every stored invoice keeps the number it
-- was issued under -- the string is on its row, and receipts are recorded
-- against it. Only numbers handed out from now on come from the shared
-- sequence.
--
-- WHY A NEW COLUMN ON THE CLAIMS TABLE. A claim is the number reserved for
-- an invoice before its row exists, and the two columns it already has mean
-- two different things: `serial` is the pre-066 global serial, whose number
-- reads SWC/HL/INV/0059, and `business_serial` is the 066 per-business one,
-- which reads SWCH/INV/4. Writing the new shared serial into either would
-- make an old claim and a new one indistinguishable, and the wrong one
-- would be rebuilt into the wrong string. `shared_serial` says plainly
-- which scheme a claim was made under, and is UNIQUE so two claims cannot
-- reserve one number.
--
-- THE SEQUENCE IS RAISED ABOVE EVERYTHING IN USE, derived from the stored
-- numbers rather than hardcoded, so no number it hands out can collide with
-- one already printed on a document. On this data it is already clear --
-- the sequence stands at 60 and the highest per-business number is 4 -- but
-- the guard is what makes the migration safe on any other copy.
--
-- Gated on information_schema so the file is safe to re-run; the runner
-- replays all migrations in order.
-- ============================================================

SET @has_col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'invoice_serial_claims'
     AND COLUMN_NAME = 'shared_serial'
);

SET @sql = IF(@has_col = 0,
  'ALTER TABLE invoice_serial_claims
     ADD COLUMN shared_serial INT UNSIGNED NULL AFTER business_serial',
  'SELECT "invoice_serial_claims.shared_serial already exists" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_key = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'invoice_serial_claims'
     AND INDEX_NAME = 'uq_claim_shared_serial'
);

SET @sql = IF(@has_key = 0,
  'ALTER TABLE invoice_serial_claims
     ADD UNIQUE KEY uq_claim_shared_serial (shared_serial)',
  'SELECT "uq_claim_shared_serial already exists" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The sequence may not exist on a database that never ran 056.
CREATE TABLE IF NOT EXISTS invoice_number_sequence (
  id         TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  next_value INT UNSIGNED     NOT NULL,
  updated_at TIMESTAMP        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Every number any invoice is already showing: the pre-066 global serial,
-- the 066 per-business one, and the digits inside the number itself for the
-- rows that predate both columns.
SET @in_use = (
  SELECT COALESCE(MAX(n), 0) FROM (
    SELECT MAX(serial) AS n FROM business_invoices
    UNION ALL
    SELECT MAX(business_serial) FROM business_invoices
    UNION ALL
    SELECT MAX(serial) FROM invoice_serial_claims
    UNION ALL
    SELECT MAX(business_serial) FROM invoice_serial_claims
    UNION ALL
    SELECT MAX(CAST(SUBSTRING_INDEX(invoice_number, '/', -1) AS UNSIGNED))
      FROM business_invoices
     WHERE invoice_number REGEXP '^SWC[HG]?/INV/[0-9]+$'
  ) AS used
);

INSERT INTO invoice_number_sequence (id, next_value)
VALUES (1, @in_use + 1)
ON DUPLICATE KEY UPDATE next_value = GREATEST(next_value, @in_use + 1);
