import React, { useEffect, useState } from 'react';
import { View, Text, Image, ActivityIndicator, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import { COLORS, BORDER_RADIUS, SPACING } from '../../constants/theme';
import superAdminApi, { VehicleDocKey } from '../../services/superAdminApi';
import { todayIST } from '../../utils/istDates';
import { runPdfFileAction } from './SuperAdminBusinessAccountScreen';

/**
 * THE EDIT BAR — a full-width primary button fixed at the bottom of a
 * profile, so Edit is always in the same place, always visible and easy to
 * reach with a thumb. Used by the vehicle profile and the rider profile.
 */
export function EditBar({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <View style={styles.editBar}>
      <TouchableOpacity
        style={styles.editBtn}
        onPress={onPress}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <Ionicons name="create-outline" size={20} color={COLORS.Surface} />
        <Text style={styles.editBtnText}>{label}</Text>
      </TouchableOpacity>
    </View>
  );
}

/**
 * Opens a PRIVATE PDF (a vehicle document) in the phone's own PDF viewer:
 * downloaded with the signed-in user's token, then handed to the same
 * "open" action every other PDF in the app uses.
 */
export async function openPrivatePdf(url: string, fileName: string): Promise<void> {
  const headers = await superAdminApi.authHeader();
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, '_');
  const target = `${FileSystem.cacheDirectory}${safe}`;
  const result = await FileSystem.downloadAsync(url, target, { headers });
  if (result.status !== 200) throw new Error('The PDF could not be opened.');
  await runPdfFileAction('open', { uri: result.uri, fileName: safe }, {
    printTempName: 'vehicle-document.pdf',
    saveName: safe,
    shareTitle: fileName,
    savedMessage: 'The PDF was saved to the folder you chose.',
  });
}

/** The four documents, in the order they are asked for and shown. */
export const VEHICLE_DOCS: Array<{
  key: VehicleDocKey;
  label: string;
  /** The validity date field, for the three documents that expire. */
  dateField?: 'puc_valid_until' | 'fitness_valid_until' | 'tax_valid_until';
  dateLabel?: string;
}> = [
  { key: 'rc', label: 'RC Book' },
  { key: 'puc', label: 'PUC Certificate', dateField: 'puc_valid_until', dateLabel: 'PUC Validity Date' },
  {
    key: 'fitness', label: 'Vehicle Fitness Certificate',
    dateField: 'fitness_valid_until', dateLabel: 'Vehicle Fitness Validity Date',
  },
  { key: 'tax', label: 'Vehicle Tax Receipt', dateField: 'tax_valid_until', dateLabel: 'Vehicle Tax Validity Date' },
];

/** '2026-10-21' -> '21-10-2026'. */
export const dmy = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

/** Days from today (India) to a YYYY-MM-DD date; negative once it has passed. */
export function daysUntil(iso: string): number {
  const today = todayIST();
  return Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

/** The validity line under a document: valid, expiring soon, or expired. */
export function ValidityBadge({ date }: { date: string }) {
  const left = daysUntil(date);
  const tone = left < 0 ? COLORS.Error : left <= 10 ? COLORS.Warning : COLORS.Success;
  const text = left < 0
    ? `Expired ${-left} day${left === -1 ? '' : 's'} ago`
    : left === 0 ? 'Expires today'
      : left <= 10 ? `Expires in ${left} day${left === 1 ? '' : 's'}`
        : 'Valid';
  return (
    <View style={[styles.badge, { borderColor: tone }]}>
      <Text style={[styles.badgeText, { color: tone }]}>{text}</Text>
    </View>
  );
}

/** The Super Admin's bearer token, for the private document images. */
export function useAuthHeaders(): Record<string, string> | null {
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let alive = true;
    superAdminApi.authHeader().then((h) => { if (alive) setHeaders(h); }).catch(() => setHeaders({}));
    return () => { alive = false; };
  }, []);
  return headers;
}

/**
 * A PRIVATE DOCUMENT IMAGE: loaded from the Super Admin API with the bearer
 * token, so it never has a public URL. `localUri` shows a just-picked photo
 * that has not been uploaded yet.
 */
export function VehicleDocImage({
  documentId, localUri, headers, height = 180,
}: {
  documentId?: string | null;
  localUri?: string | null;
  headers: Record<string, string> | null;
  height?: number;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [documentId, localUri]);

  if (localUri) {
    return <Image source={{ uri: localUri }} style={[styles.image, { height }]} resizeMode="contain" />;
  }
  if (!documentId) {
    return (
      <View style={[styles.image, styles.placeholder, { height }]}>
        <Ionicons name="image-outline" size={28} color={COLORS.TextSecondary} />
        <Text style={styles.placeholderText}>No image</Text>
      </View>
    );
  }
  if (!headers) {
    return (
      <View style={[styles.image, styles.placeholder, { height }]}>
        <ActivityIndicator color={COLORS.Primary} />
      </View>
    );
  }
  if (failed) {
    return (
      <View style={[styles.image, styles.placeholder, { height }]}>
        <Ionicons name="alert-circle-outline" size={28} color={COLORS.Error} />
        <Text style={styles.placeholderText}>Could not load the image</Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri: superAdminApi.vehicleDocumentUrl(documentId), headers }}
      style={[styles.image, { height }]}
      resizeMode="contain"
      onError={() => setFailed(true)}
    />
  );
}

const styles = StyleSheet.create({
  image: {
    width: '100%',
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: '#F3F5F4',
    borderWidth: 1,
    borderColor: COLORS.Border,
  },
  placeholder: { alignItems: 'center', justifyContent: 'center', gap: 6 },
  placeholderText: { color: COLORS.TextSecondary, fontSize: 12 },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 4,
  },
  badgeText: { fontSize: 11, fontWeight: '700' },
  editBar: {
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  editBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 52,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Primary,
  },
  editBtnText: { color: COLORS.Surface, fontSize: 16, fontWeight: '800', letterSpacing: 0.3 },
});
