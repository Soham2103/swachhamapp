import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, Modal, Image, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import riderRegistrationApi, { RiderProfileData } from '../../services/riderRegistrationApi';
import { extractErrorMessage } from '../../services/api';
import { AuthImage, useRiderPhotoHeaders } from './riderLicenseShared';
import { EditBar } from './vehicleShared';

/**
 * RIDER PROFILE — one screen for the Super Admin and the Manager.
 *
 * Name, email and mobile; License Number; Assigned Vehicle; License Photo
 * (tap to enlarge). A Super Admin gets Edit, which opens the full rider form;
 * a Manager sees the riders their own requests created, read-only. The
 * server enforces both (see riderRegistration.routes).
 */
export default function SuperAdminRiderProfileScreen({ navigation, route }: any) {
  const userId: string = route?.params?.userId;
  const headers = useRiderPhotoHeaders();
  const [rider, setRider] = useState<RiderProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setRider(await riderRegistrationApi.getRider(userId));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load this rider.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  // Reloaded whenever the screen is shown, so an edit shows straight away.
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const Row = ({ label, value }: { label: string; value?: string | null }) => (
    <View style={{ flexDirection: 'row', paddingVertical: 4 }}>
      <Text style={[sa.cardMeta, { width: 130 }]}>{label}</Text>
      <Text style={[sa.cardMeta, { flex: 1, color: COLORS.TextPrimary, fontWeight: '600' }]}>{value || '—'}</Text>
    </View>
  );

  return (
    <SafeAreaView style={sa.container} edges={['top', 'bottom']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Rider Profile</Text>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
      ) : !rider ? (
        <View style={sa.scroll}>
          <View style={sa.errorBox}>
            <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
            <Text style={sa.errorText}>{error || 'Rider not found.'}</Text>
          </View>
        </View>
      ) : (
        <>
          <ScrollView
            contentContainerStyle={sa.scroll}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />}
          >
            <View style={[sa.card, { backgroundColor: COLORS.Accent }]}>
              <Text style={{ fontSize: 20, fontWeight: '800', color: COLORS.TextPrimary }}>{rider.name || 'Rider'}</Text>
              <Text style={sa.cardMeta}>{rider.email || 'No email'} · {rider.mobile_number || ''}</Text>
            </View>

            <View style={[sa.card, { marginTop: SPACING.sm }]}>
              <Row label="License Number" value={rider.license_number} />
              <Row label="Assigned Vehicle" value={rider.vehicle?.registration_number || 'Not assigned'} />
              <Text style={[sa.label, { marginTop: SPACING.sm }]}>LICENSE PHOTO</Text>
              <TouchableOpacity
                onPress={() => rider.license_document_id && setViewing(true)}
                disabled={!rider.license_document_id}
                accessibilityRole="button"
                accessibilityLabel="View the license photo"
              >
                <AuthImage
                  url={rider.license_document_id ? riderRegistrationApi.photoUrl(rider.license_document_id) : null}
                  headers={headers}
                  height={200}
                />
              </TouchableOpacity>
              {!rider.license_number && rider.can_edit ? (
                <Text style={[sa.cardMeta, { marginTop: SPACING.sm }]}>
                  No license details yet. Tap Edit Rider to add them.
                </Text>
              ) : null}
            </View>
            <View style={{ height: SPACING.lg }} />
          </ScrollView>

          {/* Edit, always in the same place: a full-width bar at the bottom. */}
          {rider.can_edit ? (
            <EditBar
              label="Edit Rider"
              onPress={() => navigation.navigate('RiderForm', { mode: 'editRider', userId: rider.user_id })}
            />
          ) : null}
        </>
      )}

      <Modal visible={viewing} transparent animationType="fade" onRequestClose={() => setViewing(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center' }}>
          {rider?.license_document_id && headers ? (
            <Image
              source={{ uri: riderRegistrationApi.photoUrl(rider.license_document_id), headers }}
              style={{ width: '100%', height: '85%' }}
              resizeMode="contain"
            />
          ) : null}
          <TouchableOpacity
            style={{ position: 'absolute', top: 40, right: 20, padding: 8 }}
            onPress={() => setViewing(false)}
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={30} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
