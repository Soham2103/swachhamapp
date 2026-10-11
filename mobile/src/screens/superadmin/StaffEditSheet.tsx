import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, TextInput, Modal, Alert,
  KeyboardAvoidingView, Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { StaffAccount } from '../../services/superAdminApi';

/**
 * EDIT AN EXISTING SORTER, RIDER OR MANAGER — select, change, Save.
 *
 * Step 1 lists that role's existing accounts (the Super Admin's own account
 * list, `GET /api/super-admin/accounts/<role>`); step 2 is the same three
 * fields the account was created with — name, email (the login username) and
 * mobile — and Save sends them through the existing account update
 * (`PUT /api/super-admin/accounts/detail/:id`). The server re-validates
 * everything and refuses an email or mobile already used by someone else; its
 * message is shown as given. The role and the password are not edited here.
 */

export type StaffKind = 'SORTER' | 'RIDER' | 'MANAGER';

const SEGMENT: Record<StaffKind, 'sorters' | 'riders' | 'managers'> = {
  SORTER: 'sorters',
  RIDER: 'riders',
  MANAGER: 'managers',
};
const NOUN: Record<StaffKind, string> = { SORTER: 'Sorter', RIDER: 'Rider', MANAGER: 'Manager' };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The same checks the server applies, so a plain mistake is caught before Save. */
function problemWith(name: string, email: string, mobile: string): string | null {
  if (!name.trim()) return 'Name is required.';
  if (!EMAIL_PATTERN.test(email.trim())) return 'Enter a valid email address.';
  if (!/^[6-9]\d{9}$/.test(mobile.trim())) return 'Enter a valid 10-digit mobile number.';
  return null;
}

export default function StaffEditSheet({
  kind,
  visible,
  initial,
  onClose,
  onSaved,
  onEditRider,
}: {
  kind: StaffKind;
  visible: boolean;
  /** Open straight on this account instead of the list. */
  initial?: { id: string } | null;
  onClose: () => void;
  onSaved?: (account: StaffAccount) => void;
  /**
   * RIDER: picking a rider opens the full rider form instead (name, email,
   * mobile, license number, vehicle, license photo), so a rider's details
   * are all edited in one place.
   */
  onEditRider?: (userId: string) => void;
}) {
  const noun = NOUN[kind];
  const [accounts, setAccounts] = useState<StaffAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<StaffAccount | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const pick = (account: StaffAccount) => {
    setSelected(account);
    setName(account.name || '');
    setEmail(account.email || '');
    setMobile(account.mobile_number || '');
    setError('');
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await superAdminApi.getAccounts(SEGMENT[kind]);
      setAccounts(list);
      if (initial) {
        const match = list.find((a) => a.id === initial.id);
        if (match) pick(match);
      }
    } catch (e: any) {
      setError(e?.response?.data?.message || e.message || `Could not load the ${noun.toLowerCase()}s.`);
    } finally {
      setLoading(false);
    }
  }, [kind, initial, noun]);

  // Fresh every time the sheet opens, so nothing typed survives into the next edit.
  useEffect(() => {
    if (!visible) return;
    setSelected(null);
    setSearch('');
    setName(''); setEmail(''); setMobile('');
    setError('');
    void load();
  }, [visible, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter((a) =>
      [a.name, a.email, a.mobile_number].some((v) => String(v || '').toLowerCase().includes(q))
    );
  }, [accounts, search]);

  const save = async () => {
    if (!selected || saving) return;
    const problem = problemWith(name, email, mobile);
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError('');
    try {
      const updated = await superAdminApi.updateAccount(selected.id, {
        name: name.trim(),
        email: email.trim(),
        mobile_number: mobile.trim(),
      });
      Alert.alert('Saved', `${noun} ${updated.name || ''} was updated.`.replace(/\s+/g, ' ').trim());
      onSaved?.(updated);
      onClose();
    } catch (e: any) {
      setError(e?.response?.data?.message || e.message || 'Could not save the changes.');
    } finally {
      setSaving(false);
    }
  };

  const unchanged =
    !!selected &&
    name.trim() === (selected.name || '') &&
    email.trim().toLowerCase() === (selected.email || '').toLowerCase() &&
    mobile.trim() === (selected.mobile_number || '');

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <View style={sa.header}>
              {selected && !initial ? (
                <TouchableOpacity
                  style={sa.iconBtn}
                  onPress={() => { setSelected(null); setError(''); }}
                  accessibilityLabel="Back to the list"
                >
                  <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
                </TouchableOpacity>
              ) : null}
              <Text style={[sa.headerTitle, { flex: 1 }]} numberOfLines={1}>
                {selected ? `Edit ${noun}` : `Select a ${noun} to edit`}
              </Text>
              <TouchableOpacity style={sa.iconBtn} onPress={onClose} accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
              {!!error && (
                <View style={sa.errorBox}>
                  <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
                  <Text style={sa.errorText}>{error}</Text>
                </View>
              )}

              {loading ? (
                <ActivityIndicator style={{ marginVertical: SPACING.lg }} color={COLORS.Primary} />
              ) : !selected ? (
                <>
                  <TextInput
                    style={sa.input}
                    value={search}
                    onChangeText={setSearch}
                    placeholder="Search by name, email or mobile"
                    placeholderTextColor={COLORS.TextSecondary}
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  <View style={{ marginTop: SPACING.sm }}>
                    {filtered.length === 0 ? (
                      <Text style={sa.empty}>
                        {accounts.length === 0 ? `No ${noun.toLowerCase()} accounts yet.` : 'No account matches that.'}
                      </Text>
                    ) : (
                      filtered.map((a) => (
                        <TouchableOpacity
                          key={a.id}
                          style={sa.choice}
                          onPress={() => (kind === 'RIDER' && onEditRider ? onEditRider(a.id) : pick(a))}
                          accessibilityRole="button"
                          accessibilityLabel={`Edit ${a.name || a.email || noun}`}
                        >
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={[sa.choiceText, { fontWeight: '700' }]} numberOfLines={1}>
                              {a.name || '—'}
                            </Text>
                            <Text style={sa.cardMeta} numberOfLines={1}>
                              {a.email || 'No email'} · {a.mobile_number}
                              {a.is_active ? '' : ' · Disabled'}
                            </Text>
                          </View>
                          <Ionicons name="create-outline" size={18} color={COLORS.Primary} />
                        </TouchableOpacity>
                      ))
                    )}
                  </View>
                </>
              ) : (
                <>
                  <Text style={sa.label}>
                    NAME <Text style={sa.required}>*</Text>
                  </Text>
                  <TextInput
                    style={sa.input}
                    value={name}
                    onChangeText={setName}
                    placeholder="Full name"
                    placeholderTextColor={COLORS.TextSecondary}
                  />

                  <Text style={sa.label}>
                    EMAIL ID <Text style={sa.required}>*</Text>
                  </Text>
                  <TextInput
                    style={sa.input}
                    value={email}
                    onChangeText={setEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="The login username"
                    placeholderTextColor={COLORS.TextSecondary}
                  />
                  <Text style={sa.cardMeta}>
                    The email is the login username, so changing it changes how this {noun.toLowerCase()} signs in.
                  </Text>

                  <Text style={sa.label}>
                    MOBILE NUMBER <Text style={sa.required}>*</Text>
                  </Text>
                  <TextInput
                    style={sa.input}
                    value={mobile}
                    onChangeText={(t) => setMobile(t.replace(/\D/g, ''))}
                    keyboardType="phone-pad"
                    maxLength={10}
                    placeholder="10-digit Indian mobile"
                    placeholderTextColor={COLORS.TextSecondary}
                  />

                  <TouchableOpacity
                    style={[sa.button, { marginTop: SPACING.md }, (saving || unchanged) && sa.buttonDisabled]}
                    onPress={() => void save()}
                    disabled={saving || unchanged}
                    accessibilityRole="button"
                    accessibilityLabel="Save"
                  >
                    {saving ? (
                      <ActivityIndicator color={COLORS.Surface} />
                    ) : (
                      <Text style={sa.buttonText}>Save</Text>
                    )}
                  </TouchableOpacity>
                  {unchanged ? (
                    <Text style={[sa.cardMeta, { textAlign: 'center', marginTop: SPACING.xs }]}>
                      Change a field to enable Save.
                    </Text>
                  ) : null}

                </>
              )}

              <TouchableOpacity style={sa.buttonGhost} onPress={onClose}>
                <Text style={sa.buttonGhostText}>Cancel</Text>
              </TouchableOpacity>
              <View style={{ height: SPACING.xl }} />
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
