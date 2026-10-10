import React, { useState } from 'react';
import {
  View, Text, Modal, TouchableOpacity, ActivityIndicator, Platform,
} from 'react-native';
// The legacy entry point, the same one every other download in the app uses.
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi from '../../services/superAdminApi';
import { runPdfFileAction, PdfFileAction } from './SuperAdminBusinessAccountScreen';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const EXCEL_ACTIONS: Array<{ action: PdfFileAction; icon: string; label: string }> = [
  { action: 'save', icon: 'download-outline', label: 'Save Excel to Mobile' },
  { action: 'share', icon: 'share-social-outline', label: 'Share Excel' },
];

/** The phone's Downloads folder, where Save's folder picker opens (Android). */
function downloadsFolderUri(): string | null {
  if (Platform.OS !== 'android') return null;
  try {
    return FileSystem.StorageAccessFramework.getUriForDirectoryInRoot('Download');
  } catch {
    return null;
  }
}

/**
 * GENERATE EXCEL, for a KG report.
 *
 * The worksheet is built by the SERVER from the same report service and the
 * same filters the screen used (the caller passes the report's `.xlsx` URL,
 * carrying exactly those filters), so it holds the figures on screen. Once
 * downloaded it can be saved to the phone or shared — the same file handling
 * every other Super Admin export uses (`runPdfFileAction`).
 */
export default function ReportExcelButton({
  url, fileName, title, disabled,
}: {
  /** The report's `.xlsx` endpoint, already carrying its filters. */
  url: string;
  /** What the saved and shared file is called. */
  fileName: string;
  /** Named on the share sheet. */
  title: string;
  disabled?: boolean;
}) {
  const [built, setBuilt] = useState<{ uri: string; fileName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState('');

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      // `downloadAsync` makes its own request, so the bearer token is attached here.
      const headers = await superAdminApi.authHeader();
      const target = `${FileSystem.cacheDirectory}${encodeURIComponent(fileName)}`;
      const result = await FileSystem.downloadAsync(url, target, { headers });
      if (result.status !== 200) throw new Error('That Excel file could not be generated.');
      setBuilt({ uri: result.uri, fileName });
    } catch (e: any) {
      setError(e?.message || 'Could not generate the Excel file.');
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: PdfFileAction) => {
    if (actionBusy || !built) return;
    setActionBusy(true);
    setError('');
    try {
      await runPdfFileAction(action, built, {
        printTempName: 'kg-report.xlsx',
        saveName: built.fileName,
        shareTitle: title,
        savedMessage: 'The Excel file was saved to the folder you chose.',
        mimeType: XLSX_MIME,
        saveInitialDirectory: downloadsFolderUri(),
      });
    } catch (e: any) {
      setError(e?.message || 'Could not complete that action.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <>
      <TouchableOpacity
        style={[sa.buttonGhost, { marginTop: SPACING.sm }, (busy || disabled) && sa.buttonDisabled]}
        onPress={generate}
        disabled={busy || disabled}
        accessibilityRole="button"
        accessibilityLabel={`Generate the ${title} Excel file`}
      >
        {busy ? (
          <ActivityIndicator color={COLORS.Primary} />
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.xs }}>
            <Ionicons name="grid-outline" size={18} color={COLORS.Primary} />
            <Text style={sa.buttonGhostText}>Generate Excel</Text>
          </View>
        )}
      </TouchableOpacity>

      {!!error && (
        <View style={[sa.errorBox, { marginTop: SPACING.sm }]}>
          <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
          <Text style={sa.errorText}>{error}</Text>
        </View>
      )}

      <Modal
        visible={built !== null}
        transparent
        animationType="slide"
        onRequestClose={() => !actionBusy && setBuilt(null)}
      >
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <View style={sa.header}>
              <Text style={[sa.headerTitle, { flex: 1 }]} numberOfLines={1}>
                {built?.fileName || 'Report Excel'}
              </Text>
              <TouchableOpacity
                style={sa.iconBtn}
                onPress={() => setBuilt(null)}
                disabled={actionBusy}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
              </TouchableOpacity>
            </View>

            <View style={sa.scroll}>
              {actionBusy ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: SPACING.sm,
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <ActivityIndicator color={COLORS.Primary} />
                  <Text style={sa.choiceText}>Preparing Excel…</Text>
                </View>
              ) : (
                EXCEL_ACTIONS.map(({ action, icon, label }) => (
                  <TouchableOpacity
                    key={action}
                    style={sa.choice}
                    onPress={() => run(action)}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                  >
                    <Ionicons name={icon as any} size={20} color={COLORS.Primary} />
                    <Text style={sa.choiceText}>{label}</Text>
                  </TouchableOpacity>
                ))
              )}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
