import { query } from '../config/database';

/**
 * EVERY REGISTERED BUSINESS USER, B2B AND B2C, ON ONE SHEET.
 *
 * A directory rather than a figure: who is on the system, how to reach them,
 * and under which registration they were taken on. Nothing here is computed
 * -- every column is read from the row it is stored in, so the report cannot
 * state something the account screens do not.
 *
 * WHERE EACH FIELD COMES FROM. The registration type, the two names and the
 * GSTIN are the BUSINESS's own columns. The contact person, their mobile,
 * designation and email are its PRIMARY contact -- the one the API calls
 * BUSINESS_HEAD -- and the alternative pair is its first ALTERNATIVE
 * contact. Both come out of `business_users`, which is where a business's
 * people live.
 *
 * ONE ROW PER BUSINESS, NOT PER CONTACT. A business with three alternative
 * contacts is still one line in a directory of businesses; the first is the
 * one shown, which is the one the account screens treat as the alternative.
 *
 * EVERY BUSINESS, WHATEVER ITS STATUS. The report is a register, and an
 * account that has been made inactive is still registered. Status is not a
 * column that was asked for, so it is not shown either -- if a reader needs
 * to tell them apart, that is a column to add rather than rows to drop
 * silently.
 */

export interface RegisteredUserRow {
  registration_type: string;
  establishment_name: string;
  legal_name: string;
  contact_name: string;
  contact_mobile: string;
  alternative_name: string;
  alternative_mobile: string;
  designation: string;
  email: string;
  gst_number: string;
}

export interface RegisteredUserReport {
  rows: RegisteredUserRow[];
  /** For the heading: how many of each kind the sheet carries. */
  counts: { total: number; b2b: number; b2c: number };
  /** When it was produced, YYYY-MM-DD. The data has no period of its own. */
  generated_on: string;
}

/** Empty reads as a dash, so a blank cell is never mistaken for a missing one. */
const DASH = '-';
const show = (value: unknown): string => {
  const text = String(value ?? '').trim();
  return text === '' ? DASH : text;
};

export async function buildRegisteredUserReport(): Promise<RegisteredUserReport> {
  /*
   * The two contacts are correlated subqueries rather than joins: a join to
   * `business_users` twice would multiply the row out once per contact and
   * need a GROUP BY to put it back, and the ordering of "the first
   * alternative" would be lost in the process. `ORDER BY id` inside each is
   * what makes "first" mean the one created first, which is the one the
   * account screens show.
   */
  const result = await query<any>(
    `SELECT
       b.registration_type,
       b.establishment_name,
       b.legal_name,
       b.name AS trading_name,
       b.gst_number,
       (SELECT u.name FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'PRIMARY'
         ORDER BY u.id LIMIT 1) AS contact_name,
       (SELECT u.mobile_number FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'PRIMARY'
         ORDER BY u.id LIMIT 1) AS contact_mobile,
       (SELECT u.designation FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'PRIMARY'
         ORDER BY u.id LIMIT 1) AS designation,
       (SELECT u.email FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'PRIMARY'
         ORDER BY u.id LIMIT 1) AS email,
       (SELECT u.name FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'ALTERNATIVE'
         ORDER BY u.id LIMIT 1) AS alternative_name,
       (SELECT u.mobile_number FROM business_users u
         WHERE u.business_id = b.id AND u.contact_type = 'ALTERNATIVE'
         ORDER BY u.id LIMIT 1) AS alternative_mobile
     FROM businesses b
     ORDER BY COALESCE(NULLIF(b.establishment_name, ''), b.name), b.id`,
    []
  );

  const rows: RegisteredUserRow[] = result.rows.map((r: any) => ({
    // B2B or B2C as registered. Anything else is reported as it is stored
    // rather than guessed at from whether a GSTIN happens to be present.
    registration_type: show(r.registration_type),
    /*
     * The establishment name is what a business trades as and is searched
     * by. `businesses.name` stands in when it is blank -- the same fallback
     * the invoice and the account screens use, so one business is not two
     * different names across two documents.
     */
    establishment_name: show(r.establishment_name || r.trading_name),
    legal_name: show(r.legal_name),
    contact_name: show(r.contact_name),
    contact_mobile: show(r.contact_mobile),
    alternative_name: show(r.alternative_name),
    alternative_mobile: show(r.alternative_mobile),
    designation: show(r.designation),
    email: show(r.email),
    gst_number: show(r.gst_number),
  }));

  const b2b = rows.filter((r) => r.registration_type.toUpperCase() === 'B2B').length;

  return {
    rows,
    counts: { total: rows.length, b2b, b2c: rows.length - b2b },
    generated_on: new Date().toISOString().slice(0, 10),
  };
}

/**
 * `RegisteredUsers_03-10-2026.pdf`.
 *
 * NAMED BY THE DAY IT WAS TAKEN, because a register has no period of its
 * own -- it is a snapshot, and two snapshots a month apart are different
 * documents that must not overwrite each other in a downloads folder.
 */
export function registeredUserReportFileName(
  report: RegisteredUserReport,
  extension: 'pdf' | 'xlsx'
): string {
  const [y, m, d] = report.generated_on.split('-');
  return `RegisteredUsers_${d}-${m}-${y}.${extension}`;
}
