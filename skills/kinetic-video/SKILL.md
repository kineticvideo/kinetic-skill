---
name: kinetic-video
description: Make a narrated motion-graphics video (a YouTube explainer or a vertical short) with Kinetic, the way the Kinetic YouTube channel does - research the topic, agree a structure, write and approve the script, confirm the style and voice, then design every scene, review it and export an MP4. Use when someone asks to make, script, design or export a video, an explainer, a short, a reel or "a video like Kinetic's".
---

# Making a video with Kinetic

**Kinetic has moved to a connector.** Before anything else, check whether Kinetic's MCP tools are
available to you (a `guide` or `new_project` tool from a server named kinetic). If they are, use them
and follow Kinetic's guide instead of this file. If they aren't, tell the person this skill is retired
and that Kinetic now works as a connector: they add https://kineticvideo.app/api/mcp to their AI
(steps for Claude, ChatGPT, Claude Code and Codex at https://kineticvideo.app/connect), sign in with
Google, then ask again. In Claude Code that's
`claude mcp add --transport http kinetic https://kineticvideo.app/api/mcp`, then `/mcp` to sign in,
then a new session. Don't install the `kinetic` command line tool: it no longer works.

## The old workflow (for reference only)

Kinetic is a local video studio for coding agents: you write each scene as Canvas code timed to the
narration's words, and the `kinetic` command voices, checks, shows and renders it. The person you
work with is the **creator**. You do the research, writing and design; they approve each stage and
watch the video come together in Kinetic's studio in their browser.

The stages, each ending with the creator's go-ahead:

1. Research and a proposed structure → **wait**
2. The script → **wait**
3. The style and the voice → **wait**
4. The video: narration, a plan, every scene designed and reviewed, export
5. Their comments, until they're happy

Never skip a "wait": feedback on a stage is not a go-ahead. Only a clear yes is ("go", "looks good",
"write it", "make it"). If their first message already says to go straight through ("just make it"),
use sensible defaults and keep going, and say what you chose.

## 0. Set up (once per computer)

```bash
kinetic --version || npm install -g kineticvideo
npx playwright-core install chromium-headless-shell   # first time only, about 100 MB
```

Kinetic needs Node.js 20 or newer. No account is needed.

## 1. Start, research and propose a structure

Ask only what you can't infer: the topic, and whether it's a **long video** (16:9, YouTube) or a
**short** (9:16, 30–90 seconds). Then:

```bash
kinetic init <folder> [--vertical] --title "…"
cd <folder>
```

Read `references/script-rules.md` (in this skill) now and follow it for everything up to the
approved script. Research with web search and by reading the sources. Record every source you'll
cite in the project's `sources.json`:

```json
[{ "id": "s1", "title": "…", "publisher": "…", "date": "2026-11-26", "url": "…", "notes": "key facts and exact numbers" }]
```

Report back as the rules describe (the findings, what's uncertain, a proposed structure and length,
the questions that matter), then **wait**. Revise the plan as often as they like.

## 2. The script

Once they say go, write `script.md` following the rules: `# Title`, `## Heading` lines (never
spoken), one paragraph per narration beat, `[[s1]]` citations after claims (never spoken). Check the
draft against "How the narration sounds" before saving. Tell them what you wrote in a few lines and
**wait**. They may edit `script.md` themselves: keep their edits.

## 3. Style and voice

Propose both in one message, with defaults they can accept with one word:

- **Look:** set `style.json` (background, text, accent and secondary colours, display and body
  fonts, `shape.line` "clean" / "hand" / "chalk", `vibe` "neutral" / "dramatic" / "energetic" /
  "chill", and a sentence of `direction`). `kinetic style show` renders a swatch you can look at.
  If they have a brand, use it.
- **Sound:** `sound` in `kinetic.json` ("subtle" by default, "punchy", or "off"), and a music bed
  if they want one (`kinetic sfx music`: calm, upbeat, tense, news, inspiring, lo-fi, dark,
  corporate). A bed is one cue in a layer, e.g. `layers/music.js`:
  `export default { render() {}, sounds(env) { return [{ at: 0, sound: "music-calm", duration: env.duration, volume: 0.5 }] } }`.
- **Voice**, one of:
  - **Their own ElevenLabs voice** (natural AI narration; their ElevenLabs plan pays, Kinetic adds
    nothing). They add their API key themselves: in the studio (Details → Voice → Studio voice) or
    by running `kinetic elevenlabs-key` in their own terminal. **Never ask them to paste a key into
    this chat.** Then `kinetic voices` lists the voices; set `"voice": "<id>"` in `kinetic.json`.
  - **Their own recording**: they put the file in the project folder; `kinetic import-voiceover
    <file>` makes it the narration (the recording wins: `script.md` is rewritten to what was said).
    This also uses their ElevenLabs key, for the transcription.
  - **No voice**: captions carry the words (they're on by default). Free, no key. They can add a
    voice later and you'll fit the scenes to it.

Lasting preferences ("no stock-looking icons", "real photos only") go in `directions.md`, one per
line: every scene brief repeats them. Then **wait** for their go-ahead.

## 4. Make the video

Follow Kinetic's own workflow, which the project describes: read the project's `AGENTS.md`, then
`kinetic guide workflow`. In short:

1. `kinetic narrate`. The studio opens in their browser by itself: tell them it's there and that
   they'll see scenes appear on the timeline as you design them.
2. Write `plan.md`: one scene per narrative beat, each starting on a phrase from the script, with
   its idea, beats and material. About 8–20 seconds a scene in a long video; 6–10 in a short (a
   one-minute short needs about six to eight scenes, not twelve). Vary the ideas.
3. Write the layers and the few shared helpers every scene needs (`shared/kit.js`).
4. Design each scene in its own focused pass with the **scene-designer** subagent (this plugin's
   `kinetic:scene-designer`, or the project's own `.claude/agents/scene-designer.md`), three or four
   at a time. Give each just its scene name and any notes: `kinetic brief <scene>` gives it
   everything else. If neither agent is available, a general-purpose subagent told "Follow
   .claude/agents/scene-designer.md for scene <name>" works the same.
5. Check the joins (`kinetic review <a-b>` across scene boundaries) and the whole film
   (`kinetic contact-sheet 0-<end> --count 24`), fix what jumps, repeats or sits empty, then
   `kinetic export`. The MP4 is in `exports/`.

Keep `kinetic status "…"` current: the creator sees it at the top of the studio.

## 5. Their comments

Tell them the video is ready, where the file is, and that they can comment on any moment in the
studio (and draw on the frame). Then run `kinetic feedback --wait`: it returns when they comment or
change the voice. Fix each comment in its scene (a scene designer with the comment as its notes),
`kinetic resolve <id> "what you changed"`, export again, and listen again. "Nothing yet" means run
it again; after an hour of quiet it tells you to stop.

**Changing the words after narration is a script change:** edit `script.md`, quote the new wording
of each changed paragraph and **wait** for approval. Only then `kinetic narrate` (only changed
paragraphs are re-voiced), check the scenes against the new timing and export again.

## Talking to the creator

Keep replies short. Refer to moments by time ("0:52–1:41"), describe what they'll see and hear, and
make reasonable creative calls yourself. Say when something costs them money (ElevenLabs voice or
transcription) the first time you use it.
