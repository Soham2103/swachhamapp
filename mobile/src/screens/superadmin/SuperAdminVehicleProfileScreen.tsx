import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, Modal, Image, RefreshControl, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { VehicleProfile } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import {
  VEHICLE_DOCS, VehicleDocImage, ValidityBadge, useAuthHeaders, dmy, EditBar, openPrivatePdf,
} from './vehicleShared';

/**
 * VEHICLE PROFILE — the registration number, the assigned rider, and each
 * document: its validity date (with Valid / Expires in N days / Expired)
 * and its image. Tap an image to see it full screen. Edit opens the form.
 */
export default function SuperAdminVehicleProfileScreen({ navigation, route }: any) {
  const vehicleId: string = route?.params?.vehicleId;
  const headers = useAuthHeaders();
  const [vehicle, setVehicle] = useState<VehicleProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      setVehicle(await superAdminApi.getVehicle(vehicleId));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load this vehicle.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [vehicleId]);

  // Reloaded whenever the screen is shown, so an edit shows straight away.
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  return (
    <SafeAreaView style={sa.container} edges={['top', 'bottom']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Vehicle Profile</Text>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
      ) : !vehicle ? (
        <View style={sa.scroll}>
          <View style={sa.errorBox}>
            <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
            <Text style={sa.errorText}>{error || 'Vehicle not found.'}</Text>
          </View>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={sa.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />}
        >
          <View style={[sa.card, { backgroundColor: COLORS.Accent }]}>
            <Text style={sa.cardMeta}>VEHICLE REGISTRATION NUMBER</Text>
            <Text style={{ fontSize: 24, fontWeight: '800', color: COLORS.TextPrimary, letterSpacing: 1 }}>
              {vehicle.registration_number}
            </Text>
            {/* Every rider assigned to this vehicle — assignment is made on
                each rider's profile and is not exclusive. */}
            <Text style={[sa.cardMeta, { marginTop: 4 }]}>
              {vehicle.riders.length === 0
                ? 'No rider assigned'
                : `Assigned rider${vehicle.riders.length === 1 ? '' : 's'}:`}
            </Text>
            {vehicle.riders.map((r) => (
              <TouchableOpacity
                key={r.id}
                onPress={() => navigation.navigate('SuperAdminRiderProfile', { userId: r.id })}
                accessibilityRole="button"
                accessibilityLabel={`Open the rider profile of ${r.name || 'rider'}`}
              >
                <Text style={[sa.cardMeta, { color: COLORS.PrimaryDark, fontWeight: '700' }]}>
                  • {r.name || 'Rider'} · {r.mobile_number || ''}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {VEHICLE_DOCS.map((doc) => {
            const date = doc.dateField ? vehicle[doc.dateField] : null;
            const id = vehicle.documents[doc.key];
            const pdfId = vehicle.pdfs?.[doc.key] ?? null;
            return (
              <View key={doc.key} style={[sa.card, { marginTop: SPACING.sm }]}>
                <Text style={sa.cardTitle}>{doc.label}</Text>
                {date ? (
                  <>
                    <Text style={[sa.cardMeta, { marginTop: 2 }]}>Valid till {dmy(date)}</Text>
                    <ValidityBadge date={date} />
                  </>
                ) : null}
                {id ? (
                  <TouchableOpacity
                    style={{ marginTop: SPACING.sm }}
                    onPress={() => setViewing(id)}
                    accessibilityRole="button"
                    accessibilityLabel={`View the ${doc.label} photo`}
                  >
                    <VehicleDocImage documentId={id} headers={headers} height={200} />
                  </TouchableOpacity>
                ) : null}
                {pdfId ? (
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, marginTop: SPACING.sm,
                      paddingHorizontal: SPACING.sm, borderWidth: 1, borderColor: COLORS.Primary, borderRadius: 10,
                    }}
                    onPress={() => {
                      openPrivatePdf(superAdminApi.vehicleDocumentUrl(pdfId), `${vehicle.registration_number}_${doc.key.toUpperCase()}.pdf`)
                        .catch((e: any) => Alert.alert('PDF', e?.message || 'Could not open the PDF.'));
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Open the ${doc.label} PDF`}
                  >
                    <Ionicons name="document-text-outline" size={22} color={COLORS.Primary} />
                    <Text style={{ flex: 1, color: COLORS.Primary, fontWeight: '700' }}>Open PDF</Text>
                    <Ionicons name="open-outline" size={18} color={COLORS.Primary} />
                  </TouchableOpacity>
                ) : null}
                {!id && !pdfId ? (
                  <Text style={[sa.cardMeta, { marginTop: SPACING.sm }]}>No file attached.</Text>
                ) : null}
              </View>
            );
          })}

          <View style={{ height: SPACING.lg }} />
        </ScrollView>
      )}

      {/* EDIT — always in the same place: a full-width bar fixed at the
          bottom, visible however far the profile is scrolled. Opens THIS
          vehicle's edit form. */}
      {vehicle ? (
        <EditBar
          label="Edit Vehicle"
          onPress={() => navigation.navigate('SuperAdminVehicleForm', { vehicleId: vehicle.id })}
        />
      ) : null}

      {/* Full-screen view of one document image. */}
      <Modal visible={viewing !== null} transparent animationType="fade" onRequestClose={() => setViewing(null)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center' }}>
          {viewing && headers ? (
            <Image
              source={{ uri: superAdminApi.vehicleDocumentUrl(viewing), headers }}
              style={{ width: '100%', height: '85%' }}
              resizeMode="contain"
            />
          ) : null}
          <TouchableOpacity
            style={{ position: 'absolute', top: 40, right: 20, padding: 8 }}
            onPress={() => setViewing(null)}
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={30} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
