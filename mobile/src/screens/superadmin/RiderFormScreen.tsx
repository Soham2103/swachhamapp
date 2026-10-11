import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, TextInput, Alert,
  KeyboardAvoidingView, Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY } from '../../constants/theme';
import { sa } from './styles';
import managerApi from '../../services/managerApi';
import superAdminApi from '../../services/superAdminApi';
import riderRegistrationApi from '../../services/riderRegistrationApi';
import { extractErrorMessage } from '../../services/api';
import { DocumentPhoto } from '../../utils/documentPhoto';
import { useAuthStore } from '../../store/authStore';
import {
  RiderLicenseFields, normaliseLicense, validLicense, useRiderPhotoHeaders,
} from './riderLicenseShared';

/**
 * THE RIDER REGISTRATION FORM — one screen, for the Super Admin and the
 * Manager alike, so the fields and the checks cannot differ between them.
 *
 *   mode 'new'          register a rider: raises the request (both roles)
 *   mode 'editRequest'  edit a PENDING request — every field (a Manager: their own)
 *   mode 'editRider'    edit an APPROVED rider — every field (Super Admin only)
 *
 * Fields: name, email (the login username), mobile, license number, vehicle
 * (registered vehicle numbers; several riders may share one) and a photo of
 * the license (camera or gallery, converted to JPG). The server checks all of
 * it again and decides what each role may do.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function RiderFormScreen({ navigation, route }: any) {
  const mode: 'new' | 'editRequest' | 'editRider' = route?.params?.mode || 'new';
  const request = route?.params?.request || null; // editRequest: the request row
  const userId: string | undefined = route?.params?.userId; // editRider
  const role = useAuthStore((s: any) => s.user?.role) as string | undefined;
  const isSuperAdmin = role === 'SUPER_ADMIN' || route?.params?.asSuperAdmin === true;
  const headers = useRiderPhotoHeaders();

  const [loading, setLoading] = useState(mode === 'editRider');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [license, setLicense] = useState('');
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [vehicleLabel, setVehicleLabel] = useState<string | null>(null);
  const [existingPhotoId, setExistingPhotoId] = useState<string | null>(null);
  const [photo, setPhoto] = useState<DocumentPhoto | null>(null);
  const [original, setOriginal] = useState<{ name: string; email: string; mobile: string } | null>(null);
  /** The photo already uploaded, so a retry after an error does not upload it twice. */
  const [uploaded, setUploaded] = useState<{ uri: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /* ---- Fill in the form when editing ---- */
  useEffect(() => {
    if (mode === 'editRequest' && request) {
      const p = request.payload || {};
      setName(p.name || '');
      setEmail(p.email || '');
      setMobile(p.mobile_number || '');
      setLicense(p.license_number || '');
      setVehicleId(p.vehicle_id ? String(p.vehicle_id) : null);
      setVehicleLabel(p.vehicle_registration || null);
      setExistingPhotoId(p.license_document_id ? String(p.license_document_id) : null);
    }
    if (mode === 'editRider' && userId) {
      riderRegistrationApi.getRider(userId)
        .then((r) => {
          setName(r.name || '');
          setEmail(r.email || '');
          setMobile(r.mobile_number || '');
          setOriginal({ name: r.name || '', email: r.email || '', mobile: r.mobile_number || '' });
          setLicense(r.license_number || '');
          setVehicleId(r.vehicle?.id ?? null);
          setVehicleLabel(r.vehicle?.registration_number ?? null);
          setExistingPhotoId(r.license_document_id);
        })
        .catch((e: any) => setError(extractErrorMessage(e, 'Could not load this rider.')))
        .finally(() => setLoading(false));
    }
  }, [mode, request, userId]);

  const problem = (): string | null => {
    if (!name.trim()) return 'Enter the rider\'s name.';
    if (!EMAIL.test(email.trim())) return 'Enter a valid email address.';
    if (!/^[6-9]\d{9}$/.test(mobile.trim())) return 'Enter a valid 10-digit mobile number.';
    if (!validLicense(license)) return 'Enter a valid driving license number, e.g. MH12 20110012345.';
    if (!photo && !existingPhotoId) return 'Add a photo of the license.';
    return null;
  };

  /** Uploads the newly picked photo (once); returns the photo id to save. */
  const photoId = async (): Promise<string | null> => {
    if (!photo) return existingPhotoId;
    if (uploaded && uploaded.uri === photo.uri) return uploaded.id;
    const id = await riderRegistrationApi.uploadPhoto(photo.base64);
    setUploaded({ uri: photo.uri, id });
    return id;
  };

  const submit = async () => {
    if (busy) return;
    const issue = problem();
    if (issue) { setError(issue); return; }
    setBusy(true);
    setError('');
    try {
      const fields = {
        name: name.trim(),
        email: email.trim(),
        mobile_number: mobile.trim(),
        license_number: normaliseLicense(license),
        vehicle_id: vehicleId,
        license_document_id: await photoId(),
      };

      if (mode === 'new') {
        await managerApi.submitRider(fields);
        Alert.alert(
          'Request submitted',
          isSuperAdmin
            ? 'The rider request is now in Rider Requests. Approve it there and set the password to create the account.'
            : 'The rider request has been sent to a Super Admin for approval. The account is created once it is approved.',
          [{ text: 'OK', onPress: () => navigation.goBack() }]
        );
      } else if (mode === 'editRequest') {
        await riderRegistrationApi.updateRequest(String(request.id), fields);
        Alert.alert('Saved', 'The rider request was updated.', [{ text: 'OK', onPress: () => navigation.goBack() }]);
      } else if (userId) {
        // The account (name / email / mobile), then the license details.
        if (original && (original.name !== fields.name || original.email.toLowerCase() !== fields.email.toLowerCase()
          || original.mobile !== fields.mobile_number)) {
          await superAdminApi.updateAccount(userId, {
            name: fields.name, email: fields.email, mobile_number: fields.mobile_number,
          });
          setOriginal({ name: fields.name, email: fields.email, mobile: fields.mobile_number });
        }
        await riderRegistrationApi.saveRider(userId, {
          license_number: fields.license_number,
          vehicle_id: fields.vehicle_id,
          license_document_id: fields.license_document_id,
        });
        Alert.alert('Saved', 'The rider was updated.', [{ text: 'OK', onPress: () => navigation.goBack() }]);
      }
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not save the rider.'));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'new' ? 'New Rider' : mode === 'editRequest' ? 'Edit Rider Request' : 'Edit Rider';

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>{title}</Text>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
            <View style={sa.card}>
              <Text
                style={{
                  fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.lg,
                  fontWeight: '800', color: COLORS.PrimaryDark,
                }}
              >
                Rider Details
              </Text>

              <Text style={sa.label}>NAME <Text style={sa.required}>*</Text></Text>
              <TextInput
                style={sa.input}
                value={name}
                onChangeText={setName}
                placeholder="Full name"
                placeholderTextColor={COLORS.TextSecondary}
              />

              <Text style={sa.label}>EMAIL ID <Text style={sa.required}>*</Text></Text>
              <TextInput
                style={sa.input}
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Becomes the login username"
                placeholderTextColor={COLORS.TextSecondary}
              />

              <Text style={sa.label}>MOBILE NUMBER <Text style={sa.required}>*</Text></Text>
              <TextInput
                style={sa.input}
                value={mobile}
                onChangeText={(t) => setMobile(t.replace(/\D/g, ''))}
                keyboardType="phone-pad"
                maxLength={10}
                placeholder="10-digit Indian mobile"
                placeholderTextColor={COLORS.TextSecondary}
              />

              <RiderLicenseFields
                license={license}
                onLicense={setLicense}
                vehicleId={vehicleId}
                vehicleLabel={vehicleLabel}
                onVehicle={(id, label) => { setVehicleId(id); setVehicleLabel(label); }}
                photo={photo}
                onPhoto={setPhoto}
                existingPhotoId={existingPhotoId}
                headers={headers}
              />
            </View>

            {!!error && (
              <View style={[sa.errorBox, { marginTop: SPACING.sm }]}>
                <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
                <Text style={sa.errorText}>{error}</Text>
              </View>
            )}

            <TouchableOpacity
              style={[sa.button, { marginTop: SPACING.sm }, busy && sa.buttonDisabled]}
              onPress={() => void submit()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={mode === 'new' ? 'Submit request' : 'Save'}
            >
              {busy ? (
                <ActivityIndicator color={COLORS.Surface} />
              ) : (
                <Text style={sa.buttonText}>{mode === 'new' ? 'Submit Request' : 'Save'}</Text>
              )}
            </TouchableOpacity>

            {mode === 'new' ? (
              <Text style={[sa.cardMeta, { marginTop: SPACING.sm, textAlign: 'center' }]}>
                A Super Admin reviews this. The account and its password are created only after approval.
              </Text>
            ) : null}
            <View style={{ height: SPACING.xl }} />
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}
