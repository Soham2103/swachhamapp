-- ============================================================
-- SWACHHAM - Server-held settings an operator can change
-- Migration: 082_app_settings.sql
--
-- The Daily Report needs a WhatsApp recipient, and until now there was
-- nowhere to put one. Everything the server is configured with lives in
-- environment variables, which is right for CREDENTIALS -- the phone number
-- id and the access token are deployment secrets and must never be editable
-- from a handset -- but wrong for a number a Super Admin is meant to change
-- without a redeploy.
--
-- SO THE TWO ARE SEPARATED, DELIBERATELY. Credentials stay in the
-- environment and are read only by `whatsapp.service`. Operational choices
-- -- who the report goes to -- live here, behind the Super Admin guard. The
-- app can change this row; it can never see or change a credential.
--
-- A KEY/VALUE TABLE rather than a column on a settings row, because there is
-- no settings row and inventing a one-row table invites the next setting to
-- be a schema change. The key is the primary key, so a setting is written
-- with INSERT .. ON DUPLICATE KEY UPDATE and can never exist twice.
--
-- `updated_by` is nullable and carries NO foreign key: it records who last
-- changed a setting for the audit line, and a setting must not become
-- unwritable because the admin who last touched it was removed.
--
-- Gated on the table's own existence so the file is safe to re-run; the
-- runner replays all migrations in order.
-- ============================================================

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key   VARCHAR(100) NOT NULL
                COMMENT 'The setting being stored, e.g. daily_report.whatsapp_recipient',
  setting_value TEXT NULL
                COMMENT 'The value as the service that owns the key writes it. NULL means "not set"',
  updated_by    BIGINT UNSIGNED NULL
                COMMENT 'The user who last wrote it. No FK: an audit note must not block a write',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Operator-changeable server settings. Never credentials -- those stay in the environment';
