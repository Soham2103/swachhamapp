import { AppError } from './appError';

/**
 * ===================================================================
 * WHERE A PLACE IS — the one definition of a valid coordinate pair
 * ===================================================================
 *
 * Every address the app records now has to carry one, because the rider and
 * the order routing are built on coordinates and nothing else: `dispatch`
 * measures the distance from a rider to a job, the job card offers a route,
 * and a pickup with no point on the earth cannot be dispatched, only
 * guessed at. An address that is only words is an address a rider has to
 * phone about.
 *
 * ONE VALIDATOR, NOT ONE PER ENTRY POINT. A business can be registered from
 * the signup screen, from a Manager's New Business form and from the admin
 * API; a customer address can be added and edited. That is five doors into
 * the same rule, and five copies of a range check is five chances for one of
 * them to accept 181 degrees of longitude. The screens check the same bounds
 * before submitting, so a person is told early — but this is what actually
 * decides, and a request that skipped the screen is refused here.
 *
 * THE BOUNDS ARE THE REAL ONES: latitude -90..90, longitude -180..180.
 * Deliberately not narrowed to India. The rule being enforced is "this is a
 * point on the earth", and a business opening outside the current operating
 * area should be refused by a business decision, not by a validator nobody
 * remembers writing.
 *
 * ZERO IS A VALID COORDINATE and must survive. `latitude || null` turns 0
 * into null, which is why the parse below tests for null, undefined and
 * empty string explicitly rather than leaning on falsiness.
 */

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export const LATITUDE_RANGE = { min: -90, max: 90 } as const;
export const LONGITUDE_RANGE = { min: -180, max: 180 } as const;

/**
 * What a person is told when the point is missing or impossible.
 *
 * Worded as an instruction rather than as a fault — "select your location on
 * the map" names the thing to do, where "latitude is required" names a field
 * most people have never typed into. The subject changes with what is being
 * saved so the sentence reads true on each screen.
 */
export function locationRequiredMessage(subject: string): string {
  return `Please select your ${subject} location on the map. Location coordinates are required.`;
}

/**
 * A number, or null when nothing was supplied.
 *
 * Accepts the string a form sends as readily as a number, because the two
 * reach the server differently depending on the caller and neither is wrong.
 * Anything that is not a finite number — `NaN`, `'abc'`, `Infinity`, an
 * object — comes back as `undefined`, which the caller reports as invalid
 * rather than as absent.
 */
export function parseCoordinate(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Whether a parsed pair sits on the earth. */
export function withinBounds(latitude: number, longitude: number): boolean {
  return (
    latitude >= LATITUDE_RANGE.min && latitude <= LATITUDE_RANGE.max
    && longitude >= LONGITUDE_RANGE.min && longitude <= LONGITUDE_RANGE.max
  );
}

/**
 * The pair, or a refusal naming what is wrong with it.
 *
 * `subject` is what the message calls the place: 'business', 'delivery',
 * 'establishment'. It only ever affects the wording.
 *
 * THE OUT-OF-RANGE MESSAGE IS SPECIFIC, because a coordinate pair is the one
 * thing a person can get wrong in a way they can see and fix: swapping the
 * two in a town at 18N 73E gives a longitude of 18 and a latitude of 73,
 * both in range and both wrong, but typing 730 is not. Naming the bound and
 * the value is what makes that correctable.
 */
export function requireCoordinates(
  latitudeInput: unknown,
  longitudeInput: unknown,
  subject: string
): Coordinates {
  const latitude = parseCoordinate(latitudeInput);
  const longitude = parseCoordinate(longitudeInput);

  // Absent — the ordinary case, and the one the instruction is written for.
  if (latitude === null || longitude === null) {
    throw new AppError(locationRequiredMessage(subject), 400);
  }

  // Present but not a number.
  if (latitude === undefined || longitude === undefined) {
    throw new AppError(
      `${locationRequiredMessage(subject)} Latitude and longitude must be numbers.`,
      400
    );
  }

  if (latitude < LATITUDE_RANGE.min || latitude > LATITUDE_RANGE.max) {
    throw new AppError(
      `Latitude must be a number between ${LATITUDE_RANGE.min} and ${LATITUDE_RANGE.max}. `
        + `Received ${latitude}.`,
      400
    );
  }
  if (longitude < LONGITUDE_RANGE.min || longitude > LONGITUDE_RANGE.max) {
    throw new AppError(
      `Longitude must be a number between ${LONGITUDE_RANGE.min} and ${LONGITUDE_RANGE.max}. `
        + `Received ${longitude}.`,
      400
    );
  }

  return { latitude, longitude };
}

/**
 * The same rule for an UPDATE, where a field that was not sent means "leave
 * it alone" rather than "clear it".
 *
 * Returns null when NEITHER half was supplied, which the caller reads as "the
 * stored pair stands". Supplying one half alone is a client bug and is
 * refused: half a coordinate names nowhere, and silently keeping the other
 * half would leave the record pointing at a different place entirely.
 */
export function optionalCoordinates(
  latitudeInput: unknown,
  longitudeInput: unknown,
  subject: string
): Coordinates | null {
  const latMissing = latitudeInput === null || latitudeInput === undefined
    || (typeof latitudeInput === 'string' && latitudeInput.trim() === '');
  const lngMissing = longitudeInput === null || longitudeInput === undefined
    || (typeof longitudeInput === 'string' && longitudeInput.trim() === '');

  if (latMissing && lngMissing) return null;
  return requireCoordinates(latitudeInput, longitudeInput, subject);
}
