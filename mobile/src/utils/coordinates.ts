/**
 * WHERE A PLACE IS — the client's half of the rule.
 *
 * The same bounds and the same wording as `backend/src/utils/coordinates.ts`,
 * so a form says what the server would say instead of letting a person press
 * Save and be refused. THE SERVER STILL DECIDES: this exists so the answer
 * arrives before the round trip, not so the rule lives here.
 *
 * ZERO IS A VALID COORDINATE. Every test below is written against null,
 * undefined and empty string explicitly — `!latitude` would reject the
 * equator and the prime meridian.
 */

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export const LATITUDE_RANGE = { min: -90, max: 90 } as const;
export const LONGITUDE_RANGE = { min: -180, max: 180 } as const;

/** The instruction a person is given when the point is missing. */
export function locationRequiredMessage(subject: string): string {
  return `Please select your ${subject} location on the map. Location coordinates are required.`;
}

/** A number, `null` when nothing was typed, `undefined` when it is not one. */
export function parseCoordinate(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * What is wrong with this pair, or null when nothing is.
 *
 * Returns the message to show rather than a boolean, so a caller never has to
 * decide how to word it and the two fields cannot end up explained
 * differently on two screens.
 */
export function coordinateError(
  latitudeInput: unknown,
  longitudeInput: unknown,
  subject: string
): string | null {
  const latitude = parseCoordinate(latitudeInput);
  const longitude = parseCoordinate(longitudeInput);

  if (latitude === null || longitude === null) return locationRequiredMessage(subject);
  if (latitude === undefined || longitude === undefined) {
    return `${locationRequiredMessage(subject)} Latitude and longitude must be numbers.`;
  }
  if (latitude < LATITUDE_RANGE.min || latitude > LATITUDE_RANGE.max) {
    return `Latitude must be a number between ${LATITUDE_RANGE.min} and ${LATITUDE_RANGE.max}.`;
  }
  if (longitude < LONGITUDE_RANGE.min || longitude > LONGITUDE_RANGE.max) {
    return `Longitude must be a number between ${LONGITUDE_RANGE.min} and ${LONGITUDE_RANGE.max}.`;
  }
  return null;
}

/** The pair as numbers, or null when it is not yet valid. */
export function readCoordinates(
  latitudeInput: unknown,
  longitudeInput: unknown
): Coordinates | null {
  const latitude = parseCoordinate(latitudeInput);
  const longitude = parseCoordinate(longitudeInput);
  if (
    latitude === null || longitude === null
    || latitude === undefined || longitude === undefined
  ) {
    return null;
  }
  if (
    latitude < LATITUDE_RANGE.min || latitude > LATITUDE_RANGE.max
    || longitude < LONGITUDE_RANGE.min || longitude > LONGITUDE_RANGE.max
  ) {
    return null;
  }
  return { latitude, longitude };
}

/** Six decimals, the precision the map picker returns. */
export function formatCoordinate(value: number): string {
  return String(Number(value.toFixed(6)));
}
