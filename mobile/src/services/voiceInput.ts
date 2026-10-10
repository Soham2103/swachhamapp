import { isRunningInExpoGo } from 'expo';
import type {
  ExpoSpeechRecognitionModule as SpeechModuleValue,
  ExpoSpeechRecognitionErrorCode,
} from 'expo-speech-recognition';

/*
 * LOADED LAZILY, AND NEVER IN EXPO GO.
 *
 * `expo-speech-recognition` looks up its native module the moment it is
 * imported, and Expo Go does not contain it -- so a plain import crashed the
 * whole app on launch in Expo Go ("Cannot find native module"). It is now
 * required on first use, only outside Expo Go, and any failure just means
 * voice is "unsupported". In an APK built with the module, nothing changes.
 */
type SpeechModule = typeof SpeechModuleValue;
let speechModule: SpeechModule | null | undefined;

function speech(): SpeechModule | null {
  if (speechModule !== undefined) return speechModule;
  try {
    speechModule = isRunningInExpoGo()
      ? null
      : (require('expo-speech-recognition').ExpoSpeechRecognitionModule as SpeechModule);
  } catch {
    speechModule = null;
  }
  return speechModule;
}

/**
 * SPEAKING TO THE ASSISTANT.
 *
 * ON THE DEVICE, NOT IN A BROWSER. The brief asked for the Web Speech API;
 * this app is React Native and never runs in a browser, so there is no
 * `webkitSpeechRecognition` to call. `expo-speech-recognition` is the same
 * idea against the platforms this app actually runs on -- Android's
 * SpeechRecognizer and iOS's Speech framework -- and its version line
 * tracks the SDK this app is built with.
 *
 * NOTHING IS SENT ANYWHERE BY US. Recognition is the platform's own, there
 * is no API key and no audio passes through the Swachham servers. What
 * comes back is text, and the text goes into the chat as though it had been
 * typed -- which is what keeps voice and typing on one path through the
 * NLP, the catalogue check and the order.
 *
 * IT NEEDS A NATIVE BUILD. The module is native code behind an Expo config
 * plugin, so it exists only in a build made after it was added. In a build
 * without it, `isSupported()` is false and the chat says so rather than
 * throwing -- which is also what happens on a device whose speech service
 * is missing or disabled.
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
  /**
   * On `permission-denied`: whether the system will still show the prompt.
   *
   * FALSE IS A DIFFERENT PROBLEM AND NEEDS A DIFFERENT ANSWER. Android stops
   * asking after the second refusal and iOS after the first, so from then on
   * the request returns "denied" instantly with no dialog -- tapping the
   * microphone again can never work, and telling the customer permission is
   * required just repeats itself. The only way back is the Settings app, so
   * that is what the chat offers.
   */
  canAskAgain?: boolean;
}

/**
 * The wording for each way it can fail, as the brief specified it.
 *
 * Here rather than in the component so the chat says the same thing however
 * it was reached.
 */
export const VOICE_MESSAGE: Record<VoiceFailure, string> = {
  unsupported: 'Voice input is not supported in this app yet. Please type your order.',
  'permission-denied': 'Microphone permission is required for voice ordering.',
  'no-speech': "Sorry, I couldn't understand the order. Please try again.",
  error: "Sorry, I couldn't understand the order. Please try again.",
};

/**
 * What to say when the system will not ask again.
 *
 * Says where to go, because "permission is required" on its own is a dead
 * end: the dialog is never coming back and tapping the microphone again
 * returns the same sentence for ever.
 */
export const PERMISSION_BLOCKED_MESSAGE =
  'Microphone permission is required for voice ordering.\n\n'
  + 'It has been turned off for Swachham, so the phone will not ask again. '
  + 'You can switch it on in Settings, or type your order instead.';

/**
 * Indian English, because that is what will be spoken to it.
 *
 * It matters: `en-US` mishears Indian-accented digits and item names often
 * enough to be annoying, and the recogniser falls back to a close locale by
 * itself when this one is not installed.
 */
const LANGUAGE = 'en-IN';

/** Which of our four messages a platform error code deserves. */
function failureFor(code: ExpoSpeechRecognitionErrorCode | string): VoiceFailure {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'permission-denied';
  if (code === 'no-speech' || code === 'aborted') return 'no-speech';
  return 'error';
}

/**
 * Whether a microphone will do anything at all.
 *
 * False in a build made before the module was added, and on a device with
 * no speech service -- both of which are "not supported" to the person
 * holding the phone, so both get the same answer. Wrapped because calling
 * into a module that is not in the binary throws rather than returning.
 */
export function isSupported(): boolean {
  try {
    const m = speech();
    return m ? m.isRecognitionAvailable() : false;
  } catch {
    return false;
  }
}

/**
 * Listens, and resolves with what was said.
 *
 * RESOLVES ON EVERY OUTCOME, never throws, so a caller handles one shape: a
 * failed listen is a result with `ok: false` and a reason that maps to one
 * of the messages above.
 *
 * `end` ALWAYS ARRIVES, after a result, after an error, and after a silence
 * that produced neither -- so the promise cannot be left hanging and the
 * button cannot be left spinning. Whichever fires first settles it, and the
 * listeners are removed on the way out.
 *
 * Interim results are asked for and the longest is kept, because on Android
 * a final result sometimes arrives empty after a clear interim one; keeping
 * the best thing heard means a usable sentence is not thrown away.
 */
export async function start(): Promise<VoiceResult> {
  const ExpoSpeechRecognitionModule = speech();
  if (!ExpoSpeechRecognitionModule || !isSupported()) return { ok: false, reason: 'unsupported' };

  /*
   * ASKED ONLY WHEN IT IS WORTH ASKING.
   *
   * `getPermissionsAsync` first, because once the system has stopped
   * asking, `requestPermissionsAsync` returns denied immediately and
   * without a dialog -- which looks from the outside exactly like the
   * customer refusing, and is not. Reading the state first is what lets the
   * two be told apart and answered differently.
   */
  try {
    const current = await ExpoSpeechRecognitionModule.getPermissionsAsync();
    if (!current.granted) {
      if (!current.canAskAgain) {
        return { ok: false, reason: 'permission-denied', canAskAgain: false };
      }
      const asked = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!asked.granted) {
        return { ok: false, reason: 'permission-denied', canAskAgain: asked.canAskAgain };
      }
    }
  } catch {
    // The permission module itself failed, which is not the customer
    // refusing -- but it is still no microphone, and Settings is still
    // where it would be turned on.
    return { ok: false, reason: 'permission-denied', canAskAgain: false };
  }

  return new Promise<VoiceResult>((resolve) => {
    let settled = false;
    let heard = '';
    const subscriptions: Array<{ remove: () => void }> = [];

    const finish = (result: VoiceResult) => {
      if (settled) return;
      settled = true;
      for (const subscription of subscriptions) {
        try { subscription.remove(); } catch { /* already gone */ }
      }
      resolve(result);
    };

    const best = () => heard.trim();

    try {
      subscriptions.push(
        ExpoSpeechRecognitionModule.addListener('result', (event) => {
          const said = event.results?.[0]?.transcript ?? '';
          // Kept rather than replaced: a later empty final must not erase a
          // good interim.
          if (said.trim().length >= heard.trim().length) heard = said;
          if (event.isFinal && best()) finish({ ok: true, transcript: best() });
        })
      );
      subscriptions.push(
        ExpoSpeechRecognitionModule.addListener('error', (event) => {
          // Something was heard before it failed -- use it rather than
          // making the customer say it again.
          if (best()) finish({ ok: true, transcript: best() });
          else finish({ ok: false, reason: failureFor(event.error) });
        })
      );
      subscriptions.push(
        ExpoSpeechRecognitionModule.addListener('end', () => {
          finish(best() ? { ok: true, transcript: best() } : { ok: false, reason: 'no-speech' });
        })
      );

      ExpoSpeechRecognitionModule.start({
        lang: LANGUAGE,
        interimResults: true,
        // One utterance, then stop. An order is said in a breath, and
        // continuous listening would leave the microphone open.
        continuous: false,
        maxAlternatives: 1,
      });
    } catch {
      finish({ ok: false, reason: 'error' });
    }
  });
}

/**
 * Stops a listen in progress.
 *
 * `stop` rather than `abort`, so whatever has been said so far is still
 * transcribed and returned -- tapping the microphone again to finish
 * speaking should send the sentence, not throw it away.
 */
export async function stop(): Promise<void> {
  try {
    speech()?.stop();
  } catch {
    /* nothing was listening */
  }
}

export default { isSupported, start, stop, VOICE_MESSAGE };
