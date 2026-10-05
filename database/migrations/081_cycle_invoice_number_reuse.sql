-- ============================================================
-- SWACHHAM - A deleted CYCLE invoice holds its number for that cycle
-- Migration: 081_cycle_invoice_number_reuse.sql
--
-- Deleting an invoice retired its number: the claim row went with the
-- invoice, and the next invoice for the same period took a fresh number off
-- the shared sequence. That is right for a Date Range invoice, which is an
-- ad-hoc document for dates somebody picked. It is wrong for a BILLING
-- CYCLE invoice: September's invoice for one hotel is one document, and
-- deleting it to correct something and raising it again should produce
-- September's invoice -- not September's invoice under a second number,
-- with the first number missing from the sequence for ever.
--
-- WHY A COLUMN AND NOT JUST THE CLAIM ROW. `invoice_serial_claims` records
-- the SERIAL a period took, and the number is rebuilt from it. Eight of the
-- sixteen cycle invoices on this system have no serial at all: they were
-- issued before the counter existed and carry derived numbers such as
--
--     SWC/INV/0047/20260801-20260831/HOTEL
--
-- which no serial can reconstruct. Holding the serial alone would mean the
-- feature silently did nothing for exactly those invoices -- the oldest
-- ones, the most likely to need correcting. So the NUMBER ITSELF is
-- reserved, verbatim, and handed back whatever scheme issued it.
--
-- IT IS NOT A SECOND SOURCE OF TRUTH. A reservation is only ever written
-- when an invoice is deleted, and it reserves a number that was already
-- issued and is now unused; `resolveInvoiceNumber` reads it ahead of the
-- serial columns for that one identity. While an invoice exists, the
-- invoice row answers first and this column is never consulted.
--
-- NO UNIQUE KEY ON IT. The same number can legitimately appear on a
-- reservation and on the invoice that later takes it back, and uniqueness
-- is already guaranteed where it matters -- on business_invoices.serial and
-- on the claim identity itself.
--
-- Gated on the column's own existence so the file is safe to re-run; the
-- runner replays all migrations in order.
-- ============================================================

SET @needs = (
  SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'invoice_serial_claims'
     AND COLUMN_NAME = 'reserved_number'
);

SET @sql = IF(@needs = 1,
  'ALTER TABLE invoice_serial_claims
     ADD COLUMN reserved_number VARCHAR(100) NULL
       COMMENT ''The number of a deleted CYCLE invoice, held for that same business, period and laundry type''',
  'SELECT "invoice_serial_claims.reserved_number already exists" AS note');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
