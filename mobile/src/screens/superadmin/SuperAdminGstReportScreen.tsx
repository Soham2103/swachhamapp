import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
// The legacy entry point, the same one every other download in the app uses.
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';

import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import ReportPdfActions from './ReportPdfActions';
import { runPdfFileAction } from './SuperAdminBusinessAccountScreen';
import { extractErrorMessage } from '../../services/api';
import superAdminApi, {
  GstReport,
  GstReportQuery,
  GstSegment,
  GstPeriodType,
} from '../../services/superAdminApi';

/**
 * THE GST REPORT — every issued invoice in a period, as the return needs it.
 *
 * A READ. It issues no invoice and regenerates none: the documents already
 * exist and this lists them, so the existing invoice workflow is untouched.
 *
 * THE PERIOD IS AN INDIAN FINANCIAL ONE. The financial year runs April to
 * March and is named for the year it starts in, so FY 2026-27 is 1 Apr 2026
 * to 31 Mar 2027. Quarters and halves are counted from that April -- Q4 is
 * Jan-Mar and H2 is Oct-Mar, both falling in the NEXT calendar year. The
 * server resolves them; this screen only names them, so the two cannot
 * disagree about what a quarter is.
 *
 * ONE QUERY, THREE OUTPUTS. The table, the PDF and the Excel are built from
 * the same request, so what is on screen is what prints and what exports.
 */

const SEGMENTS: Array<{ key: GstSegment; label: string; hint: string }> = [
  { key: 'B2B', label: 'B2B', hint: 'Registered customers, with a GSTIN' },
  { key: 'B2C', label: 'B2C', hint: 'Customers without a GSTIN' },
];

const PERIOD_TYPES: Array<{ key: GstPeriodType; label: string }> = [
  { key: 'MONTHLY', label: 'Monthly' },
  { key: 'QUARTERLY', label: 'Quarterly' },
  { key: 'HALF_YEARLY', label: 'Half-yearly' },
  { key: 'YEARLY', label: 'Financial year' },
];

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar — counted from the financial April. */
const QUARTERS = [
  { value: 1, label: 'Q1 · Apr–Jun' },
  { value: 2, label: 'Q2 · Jul–Sep' },
  { value: 3, label: 'Q3 · Oct–Dec' },
  { value: 4, label: 'Q4 · Jan–Mar' },
];

const HALVES = [
  { value: 1, label: 'H1 · Apr–Sep' },
  { value: 2, label: 'H2 · Oct–Mar' },
];

/** `2026` -> `2026-27`. */
const fyLabel = (start: number) => `${start}-${String((start + 1) % 100).padStart(2, '0')}`;

/**
 * The financial year a date falls in.
 *
 * January to March belong to the year BEFORE — March 2027 is in FY 2026-27,
 * not FY 2027-28 — so the current financial year is not simply this year.
 */
function financialYearOf(date: Date): number {
  return date.getMonth() + 1 >= 4 ? date.getFullYear() : date.getFullYear() - 1;
}

/**
 * THE B2C COLUMNS, in the reference layout's order.
 *
 *   Total Count | Total Sale Value | Taxable Sale Value | CGST | SGST
 *
 * Fed from `report.totals`, which the server already sums for any segment.
 * Nothing here computes a figure of its own.
 */
const B2C_COLUMNS: Array<{
  key: string;
  head: string;
  flex: number;
  value: (t: GstReport['totals']) => string;
}> = [
  { key: 'count', head: 'Total Count', flex: 0.8, value: (t) => String(t.invoice_count) },
  { key: 'total', head: 'Total Sale Value', flex: 1.2, value: (t) => money(t.total_invoice_value) },
  { key: 'taxable', head: 'Taxable Sale Value', flex: 1.2, value: (t) => money(t.taxable_value) },
  { key: 'cgst', head: 'CGST', flex: 1, value: (t) => money(t.cgst) },
  { key: 'sgst', head: 'SGST', flex: 1, value: (t) => money(t.sgst) },
];

const money = (n: number) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function SuperAdminGstReportScreen() {
  const navigation = useNavigation<any>();
  const now = useMemo(() => new Date(), []);

  const [segment, setSegment] = useState<GstSegment>('B2B');
  const [periodType, setPeriodType] = useState<GstPeriodType>('MONTHLY');
  const [calendarYear, setCalendarYear] = useState(now.getFullYear());
  const [financialYear, setFinancialYear] = useState(financialYearOf(now));
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [quarter, setQuarter] = useState(1);
  const [half, setHalf] = useState(1);

  const [report, setReport] = useState<GstReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);

  /*
   * MONTHLY IS NAMED BY THE CALENDAR YEAR, the other three by the financial
   * year. That is what the file-name pattern asks for --
   * GSTReportSeptember_2026 against GSTReportQ1_2026-27 -- and it is how
   * each period is spoken about, so they are kept as separate pieces of
   * state rather than one year meaning two different things.
   */
  /*
   * B2C IS MONTHLY. Its reference layout carries a single Month box, and
   * the four financial periods were specified for B2B, so choosing B2C
   * fixes the period to a month rather than offering filters that layout
   * has no place for. B2B keeps all four untouched.
   */
  const effectivePeriodType: GstPeriodType = segment === 'B2C' ? 'MONTHLY' : periodType;

  const queryFor = useCallback((): GstReportQuery => ({
    segment,
    period_type: effectivePeriodType,
    year: effectivePeriodType === 'MONTHLY' ? calendarYear : financialYear,
    month: effectivePeriodType === 'MONTHLY' ? month : undefined,
    quarter: effectivePeriodType === 'QUARTERLY' ? quarter : undefined,
    half: effectivePeriodType === 'HALF_YEARLY' ? half : undefined,
  }), [segment, effectivePeriodType, calendarYear, financialYear, month, quarter, half]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setReport(await superAdminApi.getGstReport(queryFor()));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the GST report.'));
      // Cleared rather than left behind: a table under a period it does not
      // belong to is worse than an empty one with the error above it.
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [queryFor]);

  useEffect(() => { void load(); }, [load]);

  /** The years offered. Five back is enough to re-file a late return. */
  const years = useMemo(() => {
    const base = effectivePeriodType === 'MONTHLY' ? now.getFullYear() : financialYearOf(now);
    return Array.from({ length: 6 }, (_, i) => base - i);
  }, [effectivePeriodType, now]);

  const fileBase = report ? `GSTReport${report.period.fileLabel}` : 'GSTReport';

  /**
   * DOWNLOAD AS EXCEL.
   *
   * Saved through `runPdfFileAction`'s own save path rather than a second
   * implementation of it -- the folder picker, the permission prompt and the
   * iOS fallback are all already there and already tested. Only the media
   * type differs, which is why that function takes one.
   */
  const downloadExcel = async () => {
    if (excelBusy || !report) return;
    setExcelBusy(true);
    try {
      const fileName = `${fileBase}.xlsx`;
      const headers = await superAdminApi.authHeader();
      const target = `${FileSystem.cacheDirectory}${encodeURIComponent(fileName)}`;
      const result = await FileSystem.downloadAsync(
        superAdminApi.gstReportXlsxUrl(queryFor()),
        target,
        { headers }
      );
      if (result.status !== 200) throw new Error('That report could not be generated.');
      await runPdfFileAction('save', { uri: result.uri, fileName }, {
        printTempName: 'gst-report.xlsx',
        saveName: fileName,
        shareTitle: `GST Report ${report.period.label}`,
        savedMessage: 'The GST report was saved to the folder you chose.',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    } catch (e: any) {
      Alert.alert('Excel', e?.message || 'Could not download the Excel file.');
    } finally {
      setExcelBusy(false);
    }
  };

  /** A row of choices, used for every selector on this screen. */
  const Chips = ({ options, selected, onSelect, label }: {
    options: Array<{ value: number | string; label: string }>;
    selected: number | string;
    onSelect: (v: any) => void;
    label: string;
  }) => (
    <>
      <Text style={sa.label}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}
        contentContainerStyle={local.chipRow}>
        {options.map((o) => {
          const on = o.value === selected;
          return (
            <TouchableOpacity
              key={String(o.value)}
              style={[local.chip, on && local.chipOn]}
              onPress={() => onSelect(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
            >
              <Text style={[local.chipText, on && local.chipTextOn]}>{o.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </>
  );

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity
          style={sa.iconBtn}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={sa.headerTitle}>GST Report</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll}>
        {/* ---- 1. WHICH REPORT ---- */}
        <Text style={sa.label}>REPORT</Text>
        <View style={{ flexDirection: 'row', gap: SPACING.xs }}>
          {SEGMENTS.map((s) => {
            const on = segment === s.key;
            return (
              <TouchableOpacity
                key={s.key}
                style={[sa.tab, on && sa.tabActive, { flex: 1 }]}
                onPress={() => setSegment(s.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${s.label}: ${s.hint}`}
              >
                <Text style={[sa.tabText, on && sa.tabTextActive]}>{s.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={sa.cardMeta}>
          {SEGMENTS.find((s) => s.key === segment)?.hint}
        </Text>

        {/* ---- 2. WHICH PERIOD ---- */}
        {segment === 'B2B' && (
          <Chips
            label="PERIOD"
            options={PERIOD_TYPES.map((p) => ({ value: p.key, label: p.label }))}
            selected={periodType}
            onSelect={(v: GstPeriodType) => setPeriodType(v)}
          />
        )}

        {effectivePeriodType === 'MONTHLY' && (
          <>
            <Chips
              label="MONTH"
              options={MONTHS.map((m, i) => ({ value: i + 1, label: m }))}
              selected={month}
              onSelect={setMonth}
            />
            <Chips
              label="YEAR"
              options={years.map((y) => ({ value: y, label: String(y) }))}
              selected={calendarYear}
              onSelect={setCalendarYear}
            />
          </>
        )}

        {effectivePeriodType !== 'MONTHLY' && (
          <>
            {effectivePeriodType === 'QUARTERLY' && (
              <Chips label="QUARTER" options={QUARTERS} selected={quarter} onSelect={setQuarter} />
            )}
            {effectivePeriodType === 'HALF_YEARLY' && (
              <Chips label="HALF" options={HALVES} selected={half} onSelect={setHalf} />
            )}
            <Chips
              label="FINANCIAL YEAR"
              options={years.map((y) => ({ value: y, label: `FY ${fyLabel(y)}` }))}
              selected={financialYear}
              onSelect={setFinancialYear}
            />
          </>
        )}

        {/* ---- 3. WHAT IT COMES TO ---- */}
        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} size="large" color={COLORS.Primary} />
        ) : (
          <>
            {!!error && (
              <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
                <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
                <Text style={sa.errorText}>{error}</Text>
              </View>
            )}

            {report && (
              <>
                <View style={local.summary}>
                  <Text style={local.periodLabel}>{report.period.label}</Text>
                  <Text style={sa.cardMeta}>
                    {report.period.from} to {report.period.to}
                  </Text>
                  {/* The at-a-glance figures are the B2B reader's summary of a
                      long list. For B2C the table below IS that summary, so
                      showing both would print the same numbers twice. */}
                  {report.segment === 'B2B' && (
                  <View style={local.figures}>
                    <Figure label="Invoices" value={String(report.totals.invoice_count)} />
                    <Figure label="Invoice value" value={money(report.totals.total_invoice_value)} />
                    <Figure label="Taxable" value={money(report.totals.taxable_value)} />
                    <Figure label="CGST" value={money(report.totals.cgst)} />
                    <Figure label="SGST" value={money(report.totals.sgst)} />
                    {/* Only when there is any: the layout has no IGST column
                        because Swachham supplies within one state. */}
                    {report.totals.igst > 0 && (
                      <Figure label="IGST" value={money(report.totals.igst)} />
                    )}
                  </View>
                  )}
                </View>

                {/* ---- B2C: ONE CONSOLIDATED ROW ----
                    A return does not name unregistered customers, so the
                    B2C layout is a single summary line for the month
                    rather than a list. Every figure is the totals the
                    service already sums, so this and the B2B footer cannot
                    disagree about what a month came to. */}
                {report.segment === 'B2C' ? (
                  <View style={local.table}>
                    <View style={local.tableHead}>
                      {B2C_COLUMNS.map((c) => (
                        <Text key={c.key} style={[local.th, { flex: c.flex }]} numberOfLines={2}>
                          {c.head}
                        </Text>
                      ))}
                    </View>
                    <View style={local.tableRow}>
                      {B2C_COLUMNS.map((c) => (
                        <Text key={c.key} style={[local.td, { flex: c.flex }]} numberOfLines={1}>
                          {c.value(report.totals)}
                        </Text>
                      ))}
                    </View>
                    {report.totals.invoice_count === 0 && (
                      <Text style={[sa.cardMeta, { padding: SPACING.sm }]}>
                        No B2C sales in {report.period.label}. Every business on
                        file is registered, so B2C reads zero until an
                        unregistered customer is invoiced.
                      </Text>
                    )}
                  </View>
                ) : report.rows.length === 0 ? (
                  <Text style={[sa.empty, { marginTop: SPACING.md }]}>
                    No {report.segment} invoices are dated within this period.
                  </Text>
                ) : (
                  report.rows.map((row) => (
                    <View key={`${row.invoice_number}-${row.invoice_date}`} style={sa.card}>
                      {/* Establishment leads, legal name beneath it --
                          the same order the report's columns use. */}
                      <Text style={sa.cardTitle} numberOfLines={1}>
                        {row.establishment_name}
                      </Text>
                      <Text style={sa.cardMeta} numberOfLines={1}>{row.name}</Text>
                      <Text style={sa.cardMeta} numberOfLines={1}>
                        {row.gst_number || 'No GSTIN'}
                      </Text>
                      <Text style={sa.cardLine} numberOfLines={1}>
                        {row.invoice_number}
                      </Text>
                      <Text style={sa.cardMeta}>
                        {row.invoice_date} · Taxable {money(row.taxable_value)} · {row.tax_rate}%
                      </Text>
                      <Text style={sa.cardMeta}>
                        CGST {money(row.cgst)} · SGST {money(row.sgst)}
                        {row.igst > 0 ? ` · IGST ${money(row.igst)}` : ''}
                        {'  ·  '}
                        Total {money(row.total_invoice_value)}
                      </Text>
                    </View>
                  ))
                )}

                {/* ---- 4. THE EXPORTS ----
                    The PDF actions are the SAME component every KG report
                    uses, so View, Print, Share and Save behave identically
                    across the admin side. */}
                <View style={{ marginTop: SPACING.lg, gap: SPACING.sm }}>
                  <ReportPdfActions
                    url={superAdminApi.gstReportPdfUrl(queryFor())}
                    fileName={`${fileBase}.pdf`}
                    title={`GST Report ${report.period.label}`}
                    disabled={loading}
                  />

                  <TouchableOpacity
                    style={[sa.buttonGhost, excelBusy && sa.buttonDisabled]}
                    onPress={downloadExcel}
                    disabled={excelBusy}
                    accessibilityRole="button"
                    accessibilityLabel={`Download the ${report.period.label} GST report as Excel`}
                  >
                    {excelBusy ? (
                      <ActivityIndicator color={COLORS.Primary} />
                    ) : (
                      <Text style={sa.buttonGhostText}>Download as Excel</Text>
                    )}
                  </TouchableOpacity>

                  <Text style={sa.cardMeta}>
                    Files are named {fileBase}.pdf and {fileBase}.xlsx.
                  </Text>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <View style={local.figure}>
      <Text style={local.figureLabel}>{label}</Text>
      <Text style={local.figureValue}>{value}</Text>
    </View>
  );
}

const local = StyleSheet.create({
  chipRow: { flexDirection: 'row', gap: SPACING.xs, paddingVertical: 2 },
  chip: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 8,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1.5,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  chipOn: { backgroundColor: COLORS.Primary, borderColor: COLORS.PrimaryDark },
  chipText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.TextSecondary,
  },
  chipTextOn: { color: COLORS.Surface },
  table: {
    marginTop: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    overflow: 'hidden',
    backgroundColor: COLORS.Surface,
  },
  tableHead: { flexDirection: 'row', backgroundColor: COLORS.Primary },
  th: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.Surface,
    paddingHorizontal: 6,
    paddingVertical: 8,
    textAlign: 'right',
  },
  tableRow: { flexDirection: 'row', backgroundColor: COLORS.Background },
  td: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800',
    color: COLORS.TextPrimary,
    paddingHorizontal: 6,
    paddingVertical: 12,
    textAlign: 'right',
  },
  summary: { marginTop: SPACING.md, gap: 2 },
  periodLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: '800',
    color: COLORS.TextPrimary,
  },
  figures: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  figure: {
    minWidth: 96,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Background,
  },
  figureLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
    color: COLORS.TextSecondary,
    textTransform: 'uppercase',
  },
  figureValue: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '800',
    color: COLORS.TextPrimary,
  },
});
