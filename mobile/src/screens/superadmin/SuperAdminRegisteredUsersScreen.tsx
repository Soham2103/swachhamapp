import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, Alert, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
// The legacy entry point, the same one every other download in the app uses:
// SDK 54's new API replaced cacheDirectory with a different file model.
import * as FileSystem from 'expo-file-system/legacy';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { RegisteredUserReport } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import ReportPdfActions from './ReportPdfActions';
import { runPdfFileAction } from './SuperAdminBusinessAccountScreen';

/**
 * Super Admin -> Reports -> REGISTERED USER.
 *
 * Every business on the system, B2B and B2C together, with the contacts and
 * the identifiers a reader needs to reach or to invoice them.
 *
 * A REGISTER, NOT A PERIOD REPORT. There are no date filters because there
 * is nothing to filter: it is whoever is on file at the moment it is asked
 * for. That is why the file is named by the day it was taken.
 *
 * ONE SERVICE, THREE OUTPUTS. The list below, the PDF and the Excel are all
 * built by the same server-side report, so what is read on screen and what
 * is printed or opened in a spreadsheet are the same rows by construction.
 */
export default function SuperAdminRegisteredUsersScreen({ navigation }: any) {
  const [report, setReport] = useState<RegisteredUserReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setReport(await superAdminApi.getRegisteredUserReport());
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the registered users.'));
      // Cleared rather than left behind: a stale list under an error reads
      // as current data.
      setReport(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** `RegisteredUsers_03-10-2026`, the day the snapshot was taken. */
  const fileBase = report
    ? `RegisteredUsers_${report.generated_on.split('-').reverse().join('-')}`
    : 'RegisteredUsers';

  /**
   * DOWNLOAD AS EXCEL.
   *
   * Saved through `runPdfFileAction`'s own save path rather than a second
   * implementation of it -- the folder picker, the permission prompt and
   * the iOS fallback are all already there and already tested. Only the
   * media type differs, which is why that function takes one.
   */
  const downloadExcel = async () => {
    if (excelBusy || !report) return;
    setExcelBusy(true);
    try {
      const fileName = `${fileBase}.xlsx`;
      const headers = await superAdminApi.authHeader();
      const target = `${FileSystem.cacheDirectory}${encodeURIComponent(fileName)}`;
      const result = await FileSystem.downloadAsync(
        superAdminApi.registeredUserXlsxUrl(),
        target,
        { headers }
      );
      if (result.status !== 200) throw new Error('That report could not be generated.');
      await runPdfFileAction('save', { uri: result.uri, fileName }, {
        printTempName: 'registered-users.xlsx',
        saveName: fileName,
        shareTitle: 'Registered Users',
        savedMessage: 'The registered user list was saved to the folder you chose.',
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
        <Text style={[sa.headerTitle, sa.flex]}>Registered User</Text>
      </View>

      <ScrollView
        contentContainerStyle={sa.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); void load(); }}
            tintColor={COLORS.Primary}
          />
        }
      >
        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : error ? (
          <>
            <View style={sa.errorBox}><Text style={sa.errorText}>{error}</Text></View>
            <TouchableOpacity style={sa.buttonGhost} onPress={() => { setLoading(true); void load(); }}>
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : report ? (
          <>
            {/* ---- WHAT THE SHEET CARRIES, before it is opened ---- */}
            <View style={sa.card}>
              <Text style={sa.cardTitle}>
                {report.counts.total} registered business user
                {report.counts.total === 1 ? '' : 's'}
              </Text>
              <Text style={sa.cardMeta}>
                B2B {report.counts.b2b} · B2C {report.counts.b2c}
              </Text>
              <Text style={sa.cardMeta}>
                As on {report.generated_on.split('-').reverse().join('-')}
              </Text>
            </View>

            {/* ---- THE EXPORTS ----
                The PDF actions are the SAME component every other report
                uses, so Open, Print, Share and Save behave identically
                across the admin side. */}
            <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
              <ReportPdfActions
                url={superAdminApi.registeredUserPdfUrl()}
                fileName={`${fileBase}.pdf`}
                title="Registered Users"
                disabled={loading}
              />

              <TouchableOpacity
                style={[sa.buttonGhost, excelBusy && sa.buttonDisabled]}
                onPress={downloadExcel}
                disabled={excelBusy}
                accessibilityRole="button"
                accessibilityLabel="Download the registered user list as Excel"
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

            {/* ---- THE LIST ITSELF ----
                So the operator can see what they are about to export, and
                look one business up without opening a document. The two
                files carry exactly these rows. */}
            <Text style={[sa.label, { marginTop: SPACING.lg }]}>ON THE SHEET</Text>
            {report.rows.length === 0 ? (
              <Text style={sa.cardMeta}>No business users are registered yet.</Text>
            ) : (
              report.rows.map((row, index) => (
                <View key={`${row.establishment_name}-${index}`} style={sa.card}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.xs }}>
                    <Text style={[sa.cardTitle, sa.flex]} numberOfLines={1}>
                      {row.establishment_name}
                    </Text>
                    <View
                      style={{
                        backgroundColor: COLORS.Accent,
                        borderRadius: 10,
                        paddingHorizontal: 8,
                        paddingVertical: 2,
                      }}
                    >
                      <Text style={{ color: COLORS.PrimaryDark, fontSize: 11, fontWeight: '700' }}>
                        {row.registration_type}
                      </Text>
                    </View>
                  </View>
                  <Text style={sa.cardMeta} numberOfLines={1}>{row.legal_name}</Text>
                  <Text style={sa.cardLine} numberOfLines={1}>
                    {row.contact_name} · {row.contact_mobile}
                  </Text>
                  <Text style={sa.cardMeta} numberOfLines={1}>
                    Alt: {row.alternative_name} · {row.alternative_mobile}
                  </Text>
                  <Text style={sa.cardMeta} numberOfLines={1}>
                    {row.designation} · {row.email}
                  </Text>
                  <Text style={sa.cardMeta} numberOfLines={1}>GST {row.gst_number}</Text>
                </View>
              ))
            )}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
