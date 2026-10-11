import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Image, Modal, ScrollView, ActivityIndicator, Alert, StyleSheet,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import riderRegistrationApi, { VehicleOption } from '../../services/riderRegistrationApi';
import { pickDocumentPhoto, DocumentPhoto } from '../../utils/documentPhoto';

/**
 * THE RIDER'S LICENSE FIELDS — License Number, Vehicle Assignment and License
 * Photo — shared by the New Rider form and the rider profile's Edit, so the
 * two cannot ask differently or validate differently.
 */

/** 'mh12 2011-0012345' -> 'MH1220110012345'. */
export const normaliseLicense = (raw: string) => raw.toUpperCase().replace(/[\s\-./]/g, '');

/** Indian driving licence: state (2 letters), RTO (2 digits), year (4), serial (7). */
export const validLicense = (raw: string) =>
  /^[A-Z]{2}[0-9]{2}(19|20)[0-9]{2}[0-9]{7}$/.test(normaliseLicense(raw));

/** The signed-in user's token, for the private license photos (both roles). */
export function useRiderPhotoHeaders(): Record<string, string> | null {
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let alive = true;
    riderRegistrationApi.authHeader().then((h) => { if (alive) setHeaders(h); }).catch(() => setHeaders({}));
    return () => { alive = false; };
  }, []);
  return headers;
}

/** A license photo's private URL. */
export const licensePhotoUrl = (id: string) => riderRegistrationApi.photoUrl(id);

/** A private image (license photo): loaded with the signed-in user's token. */
export function AuthImage({
  url, localUri, headers, height = 180,
}: { url?: string | null; localUri?: string | null; headers: Record<string, string> | null; height?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [url, localUri]);
  const box = [styles.image, { height }];
  if (localUri) return <Image source={{ uri: localUri }} style={box} resizeMode="contain" />;
  if (!url) {
    return (
      <View style={[box, styles.placeholder]}>
        <Ionicons name="card-outline" size={28} color={COLORS.TextSecondary} />
        <Text style={styles.placeholderText}>No license photo</Text>
      </View>
    );
  }
  if (!headers) {
    return <View style={[box, styles.placeholder]}><ActivityIndicator color={COLORS.Primary} /></View>;
  }
  if (failed) {
    return (
      <View style={[box, styles.placeholder]}>
        <Ionicons name="alert-circle-outline" size={28} color={COLORS.Error} />
        <Text style={styles.placeholderText}>Could not load the photo</Text>
      </View>
    );
  }
  return (
    <Image source={{ uri: url, headers }} style={box} resizeMode="contain" onError={() => setFailed(true)} />
  );
}

/**
 * The three fields. Controlled: the parent holds the values and saves them.
 * `existingPhotoId` shows the current photo until a new one is picked.
 */
export function RiderLicenseFields({
  license, onLicense,
  vehicleId, vehicleLabel, onVehicle,
  photo, onPhoto, existingPhotoId, headers, photoRequired = true,
}: {
  license: string;
  onLicense: (value: string) => void;
  vehicleId: string | null;
  vehicleLabel: string | null;
  onVehicle: (id: string | null, label: string | null) => void;
  photo: DocumentPhoto | null;
  onPhoto: (photo: DocumentPhoto) => void;
  existingPhotoId?: string | null;
  headers: Record<string, string> | null;
  photoRequired?: boolean;
}) {
  const [vehicles, setVehicles] = useState<VehicleOption[]>([]);
  const [loadingVehicles, setLoadingVehicles] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const openPicker = async () => {
    setChoosing(true);
    if (vehicles.length > 0) return;
    setLoadingVehicles(true);
    try {
      setVehicles(await riderRegistrationApi.vehicles());
    } catch {
      setVehicles([]);
    } finally {
      setLoadingVehicles(false);
    }
  };

  const shown = useMemo(() => {
    const q = normaliseLicense(search);
    return q ? vehicles.filter((v) => v.registration_number.includes(q)) : vehicles;
  }, [vehicles, search]);

  const take = async (source: 'camera' | 'library') => {
    if (busy) return;
    setBusy(true);
    try {
      const picked = await pickDocumentPhoto(source);
      if (picked) onPhoto(picked);
    } catch (e: any) {
      Alert.alert('Photo', e?.message || 'Could not get the photo.');
    } finally {
      setBusy(false);
    }
  };

  const licenseProblem = license.trim() !== '' && !validLicense(license);

  return (
    <>
      <Text style={sa.label}>LICENSE NUMBER <Text style={sa.required}>*</Text></Text>
      <TextInput
        style={[sa.input, licenseProblem && sa.inputMissing]}
        value={license}
        onChangeText={(t) => onLicense(t.toUpperCase())}
        placeholder="e.g. MH12 20110012345"
        placeholderTextColor={COLORS.TextSecondary}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={20}
      />
      {licenseProblem ? (
        <Text style={[sa.cardMeta, { color: COLORS.Warning }]}>
          Driving license format: 2 letters, 2-digit RTO code, 4-digit year, 7-digit number.
        </Text>
      ) : null}

      <Text style={sa.label}>VEHICLE ASSIGNMENT</Text>
      <TouchableOpacity
        style={[sa.input, { flexDirection: 'row', alignItems: 'center' }]}
        onPress={() => void openPicker()}
        accessibilityRole="button"
        accessibilityLabel="Choose the vehicle"
      >
        <Ionicons name="car-outline" size={18} color={COLORS.Primary} style={{ marginRight: 8 }} />
        <Text style={[sa.flex, { color: vehicleId ? COLORS.TextPrimary : COLORS.TextSecondary }]} numberOfLines={1}>
          {vehicleId ? vehicleLabel || 'Vehicle' : 'Not assigned'}
        </Text>
        <Ionicons name="chevron-down" size={18} color={COLORS.TextSecondary} />
      </TouchableOpacity>
      <Text style={sa.cardMeta}>Several riders can share the same vehicle.</Text>

      <Text style={sa.label}>
        LICENSE PHOTO {photoRequired ? <Text style={sa.required}>*</Text> : null}
      </Text>
      <AuthImage
        localUri={photo?.uri}
        url={existingPhotoId ? riderRegistrationApi.photoUrl(existingPhotoId) : null}
        headers={headers}
        height={170}
      />
      {photo && existingPhotoId ? (
        <Text style={[sa.cardMeta, { color: COLORS.Primary }]}>New photo — replaces the current one when you save.</Text>
      ) : null}
      <View style={styles.photoRow}>
        <TouchableOpacity
          style={[styles.photoBtn, busy && sa.buttonDisabled]}
          onPress={() => void take('camera')}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Take a photo of the license"
        >
          <Ionicons name="camera-outline" size={18} color={COLORS.Primary} />
          <Text style={styles.photoBtnText}>Take Photo</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.photoBtn, busy && sa.buttonDisabled]}
          onPress={() => void take('library')}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Choose an image of the license"
        >
          <Ionicons name="images-outline" size={18} color={COLORS.Primary} />
          <Text style={styles.photoBtnText}>Choose Image</Text>
        </TouchableOpacity>
      </View>
      {busy ? <ActivityIndicator color={COLORS.Primary} style={{ marginTop: 6 }} /> : null}

      {/* ---- The vehicle dropdown: registered vehicles ---- */}
      <Modal visible={choosing} transparent animationType="slide" onRequestClose={() => setChoosing(false)}>
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <View style={sa.header}>
              <Text style={[sa.headerTitle, { flex: 1 }]}>Vehicle Assignment</Text>
              <TouchableOpacity style={sa.iconBtn} onPress={() => setChoosing(false)} accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
              </TouchableOpacity>
            </View>
            <View style={{ paddingHorizontal: SPACING.md, paddingBottom: SPACING.lg }}>
              <TextInput
                style={sa.input}
                value={search}
                onChangeText={setSearch}
                placeholder="Search registration number"
                placeholderTextColor={COLORS.TextSecondary}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              {loadingVehicles ? (
                <ActivityIndicator style={{ marginVertical: SPACING.md }} color={COLORS.Primary} />
              ) : (
                <ScrollView style={{ maxHeight: 360, marginTop: SPACING.sm }} keyboardShouldPersistTaps="handled">
                  <TouchableOpacity
                    style={[sa.choice, !vehicleId && sa.choiceActive]}
                    onPress={() => { onVehicle(null, null); setChoosing(false); }}
                  >
                    <Text style={sa.choiceText}>Not assigned</Text>
                  </TouchableOpacity>
                  {shown.length === 0 ? (
                    <Text style={[sa.cardMeta, { marginTop: SPACING.sm }]}>
                      {vehicles.length === 0
                        ? 'No vehicles registered yet. Add them in Vehicle Information.'
                        : 'No vehicle matches that.'}
                    </Text>
                  ) : shown.map((v) => (
                    <TouchableOpacity
                      key={v.id}
                      style={[sa.choice, v.id === vehicleId && sa.choiceActive]}
                      onPress={() => { onVehicle(v.id, v.registration_number); setChoosing(false); setSearch(''); }}
                    >
                      <Text style={sa.choiceText}>
                        {v.registration_number}
                        {v.riders > 0 ? ` · ${v.riders} rider${v.riders === 1 ? '' : 's'}` : ''}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              )}
            </View>
          </View>
        </View>
      </Modal>
    </>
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
  photoRow: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.sm },
  photoBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    borderWidth: 1,
    borderColor: COLORS.Primary,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Surface,
  },
  photoBtnText: { color: COLORS.Primary, fontWeight: '700' },
});
