import React from 'react';
import { View, Text, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';

/**
 * Super Admin -> REPORT.
 *
 * The hub the REPORT tab opens. It lists report SECTIONS; KG REPORT is the
 * first, and its three reports live one screen down. A second section later
 * slots in beside this one rather than forcing a redesign.
 *
 * Nothing is fetched here — this screen only routes. Every figure lives
 * behind the report it belongs to, which keeps the hub instant and means a
 * report's own loading and error states are its own business.
 */
export default function SuperAdminReportsScreen({ navigation }: any) {
  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Reports</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll}>
        {/* KG REPORT: the section, not a report. Its three reports live
            one screen down, so a second section later is one more card
            here rather than a growing wall of headings. */}
        <ReportCard
          icon="scale-outline"
          title="KG REPORT"
          subtitle="Clothes weight — per customer, total, and item wise"
          onPress={() => navigation.navigate('SuperAdminKgReportHub')}
        />

        {/* OUTSTANDING: a report in its own right, not a KG one, so it sits
            beside KG REPORT rather than inside it. */}
        <ReportCard
          icon="cash-outline"
          title="OUTSTANDING"
          subtitle="What each establishment still owes"
          onPress={() => navigation.navigate('SuperAdminOutstandingReport')}
        />

        {/* GST REPORT: the issued invoices for a financial period, B2B and
            B2C. A report in its own right, so it sits beside the other two
            rather than inside either. Moved here from the dashboard, which
            is where it was first put. */}
        <ReportCard
          icon="receipt-outline"
          title="GST REPORT"
          subtitle="B2B and B2C, by month, quarter, half-year or financial year"
          onPress={() => navigation.navigate('SuperAdminGstReport')}
        />

        {/* DAILY REPORT: one DAY's orders, where GST REPORT above covers a
            period's ISSUED INVOICES. The two will not agree on any given day
            and are not meant to — an order is taken in long before it is
            billed — which is why this is its own card rather than another
            period option inside that one. */}
        <ReportCard
          icon="today-outline"
          title="DAILY REPORT"
          subtitle="One day's orders as a PDF — B2B or B2C, with CGST and SGST"
          onPress={() => navigation.navigate('SuperAdminDailyReport')}
        />

        {/* DAILY BILLING: the month's invoice amounts, dates down and hotels
            across, as the hand-kept billing sheet is laid out. */}
        <ReportCard
          icon="grid-outline"
          title="DAILY BILLING"
          subtitle="A month of invoice amounts — dates down, hotels across, PDF or Excel"
          onPress={() => navigation.navigate('SuperAdminDailyBilling')}
        />

        {/* REGISTERED USER: who is on the system rather than what they were
            billed. A register, so it carries no period — which is why it
            sits beside the others rather than inside any of them. */}
        <ReportCard
          icon="people-outline"
          title="REGISTERED USER"
          subtitle="Every business user, B2B and B2C, as a PDF or Excel"
          onPress={() => navigation.navigate('SuperAdminRegisteredUsers')}
        />

        {/* GATE PASS: what one hotel is holding, rather than what anyone was
            billed. It is an operational sheet signed at a gate, not an
            accounting one, which is why it carries no money column and sits
            beside the reports rather than inside any of them. The Sorter has
            the same pass as a PDF; Excel is offered here only. */}
        <ReportCard
          icon="exit-outline"
          title="GATE PASS"
          subtitle="One business's linen in and out for a day, as a PDF or Excel"
          onPress={() => navigation.navigate('SuperAdminGatePass')}
        />

        {/* ORDER INFORMATION: one establishment's orders over a date range,
            one row per order and one column per item ordered. */}
        <ReportCard
          icon="list-outline"
          title="ORDER INFORMATION REPORT"
          subtitle="One establishment's orders between two dates, item by item"
          onPress={() => navigation.navigate('SuperAdminOrderInformationReport')}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

function ReportCard({
  icon, title, subtitle, onPress,
}: {
  icon: any;
  title: string;
  subtitle: string;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[sa.card, { flexDirection: 'row', alignItems: 'center', gap: SPACING.md }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${subtitle}`}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: BORDER_RADIUS.md,
          backgroundColor: COLORS.Accent,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Ionicons name={icon} size={22} color={COLORS.PrimaryDark} />
      </View>
      <View style={sa.flex}>
        <Text style={sa.cardTitle}>{title}</Text>
        <Text style={sa.cardMeta}>{subtitle}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={COLORS.TextSecondary} />
    </TouchableOpacity>
  );
}
