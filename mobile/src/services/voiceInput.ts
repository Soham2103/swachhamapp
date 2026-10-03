/**
 * SPEAKING TO THE ASSISTANT — the seam the microphone talks to.
 *
 * THERE IS NO ENGINE BEHIND THIS YET, deliberately. The brief asked for the
 * Web Speech API (`webkitSpeechRecognition`), which belongs to browsers:
 * this app is React Native and has neither `react-dom` nor
 * `react-native-web`, so it never runs in one and that API does not exist
 * at runtime. Shipping a button that throws would be worse than shipping one
 * that says why it cannot help.
 *
 * So the microphone is wired to this, and this reports honestly that no
 * engine is installed. Everything downstream of it -- the transcript going
 * in as a normal message, the parsing, the order -- is finished and works
 * today from typed text.
 *
 * TO TURN IT ON, implement `start` with one of:
 *
 *   `@react-native-voice/voice`   on-device, free, no audio leaves the
 *                                 phone; needs a config plugin and a fresh
 *                                 native build before anyone can use it.
 *
 *   `expo-audio` + a cloud API    record, upload, transcribe; usually better
 *                                 with Indian-English and mixed Hindi, costs
 *                                 per minute and needs a key and an endpoint.
 *
 * Nothing else has to change: the chat calls `isSupported()` and `start()`
 * and does not care which one is behind them.
 */

export type VoiceFailure =
  | 'unsupported'
  | 'permission-denied'
  | 'no-speech'
  | 'error';

export interface VoiceResult {
  ok: boolean;
  /** What was heard. Only set when `ok`. */
  transcript?: string;
  reason?: VoiceFailure;
}

/**
 * The wording for each way it can fail, as the brief specified it.
 *
 * Here rather than in the component so the chat says the same thing however
 * it was reached, and so turning an engine on changes no copy.
 */
export const VOICE_MESSAGE: Record<VoiceFailure, string> = {
  unsupported: 'Voice input is not supported in this app yet. Please type your order.',
  'permission-denied': 'Microphone permission is required for voice ordering.',
  'no-speech': "Sorry, I couldn't understand the order. Please try again.",
  error: "Sorry, I couldn't understand the order. Please try again.",
};

/** Whether a microphone will do anything at all. */
export function isSupported(): boolean {
  return false;
}

/**
 * Listens, and resolves with what was said.
 *
 * Resolves rather than throws on every outcome, so a caller handles one
 * shape: a failed listen is a result with `ok: false` and a reason that maps
 * to one of the messages above.
 */
export async function start(): Promise<VoiceResult> {
  return { ok: false, reason: 'unsupported' };
}

/** Stops a listen in progress. A no-op while there is no engine. */
export async function stop(): Promise<void> {
  /* nothing to stop */
}

export default { isSupported, start, stop, VOICE_MESSAGE };
