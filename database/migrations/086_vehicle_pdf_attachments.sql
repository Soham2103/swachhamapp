-- =====================================================================
-- Migration: 086_vehicle_pdf_attachments.sql
--
-- VEHICLE DOCUMENTS AS PHOTO AND/OR PDF. Each vehicle document (RC book,
-- PUC, fitness, tax) can now carry a JPG photo, a PDF, or both. Files are
-- uploaded one at a time and attached to their vehicle on save.
--
-- Applied automatically by the backend at start-up when the columns are
-- missing (vehicle.service.ts -> ensureVehicleSchema); kept for the record.
-- MySQL has no ADD COLUMN IF NOT EXISTS, so run each ALTER only once.
-- =====================================================================

ALTER TABLE vehicles ADD COLUMN rc_pdf_id BIGINT UNSIGNED NULL;
ALTER TABLE vehicles ADD COLUMN puc_pdf_id BIGINT UNSIGNED NULL;
ALTER TABLE vehicles ADD COLUMN fitness_pdf_id BIGINT UNSIGNED NULL;
ALTER TABLE vehicles ADD COLUMN tax_pdf_id BIGINT UNSIGNED NULL;

-- Which vehicle a file belongs to (a file is attached to one vehicle only),
-- and the PDF's original name.
ALTER TABLE vehicle_documents ADD COLUMN vehicle_id BIGINT UNSIGNED NULL;
ALTER TABLE vehicle_documents ADD COLUMN file_name VARCHAR(255) NULL;

UPDATE vehicle_documents d
  JOIN vehicles v ON d.id IN (v.rc_document_id, v.puc_document_id, v.fitness_document_id, v.tax_document_id)
   SET d.vehicle_id = v.id
 WHERE d.vehicle_id IS NULL;
