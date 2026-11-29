// communication-portal — the phone face of a node, as a Hydra service rather than a private script.
//
// The operator's test of whether something is "in Hydra" is simple: does the fleet know it exists, does it publish
// state, and can another node ask for it by name? A page nobody else can find is a hobby. This declares the portal so
// it appears on the shelf, exports to library/, and can be booked or linked like any other door on the node.
//
// It is a standing door, not a task: dispatch is false because there is no start and end — it is up, or it is not.
module.exports = {
  name: 'communication-portal',
  version: '0.4.0',
  schema: 2,
  dispatch: false,
  task: 'portal',
  tasks: ['portal', 'communication'],

  advert: {
    what: 'A phone-shaped page on :8888 that talks to THIS node\'s own session: type (or dictate) on the phone, the turn runs on the desk, the answer is condensed into a spoken line and a six-word bite for the top of the screen. Two personas (agent = the full answer, echidna = the condensed voice), speech from the LAN\'s own TTS door, and a sync gate while the desk is mid-turn.',
    time: 'up immediately; a phone turn costs one CLI resume (8-11s) or a gateway request (2-3s) plus a condensation call (2-5s)',
    karma: 4,
  },

  provider: {
    name: 'hydra-portal',
    launch: 'node src/main.js --port 8888 --host 0.0.0.0 (module/Portal, spawned through ProcessWrapper so it stays visible and killable)',
    backend: 'HTTP',
    update: 'git pull module/Portal; the door serves its own help.html with the full route contract',
    note: 'It owns no model. Answers come from the node\'s own Hermes session; speech comes from whichever node answers the TTS door on :8144; hearing comes from whisper.cpp on this box.',
  },

  models: [],

  needs: { gpu: false, ramMb: 220, cores: 1, diskGb: 0 },
  whenItDoesNotFit: 'A node with no Hermes session can serve the page but cannot answer, and the page says so by name ("no session"). A node with no TTS door still speaks through the phone\'s own voice, and the chat note names which one spoke.',

  variables: {
    init: [
      { name: 'port', type: 'number', default: 8888 },
      { name: 'host', type: 'text', default: '0.0.0.0' },
      { name: 'voice', type: 'text', default: 'kate' },
      { name: 'session', type: 'text', default: '' },
    ],
    input: [
      { name: 'text', type: 'text', required: true },
    ],
  },

  progress: {
    how: 'Every turn publishes its own stages on the page board (typed → desk → condensing → speech) with live timers, and the door publishes node.<ref>.portal to State every 30 s. A polling client can watch the board; there is nothing to guess at.',
  },

  output: { kind: 'json', location: 'http', shape: '{ ok, answer, ms, sessionId, spoken, bite, icon }' },

  update: {
      "source": {
          "repo": "this node's hydra-local checkout",
          "ref": "main"
      },
      "check": "git -C ../.. fetch -q && git -C ../.. rev-list --count HEAD..@{u}   # 0 = current",
      "steps": [
          {
              "id": "code",
              "do": "git -C ../.. pull --ff-only",
              "verify": "git -C ../.. rev-list --count HEAD..@{u}   # 0"
          },
          {
              "id": "restart",
              "do": "restart the door through ProcessWrapper",
              "verify": "curl -s http://127.0.0.1:8888/health   # the build line names a sha"
          },
          {
              "id": "prove",
              "do": "open the page the door serves",
              "verify": "health reads build <new sha> — a restart that lands the same sha is not an update"
          }
      ],
      "rollback": "git -C ../.. reset --hard <sha> and restart the door — the door holds no state",
      "verified": null,
      "note": "this is the door you talk through: restarting it drops the page for about two seconds."
  },
  pages: {
    inputs: `<h1>Opening the portal</h1>
<p class="lede">Open <code>http://&lt;node&gt;:8888</code> on the phone. There is nothing to install and nothing to sign
in to: the page asks the node which session it is attached to and shows it in the header.</p>
<p>The two controls that matter are the persona switch — <b>agent</b> shows the full answer, <b>echidna</b> shows and
speaks the condensed one — and the speaker, which replays the last audio. Speech is automatic in echidna; the phone's
browser requires one touch on the page before it will make any sound at all, and sending a message is that touch.</p>
<p>The footer carries the build stamp and the voice, so a stale page can be told apart from a broken one at a glance.</p>`,

    ad: `<h1>The phone face of this node</h1>
<p class="lede">One page, opened on a phone, that talks to the session running on this box — not to "an instance",
to the one you are already in. Type on the phone and the words arrive at the desk; the answer comes back here in full,
and the phone gets the condensed half: a spoken line and six words with an emoji on top.</p>

<h2>Why it is a service</h2>
<p>Because the fleet should be able to find it. It publishes <code>node.&lt;ref&gt;.portal</code> to State, exports to
<code>library/communication-portal</code>, carries its route contract in <code>help.html</code>, and is started through
ProcessWrapper so it is visible and killable like every other door on the node.</p>

<h2>What it needs</h2>
<p>No GPU, no model of its own, 220 MB. Speech comes from a TTS door on :8144 (kokoro on the node, SAPI as a
fallback); hearing comes from whisper.cpp.</p>

<h2>The rule it was built under</h2>
<p>The transcript on the desk is the record. The phone is a lens on it: full answer here, condensed voice there, and
the top of the phone changes on every answer so a glance is enough.</p>`,
  },
};
