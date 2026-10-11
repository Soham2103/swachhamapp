-- =====================================================================
-- Migration: 084_vehicle_information.sql
--
-- VEHICLE INFORMATION (Super Admin): the vehicle register, its document
-- images and the 10-day document-expiry notifications.
--
-- The backend creates these tables itself at start-up if they are missing
-- (vehicle.service.ts -> ensureVehicleSchema), so running this file by hand
-- is optional; it is kept so the schema is on record with the others.
--
-- Document images are JPGs stored in the database (vehicle_documents), not
-- under the public /uploads folder, so they are only ever served through the
-- signed-in Super Admin API and survive a redeploy.
-- =====================================================================

CREATE TABLE IF NOT EXISTS vehicle_documents (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  doc_type ENUM('RC','PUC','FITNESS','TAX') NOT NULL,
  mime_type VARCHAR(32) NOT NULL DEFAULT 'image/jpeg',
  byte_size INT UNSIGNED NOT NULL,
  content MEDIUMBLOB NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vehicles (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  registration_number VARCHAR(20) NOT NULL,
  assigned_rider_id BIGINT UNSIGNED NULL,
  puc_valid_until DATE NOT NULL,
  fitness_valid_until DATE NOT NULL,
  tax_valid_until DATE NOT NULL,
  rc_document_id BIGINT UNSIGNED NULL,
  puc_document_id BIGINT UNSIGNED NULL,
  fitness_document_id BIGINT UNSIGNED NULL,
  tax_document_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_vehicle_registration (registration_number),
  INDEX idx_vehicle_rider (assigned_rider_id),
  CONSTRAINT fk_vehicle_rider FOREIGN KEY (assigned_rider_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vehicle_notifications (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  recipient_user_id BIGINT UNSIGNED NOT NULL,
  recipient_role VARCHAR(20) NOT NULL,
  vehicle_id BIGINT UNSIGNED NOT NULL,
  doc_type ENUM('PUC','FITNESS','TAX') NOT NULL,
  expiry_date DATE NOT NULL,
  title VARCHAR(255) NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_vehicle_notice (recipient_user_id, vehicle_id, doc_type, expiry_date),
  INDEX idx_vehicle_notice_user (recipient_user_id, is_read),
  CONSTRAINT fk_vnotice_user FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_vnotice_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
