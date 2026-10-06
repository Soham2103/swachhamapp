import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { CreationRequest } from '../../services/superAdminApi';
import BusinessForm, { BusinessFormValue } from '../../components/business/BusinessForm';

/**
 * A business REQUEST, opened on the Business Information page.
 *
 * IT IS THE SAME FORM, DELIBERATELY. `BusinessForm` is what the Manager
 * filled in to raise the request and what the Super Admin edits a live
 * business with — same fields, same validation, same GST verification and
 * PAN derivation, same "same as legal" mirroring, same alternative
 * contacts. A reviewer reading a request sees it laid out exactly as the
 * account will be, which is the point of reviewing it.
 *
 * ============================================================
 * WHY A REQUEST IS EDITED BEFORE APPROVAL AND NOT AFTER
 * ============================================================
 *
 * Approving creates the business, its contacts and its login, and emails
 * the credentials. A detail that is wrong at that moment is wrong on a real
 * account and in a message somebody has already received — correcting it
 * then means editing the business AND explaining the email. Here it costs
 * nothing, which is why the Edit sits beside Approve rather than after it.
 *
 * NOTHING IS APPROVED HERE. Saving stores the corrected details on the
 * request and returns; the request is still PENDING and Approve is still a
 * separate, deliberate act on the previous screen.
 */
export default function SuperAdminEditRequestScreen({ navigation, route }: any) {
  const requestId: string = route.params.requestId;

  const [request, setRequest] = useState<CreationRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setRequest(await superAdminApi.getRequest(requestId));
    } catch (e: any) {
      setError(e?.response?.data?.message || e.message || 'Could not load this request');
    } finally {
      setLoading(false);
    }
  }, [requestId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  /**
   * The request's payload, in the shape the form speaks.
   *
   * The two are nearly the same object already — the request was built by
   * this form — so this is a rename of `pan_number` and a widening of the
   * fields the payload leaves out, not a translation.
   */
  const initial = useMemo<Partial<BusinessFormValue> | undefined>(() => {
    if (!request) return undefined;
    const p: any = request.payload || {};
    return {
      registration_type: p.registration_type || 'B2B',
      gstin: p.gstin || '',
      pan: p.pan_number || '',
      legal_name: p.legal_name || '',
      legal_address: p.legal_address || '',
      establishment_name: p.establishment_name || '',
      establishment_address: p.establishment_address || '',
      billing_cycle: p.billing_cycle || 'MONTHLY',
      city: p.city || '',
      state: p.state || '',
      pincode: p.pincode || '',
      /*
       * Tested against null and undefined rather than falsiness, because 0
       * is a valid coordinate. A request raised before coordinates were
       * required opens with these blank and cannot be saved until a
       * location is set — which is how those older requests get one.
       */
      latitude:
        p.latitude === null || p.latitude === undefined ? '' : String(p.latitude),
      longitude:
        p.longitude === null || p.longitude === undefined ? '' : String(p.longitude),
      business_head: {
        name: p.business_head?.name || '',
        designation: p.business_head?.designation || '',
        mobile: p.business_head?.mobile || '',
        whatsapp: p.business_head?.whatsapp || '',
        email: p.business_head?.email || '',
      },
      alternative_contacts: (p.alternative_contacts || []).map((c: any) => ({
        name: c.name || '',
        designation: c.designation || '',
        mobile: c.mobile || '',
      })),
    };
  }, [request]);

  const submit = async (value: BusinessFormValue) => {
    await superAdminApi.updateRequest(requestId, {
      registration_type: value.registration_type,
      gstin: value.gstin,
      legal_name: value.legal_name,
      legal_address: value.legal_address,
      establishment_name: value.establishment_name,
      establishment_address: value.establishment_address,
      billing_cycle: value.billing_cycle,
      city: value.city,
      state: value.state,
      pincode: value.pincode,
      // Forwarded by hand like every other field: the payload type is a
      // Record, so one left out of this object is dropped silently.
      latitude: value.latitude,
      longitude: value.longitude,
      business_head: value.business_head,
      alternative_contacts: value.alternative_contacts.map((c) => ({
        name: c.name,
        designation: c.designation,
        mobile: c.mobile,
      })),
    });

    Alert.alert(
      'Request updated',
      'The details have been saved on the request. It is still pending — approve it when you are ready.',
      [{ text: 'OK', onPress: () => navigation.goBack() }]
    );
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]} numberOfLines={1}>
          {request?.subject_name || 'Business Information'}
        </Text>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={COLORS.Primary} />
      ) : error ? (
        <View style={sa.scroll}>
          <View style={sa.errorBox}><Text style={sa.errorText}>{error}</Text></View>
          <TouchableOpacity style={sa.buttonGhost} onPress={() => { setLoading(true); load(); }}>
            <Text style={sa.buttonGhostText}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : request && request.status !== 'PENDING' ? (
        /*
         * A decided request is a record of what was decided. Showing the
         * form over it would invite an edit the server will refuse, so the
         * reason is given instead.
         */
        <View style={sa.scroll}>
          <View style={sa.errorBox}>
            <Text style={sa.errorText}>
              This request has already been {String(request.status).toLowerCase()} and can no
              longer be edited.
            </Text>
          </View>
        </View>
      ) : (
        <BusinessForm
          /*
           * `edit`, not `create`. The mode decides whether "same as legal"
           * starts ticked; a request already carries concrete establishment
           * values, and the boxes should reflect whether those actually
           * match rather than being forced on and overwriting them the
           * first time the legal name is touched.
           */
          mode="edit"
          initial={initial}
          onSubmit={submit}
          onVerifyGst={(gstin) => superAdminApi.verifyGst(gstin)}
          submitLabel="Save Changes"
        />
      )}
    </SafeAreaView>
  );
}
