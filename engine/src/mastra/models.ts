/** ElevenLabs models the kit uses. Override any of them with the environment variable beside it. */
export const MODELS = {
  /** Text-to-speech model used for narration. */
  voice: process.env.KINETIC_VOICE_MODEL ?? "eleven_v3",
  /** Narration model for voices you cloned in your own ElevenLabs account. */
  ownVoice: process.env.KINETIC_OWN_VOICE_MODEL ?? "eleven_v4",
  /** Speech-to-text model that times an uploaded voiceover word by word. */
  transcription: process.env.KINETIC_TRANSCRIPTION_MODEL ?? "scribe_v2",
  /** Text-to-sound-effects model for custom sounds. */
  soundEffects: process.env.KINETIC_SFX_MODEL ?? "eleven_text_to_sound_v2",
} as const;
