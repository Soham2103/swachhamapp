import { COLORS } from '../../constants/theme';
import {
  BatchStatus, MachineStatus, WashingGroup, ClothColour,
} from '../../services/sorterBatchApi';

/**
 * How the batch vocabulary is labelled and coloured across the batch screens.
 *
 * Its own module, the same way `sorterStageMeta` is, so the processing screen,
 * the distribution screen, the batch detail and the batch scanner all read one
 * source and cannot drift apart.
 *
 * Nothing here is imported by the existing Sorter screens, and
 * `sorterStageMeta` is untouched.
 */

export const BATCH_STATUS_META: Record<BatchStatus, { label: string; color: string }> = {
  // What START BATCH returns. Never a stored row — it is the calculation the
  // Sorter is reviewing, which is why it is coloured as information.
  PROPOSED: { label: 'PROPOSED', color: COLORS.Info },
  CONFIRMED: { label: 'CONFIRMED', color: COLORS.Primary },
  IN_MACHINE: { label: 'IN MACHINE', color: COLORS.Warning },
  WASHING: { label: 'WASHING', color: COLORS.Warning },
  COMPLETED: { label: 'COMPLETED', color: COLORS.Success },
  CANCELLED: { label: 'CANCELLED', color: COLORS.Error },
};

export const MACHINE_STATUS_META: Record<MachineStatus, { label: string; color: string }> = {
  AVAILABLE: { label: 'AVAILABLE', color: COLORS.Success },
  IN_USE: { label: 'IN USE', color: COLORS.Warning },
  MAINTENANCE: { label: 'MAINTENANCE', color: COLORS.Error },
  OFFLINE: { label: 'OFFLINE', color: COLORS.TextSecondary },
  COMPLETED: { label: 'COMPLETED', color: COLORS.Primary },
};

/*
 * BATCH_GROUP_META IS GONE, deliberately.
 *
 * It labelled a load by its washing group alone, which was true when a drum
 * was only TOWEL or GENERAL. A drum is now a group AND a colour pool, and
 * every screen that showed the group has moved to `batchCategoryMeta` below.
 * Keeping it would leave a second, now-incomplete source of the same labels
 * for the next screen to be written against — and its "GENERAL" disagreed
 * with the "CLOTH" the floor is shown.
 */

/**
 * THE FOUR LOADS THERE ACTUALLY ARE.
 *
 * A batch is one washing group AND one colour pool, so the floor runs four
 * kinds of load, not two. The screens showed only the group, which meant a
 * white towel drum and a coloured towel drum both read "TOWEL" -- the one
 * distinction a sorter must not get wrong was the one not on the card.
 *
 * The colour carries the colour: a coloured load is warm, a white load
 * keeps the group's own colour, so which pool a drum belongs to is legible
 * before the words are read.
 */
export const BATCH_CATEGORY_META: Record<
  WashingGroup,
  Record<ClothColour, { label: string; color: string }>
> = {
  TOWEL: {
    WHITE: { label: 'TOWEL', color: COLORS.Info },
    COLOUR: { label: 'TOWEL COLOUR', color: COLORS.Warning },
  },
  GENERAL: {
    // "CLOTH" on screen, GENERAL in the column. The stored value is not
    // renamed -- every reader of it would have to change, for a word.
    WHITE: { label: 'CLOTH', color: COLORS.Primary },
    COLOUR: { label: 'CLOTH COLOUR', color: COLORS.Warning },
  },
};

/** The label and colour for a load, from its group and its pool. */
export function batchCategoryMeta(
  group: WashingGroup,
  colour: ClothColour | null | undefined
) {
  const byColour = BATCH_CATEGORY_META[group] ?? BATCH_CATEGORY_META.GENERAL;
  // Anything but COLOUR is white, the same rule the server applies, so a
  // missing value from an older server reads as the white pool rather than
  // as nothing at all.
  return String(colour ?? '').toUpperCase() === 'COLOUR' ? byColour.COLOUR : byColour.WHITE;
}

/** All four, in the order the floor thinks of them. */
export const BATCH_CATEGORIES: Array<{
  washing_group: WashingGroup;
  cloth_colour: ClothColour;
  label: string;
  color: string;
}> = [
  { washing_group: 'TOWEL', cloth_colour: 'WHITE', ...BATCH_CATEGORY_META.TOWEL.WHITE },
  { washing_group: 'TOWEL', cloth_colour: 'COLOUR', ...BATCH_CATEGORY_META.TOWEL.COLOUR },
  { washing_group: 'GENERAL', cloth_colour: 'WHITE', ...BATCH_CATEGORY_META.GENERAL.WHITE },
  { washing_group: 'GENERAL', cloth_colour: 'COLOUR', ...BATCH_CATEGORY_META.GENERAL.COLOUR },
];

/** A utilisation percentage, coloured by how well the drum is filled. */
export function utilizationColor(percentage: number): string {
  if (percentage >= 90) return COLORS.Success;
  if (percentage >= 60) return COLORS.Primary;
  return COLORS.Warning;
}
