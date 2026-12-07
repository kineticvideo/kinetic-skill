# Kinetic: narrated motion-graphics videos, made by your own coding agent

> **This skill is retired.** Kinetic now works as a connector inside the AI you already use:
> Claude (claude.ai and the app), ChatGPT, Claude Code and Codex. Nothing to install, no API keys,
> and you watch your video come together in the Kinetic studio.
> **[Connect your AI →](https://kineticvideo.app/connect)**
>
> The `kinetic` command line tool (npm `kineticvideo`) no longer connects to Kinetic's servers.
> The notes below are kept for reference.

Kinetic turns Claude Code (or another coding agent) into a motion-graphics studio. Give it a topic
and it researches it, proposes a structure, writes the script with you, then designs every scene as
animated graphics timed to the narration, checks its own work and exports an MP4. You watch the
video come together in a live studio in your browser, and leave comments on any moment.

It's the workflow behind the videos on my channel: if you came from one of them, this is how
they're made.

## What you need

- [Claude Code](https://claude.com/claude-code) (or another agent that can run commands)
- Node.js 20 or newer
- Optional: an [ElevenLabs](https://elevenlabs.io) API key for an AI voice. Without one, videos
  use captions, or your own recording.

Kinetic runs on your computer. Your agent's usage is your own plan; Kinetic itself is free.

## Install

**Claude Code plugin** (includes the scene-designer subagent):

```
/plugin marketplace add kineticvideo/kinetic-skill
/plugin install kinetic@kinetic
```

**Any agent that supports skills:**

```bash
npx skills add kineticvideo/kinetic-skill
```

**No install:** tell your agent "Follow https://kineticvideo.app/start.md and make a video about …".

## Use it

Ask your agent for a video:

> Make a 60-second vertical short about why AI chips are so expensive.

It will research, show you a structure, write the script for your approval, agree the look and
voice, and then make the video. The first time, it installs the `kinetic` command (npm package
`kineticvideo`).

## Voices

- **No voice:** captions carry the words. Free.
- **Your own recording:** put the file in the project; Kinetic times every word to it.
- **AI voice:** add your ElevenLabs API key in the studio (Details → Voice) or with
  `kinetic elevenlabs-key` in your terminal. It stays on your computer, and your ElevenLabs plan
  pays for what you use. Never paste a key into a chat.

## License

MIT
