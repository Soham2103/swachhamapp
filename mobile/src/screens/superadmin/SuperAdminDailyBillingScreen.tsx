import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as FileSystem from 'expo-file-system/legacy';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { DailyBillingSheet } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import { runPdfFileAction } from './SuperAdminBusinessAccountScreen';
import ReportPdfActions from './ReportPdfActions';

/**
 * DAILY BILLING FOR THE MONTH.
 *
 * The hand-kept sheet, built from the invoices: dates down the side, one
 * column per hotel (a hotel's guest laundry gets its own "G" column), a
 * TOTAL column and a TOTAL row. Every amount is the invoice amount — after
 * any discount, with GST and the invoice's rounding — in whole rupees.
 *
 * The figures come from the server (dailyBilling.service); this screen only
 * draws them, and the PDF and Excel are rendered from the same sheet.
 */

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SR_W = 40;
const DATE_W = 96;
const CELL_W = 104;

/** Whole rupees with Indian grouping, as on the sheet. */
function amount(value: number): string {
  const whole = Math.sign(value) * Math.round(Math.abs(value || 0));
  const s = String(Math.abs(whole));
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${whole < 0 ? '-' : ''}${grouped}`;
}

export default function SuperAdminDailyBillingScreen({ navigation }: any) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;

  const [sheet, setSheet] = useState<DailyBillingSheet | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setSheet(await superAdminApi.getDailyBilling(monthKey));
    } catch (e: any) {
      setSheet(null);
      setError(extractErrorMessage(e, 'Could not load the daily billing.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [monthKey]);

  useFocusEffect(useCallback(() => { setLoading(true); void load(); }, [load]));

  const step = (delta: number) => {
    let m = month + delta;
    let y = year;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    setMonth(m);
    setYear(y);
  };

  const fileBase = `Daily_Billing_${sheet?.month_label ?? monthKey}`;

  const downloadExcel = async () => {
    if (excelBusy || !sheet) return;
    setExcelBusy(true);
    try {
      const fileName = `${fileBase}.xlsx`;
      const headers = await superAdminApi.authHeader();
      const target = `${FileSystem.cacheDirectory}${encodeURIComponent(fileName)}`;
      const result = await FileSystem.downloadAsync(
        superAdminApi.dailyBillingXlsxUrl(monthKey),
        target,
        { headers }
      );
      if (result.status !== 200) throw new Error('The daily billing sheet could not be generated.');
      await runPdfFileAction('save', { uri: result.uri, fileName }, {
        printTempName: 'daily-billing.xlsx',
        saveName: fileName,
        shareTitle: 'Daily Billing',
        savedMessage: 'The daily billing sheet was saved to the folder you chose.',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    } catch (e: any) {
      Alert.alert('Excel', e?.message || 'Could not download the Excel file.');
    } finally {
      setExcelBusy(false);
    }
  };

  const cell = (text: string, width: number, opts: { bold?: boolean; left?: boolean } = {}) => (
    <Text
      style={[
        sa.td,
        {
          width,
          textAlign: opts.left ? 'left' : 'right',
          fontWeight: opts.bold ? '700' : '400',
          paddingHorizontal: 6,
        },
      ]}
      numberOfLines={opts.bold ? 2 : 1}
    >
      {text}
    </Text>
  );

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Daily Billing</Text>
      </View>

      <ScrollView
        contentContainerStyle={sa.scroll}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />
        }
      >
        {/* ---- THE MONTH ---- */}
        <Text style={sa.label}>MONTH</Text>
        <View
          style={{
            flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            borderWidth: 1, borderColor: COLORS.Border, borderRadius: BORDER_RADIUS.md,
            backgroundColor: COLORS.Surface, padding: SPACING.xs,
          }}
        >
          <TouchableOpacity style={sa.iconBtn} onPress={() => step(-1)} accessibilityLabel="Previous month">
            <Ionicons name="chevron-back" size={22} color={COLORS.Primary} />
          </TouchableOpacity>
          <Text style={[sa.cardTitle, { textAlign: 'center' }]}>{MONTHS[month - 1]} {year}</Text>
          <TouchableOpacity style={sa.iconBtn} onPress={() => step(1)} accessibilityLabel="Next month">
            <Ionicons name="chevron-forward" size={22} color={COLORS.Primary} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.lg }} color={COLORS.Primary} />
        ) : error ? (
          <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
            <Text style={sa.errorText}>{error}</Text>
          </View>
        ) : sheet ? (
          <>
            <View style={[sa.card, { marginTop: SPACING.md }]}>
              <Text style={sa.cardTitle}>DAILY BILLING FOR THE MONTH OF {sheet.month_label}</Text>
              <Text style={[sa.cardLine, { fontWeight: '700', marginTop: 4 }]}>
                Total ₹{amount(sheet.grand_total)} · {sheet.columns.length} hotel column
                {sheet.columns.length === 1 ? '' : 's'}
              </Text>
              <Text style={sa.cardMeta}>
                Invoice amounts after discount, including GST, in whole rupees. A hotel's guest
                laundry is shown in its own "G" column.
              </Text>
            </View>

            <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
              <ReportPdfActions
                url={superAdminApi.dailyBillingPdfUrl(monthKey)}
                fileName={`${fileBase}.pdf`}
                title={`Daily Billing ${sheet.month_label}`}
                disabled={loading}
              />
              <TouchableOpacity
                style={[sa.buttonGhost, excelBusy && sa.buttonDisabled]}
                onPress={downloadExcel}
                disabled={excelBusy}
                accessibilityRole="button"
              >
                {excelBusy ? (
                  <ActivityIndicator color={COLORS.Primary} />
                ) : (
                  <Text style={sa.buttonGhostText}>DOWNLOAD EXCEL</Text>
                )}
              </TouchableOpacity>
            </View>

            {/* ---- THE SHEET: dates down, hotels across ---- */}
            <ScrollView horizontal style={{ marginTop: SPACING.md }}>
              <View style={sa.tableWrap}>
                <View style={sa.tableHeadRow}>
                  {cell('SR', SR_W, { bold: true })}
                  {cell('DATE', DATE_W, { bold: true, left: true })}
                  {sheet.columns.map((c) => (
                    <React.Fragment key={c.key}>{cell(c.label, CELL_W, { bold: true })}</React.Fragment>
                  ))}
                  {cell('TOTAL', CELL_W, { bold: true })}
                </View>
                {sheet.days.map((d) => (
                  <View key={d.date} style={sa.tableRow}>
                    {cell(String(d.sr_no), SR_W)}
                    {cell(d.date_label, DATE_W, { left: true })}
                    {sheet.columns.map((c) => (
                      <React.Fragment key={c.key}>
                        {cell(d.amounts[c.key] ? amount(d.amounts[c.key]) : '', CELL_W)}
                      </React.Fragment>
                    ))}
                    {cell(amount(d.total), CELL_W, { bold: true })}
                  </View>
                ))}
                <View style={sa.tableHeadRow}>
                  {cell('', SR_W)}
                  {cell('TOTAL', DATE_W, { bold: true, left: true })}
                  {sheet.columns.map((c) => (
                    <React.Fragment key={c.key}>
                      {cell(amount(sheet.column_totals[c.key] || 0), CELL_W, { bold: true })}
                    </React.Fragment>
                  ))}
                  {cell(amount(sheet.grand_total), CELL_W, { bold: true })}
                </View>
              </View>
            </ScrollView>
            {sheet.columns.length === 0 ? (
              <Text style={[sa.cardMeta, { marginTop: SPACING.sm }]}>
                No hotel orders in {MONTHS[month - 1]} {year}.
              </Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
