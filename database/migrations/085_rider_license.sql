-- =====================================================================
-- Migration: 085_rider_license.sql
--
-- RIDER LICENSE AND VEHICLE: each rider's driving license number, the
-- vehicle (from Vehicle Information) assigned to them, and a photo of the
-- license.
--
-- Created automatically by the backend at start-up if missing
-- (riderLicense.service.ts -> ensureRiderLicenseSchema); kept here for the
-- record. Requires 084_vehicle_information.sql.
--
-- VEHICLE ASSIGNMENT IS NOT EXCLUSIVE: there is no unique key on
-- rider_licenses.vehicle_id, so several riders can share one vehicle.
-- License photos are JPGs stored in the database, not under the public
-- /uploads folder, and are served only through the Super Admin API.
-- =====================================================================

CREATE TABLE IF NOT EXISTS rider_documents (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NULL,
  doc_type ENUM('LICENSE') NOT NULL DEFAULT 'LICENSE',
  mime_type VARCHAR(32) NOT NULL DEFAULT 'image/jpeg',
  byte_size INT UNSIGNED NOT NULL,
  content MEDIUMBLOB NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rider_doc_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rider_licenses (
  user_id BIGINT UNSIGNED PRIMARY KEY,
  license_number VARCHAR(20) NOT NULL,
  vehicle_id BIGINT UNSIGNED NULL,
  license_document_id BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rider_license_number (license_number),
  INDEX idx_rider_license_vehicle (vehicle_id),
  CONSTRAINT fk_rider_license_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_rider_license_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
