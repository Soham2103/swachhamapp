import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import superAdminApi, { DailyReport, DailySegment } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import ReportPdfActions from './ReportPdfActions';

/**
 * Super Admin -> Reports -> DAILY REPORT.
 *
 * ONE DAY'S ORDERS, as a PDF, for one customer type:
 *
 *   Date | Establishment Name | Basic Amount | CGST | SGST
 *
 * A DATE AND THEN A TYPE, in that order on the screen because that is the
 * order the decision is made in: an Admin opens this knowing which day they
 * want and then asks it two questions about that day.
 *
 * WHY THE FIGURES ARE SHOWN BEFORE THE PDF IS BUILT. The same server report
 * fills both, so the totals here are the totals in the document — which means
 * an Admin can see that a day is empty, or that a number looks wrong, without
 * generating and opening a file to find out. It also makes the segment switch
 * answer immediately rather than after a download.
 *
 * NOT A SECOND PDF IMPLEMENTATION. View, Print, Save and Share come from
 * `ReportPdfActions`, the component every other report in this section uses,
 * which in turn calls the same `runPdfFileAction` as the Order Summary. There
 * is one PDF action sheet in the admin side and this is it.
 */

const SEGMENTS: Array<{ key: DailySegment; label: string; hint: string }> = [
  { key: 'B2B', label: 'B2B', hint: 'Registered establishments, with a GSTIN on file' },
  { key: 'B2C', label: 'B2C', hint: 'Everyone else, including orders from individuals' },
];

const money = (n: number) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function SuperAdminDailyReportScreen({ navigation }: any) {
  /*
   * Today, in IST, is the default — the report an Admin opens this screen for
   * most days. It is a real selection, not a placeholder: the field names the
   * day in full, so nobody generates a document for a date they did not read.
   */
  const [date, setDate] = useState<string>(todayIST());
  const [segment, setSegment] = useState<DailySegment>('B2B');
  const [report, setReport] = useState<DailyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  /** Whether the calendar sheet is open. */
  const [picking, setPicking] = useState(false);

  const load = useCallback(async (forDate: string, forSegment: DailySegment) => {
    setLoading(true);
    setError('');
    try {
      setReport(await superAdminApi.getDailyReport({ date: forDate, segment: forSegment }));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load that day.'));
      // Cleared rather than left behind: yesterday's figures under an error
      // about today would read as today's.
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(date, segment); }, [date, segment, load]);

  /** `DailyReport_B2B_04-10-2026` — the same name the server puts on the file. */
  const fileBase = `DailyReport_${segment}_${date.split('-').reverse().join('-')}`;

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Daily Report</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll}>
        {/* ---- THE DAY ----
            THE FIELD-AND-CALENDAR DIRECT ENTRY USES, not a scrolling strip.
            A strip can only offer the days it was built with — a fortnight —
            so a report for last quarter was simply unreachable, and the two
            admin screens that ask for a past date asked for it two different
            ways. This is the same control, the same component and the same
            `maxDate` guard: a daily report is about a day that has happened,
            and a future one could only ever produce an empty document. */}
        <Text style={sa.label}>DATE</Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setPicking(true)}
          accessibilityRole="button"
          accessibilityLabel={`Report date: ${formatLongDateIST(date)}`}
          accessibilityHint="Opens a calendar to choose the day to report on."
        >
          <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
          <Text style={styles.selectText}>{formatLongDateIST(date)}</Text>
          <Ionicons name="chevron-down" size={18} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- THE TYPE ----
            Two options rather than a toggle with a default meaning, because
            the request is for two reports and an Admin should be able to see
            which one they are about to produce. */}
        <Text style={[sa.label, { marginTop: SPACING.lg }]}>REPORT</Text>
        <View style={sa.tabs}>
          {SEGMENTS.map((option) => {
            const on = option.key === segment;
            return (
              <TouchableOpacity
                key={option.key}
                style={[sa.tab, on && sa.tabActive]}
                onPress={() => setSegment(option.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${option.label}: ${option.hint}`}
              >
                <Text style={[sa.tabText, on && sa.tabTextActive]}>{option.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={sa.cardMeta}>
          {SEGMENTS.find((s) => s.key === segment)?.hint}
        </Text>

        {/* ---- WHAT THE DOCUMENT WILL SAY ---- */}
        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity style={sa.buttonGhost} onPress={() => void load(date, segment)}>
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : report ? (
          <>
            <View style={[sa.card, { marginTop: SPACING.md }]}>
              <Text style={sa.cardTitle}>
                {report.totals.order_count} {report.segment} order
                {report.totals.order_count === 1 ? '' : 's'}
              </Text>
              <Text style={sa.cardLine}>Basic {money(report.totals.basic_amount)}</Text>
              <Text style={sa.cardMeta}>
                CGST {money(report.totals.cgst)} · SGST {money(report.totals.sgst)}
              </Text>
              {/* Only when there is some — see the PDF's own note. An
                  inter-state order's tax would otherwise be missing from a
                  summary that looks complete. */}
              {report.totals.igst > 0 ? (
                <Text style={sa.cardMeta}>IGST {money(report.totals.igst)}</Text>
              ) : null}
              <Text style={sa.cardMeta}>
                Tax shown at {report.gst_rate}% on the basic amount.
              </Text>
            </View>

            {/* ---- THE FOUR ACTIONS ----
                Generate downloads the server's own rendering of the figures
                above; the sheet then offers View, Print, Save and Share on
                that one file. */}
            <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
              <ReportPdfActions
                url={superAdminApi.dailyReportPdfUrl({ date, segment })}
                fileName={`${fileBase}.pdf`}
                title={`Daily Report ${segment} ${date}`}
                disabled={loading}
              />
              <Text style={sa.cardMeta}>The file is named {fileBase}.pdf.</Text>
            </View>

            {/* ---- THE ROWS, so the day can be read without opening a file ---- */}
            <Text style={[sa.label, { marginTop: SPACING.lg }]}>ON THE REPORT</Text>
            {report.rows.length === 0 ? (
              <Text style={sa.cardMeta}>
                No {segment} orders were placed on {formatLongDateIST(date)}.
              </Text>
            ) : (
              report.rows.map((row) => (
                <View key={row.order_number} style={sa.card}>
                  <Text style={sa.cardTitle} numberOfLines={1}>
                    {row.establishment_name}
                  </Text>
                  <Text style={sa.cardLine}>Basic {money(row.basic_amount)}</Text>
                  <Text style={sa.cardMeta}>
                    CGST {money(row.cgst)} · SGST {money(row.sgst)}
                    {row.igst > 0 ? ` · IGST ${money(row.igst)}` : ''}
                  </Text>
                </View>
              ))
            )}
          </>
        ) : null}
      </ScrollView>

      {/* The calendar the rest of the admin side already uses. `maxDate`
          keeps the report in the past, for the reason the field above gives. */}
      <SorterCalendar
        visible={picking}
        value={date}
        maxDate={todayIST()}
        title="Report date"
        onSelect={(key) => {
          setDate(key);
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
      />
    </SafeAreaView>
  );
}

/* The Direct Entry order-date field, to the point: same height, same border,
   same icon-then-value reading order, so the two screens ask for a past date
   with one control rather than two that merely do the same job. */
const styles = StyleSheet.create({
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 46,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
  },
  selectText: {
    flex: 1,
    color: COLORS.TextPrimary,
  },
});
