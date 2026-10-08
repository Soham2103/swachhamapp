import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, {
  DailyReportWhatsAppStatus, DailySegment,
} from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';

/**
 * WHO THE SCHEDULED DAILY REPORT IS SENT TO.
 *
 * SUPER ADMIN ONLY. Not by a check written here — this card is rendered on a
 * screen inside the Super Admin stack, and the endpoints behind it sit under
 * `authenticate` + `authorize('SUPER_ADMIN')` on the server. A hidden button
 * is not a permission; the server's guard is.
 *
 * NO CREDENTIAL IS HELD BY THIS APP. The Cloud API phone number id and
 * access token live in the server environment and are used only there. What
 * arrives here is whether the server HAS them — a boolean — so the card can
 * tell a Super Admin that the problem is at the deployment rather than with
 * the number they just typed.
 *
 * IT SHOWS THE SAVED NUMBER AND THEN GETS OUT OF THE WAY. Returning to this
 * screen shows what is saved as a line of text with an Update button beside
 * it, not as a filled-in box: a box invites an edit, and most visits are not
 * edits. Pressing Update turns it into one.
 */

/**
 * The same rule the server applies, so the Super Admin is told immediately
 * rather than after a round trip.
 *
 * THE SERVER IS STILL THE AUTHORITY — `parseWhatsAppRecipient` in
 * `dailyReportWhatsApp.service` validates again on save and its message is
 * what gets shown if the two ever drift. This copy exists for the keystroke,
 * not for the decision.
 */
export function validateWhatsAppNumber(input: string): string | null {
  const raw = input.trim();
  if (!raw) return 'Enter the WhatsApp number the Daily Report should go to.';
  if (!/^\+?[\d\s\-().]+$/.test(raw)) {
    return 'The WhatsApp number may contain only digits, and may start with +.';
  }

  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) {
    return 'Start with the country code, not 0 — for example +91 98765 43210 rather than 098765 43210.';
  }
  if (digits.length === 10) {
    return 'Include the country code — for example +91 98765 43210 for an Indian number.';
  }
  if (digits.length < 8 || digits.length > 15) {
    return 'A WhatsApp number with its country code is between 8 and 15 digits.';
  }
  return null;
}

interface Props {
  /** The period the "send now" test should cover — the screen's own dates. */
  from: string;
  to: string;
  segment: DailySegment;
}

export default function DailyReportWhatsAppCard({ from, to, segment }: Props) {
  const [state, setState] = useState<DailyReportWhatsAppStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  /** The validation message, whether it came from here or from the server. */
  const [invalid, setInvalid] = useState('');
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  /** The outcome of a "send now", shown until something else happens. */
  const [sendNote, setSendNote] = useState('');
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const next = await superAdminApi.getDailyReportWhatsApp();
      setState(next);
      // Nothing saved yet: open straight into the box, because the only
      // useful thing to do on this card is type a number.
      setEditing(!next.recipient);
      setValue(next.recipient ? `+${next.recipient}` : '');
    } catch (e: any) {
      setLoadError(extractErrorMessage(e, 'Could not load the WhatsApp setting.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    const message = validateWhatsAppNumber(value);
    if (message) { setInvalid(message); return; }

    setSaving(true);
    setInvalid('');
    setSendNote('');
    try {
      const next = await superAdminApi.saveDailyReportWhatsApp(value.trim());
      setState(next);
      setEditing(false);
      setValue(next.recipient ? `+${next.recipient}` : '');
    } catch (e: any) {
      // The server's own wording, which is written for this reader.
      setInvalid(extractErrorMessage(e, 'That number could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const sendNow = async () => {
    setSending(true);
    setSendNote('');
    try {
      const outcome = await superAdminApi.sendDailyReportWhatsAppTest({ from, to, segment });
      setSendNote(
        outcome.sent
          ? `Sent to +${outcome.recipient}.`
          : outcome.reason || 'The report could not be sent.'
      );
      // A send can change nothing about the setting, but it can reveal that
      // the server is misconfigured — so the status is re-read.
      setState(await superAdminApi.getDailyReportWhatsApp());
    } catch (e: any) {
      setSendNote(extractErrorMessage(e, 'The report could not be sent.'));
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <View style={[sa.card, { marginTop: SPACING.md }]}>
        <ActivityIndicator color={COLORS.Primary} />
      </View>
    );
  }

  return (
    <View style={[sa.card, { marginTop: SPACING.md }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Ionicons name="logo-whatsapp" size={18} color={COLORS.Primary} />
        <Text style={[sa.cardTitle, sa.flex]}>WhatsApp Daily Report</Text>
      </View>

      {loadError ? (
        <>
          <View style={[sa.errorBox, { marginTop: SPACING.sm }]}>
            <Text style={sa.errorText}>{loadError}</Text>
          </View>
          <TouchableOpacity style={sa.buttonGhost} onPress={() => void load()}>
            <Text style={sa.buttonGhostText}>Try again</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          {/*
            * THE SETUP STATUS, ALWAYS SHOWN.
            *
            * One sentence from the server naming the next thing to fix, so a
            * report that is not going out says so here rather than being
            * discovered by its absence. Tinted by whether it is actually
            * ready, because "not sending" should not look like "fine".
            */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: 6,
              marginTop: SPACING.xs,
            }}
          >
            <Ionicons
              name={state?.ready ? 'checkmark-circle' : 'alert-circle-outline'}
              size={15}
              color={state?.ready ? COLORS.Primary : COLORS.Warning}
              style={{ marginTop: 1 }}
            />
            <Text style={[sa.cardMeta, sa.flex, !state?.ready && { color: COLORS.TextPrimary }]}>
              {state?.status}
            </Text>
          </View>

          {/* ---- THE SAVED NUMBER, or the box to type one in ---- */}
          {editing ? (
            <View style={{ marginTop: SPACING.md }}>
              <Text style={sa.label}>
                WHATSAPP NUMBER <Text style={sa.required}>*</Text>
              </Text>
              <TextInput
                style={[sa.input, Boolean(invalid) && sa.inputMissing]}
                value={value}
                onChangeText={(text) => { setValue(text); if (invalid) setInvalid(''); }}
                placeholder="+91 98765 43210"
                placeholderTextColor={COLORS.TextSecondary}
                keyboardType="phone-pad"
                autoCorrect={false}
                accessibilityLabel="WhatsApp number to receive the Daily Report"
              />
              <Text style={sa.cardMeta}>
                Include the country code. The report is sent to this number only.
              </Text>

              {invalid ? (
                <View style={[sa.errorBox, { marginTop: SPACING.xs }]}>
                  <Text style={sa.errorText}>{invalid}</Text>
                </View>
              ) : null}

              <View style={sa.rowBtns}>
                <TouchableOpacity
                  style={[sa.button, sa.flex, saving && sa.buttonDisabled]}
                  onPress={() => void save()}
                  disabled={saving}
                  accessibilityRole="button"
                >
                  {saving
                    ? <ActivityIndicator color={COLORS.Surface} />
                    : <Text style={sa.buttonText}>SAVE NUMBER</Text>}
                </TouchableOpacity>
                {/* Only when there is something to go back to. */}
                {state?.recipient ? (
                  <TouchableOpacity
                    style={[sa.buttonGhost, sa.flex]}
                    onPress={() => {
                      setEditing(false);
                      setInvalid('');
                      setValue(`+${state.recipient}`);
                    }}
                    disabled={saving}
                  >
                    <Text style={sa.buttonGhostText}>Cancel</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ) : (
            <View style={{ marginTop: SPACING.md }}>
              <Text style={sa.label}>SENDING TO</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.sm }}>
                <Text style={[sa.cardLine, sa.flex, { fontWeight: '700' }]}>
                  +{state?.recipient}
                </Text>
                <TouchableOpacity
                  style={sa.buttonGhost}
                  onPress={() => { setEditing(true); setSendNote(''); }}
                  accessibilityRole="button"
                  accessibilityLabel="Update the WhatsApp number"
                >
                  <Text style={sa.buttonGhostText}>Update</Text>
                </TouchableOpacity>
              </View>

              {/*
                * SEND NOW. So the whole chain — number, template, Meta
                * credentials — can be proved without waiting for tomorrow
                * morning. Offered only when the server says a send would
                * actually be attempted.
                */}
              {state?.ready ? (
                <TouchableOpacity
                  style={[sa.buttonGhost, { marginTop: SPACING.sm }, sending && sa.buttonDisabled]}
                  onPress={() => void sendNow()}
                  disabled={sending}
                  accessibilityRole="button"
                >
                  {sending
                    ? <ActivityIndicator color={COLORS.Primary} />
                    : <Text style={sa.buttonGhostText}>SEND THIS REPORT NOW</Text>}
                </TouchableOpacity>
              ) : null}

              {sendNote ? (
                <Text style={[sa.cardMeta, { marginTop: SPACING.xs }]}>{sendNote}</Text>
              ) : null}
            </View>
          )}
        </>
      )}
    </View>
  );
}
