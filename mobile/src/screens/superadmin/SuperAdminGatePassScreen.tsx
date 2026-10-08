import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, Alert, TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import superAdminApi, { GatePass, ReportableBusiness } from '../../services/superAdminApi';
import sorterApi from '../../services/sorterApi';
import { extractErrorMessage } from '../../services/api';
// The same saver the Registered User export uses — it lives beside the
// business account screen rather than in utils, and importing the one that
// exists beats a second copy of the folder picker.
import { runPdfFileAction } from './SuperAdminBusinessAccountScreen';
import ReportPdfActions from './ReportPdfActions';

/**
 * GATE PASS — one business, one day.
 *
 * ONE SCREEN, TWO ROLES. The Admin and the Sorter see the same table of the
 * same figures; the only difference is that the Admin can take it away as a
 * worksheet as well as a document. That difference is a prop, not a second
 * screen, because two screens would be two places for the arithmetic's
 * presentation to drift — and the Sorter's copy of a hotel's pass has to be
 * the Admin's copy of it.
 *
 * THE EXCEL BUTTON IS NOT MERELY HIDDEN for the Sorter. There is no xlsx
 * route on the Sorter side of the server at all, so the format is absent
 * rather than concealed; this flag only decides whether to offer a button
 * for an endpoint that role can actually reach.
 *
 * THE FIGURES SHOWN ARE THE FIGURES EXPORTED. The table below is drawn from
 * the same built pass the server renders both files from, so what an admin
 * reads on screen is what the gate receives on paper.
 */

interface Props {
  navigation: any;
  /** SORTER gets PDF only, by request. ADMIN gets both formats. */
  role?: 'ADMIN' | 'SORTER';
}

export default function SuperAdminGatePassScreen({ navigation, role = 'ADMIN' }: Props) {
  const isAdmin = role === 'ADMIN';

  const [businesses, setBusinesses] = useState<Array<{ id: string; name: string }>>([]);
  const [businessId, setBusinessId] = useState<string>('');
  const [date, setDate] = useState<string>(todayIST());
  const [pass, setPass] = useState<GatePass | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);

  /* ---- Who a pass can be made for ---- */
  const loadBusinesses = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const list = isAdmin
        ? (await superAdminApi.getReportableBusinesses()).map((b: ReportableBusiness) => ({
            id: String(b.id), name: b.name,
          }))
        : (await sorterApi.getGatePassBusinesses()).map((b) => ({
            id: String(b.id), name: b.name,
          }));
      setBusinesses(list);
      // Nothing is pre-selected: a gate pass is FOR someone, and picking a
      // business on the user's behalf invites the wrong one being exported.
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the list of businesses.'));
    } finally {
      setLoadingList(false);
    }
  }, [isAdmin]);

  useEffect(() => { void loadBusinesses(); }, [loadBusinesses]);

  /* ---- The pass itself ---- */
  const load = useCallback(async (forBusiness: string, forDate: string) => {
    if (!forBusiness) { setPass(null); return; }
    setLoading(true);
    setError('');
    try {
      setPass(isAdmin
        ? await superAdminApi.getGatePass({ businessId: forBusiness, date: forDate })
        : await sorterApi.getGatePass({ businessId: forBusiness, date: forDate }) as GatePass);
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not build the gate pass.'));
      // Cleared rather than left behind: old figures under an error read as
      // current ones.
      setPass(null);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { void load(businessId, date); }, [businessId, date, load]);

  const chosen = businesses.find((b) => b.id === businessId);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? businesses.filter((b) => b.name.toLowerCase().includes(q)) : businesses;
  }, [businesses, search]);

  const fileBase = pass
    ? `GatePass_${pass.establishment_name.replace(/[^A-Za-z0-9]+/g, '-')}_${pass.date_label}`
    : 'GatePass';

  /**
   * DOWNLOAD AS EXCEL — Admin only.
   *
   * Saved through `runPdfFileAction`'s own save path rather than a second
   * implementation of it: the folder picker, the permission prompt and the
   * iOS fallback are already there. Only the media type differs, which is
   * why that function takes one. The same arrangement the Registered User
   * export uses.
   */
  const downloadExcel = async () => {
    if (excelBusy || !pass) return;
    setExcelBusy(true);
    try {
      const fileName = `${fileBase}.xlsx`;
      const headers = await superAdminApi.authHeader();
      const target = `${FileSystem.cacheDirectory}${encodeURIComponent(fileName)}`;
      const result = await FileSystem.downloadAsync(
        superAdminApi.gatePassXlsxUrl({ businessId, date }),
        target,
        { headers }
      );
      if (result.status !== 200) throw new Error('That gate pass could not be generated.');
      await runPdfFileAction('save', { uri: result.uri, fileName }, {
        printTempName: 'gate-pass.xlsx',
        saveName: fileName,
        shareTitle: 'Gate Pass',
        savedMessage: 'The gate pass was saved to the folder you chose.',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    } catch (e: any) {
      Alert.alert('Excel', e?.message || 'Could not download the Excel file.');
    } finally {
      setExcelBusy(false);
    }
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Gate Pass</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
        {/* ---- WHO ---- */}
        <Text style={sa.label}>BUSINESS <Text style={sa.required}>*</Text></Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setChoosing(true)}
          disabled={loadingList}
          accessibilityRole="button"
          accessibilityLabel={chosen ? `Business: ${chosen.name}` : 'Choose a business'}
        >
          <Ionicons name="business-outline" size={18} color={COLORS.Primary} />
          <Text
            style={[styles.selectText, !chosen && { color: COLORS.TextSecondary }]}
            numberOfLines={1}
          >
            {loadingList ? 'Loading…' : chosen ? chosen.name : 'Choose a business'}
          </Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- WHEN. Today by default, as requested. ---- */}
        <Text style={[sa.label, { marginTop: SPACING.md }]}>REPORT DATE</Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setPicking(true)}
          accessibilityRole="button"
          accessibilityLabel={`Report date: ${formatLongDateIST(date)}`}
        >
          <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
          <Text style={styles.selectText} numberOfLines={1}>{formatLongDateIST(date)}</Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- WHAT IT WILL SAY ---- */}
        {error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity
              style={sa.buttonGhost}
              onPress={() => void (businessId ? load(businessId, date) : loadBusinesses())}
            >
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : !businessId ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            Choose a business to build its gate pass.
          </Text>
        ) : pass ? (
          <>
            <View style={[sa.card, { marginTop: SPACING.md }]}>
              <Text style={sa.cardTitle}>{pass.establishment_name}</Text>
              {pass.legal_name ? (
                <Text style={sa.cardMeta}>{pass.legal_name}</Text>
              ) : null}
              <Text style={sa.cardMeta}>
                No. {pass.serial_number} · {pass.date_label}
              </Text>
              <Text style={[sa.cardLine, { marginTop: SPACING.xs }]}>
                {pass.rows.length} item{pass.rows.length === 1 ? '' : 's'} ·
                {' '}Soiled received {pass.totals.soiled_received} ·
                {' '}Closing {pass.totals.closing_balance}
              </Text>
            </View>

            {/* ---- THE FILES ----
                PDF through the same action sheet every other report uses;
                Excel beside it for the Admin only. */}
            <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
              <ReportPdfActions
                url={
                  isAdmin
                    ? superAdminApi.gatePassPdfUrl({ businessId, date })
                    : sorterApi.gatePassPdfUrl({ businessId, date })
                }
                fileName={`${fileBase}.pdf`}
                title={`Gate Pass ${pass.establishment_name} ${pass.date_label}`}
                disabled={loading}
              />

              {isAdmin ? (
                <TouchableOpacity
                  style={[sa.buttonGhost, excelBusy && sa.buttonDisabled]}
                  onPress={() => void downloadExcel()}
                  disabled={excelBusy}
                  accessibilityRole="button"
                  accessibilityLabel="Download the gate pass as Excel"
                >
                  {excelBusy
                    ? <ActivityIndicator color={COLORS.Primary} />
                    : <Text style={sa.buttonGhostText}>DOWNLOAD EXCEL</Text>}
                </TouchableOpacity>
              ) : null}

              <Text style={sa.cardMeta}>
                {isAdmin
                  ? `Files are named ${fileBase}.pdf and ${fileBase}.xlsx.`
                  : `The file is named ${fileBase}.pdf.`}
              </Text>
            </View>

            {/* ---- THE TABLE, so the figures can be read without a file ---- */}
            <Text style={[sa.label, { marginTop: SPACING.lg }]}>ON THE GATE PASS</Text>
            {pass.rows.length === 0 ? (
              <Text style={sa.cardMeta}>
                Nothing was received from {pass.establishment_name} on{' '}
                {formatLongDateIST(date)}, and nothing is outstanding from an earlier order.
              </Text>
            ) : (
              <>
                {/*
                  * SCROLLED SIDEWAYS rather than squeezed. Eight columns do
                  * not fit a phone, and shrinking them to fit makes every
                  * figure unreadable — which defeats showing them at all.
                  */}
                <ScrollView horizontal showsHorizontalScrollIndicator>
                  <View>
                    <View style={[styles.row, styles.headRow]}>
                      <Text style={[styles.cell, styles.sr, styles.headText]}>Sr.</Text>
                      <Text style={[styles.cell, styles.desc, styles.headText]}>Description</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>Opening</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>Proceed</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>Balanced</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>Soiled</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>Closing</Text>
                      <Text style={[styles.cell, styles.remark, styles.headText]}>Remark</Text>
                    </View>

                    {pass.rows.map((r) => (
                      <View key={r.sr_no} style={styles.row}>
                        <Text style={[styles.cell, styles.sr]}>{r.sr_no}</Text>
                        <Text style={[styles.cell, styles.desc]} numberOfLines={2}>
                          {r.description}
                        </Text>
                        <Text style={[styles.cell, styles.num]}>{r.opening_balance}</Text>
                        <Text style={[styles.cell, styles.num]}>{r.proceed_quantity}</Text>
                        <Text style={[styles.cell, styles.num]}>{r.balanced_total}</Text>
                        <Text style={[styles.cell, styles.num]}>{r.soiled_received}</Text>
                        <Text style={[styles.cell, styles.num, styles.strong]}>
                          {r.closing_balance}
                        </Text>
                        {/* Blank on screen as on paper — written in at the gate. */}
                        <Text style={[styles.cell, styles.remark]} />
                      </View>
                    ))}

                    <View style={[styles.row, styles.totalRow]}>
                      <Text style={[styles.cell, styles.sr, styles.headText]} />
                      <Text style={[styles.cell, styles.desc, styles.headText]}>Total</Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>
                        {pass.totals.opening_balance}
                      </Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>
                        {pass.totals.proceed_quantity}
                      </Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>
                        {pass.totals.balanced_total}
                      </Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>
                        {pass.totals.soiled_received}
                      </Text>
                      <Text style={[styles.cell, styles.num, styles.headText]}>
                        {pass.totals.closing_balance}
                      </Text>
                      <Text style={[styles.cell, styles.remark, styles.headText]} />
                    </View>
                  </View>
                </ScrollView>
              </>
            )}
          </>
        ) : null}
      </ScrollView>

      {/* ---- THE BUSINESS PICKER ---- */}
      {choosing ? (
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <Text style={sa.cardTitle}>Choose a business</Text>
            <TextInput
              style={[sa.input, { marginTop: SPACING.sm }]}
              value={search}
              onChangeText={setSearch}
              placeholder="Search"
              placeholderTextColor={COLORS.TextSecondary}
              autoCorrect={false}
            />
            <ScrollView style={{ maxHeight: 320, marginTop: SPACING.sm }}>
              {filtered.length === 0 ? (
                <Text style={sa.cardMeta}>No business matches that.</Text>
              ) : filtered.map((b) => (
                <TouchableOpacity
                  key={b.id}
                  style={[sa.choice, b.id === businessId && sa.choiceActive]}
                  onPress={() => { setBusinessId(b.id); setChoosing(false); setSearch(''); }}
                >
                  <Text style={sa.choiceText} numberOfLines={1}>{b.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity
              style={[sa.buttonGhost, { marginTop: SPACING.sm }]}
              onPress={() => { setChoosing(false); setSearch(''); }}
            >
              <Text style={sa.buttonGhostText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* The calendar the rest of the admin side already uses. A gate pass
          records what happened, so it cannot be dated into the future. */}
      <SorterCalendar
        visible={picking}
        value={date}
        maxDate={todayIST()}
        title="Report date"
        onSelect={(key) => { setDate(key); setPicking(false); }}
        onClose={() => setPicking(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  /* The Daily Report's field, to the point: same height, same border, same
     icon-then-value reading order. */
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
  selectText: { flex: 1, color: COLORS.TextPrimary },

  /* The table. Fixed column widths because it scrolls sideways — a flexible
     one would reflow as the figures change width, which makes a column of
     numbers impossible to read down. */
  row: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: 1, borderBottomColor: COLORS.Border },
  headRow: { backgroundColor: COLORS.Primary },
  totalRow: { backgroundColor: COLORS.Primary, borderBottomWidth: 0 },
  cell: { paddingVertical: 8, paddingHorizontal: 6, fontSize: 12, color: COLORS.TextPrimary },
  headText: { color: COLORS.Surface, fontWeight: '700', fontSize: 11 },
  sr: { width: 38 },
  desc: { width: 150 },
  num: { width: 72, textAlign: 'right' },
  remark: { width: 110 },
  strong: { fontWeight: '700' },
});
