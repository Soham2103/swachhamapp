import mysql, { ResultSetHeader } from 'mysql2/promise';
import { config } from './env';

const pool = mysql.createPool({
  host: config.DATABASE_HOST,
  port: config.DATABASE_PORT,
  user: config.DATABASE_USER,
  password: config.DATABASE_PASSWORD,
  database: config.DATABASE_NAME,
  waitForConnections: true,
  connectionLimit: 20,
  queueLimit: 0,
  ssl: config.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
  supportBigNumbers: true,
  bigNumberStrings: true,
  /*
   * THE DRIVER'S CLOCK, MATCHED TO THE SESSION'S.
   *
   * `SET time_zone` below tells MySQL which zone to render DATETIME and
   * TIMESTAMP values in. THIS tells mysql2 which zone to read them back as,
   * and which to write JS Date parameters in. They are two separate
   * settings and only this one was missing.
   *
   * Unset, mysql2 falls back to the NODE PROCESS's zone. The two therefore
   * agreed only on a developer machine already running IST. On Railway the
   * process runs UTC, so every timestamp the API returned was 5.5 hours
   * ahead: an order placed 10:07 AM read 3:37 PM, and an evening one rolled
   * over to the next day. Pinning it here fixes reads and writes together,
   * on any host, and removes the need for per-query formatting.
   *
   * This only affects marshalling between JS and SQL strings. Comparisons
   * the database makes itself -- NOW(), TIMESTAMPDIFF, `expires_at < NOW()`
   * -- never involved this setting and are unchanged.
   */
  timezone: config.DATABASE_TIMEZONE,
  typeCast: function (field: any, next: () => void) {
    // Convert TINYINT(1) to boolean
    if (field.type === 'TINY' && field.length === 1) {
      return field.string() === '1';
    }
    return next();
  },
});

/*
 * EVERY CONNECTION SPEAKS THE BUSINESS CLOCK.
 *
 * Issued on each new pooled connection, before the pool hands it out. The
 * server's own zone therefore stops mattering: dates are written and read in
 * DATABASE_TIMEZONE whatever provider the database runs on. See the note on
 * that setting in config/env.ts.
 */
pool.on('connection', (connection: any) => {
  connection.query('SET time_zone = ?', [config.DATABASE_TIMEZONE], (error: any) => {
    if (error) {
      console.error(
        `[Database] Could not set session time_zone to ${config.DATABASE_TIMEZONE}: ${error.message}`
      );
    }
  });
  console.log(`[Database] New MySQL connection established (time_zone ${config.DATABASE_TIMEZONE})`);
});

/**
 * Unified query result interface.
 * Compatible with the existing service code that uses result.rows[0], result.rowCount, etc.
 */
export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
  insertId?: string;
}

/**
 * Execute a parameterized SQL query.
 * Uses MySQL `?` placeholders.
 * Returns { rows, rowCount, insertId } for compatibility with existing service patterns.
 */
async function query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>> {
  const start = Date.now();
  try {
    const [result] = await pool.execute(sql, params || []);
    const duration = Date.now() - start;

    if (process.env.NODE_ENV === 'development') {
      console.log('[Database] Query:', {
        sql: sql.substring(0, 120),
        duration: `${duration}ms`,
      });
    }

    if (Array.isArray(result)) {
      // SELECT query — result is RowDataPacket[]
      return {
        rows: result as unknown as T[],
        rowCount: result.length,
      };
    } else {
      // INSERT / UPDATE / DELETE — result is ResultSetHeader
      const header = result as ResultSetHeader;
      return {
        rows: [] as unknown as T[],
        rowCount: header.affectedRows,
        insertId: header.insertId > 0 ? String(header.insertId) : undefined,
      };
    }
  } catch (error) {
    const duration = Date.now() - start;
    console.error('[Database] Query error:', {
      sql: sql.substring(0, 120),
      duration: `${duration}ms`,
      error: (error as Error).message,
    });
    throw error;
  }
}

/**
 * Get a dedicated connection from the pool (for transactions).
 */
async function getClient() {
  return pool.getConnection();
}

export { pool, query, getClient };
