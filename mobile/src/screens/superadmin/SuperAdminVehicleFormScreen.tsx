import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, TextInput, Alert,
  KeyboardAvoidingView, Platform, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, {
  VehicleDocKey, VehicleProfile, VehicleSaveInput,
} from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { pickDocumentPhoto, DocumentPhoto } from '../../utils/documentPhoto';
import { pickPdf, PickedPdf } from '../../utils/documentPdf';
import { VEHICLE_DOCS, VehicleDocImage, useAuthHeaders, dmy, openPrivatePdf } from './vehicleShared';

/**
 * NEW VEHICLE / EDIT VEHICLE — one form for both.
 *
 * Each document — RC book, PUC, fitness, tax — takes a PHOTO (camera or
 * gallery, converted to JPG), a PDF, or both; it needs at least one. On Edit
 * either can be replaced or removed (a document must keep one of the two).
 *
 * LARGE FILES. Files are uploaded one at a time before the vehicle is saved,
 * with progress shown; a PDF over 10 MB or a non-PDF is refused at once, on
 * the phone. The server checks everything again — the registration number's
 * format and uniqueness, real dates, and each file's real type and size.
 */

type DateField = 'puc_valid_until' | 'fitness_valid_until' | 'tax_valid_until';

/** What the form holds for one document: a new photo / PDF, or a removal. */
interface DocState {
  photo: DocumentPhoto | null;
  photoRemoved: boolean;
  pdf: PickedPdf | null;
  pdfRemoved: boolean;
}
const EMPTY: DocState = { photo: null, photoRemoved: false, pdf: null, pdfRemoved: false };

const normalise = (raw: string) => raw.toUpperCase().replace(/[\s\-.]/g, '');
const validRegistration = (reg: string) =>
  /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/.test(reg) || /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/.test(reg);

export default function SuperAdminVehicleFormScreen({ navigation, route }: any) {
  const vehicleId: string | undefined = route?.params?.vehicleId;
  const isEdit = !!vehicleId;
  const headers = useAuthHeaders();

  const [loading, setLoading] = useState(isEdit);
  const [existing, setExisting] = useState<VehicleProfile | null>(null);
  const [registration, setRegistration] = useState('');
  const [dates, setDates] = useState<Record<DateField, string | null>>({
    puc_valid_until: null, fitness_valid_until: null, tax_valid_until: null,
  });
  const [docs, setDocs] = useState<Record<VehicleDocKey, DocState>>({
    rc: EMPTY, puc: EMPTY, fitness: EMPTY, tax: EMPTY,
  });
  const [calendarFor, setCalendarFor] = useState<DateField | null>(null);
  const [busyDoc, setBusyDoc] = useState<VehicleDocKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!vehicleId) return;
    superAdminApi.getVehicle(vehicleId)
      .then((v) => {
        setExisting(v);
        setRegistration(v.registration_number);
        setDates({
          puc_valid_until: v.puc_valid_until,
          fitness_valid_until: v.fitness_valid_until,
          tax_valid_until: v.tax_valid_until,
        });
      })
      .catch((e: any) => setError(extractErrorMessage(e, 'Could not load this vehicle.')))
      .finally(() => setLoading(false));
  }, [vehicleId]);

  const setDoc = (key: VehicleDocKey, patch: Partial<DocState>) =>
    setDocs((all) => ({ ...all, [key]: { ...all[key], ...patch } }));

  /** What a document will hold after saving. */
  const hasPhoto = (key: VehicleDocKey) => !!docs[key].photo || (!!existing?.documents[key] && !docs[key].photoRemoved);
  const hasPdf = (key: VehicleDocKey) => !!docs[key].pdf || (!!existing?.pdfs[key] && !docs[key].pdfRemoved);

  const takePhoto = async (key: VehicleDocKey, source: 'camera' | 'library') => {
    if (busyDoc) return;
    setBusyDoc(key);
    try {
      const photo = await pickDocumentPhoto(source);
      if (photo) setDoc(key, { photo, photoRemoved: false });
    } catch (e: any) {
      Alert.alert('Photo', e?.message || 'Could not get the photo.');
    } finally {
      setBusyDoc(null);
    }
  };

  const attachPdf = async (key: VehicleDocKey) => {
    if (busyDoc) return;
    setBusyDoc(key);
    try {
      const pdf = await pickPdf();
      if (pdf) setDoc(key, { pdf, pdfRemoved: false });
    } catch (e: any) {
      Alert.alert('PDF', e?.message || 'Could not attach the PDF.');
    } finally {
      setBusyDoc(null);
    }
  };

  const removePhoto = (key: VehicleDocKey) => setDoc(key, { photo: null, photoRemoved: true });
  const removePdf = (key: VehicleDocKey) => setDoc(key, { pdf: null, pdfRemoved: true });

  const openExistingPdf = async (key: VehicleDocKey) => {
    const id = existing?.pdfs[key];
    if (!id) return;
    try {
      await openPrivatePdf(superAdminApi.vehicleDocumentUrl(id), `${registration || 'vehicle'}_${key.toUpperCase()}.pdf`);
    } catch (e: any) {
      Alert.alert('PDF', e?.message || 'Could not open the PDF.');
    }
  };

  const problem = (): string | null => {
    const reg = normalise(registration);
    if (!reg) return 'Enter the vehicle registration number.';
    if (!validRegistration(reg)) return 'Enter a valid vehicle registration number, e.g. MH12AB1234.';
    for (const doc of VEHICLE_DOCS) {
      if (doc.dateField && !dates[doc.dateField]) return `Choose the ${doc.dateLabel}.`;
    }
    for (const doc of VEHICLE_DOCS) {
      if (!hasPhoto(doc.key) && !hasPdf(doc.key)) return `${doc.label}: add a photo or a PDF.`;
    }
    return null;
  };

  const save = async () => {
    if (saving) return;
    const issue = problem();
    if (issue) { setError(issue); return; }
    setSaving(true);
    setError('');
    try {
      // Upload the new files first, one at a time.
      const queue: Array<{ key: VehicleDocKey; kind: 'photo' | 'pdf' }> = [];
      for (const doc of VEHICLE_DOCS) {
        if (docs[doc.key].photo) queue.push({ key: doc.key, kind: 'photo' });
        if (docs[doc.key].pdf) queue.push({ key: doc.key, kind: 'pdf' });
      }
      const uploadedIds: Record<string, string> = {};
      for (let i = 0; i < queue.length; i += 1) {
        const { key, kind } = queue[i];
        setProgress(`Uploading file ${i + 1} of ${queue.length}…`);
        const state = docs[key];
        uploadedIds[`${key}:${kind}`] = kind === 'photo'
          ? await superAdminApi.uploadVehicleFile(key, 'photo', state.photo!.base64)
          : await superAdminApi.uploadVehicleFile(key, 'pdf', state.pdf!.base64, state.pdf!.name);
      }
      setProgress('Saving…');

      const files: VehicleSaveInput['files'] = {};
      for (const doc of VEHICLE_DOCS) {
        const s = docs[doc.key];
        const entry: { photo_id?: string | null; pdf_id?: string | null } = {};
        if (s.photo) entry.photo_id = uploadedIds[`${doc.key}:photo`];
        else if (s.photoRemoved) entry.photo_id = null;
        if (s.pdf) entry.pdf_id = uploadedIds[`${doc.key}:pdf`];
        else if (s.pdfRemoved) entry.pdf_id = null;
        if (Object.keys(entry).length) files[doc.key] = entry;
      }
      const input: VehicleSaveInput = {
        registration_number: normalise(registration),
        puc_valid_until: dates.puc_valid_until!,
        fitness_valid_until: dates.fitness_valid_until!,
        tax_valid_until: dates.tax_valid_until!,
        files,
      };

      if (isEdit) {
        const saved = await superAdminApi.updateVehicle(vehicleId!, input);
        Alert.alert('Saved', `Vehicle ${saved.registration_number} was updated.`);
        navigation.goBack();
      } else {
        const saved = await superAdminApi.createVehicle(input);
        Alert.alert('Saved', `Vehicle ${saved.registration_number} was registered.`);
        navigation.replace('SuperAdminVehicleProfile', { vehicleId: saved.id });
      }
    } catch (e: any) {
      const timeout = e?.code === 'ECONNABORTED';
      setError(timeout
        ? 'The upload took too long. Check the connection and try again — large PDFs take longer on a slow network.'
        : extractErrorMessage(e, 'Could not save the vehicle.'));
    } finally {
      setSaving(false);
      setProgress('');
    }
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>{isEdit ? 'Edit Vehicle' : 'New Vehicle'}</Text>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
            <Text style={sa.label}>VEHICLE REGISTRATION NUMBER <Text style={sa.required}>*</Text></Text>
            <TextInput
              style={sa.input}
              value={registration}
              onChangeText={(t) => setRegistration(t.toUpperCase())}
              placeholder="e.g. MH12AB1234"
              placeholderTextColor={COLORS.TextSecondary}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={16}
            />
            {/* Riders are assigned to a vehicle on each rider's own profile;
                several riders can share this vehicle. */}

            {VEHICLE_DOCS.map((doc) => {
              const state = docs[doc.key];
              const busy = busyDoc === doc.key;
              const existingPhoto = state.photoRemoved ? null : existing?.documents[doc.key] ?? null;
              const existingPdf = state.pdfRemoved ? null : existing?.pdfs[doc.key] ?? null;
              const showPhoto = !!state.photo || !!existingPhoto;
              const showPdf = !!state.pdf || !!existingPdf;
              return (
                <View key={doc.key} style={[sa.card, { marginTop: SPACING.md }]}>
                  <Text style={sa.cardTitle}>{doc.label} <Text style={sa.required}>*</Text></Text>
                  <Text style={sa.cardMeta}>Add a photo, a PDF, or both.</Text>

                  {doc.dateField ? (
                    <>
                      <Text style={[sa.label, { marginTop: SPACING.sm }]}>
                        {doc.dateLabel?.toUpperCase()} <Text style={sa.required}>*</Text>
                      </Text>
                      <TouchableOpacity
                        style={[sa.input, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}
                        onPress={() => setCalendarFor(doc.dateField!)}
                        accessibilityRole="button"
                        accessibilityLabel={doc.dateLabel}
                      >
                        <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
                        <Text style={{ flex: 1, color: dates[doc.dateField] ? COLORS.TextPrimary : COLORS.TextSecondary }}>
                          {dates[doc.dateField] ? dmy(dates[doc.dateField]) : 'Choose date'}
                        </Text>
                      </TouchableOpacity>
                    </>
                  ) : null}

                  {/* ---- Photo (JPG) ---- */}
                  <Text style={[sa.label, { marginTop: SPACING.sm }]}>PHOTO (JPG)</Text>
                  {showPhoto ? (
                    <VehicleDocImage localUri={state.photo?.uri} documentId={existingPhoto} headers={headers} height={150} />
                  ) : (
                    <Text style={sa.cardMeta}>{state.photoRemoved ? 'Photo will be removed when you save.' : 'No photo.'}</Text>
                  )}
                  <View style={styles.row}>
                    <SmallBtn icon="camera-outline" label={showPhoto ? 'Retake' : 'Take Photo'} disabled={busy}
                      onPress={() => void takePhoto(doc.key, 'camera')} />
                    <SmallBtn icon="images-outline" label="Choose Image" disabled={busy}
                      onPress={() => void takePhoto(doc.key, 'library')} />
                    {showPhoto ? (
                      <SmallBtn icon="trash-outline" label="Remove" danger disabled={busy}
                        onPress={() => removePhoto(doc.key)} />
                    ) : null}
                  </View>

                  {/* ---- PDF ---- */}
                  <Text style={[sa.label, { marginTop: SPACING.md }]}>PDF</Text>
                  {state.pdf ? (
                    <View style={styles.pdfRow}>
                      <Ionicons name="document-attach-outline" size={20} color={COLORS.Primary} />
                      <Text style={styles.pdfName} numberOfLines={1}>
                        {state.pdf.name} · {(state.pdf.size / 1024 / 1024).toFixed(1)} MB
                      </Text>
                    </View>
                  ) : existingPdf ? (
                    <TouchableOpacity style={styles.pdfRow} onPress={() => void openExistingPdf(doc.key)}
                      accessibilityRole="button" accessibilityLabel={`Open the ${doc.label} PDF`}>
                      <Ionicons name="document-text-outline" size={20} color={COLORS.Primary} />
                      <Text style={[styles.pdfName, { color: COLORS.Primary }]}>Saved PDF — tap to open</Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={sa.cardMeta}>{state.pdfRemoved ? 'PDF will be removed when you save.' : 'No PDF.'}</Text>
                  )}
                  <View style={styles.row}>
                    <SmallBtn icon="attach-outline" label={showPdf ? 'Replace PDF' : 'Attach PDF'} disabled={busy}
                      onPress={() => void attachPdf(doc.key)} />
                    {showPdf ? (
                      <SmallBtn icon="trash-outline" label="Remove" danger disabled={busy}
                        onPress={() => removePdf(doc.key)} />
                    ) : null}
                  </View>
                  {busy ? <ActivityIndicator color={COLORS.Primary} style={{ marginTop: 6 }} /> : null}
                </View>
              );
            })}

            {!!error && (
              <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
                <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
                <Text style={sa.errorText}>{error}</Text>
              </View>
            )}

            <TouchableOpacity
              style={[sa.button, { marginTop: SPACING.md }, saving && sa.buttonDisabled]}
              onPress={() => void save()}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel="Save"
            >
              {saving ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator color={COLORS.Surface} />
                  <Text style={sa.buttonText}>{progress || 'Saving…'}</Text>
                </View>
              ) : <Text style={sa.buttonText}>Save</Text>}
            </TouchableOpacity>
            <View style={{ height: SPACING.xl }} />
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      {/* Validity dates are in the future as often as not, so no upper limit. */}
      <SorterCalendar
        visible={calendarFor !== null}
        value={calendarFor ? dates[calendarFor] : null}
        title={VEHICLE_DOCS.find((d) => d.dateField === calendarFor)?.dateLabel || 'Date'}
        onSelect={(key) => {
          if (calendarFor) setDates((d) => ({ ...d, [calendarFor]: key }));
          setCalendarFor(null);
        }}
        onClose={() => setCalendarFor(null)}
      />
    </SafeAreaView>
  );
}

function SmallBtn({
  icon, label, onPress, disabled, danger,
}: { icon: any; label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) {
  const tone = danger ? COLORS.Error : COLORS.Primary;
  return (
    <TouchableOpacity
      style={[styles.btn, { borderColor: tone }, disabled && sa.buttonDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={16} color={tone} />
      <Text style={[styles.btnText, { color: tone }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginTop: SPACING.sm },
  btn: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Surface,
  },
  btnText: { fontWeight: '700' },
  pdfRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: '#F3F5F4',
  },
  pdfName: { flex: 1, color: COLORS.TextPrimary, fontWeight: '600' },
});
